"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";

type Role="owner"|"it";
type Priority="normal"|"high"|"urgent";
type MoveAction="priority"|"state"|"order"|"comment"|"review";
type Note={role:Role;txt:string;at:string};
type Snapshot={role:Role;version:number;states:Record<string,number>;priorities:Record<string,Priority>;order:Record<string,string[]>;checks:Record<string,string>;notes:Record<string,Note[]>};
const storage="aknuya-shared-device-v1";
const devicePattern=/^[0-9a-f]{64}$/;
const codePattern=/^[0-9a-f]{32}$/;
const isRole=(value:unknown):value is Role=>value==="owner"||value==="it";
class SyncError extends Error {constructor(readonly code:string){super(code)}}
function friendly(error:unknown,fallback:string){
  if(error instanceof SyncError){
    if(error.code==="42501")return "Zugriff nicht möglich. Prüfe den Code oder die Berechtigung.";
    if(error.code==="40001")return "Die Reihenfolge wurde inzwischen geändert. Bitte erneut verschieben.";
    if(error.code==="22023")return "Die Karte wurde inzwischen geändert. Bitte erneut versuchen.";
  }
  return fallback;
}
function parseSnapshot(data:unknown):Snapshot{
  if(!data||typeof data!=="object")throw Error("Invalid sync response");
  const v=data as Record<string,unknown>;
  const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
  if(!isRole(v.role)||typeof v.version!=="number"||!Number.isSafeInteger(v.version)||
    !record(v.states)||!record(v.priorities)||!record(v.order)||!record(v.checks)||!record(v.notes))throw Error("Invalid sync snapshot");
  return v as unknown as Snapshot;
}
export function useAkunyaSync(url:string,key:string){
  const [device,setDevice]=useState<string|null|undefined>(undefined);
  const [online,setOnline]=useState<Snapshot|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [connection,setConnection]=useState("");
  const [invite,setInvite]=useState<{code:string;role:Role}|null>(null);
  const [copied,setCopied]=useState(false);
  const locked=useRef(false), epoch=useRef(0);
  const pendingNote=useRef<{hash:string;id:string}|null>(null);
  async function rpc(action:string,code:string,args:Record<string,unknown>={}):Promise<unknown>{
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),12000);
    try {
      const r=await fetch(url+"/rest/v1/rpc/akunya_sync_v1",{
        method:"POST",headers:{apikey:key,"Content-Type":"application/json"},credentials:"omit",
        body:JSON.stringify({p_action:action,p_code:code,p_args:args}),cache:"no-store",signal:controller.signal
      });
      const body:unknown=await r.json();
      if(!r.ok)throw new SyncError(body&&typeof body==="object"&&"code" in body?String(body.code):String(r.status));
      return body;
    } finally {clearTimeout(timer)}
  }
  useEffect(()=>{
    try{const value=localStorage.getItem(storage);setDevice(value&&devicePattern.test(value)?value:null)}
    catch{setDevice(null)}
  },[]);
  useEffect(()=>{
    if(!device)return;
    let disposed=false, running=false;
    const current=device;
    async function refresh(){
      if(disposed||running||locked.current)return;
      running=true;
      const version=epoch.current;
      try{
        const snapshot=parseSnapshot(await rpc("load",current));
        if(!disposed&&version===epoch.current){setOnline(snapshot);setConnection("")}
      }catch(err){
        if(!disposed&&version===epoch.current){
          setConnection(err instanceof SyncError&&err.code==="42501"?"Gerätecode ungültig oder abgelaufen. Browser trennen und neu verbinden.":"Team-Stand nicht erreichbar. Die Seite versucht es erneut.");
        }
      }finally{running=false}
    }
    void refresh();
    const poll=window.setInterval(()=>{if(document.visibilityState==="visible")void refresh()},8000);
    const foreground=()=>{if(document.visibilityState==="visible")void refresh()};
    document.addEventListener("visibilitychange",foreground);
    return ()=>{disposed=true;clearInterval(poll);document.removeEventListener("visibilitychange",foreground)};
    // url and key are fixed for the deployment; only a changed device restarts polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[device]);
  function begin(){
    if(locked.current)return false;
    locked.current=true;epoch.current++;setBusy(true);setError("");return true;
  }
  function end(){locked.current=false;setBusy(false)}
  async function pair(input:string){
    if(device!==null||locked.current)return false;
    const code=input.trim().toLowerCase();
    if(!codePattern.test(code)){setError("Bitte den vollständigen Gerätecode eingeben.");return false}
    if(!begin())return false;
    try{
      const p=await rpc("pair",code) as {device?:unknown;role?:unknown}|null;
      if(!p||typeof p.device!=="string"||!devicePattern.test(p.device)||!isRole(p.role))throw Error("Invalid pair response");
      try{localStorage.setItem(storage,p.device)}
      catch{setError("Der Browser kann die Verbindung nicht dauerhaft speichern. Nach dem Neuladen ist ein neuer Code nötig.")}
      setDevice(p.device);
      return true;
    }catch(e){setError(friendly(e,"Verbindung fehlgeschlagen. Bitte erneut versuchen oder einen neuen Code anfordern."));return false}
    finally{end()}
  }
  async function mutate(action:MoveAction,args:Record<string,unknown>){
    if(!device||!online||connection||!begin())return false;
    try{
      const next=parseSnapshot(await rpc(action,device,args));
      setOnline(next);
      return true;
    }catch(e){
      setError(friendly(e,"Änderung nicht bestätigt. Bitte erneut versuchen."));
      if(e instanceof SyncError&&(e.code==="40001"||e.code==="22023")){
        try {setOnline(parseSnapshot(await rpc("load",device)))}catch{/* poll retries */}
      }
      return false;
    }finally{end()}
  }
  async function submitNote(id:string,text:string,review:boolean){
    const hash=JSON.stringify([id,text,review]);
    const noteId=pendingNote.current?.hash===hash?pendingNote.current.id:crypto.randomUUID();
    pendingNote.current={hash,id:noteId};
    const result=await mutate(review?"review":"comment",{id,text,noteId});
    if(result&&pendingNote.current?.id===noteId)pendingNote.current=null;
    return result;
  }
  async function issue(role:Role){
    if(!device||online?.role!=="owner"||connection||!begin())return;
    try{
      const response=await rpc("invite",device,{role}) as {invite?:unknown}|null;
      if(!response||typeof response.invite!=="string"||!codePattern.test(response.invite))throw Error("Invalid invitation");
      setInvite({code:response.invite,role});setCopied(false);
    }catch(e){setError(friendly(e,"Kein Gerätecode erstellt. Bitte erneut versuchen."))}
    finally{end()}
  }
  async function disconnect(){
    if(!device||!begin())return false;
    try{
      try{await rpc("disconnect",device)}
      catch(e){if(!(e instanceof SyncError&&e.code==="42501"))throw e}
      try{localStorage.removeItem(storage)}catch{/* no persistence */}
      setOnline(null);setInvite(null);setConnection("");setDevice(null);pendingNote.current=null;return true;
    }catch{setError("Der Browser konnte nicht getrennt werden. Bitte erneut versuchen.");return false}
    finally{end()}
  }
  async function copy(){
    if(!invite)return;
    try{await navigator.clipboard.writeText(invite.code);setCopied(true)}
    catch{setError("Code bitte markieren und manuell kopieren.")}
  }
  function exportLocal(){
    try{
      const data:Record<string,unknown>={};
      for(const name of ["aknuya-preview-work-v1","aknuya-preview-priorities-v1","aknuya-preview-order-v1"]){
        const saved=localStorage.getItem(name);
        if(saved!==null){try{data[name]=JSON.parse(saved)}catch{data[name]=saved}}
      }
      const download=URL.createObjectURL(new Blob([JSON.stringify({format:"akunya-local-v1",exportedAt:new Date().toISOString(),data},null,2)],{type:"application/json"}));
      const link=document.createElement("a");link.href=download;link.download="akunya-lokaler-stand.json";
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(download),1000);
    }catch{setError("Der lokale Stand konnte nicht heruntergeladen werden.")}
  }
  return {exportLocal,mode:device===undefined?"checking":device===null?"local":"online",online,busy,error,connection,invite,copied,pair,mutate,submitNote,issue,disconnect,copy};
}
export function AkunyaDeviceControls({sync,onModeChange}:{
  sync:ReturnType<typeof useAkunyaSync>;onModeChange:()=>void
}){
  const [code,setCode]=useState("");
  async function join(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(await sync.pair(code)){setCode("");onModeChange()}
  }
  return <details className="device-controls">
    <summary>{sync.mode==="online"?"Team-Zugang":"Team verbinden"}</summary>
    {sync.mode==="online"?<>
      <p>{sync.online?.role==="owner"?"Dieses Gerät · Verwaltung":sync.online?.role==="it"?"Dieses Gerät · IT":"Team-Stand wird geladen…"}</p>
      {sync.online?.role==="owner"&&<div className="device-buttons">
        <button type="button" disabled={sync.busy||!!sync.connection} onClick={()=>void sync.issue("it")}>Code für IT</button>
        <button type="button" disabled={sync.busy||!!sync.connection} onClick={()=>void sync.issue("owner")}>Code für eigenes Gerät</button>
      </div>}
      {sync.invite&&<p className="device-code"><label>{sync.invite.role==="it"?"IT-Gerätecode":"Verwaltungs-Gerätecode"} · einmalig<input aria-label="Einmaliger Gerätecode" readOnly value={sync.invite.code} spellCheck={false} /></label><button type="button" onClick={()=>void sync.copy()}>{sync.copied?"Kopiert":"Code kopieren"}</button></p>}
      <button type="button" disabled={sync.busy} onClick={()=>void sync.disconnect().then(ok=>{if(ok)onModeChange()})}>Dieses Gerät trennen</button>
    </>:<form onSubmit={join}>
      <label htmlFor="device-pair-code">Einmaligen Gerätecode eingeben</label>
      <div className="device-buttons"><input id="device-pair-code" type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={40} value={code} onChange={e=>setCode(e.target.value)} required /><button disabled={sync.busy||sync.mode==="checking"}>Verbinden</button></div>
    </form>}
    <button type="button" onClick={sync.exportLocal}>Lokalen Stand sichern</button>
  </details>;
}
