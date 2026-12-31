"use client";

import {useEffect,useRef,useState} from "react";
import {completeAkunyaEnrollment,makeAkunyaRpcRequest} from "./akunya-invitation";
import type {InboxThread} from "./akunya-comment-inbox";
import {parseCanonicalBoard,type CanonicalAction,type CanonicalTask} from "./akunya-canonical-contract";

type Role="owner"|"it";
export type AkunyaCanonicalConfig={url:string;key:string;enrollment:boolean;mode:"preview"|"production"};
class AkunyaDeviceDenied extends Error {}
// New canonical credentials never enter the legacy slot. A legacy grant may
// only be read for previously provisioned QA mappings, and never on live.
const deviceStore="akunya-canonical-device-v2";
const legacyDeviceStore="aknuya-shared-device-v1";
const credential=/^[a-f0-9]{64}$/;
const prodAppOrigin="https://aknuya.vercel.app";
const prodDataOrigin="https://mpxioziyoaswfjlfwihl.supabase.co";
const qaDataOrigin="https://ityggcoxpmtadvktrxow.supabase.co";
// The public Supabase key is not a credential granting task access.
 // Exact origin and role-bound RPC still gate every canonical read or write.
const productionDefaultMode="active";
const productionPublishable="sb_publishable_vhz6QfjcQE-OybNBQp1sFg_S8CVUWwR";
const publishableKey=/^sb_publishable_[A-Za-z0-9_-]{20,200}$/;
export type AkunyaBoot={kind:"legacy"}|{kind:"paused"}|{kind:"unavailable"}|{kind:"canonical";config:AkunyaCanonicalConfig};
type AkunyaEnv={origin:string;target?:string;nodeEnv?:string;prodMode?:string;prodUrl?:string;prodKey?:string;prodEnrollment?:string;
  qaEnabled?:string;qaUrl?:string;qaKey?:string;qaEnrollment?:string};

export function resolveAkunyaBoot(e:AkunyaEnv):AkunyaBoot {
  const productionRequested=!!e.prodMode&&e.prodMode!=="off";
  if(e.target==="production"){
    if(!productionRequested)return {kind:"legacy"};
    if(e.origin!==prodAppOrigin)return {kind:"unavailable"};
    // Pause is a fail-closed operational state, never a return to a second store.
    if(e.prodMode==="paused")return {kind:"paused"};
    if(e.prodMode!=="active"||e.prodUrl!==prodDataOrigin||!publishableKey.test(e.prodKey??""))return {kind:"unavailable"};
    return {kind:"canonical",config:{url:prodDataOrigin,key:e.prodKey!,enrollment:e.prodEnrollment==="1",mode:"production"}};
  }
  // A production flag cannot open live data from a PR, fork or local build.
  if(productionRequested)return {kind:"unavailable"};
  if(e.qaEnabled!=="1")return {kind:"legacy"};
  if(e.target!=="preview"&&e.nodeEnv!=="development")return {kind:"unavailable"};
  if(e.origin===prodAppOrigin||e.qaUrl!==qaDataOrigin||!publishableKey.test(e.qaKey??""))return {kind:"unavailable"};
  return {kind:"canonical",config:{url:qaDataOrigin,key:e.qaKey!,enrollment:e.qaEnrollment==="1",mode:"preview"}};
}

export function readAkunyaBoot(origin:string):AkunyaBoot {
  return resolveAkunyaBoot({
    origin,target:process.env.NEXT_PUBLIC_VERCEL_ENV,nodeEnv:process.env.NODE_ENV,
    prodMode:process.env.NEXT_PUBLIC_AKUNYA_CANONICAL_PRODUCTION_MODE??(process.env.NEXT_PUBLIC_VERCEL_ENV==="production"?productionDefaultMode:"off"),
    prodUrl:process.env.NEXT_PUBLIC_AKUNYA_CANONICAL_PRODUCTION_SUPABASE_URL??prodDataOrigin,
    prodKey:process.env.NEXT_PUBLIC_AKUNYA_CANONICAL_PRODUCTION_SUPABASE_KEY??productionPublishable,
    prodEnrollment:process.env.NEXT_PUBLIC_AKUNYA_ENROLLMENT_PRODUCTION??"1",
    qaEnabled:process.env.NEXT_PUBLIC_AKUNYA_CANONICAL_STAGING,
    qaUrl:process.env.NEXT_PUBLIC_AKUNYA_CANONICAL_STAGING_SUPABASE_URL,
    qaKey:process.env.NEXT_PUBLIC_AKUNYA_CANONICAL_STAGING_SUPABASE_KEY,
    qaEnrollment:process.env.NEXT_PUBLIC_AKUNYA_ENROLLMENT_STAGING,
  });
}

export type OverviewTask=CanonicalTask&{area:string;position:number;reviewAt:string|null;doneAt:string|null;reviewActor:string|null;doneActor:string|null;legacyArchive:{actor:string;done:string|null;checked:string|null}|null};
type Snapshot={role:Role;projects:{code:string;name:string}[];tasks:OverviewTask[]};
type Visual={before:string|null;after:string|null;addition:string;url:string|null};
type Event={id:string;kind:string;body:string;actorRole:string;actorName:string;createdAt:string};
export type CanonicalDetail={id:string;brief:string;acceptance:string;visual:Visual|null;events:Event[];wireActions:string[]};

function recordOf(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Der gemeinsame Akunya-Stand ist nicht lesbar.");
  return v as Record<string,unknown>;
}
function txt(v:unknown){return typeof v==="string"?v:"";}
function arr(v:unknown):unknown[]{if(!Array.isArray(v))throw Error("Ungültige Akunya-Liste.");return v;}
function position(v:unknown){return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:Number.MAX_SAFE_INTEGER;}
function localArchive(v:unknown):OverviewTask["legacyArchive"]{
  if(typeof v!=="string"||v.length>2000)return null;
  try{const p=JSON.parse(v),valid=(x:unknown)=>typeof x==="string"&&/^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}:\d{2}$/.test(x)?x:null;
    if(p.localStatus!=="Geprüft"||p.actor!=="Dieses Gerät (lokal)")return null;
    return {actor:p.actor,done:valid(p.done),checked:valid(p.checked)};
  }catch{return null}
}
function roleOf(v:unknown):Role{
  if(v!=="owner"&&v!=="it")throw Error("Das Gerät ist nicht für diesen Arbeitsstand zugelassen.");
  return v;
}
function presentationActions(role:Role,state:unknown,value:unknown):CanonicalAction[]{
  const raw=Array.isArray(value)?value:[];
  const result:CanonicalAction[]=[];
  if(raw.includes("comment"))result.push("comment");
  if(role==="it"&&raw.includes("working")&&(state==="released"||state==="changes"))result.push("start");
  if(role==="it"&&raw.includes("review")&&state==="working")result.push("requestReview");
  if(role==="owner"&&state==="review"&&raw.includes("done"))result.push("accept");
  if(role==="owner"&&state==="review"&&raw.includes("changes"))result.push("requestChanges");
  return result;
}
export function parseAkunyaStagingSnapshot(v:unknown):Snapshot{
  const data=recordOf(v),role=roleOf(data.role),rows=arr(data.tasks).map(recordOf);
  const validated=parseCanonicalBoard({schema:"akunya.canonical-board.v1",projects:data.projects,tasks:rows.map(r=>({
    id:r.id,taskNo:r.task_no,projectCode:r.project_code,title:r.title,state:r.state,priority:r.priority,
    role,version:r.version,commentCount:r.comment_count,actions:presentationActions(role,r.state,r.actions),
  }))});
  return {role,projects:validated.projects,tasks:validated.tasks.map((task,index)=>({...task,area:txt(rows[index].area),position:position(rows[index].position),reviewAt:txt(rows[index].review_at)||null,doneAt:txt(rows[index].done_at)||null,reviewActor:txt(rows[index].review_actor)||null,doneActor:txt(rows[index].done_actor)||null,legacyArchive:localArchive(rows[index].legacy_archive)}))};
}
export function parseAkunyaStagingDetail(v:unknown,expectedId:string):CanonicalDetail{
  const data=recordOf(v),row=recordOf(data.task);
  if(row.id!==expectedId)throw Error("Der Server hat nicht die ausgewählte Aufgabe zurückgegeben.");
  const safeImg=(value:unknown)=>typeof value==="string"&&value.length<=3000000&&/^[A-Za-z0-9+/]+={0,2}$/.test(value)?value:null;
  let visual:Visual|null=null;
  if(data.visual){
    const image=recordOf(data.visual),candidate=txt(image.reference_url);
    let url:string|null=null;
    try{const u=new URL(candidate);if(u.protocol==="https:"&&!u.username&&!u.password)url=u.href;}catch{}
    visual={before:safeImg(image.before_png),after:safeImg(image.after_png),addition:txt(image.addition),url};
  }
  const seen=new Set<string>();
  const events=arr(data.events).map(recordOf).map(e=>{
    const id=typeof e.id==="number"&&Number.isSafeInteger(e.id)?String(e.id):txt(e.id);
    if(!id||seen.has(id))throw Error("Kommentar konnte nicht eindeutig zugeordnet werden.");
    seen.add(id);
    return {id,kind:txt(e.event_kind),body:txt(e.body),actorRole:txt(e.actor_role),actorName:txt(e.actor_name),createdAt:txt(e.created_at)};
  });
  return {id:expectedId,brief:txt(row.brief),acceptance:txt(row.acceptance),visual,events,wireActions:Array.isArray(row.actions)?row.actions.filter((a):a is string=>typeof a==="string"):[]};
}

export function downloadExistingLocalStand(){
  const data:Record<string,unknown>={};
  for(const name of ["aknuya-preview-work-v1","aknuya-preview-priorities-v1","aknuya-preview-order-v1"]){
    const saved=localStorage.getItem(name);
    if(saved!==null)data[name]=JSON.parse(saved);
  }
  const href=URL.createObjectURL(new Blob([JSON.stringify({format:"akunya-local-v1",exportedAt:new Date().toISOString(),data},null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=href;a.download="akunya-lokaler-stand.json";a.click();setTimeout(()=>URL.revokeObjectURL(href),0);
}

type RpcArgs=Record<string,unknown>;
type CanonicalRpcAction="state"|"review"|"requestChanges"|"comment"|"priority"|"order";

export function useCanonicalAkunya(config:AkunyaCanonicalConfig){
  const [device,setDevice]=useState<string|null|undefined>(undefined);
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [activeTask,setActiveTask]=useState<string|null>(null);
  const [detail,setDetail]=useState<CanonicalDetail|null>(null);
  const [busy,setBusy]=useState(false);
  const [connection,setConnection]=useState("");
  const [deviceDenied,setDeviceDenied]=useState(false);
  const [notice,setNotice]=useState("");
  const [commentThreads,setCommentThreads]=useState<InboxThread[]>([]);
  const [commentFeedScope,setCommentFeedScope]=useState<{device:string;role:Role}|null>(null);
  const [commentFeedPending,setCommentFeedPending]=useState(true);
  const [commentFeedError,setCommentFeedError]=useState(false);
  const commentCache=useRef<{device:string;role:Role;threads:Map<string,InboxThread>}|null>(null);
  const generation=useRef(0),inFlight=useRef(false),pending=useRef<{fingerprint:string;id:string}|null>(null);

  async function rpc(action:string,code:string,args:RpcArgs={}):Promise<unknown>{
    const request=makeAkunyaRpcRequest(config.url,action,code,args);
    const result=await fetch(request.url,{...request.init,headers:{apikey:config.key,"Content-Type":"application/json"},signal:AbortSignal.timeout(10000)});
    if(!result.ok){
      if(result.status===401||result.status===403)throw new AkunyaDeviceDenied("Dieses Gerät hat keinen Zugriff auf den gemeinsamen Stand.");
      throw Error("Akunya konnte die Änderung oder Abfrage nicht bestätigen.");
    }
    return result.json();
  }
  useEffect(()=>{
    try{const saved=localStorage.getItem(deviceStore)??(config.mode==="preview"?localStorage.getItem(legacyDeviceStore):null);setDevice(saved&&credential.test(saved)?saved:null);}
    catch{setDevice(null);}
  },[config.mode]);
  useEffect(()=>{
    if(!device)return;
    const token=device;
    let cancelled=false,running=false;
    async function refresh(){
      if(running||cancelled||inFlight.current)return;
      running=true;
      const epoch=generation.current;
      try{
        const next=parseAkunyaStagingSnapshot(await rpc("load",token));
        if(cancelled||epoch!==generation.current)return;
        setSnapshot(next);setConnection("");setDeviceDenied(false);
        if(activeTask&&next.tasks.some(t=>t.id===activeTask)){
          const v=parseAkunyaStagingDetail(await rpc("detail",token,{id:activeTask}),activeTask);
          if(!cancelled&&epoch===generation.current)setDetail(v);
        } else if(activeTask) setDetail(null);
      } catch(e){
        if(!cancelled&&epoch===generation.current){
          setSnapshot(null);setDetail(null);setDeviceDenied(e instanceof AkunyaDeviceDenied);setConnection(e instanceof Error?e.message:"Gemeinsamer Stand nicht erreichbar.");
        }
      } finally{running=false;}
    }
    void refresh();
    const timer=setInterval(()=>{if(document.visibilityState==="visible")void refresh();},8000);
    const visible=()=>{if(document.visibilityState==="visible")void refresh();};
    document.addEventListener("visibilitychange",visible);
    return ()=>{cancelled=true;clearInterval(timer);document.removeEventListener("visibilitychange",visible);};
    // Canonical configuration is fixed once the entry guards have passed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[device,activeTask,config.url,config.key]);

  // The global inbox uses only the same role-scoped detail RPC as an opened
  // task. Cache by confirmed comment count; do not persist text or credentials.
  // A failed inbox detail request never disconnects the existing board.
  useEffect(()=>{
    if(!device||!snapshot)return;
    const token=device,role=snapshot.role,listed=snapshot.tasks.filter(t=>t.commentCount>0);
    let cancelled=false;
    const cache=commentCache.current?.device===token&&commentCache.current.role===role
      ?commentCache.current.threads:new Map<string,InboxThread>();
    commentCache.current={device:token,role,threads:cache};
    setCommentFeedScope({device:token,role});
    const allowed=new Set(listed.map(t=>t.id));
    for(const id of cache.keys())if(!allowed.has(id))cache.delete(id);
    const missing=listed.filter(t=>cache.get(t.id)?.count!==t.commentCount);
    setCommentThreads(listed.flatMap(t=>cache.get(t.id)?.count===t.commentCount?[cache.get(t.id)!]:[]));
    setCommentFeedPending(missing.length>0);setCommentFeedError(false);
    async function fetchMissing(){
      let failed=false;
      for(let i=0;i<missing.length&&!cancelled;i+=4){
        await Promise.all(missing.slice(i,i+4).map(async t=>{
          try{
            const d=parseAkunyaStagingDetail(await rpc("detail",token,{id:t.id}),t.id);
            const events=d.events.filter(e=>e.kind==="comment");
            if(events.length!==t.commentCount)throw Error("Kommentarstand wird erneut geprüft.");
            if(!cancelled)cache.set(t.id,{taskId:t.id,count:t.commentCount,events});
          }catch{failed=true;}
        }));
        if(!cancelled)setCommentThreads(listed.flatMap(t=>cache.get(t.id)?.count===t.commentCount?[cache.get(t.id)!]:[]));
      }
      if(!cancelled){setCommentFeedPending(false);setCommentFeedError(failed);}
    }
    void fetchMissing();
    return ()=>{cancelled=true;};
    // Every confirmed snapshot retries incomplete threads; unchanged tasks use cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[device,snapshot,config.url,config.key]);

  function start(){
    if(inFlight.current)return false;
    inFlight.current=true;generation.current++;setBusy(true);setNotice("");return true;
  }
  function end(){inFlight.current=false;setBusy(false);}
  function open(id:string|null){
    if(activeTask===id)return;
    setDetail(null);setActiveTask(id);
  }
  async function enroll(code:string):Promise<boolean>{
    if(!config.enrollment||device===undefined||snapshot||(device!==null&&!deviceDenied)||!start())return false;
    try{
      const paired=await completeAkunyaEnrollment(
        code,invite=>rpc("pair",invite),async token=>parseAkunyaStagingSnapshot(await rpc("load",token)),
        token=>localStorage.setItem(deviceStore,token),
      );
      setDevice(paired.device);setSnapshot(paired.snapshot);setDetail(null);setConnection("");setDeviceDenied(false);
      return true;
    }catch{
      setNotice("Gerätefreigabe nicht bestätigt. Möglicherweise ist sie abgelaufen oder wurde bereits verwendet.");
      return false;
    }finally{end();}
  }
  async function mutate(action:CanonicalRpcAction,args:RpcArgs):Promise<boolean>{
    if(!device||!snapshot||connection||!start())return false;
    let confirmed=false;
    try{
      const fingerprint=JSON.stringify([action,args]);
      const mutation_id=pending.current?.fingerprint===fingerprint?pending.current.id:crypto.randomUUID();
      pending.current={fingerprint,id:mutation_id};
      const response=recordOf(await rpc(action,device,{...args,mutation_id}));
      if(response.ok!==true)throw Error("Der Server hat die Änderung nicht bestätigt.");
      confirmed=true;pending.current=null;
      const next=parseAkunyaStagingSnapshot(await rpc("load",device));
      setSnapshot(next);setConnection("");
      if(activeTask&&next.tasks.some(t=>t.id===activeTask))setDetail(parseAkunyaStagingDetail(await rpc("detail",device,{id:activeTask}),activeTask));
      else setDetail(null);
      return true;
    }catch{
      setSnapshot(null);setDetail(null);
      setConnection(confirmed?"Gespeichert, aber der neue gemeinsame Stand ist noch nicht geladen.":"Änderung nicht bestätigt. Erst den gemeinsamen Stand prüfen.");
      return confirmed;
    }finally{end();}
  }
  function backup(){try{downloadExistingLocalStand();}catch{setNotice("Die vorhandenen Browser-Daten konnten nicht gesichert werden.");}}
  const commentsInScope=!!device&&commentFeedScope?.device===device&&commentFeedScope.role===snapshot?.role;
  return {commentThreads:commentsInScope?commentThreads:[],commentFeedPending:!commentsInScope||commentFeedPending,commentFeedError:commentsInScope&&commentFeedError,mode:device===undefined?"checking":device===null?"unconnected":"connected",snapshot,activeTask,detail,busy,connection,notice,open,mutate,backup,enroll,deviceDenied};
}
