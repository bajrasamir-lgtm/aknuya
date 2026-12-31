"use client";

import {useEffect,useRef,useState,type ComponentType,type CSSProperties,type ReactNode} from "react";
import {useCanonicalAkunya,type AkunyaCanonicalConfig,type CanonicalDetail,type OverviewTask} from "./akunya-canonical-sync";
import type {CanonicalState} from "./akunya-canonical-contract";
import {blankInboxRead,normalizeInboxRead,initializeInboxRead,markInboxRead,inboxItems,inboxKey,isIncoming,type InboxItem,type InboxReadState} from "./akunya-comment-inbox";
import type {AkunyaInvitation} from "./akunya-invitation";

const layers=["Gesammelt","Freigegeben","In Bearbeitung","Zur Kontrolle","Erledigt"];
export const canonicalStage:Record<CanonicalState,number>={collected:0,preparing:0,approval:0,released:1,working:2,changes:2,review:3,done:4};
const priorityRank={urgent:0,high:1,normal:2};
const priorityName={urgent:"Dringend",high:"Hoch",normal:"Normal"};
const themes:Record<string,string>={cm:"CRM",gd:"Golddepot",golddepot:"Golddepot",ig:"Inspire Gold",inspire_gold:"Inspire Gold",if:"Inspire Flex",inspire_flex:"Inspire Flex",hco:"HCO · Halal Community",crm:"CRM",zk:"ZK-Check",pm:"Pocket Muslim"};
const stateNames:Record<CanonicalState,string>={collected:layers[0],preparing:"Vorbereitung",approval:"Zur Freigabe",released:layers[1],working:layers[2],changes:"Nachbessern",review:layers[3],done:layers[4]};
const pretty=(at:string)=>{const value=new Date(at);return Number.isNaN(value.valueOf())?"":value.toLocaleString("de-DE");};
const assignmentActions={preparing:"In Vorbereitung setzen",approval:"Zur Freigabe vorlegen",released:"Freigeben"} as const;

export function sameCanonicalOrderGroup(a:OverviewTask,b:OverviewTask){
  return a.projectCode===b.projectCode&&a.state===b.state;
}
export function buildCanonicalOrder(tasks:OverviewTask[],source:OverviewTask,target:OverviewTask,after:boolean){
  if(source.id===target.id||!sameCanonicalOrderGroup(source,target))return null;
  const group=tasks.filter(t=>sameCanonicalOrderGroup(t,source));
  if(!group.some(t=>t.id===source.id)||!group.some(t=>t.id===target.id))return null;
  const ids=group.map(t=>t.id).filter(id=>id!==source.id);
  ids.splice(ids.indexOf(target.id)+(after?1:0),0,source.id);
  if(group.every((t,i)=>t.id===ids[i]))return null;
  return {project_code:source.projectCode,state:source.state,ids,versions:Object.fromEntries(group.map(t=>[t.id,t.version]))};
}

type Props={config:AkunyaCanonicalConfig;initialTask:string|null;invitation:AkunyaInvitation;onInvitationUsed:()=>void;Styles:ComponentType;
  Icon:ComponentType<{id:string}>;Bubble:ComponentType<{taskId:string;count:number;onClick:()=>void}>;
  themeVars:(project:string)=>CSSProperties;builtInVisual:(task:OverviewTask)=>ReactNode;publishedAt:Record<string,string>;
};

function TaskVisual({detail,children}:{detail:CanonicalDetail|null;children:ReactNode}){
  if(!detail)return <p role="status">Aufgabenanhänge werden geladen …</p>;
  const v=detail.visual;
  if(!v)return children??<p>Kein Anhang vorhanden.</p>;
  return <div className="canonical-visuals">
    {v.before&&<figure><figcaption>{v.after?"Vorher":"Anhang"}</figcaption><img alt="Anhang zur Aufgabe" src={"data:image/png;base64,"+v.before}/></figure>}
    {v.after&&<figure><figcaption>Nachher</figcaption><img alt="Nachher-Ansicht der Aufgabe" src={"data:image/png;base64,"+v.after}/></figure>}
    {v.addition&&<p className="canonical-text">{v.addition}</p>}
    {v.url&&<a href={v.url} rel="noreferrer" target="_blank">Verweis zur Aufgabe öffnen</a>}
    {!v.before&&!v.after&&!v.addition&&!v.url?children:null}
  </div>;
}

export function CanonicalAkunyaBoard({config,initialTask,invitation,onInvitationUsed,Styles,Icon,themeVars,builtInVisual,publishedAt}:Props){
  const sync=useCanonicalAkunya(config);
  const [project,setProject]=useState("");
  const [view,setView]=useState<"pipeline"|"review"|"done">("pipeline");
  const [picked,pick]=useState<string|null>(null);
  const [expanded,expand]=useState(false);
  const [archiveExpanded,setArchiveExpanded]=useState(false),[archiveColumns,setArchiveColumns]=useState(3),[stayOnDone,setStayOnDone]=useState<string|null>(null),[now,setNow]=useState(0);
  useEffect(()=>{const update=()=>{setNow(Date.now());setArchiveColumns(window.matchMedia("(max-width: 680px)").matches?1:window.matchMedia("(max-width: 1120px)").matches?2:3)};update();window.addEventListener("resize",update);const timer=setInterval(update,60000);return ()=>{window.removeEventListener("resize",update);clearInterval(timer)}},[]);
  const newTask=(t:OverviewTask)=>{const age=now-Date.parse(publishedAt[t.taskNo]??"");return age>=0&&age<7*24*60*60*1000};
  const when=(v:string|null)=>v?Date.parse(v)||0:0;
  const legacyTime=(v:string|null|undefined)=>{const m=v?.match(/^(\d{2})\.(\d{2})\.(\d{4}), (\d{2}):(\d{2}):(\d{2})$/);return m?new Date(+m[3],+m[2]-1,+m[1],+m[4],+m[5],+m[6]).valueOf():0};
  const archiveTime=(t:OverviewTask)=>when(t.doneAt)||legacyTime(t.legacyArchive?.checked)||legacyTime(t.legacyArchive?.done);
  const [jump,setJump]=useState<string|null>(null);
  const [drop,setDrop]=useState<{id:string;after:boolean}|null>(null);
  const drag=useRef<string|null>(null), commentSection=useRef<HTMLElement|null>(null);
  const [targetResolved,setTargetResolved]=useState(!initialTask);
  const [memo,setMemo]=useState<Record<string,string>>({});
  const tasks=[...(sync.snapshot?.tasks??[])].sort((a,b)=>a.position-b.position||priorityRank[a.priority]-priorityRank[b.priority]||a.taskNo.localeCompare(b.taskNo,undefined,{numeric:true}));
  const openCount=(code:string)=>tasks.filter(t=>t.state!=="done"&&(!code||t.projectCode===code)).length;
  const shortlist=tasks.filter(t=>!project||t.projectCode===project);
  const filter=shortlist.filter(t=>view==="done"?t.state==="done":view==="review"?t.state==="review":t.state!=="done").sort((a,b)=>view==="done"?archiveTime(b)-archiveTime(a):view==="review"?when(b.reviewAt)-when(a.reviewAt):0);
  // Explicit selections and deep links do not silently open a different task.
  const selected=picked?filter.find(t=>t.id===picked)??(stayOnDone===picked?shortlist.find(t=>t.id===picked)??null:null):initialTask&&!targetResolved?null:filter[0]??null;
  const detail=selected&&sync.detail?.id===selected.id?sync.detail:null;
  const role=sync.snapshot?.role;
  const [inboxOpen,setInboxOpen]=useState(false);
  const [readStatus,setReadStatus]=useState<{key:string;state:InboxReadState}|null>(null);
  const [readError,setReadError]=useState(false);
  const [focusedComment,setFocusedComment]=useState<string|null>(null);
  const inboxStorage=role?"akunya-inbox-read-v1:"+config.mode+":"+role:null;
  useEffect(()=>{
    if(!inboxStorage)return;
    function loadRead(){
      try{setReadStatus({key:inboxStorage!,state:normalizeInboxRead(JSON.parse(localStorage.getItem(inboxStorage!)??"null"))});setReadError(false);}
      catch{setReadStatus({key:inboxStorage!,state:blankInboxRead()});setReadError(true);}
    }
    loadRead();
    const listener=(e:StorageEvent)=>{if(e.key===inboxStorage)loadRead();};
    window.addEventListener("storage",listener);return ()=>window.removeEventListener("storage",listener);
  },[inboxStorage]);
  function saveRead(state:InboxReadState){
    if(!inboxStorage)return;
    // Merge other tabs; never revive an already handled ID.
    let merged=state;
    try{
      const old=normalizeInboxRead(JSON.parse(localStorage.getItem(inboxStorage)??"null"));
      merged={seen:[...new Set([...state.seen,...old.seen])],initialized:[...new Set([...state.initialized,...old.initialized])]};
      localStorage.setItem(inboxStorage,JSON.stringify(merged));setReadError(false);
    }catch{setReadError(true);}
    setReadStatus({key:inboxStorage,state:merged});
  }
  const readReady=!!inboxStorage&&readStatus?.key===inboxStorage;
  const initialized=role&&readReady?initializeInboxRead(readStatus!.state,sync.commentThreads,role):null;
  useEffect(()=>{
    if(initialized&&readStatus?.state!==initialized)saveRead(initialized);
    // Only new confirmed threads need a baseline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[initialized,readStatus?.state,inboxStorage]);
  const unread=role&&initialized?inboxItems(sync.commentThreads,role,initialized):[];
  const unreadByTask=new Map<string,number>();
  unread.forEach(n=>unreadByTask.set(n.taskId,(unreadByTask.get(n.taskId)??0)+1));
  const unreadKeys=new Set(unread.map(n=>n.key));
  const unreadCount=(id:string)=>unreadByTask.get(id)??0;
  const inboxIncomplete=!readReady||sync.commentFeedPending||sync.commentFeedError;
  function markRead(keys:string[]){
    if(initialized&&keys.length)saveRead(markInboxRead(initialized,keys));
  }
  function openInboxItem(item:InboxItem){
    const t=tasks.find(t=>t.id===item.taskId);if(!t)return;
    setTargetResolved(true);setProject(t.projectCode);setView(t.state==="done"?"done":t.state==="review"?"review":"pipeline");
    setStayOnDone(null);setArchiveExpanded(true);pick(t.id);setJump(t.id);setFocusedComment(item.key);setInboxOpen(false);
  }
  function markAndNext(item:InboxItem){
    markRead([item.key]);const next=unread.find(e=>e.key!==item.key);
    if(next)openInboxItem(next);else{setFocusedComment(null);setInboxOpen(false);}
  }
  const online=!!sync.snapshot&&!sync.connection;
  const showEnrollment=config.enrollment&&invitation.kind==="valid"&&!online&&(sync.mode==="unconnected"||sync.deviceDenied);
  async function activate(){
    if(!showEnrollment||invitation.kind!=="valid"||document.visibilityState!=="visible"||window.self!==window.top)return;
    try{await sync.enroll(invitation.code);}
    finally{onInvitationUsed();}
  }
  const canChange=online&&!sync.busy;
  const writeable=canChange&&!!detail;
  const visibleLanes=layers.slice(0,4).map((_,i)=>shortlist.filter(t=>canonicalStage[t.state]===i).sort((a,b)=>i===3?when(b.reviewAt)-when(a.reviewAt):i===1?Number(newTask(b)&&b.position===Number.MAX_SAFE_INTEGER)-Number(newTask(a)&&a.position===Number.MAX_SAFE_INTEGER)|| (newTask(a)&&newTask(b)&&a.position===Number.MAX_SAFE_INTEGER&&b.position===Number.MAX_SAFE_INTEGER?Date.parse(publishedAt[b.taskNo])-Date.parse(publishedAt[a.taskNo]):0):0));
  const fromRows=Array.from({length:Math.max(0,...visibleLanes.map(l=>l.length))},(_,i)=>visibleLanes.flatMap(l=>l[i]?[l[i].id]:[])).flat();
  const displayed=new Set(expanded?fromRows:fromRows.slice(0,4));
  if(selected?.id)displayed.add(selected.id);
  const archiveShown=archiveExpanded?filter:filter.slice(0,archiveColumns*3);
  const projectName=(t:OverviewTask)=>sync.snapshot?.projects.find(p=>p.code===t.projectCode)?.name??"";
  const theme=(t:OverviewTask)=>themes[t.projectCode]??projectName(t);

  useEffect(()=>{
    if(!initialTask||!sync.snapshot||targetResolved)return;
    const t=sync.snapshot.tasks.find(t=>t.taskNo===initialTask||t.id===initialTask);
    if(!t)return;
    setTargetResolved(true);
    setProject(t.projectCode);pick(t.id);setView(t.state==="done"?"done":t.state==="review"?"review":"pipeline");
  },[initialTask,sync.snapshot,targetResolved]);
  const open=sync.open, selectedId=selected?.id??null;
  useEffect(()=>{open(selectedId);},[open,selectedId]);
  useEffect(()=>{
    if(!jump||jump!==selected?.id)return;
    const frame=requestAnimationFrame(()=>{
      const target=commentSection.current;
      if(!target||target.dataset.taskId!==jump)return;
      const event=focusedComment?Array.from(target.querySelectorAll<HTMLElement>("[data-comment-key]")).find(el=>el.dataset.commentKey===focusedComment):null;
      if(focusedComment&&!event&&!detail)return;
      (event??target).focus({preventScroll:true});(event??target).scrollIntoView({block:"start"});setJump(null);
    });
    return ()=>cancelAnimationFrame(frame);
  },[jump,selected?.id,detail,focusedComment]);

  function choose(t:OverviewTask,comments=false){setStayOnDone(null);setFocusedComment(null);pick(t.id);if(comments)setJump(t.id);}
  function chooseView(v:typeof view){if(v===view)return;setTargetResolved(true);setView(v);setStayOnDone(null);setArchiveExpanded(false);pick(null);setJump(null);}
  function chooseProject(p:string){setTargetResolved(true);setProject(p);setStayOnDone(null);setArchiveExpanded(false);pick(null);expand(false);setJump(null);}
  function clearAfter(id:string,original:string){
    setMemo(old=>old[id]?.trim()===original?{...old,[id]:""}:old);
  }
  async function send(intent:"comment"|"review"|"requestChanges"){
    if(!selected||!detail||!writeable)return;
    const text=(memo[selected.id]??"").trim();
    if(intent!=="review"&&!text)return;
    if(intent==="comment"&&!detail.wireActions.includes("comment"))return;
    if(intent==="review"&&(role!=="it"||!detail.wireActions.includes("review")))return;
    if(intent==="requestChanges"&&(role!=="owner"||!detail.wireActions.includes("changes")))return;
    // Only clear received comments actually visible before a confirmed reply.
    const handled=text&&role?detail.events.filter(e=>isIncoming(e,role)).map(e=>inboxKey(selected.id,e.id)):[];
    const ok=await sync.mutate(intent,{id:selected.id,version:selected.version,...(text?{text}:{})});
    if(ok){clearAfter(selected.id,text);markRead(handled);}
  }
  async function changeStatus(s:CanonicalState){
    if(!selected||!writeable||!detail?.wireActions.includes(s))return;
    if(s==="done"&&role!=="owner"||s==="working"&&role!=="it")return;
    if(s==="done")setStayOnDone(selected.id);
    const ok=await sync.mutate("state",{id:selected.id,version:selected.version,state:s});
    if(!ok&&s==="done")setStayOnDone(null);
  }
  function choosePriority(p:string){
    if(!selected||!writeable||role!=="owner"||!detail?.wireActions.includes("priority")||!(p in priorityRank)||selected.priority===p)return;
    void sync.mutate("priority",{id:selected.id,version:selected.version,priority:p});
  }
  function reorder(source:OverviewTask,target:OverviewTask,after:boolean){
    if(!canChange||role!=="owner")return;
    const payload=buildCanonicalOrder(tasks,source,target,after);
    if(payload)void sync.mutate("order",payload);
  }
  function finishDrag(){drag.current=null;setDrop(null);}
  function shift(t:OverviewTask,direction:-1|1){
    const group=tasks.filter(other=>sameCanonicalOrderGroup(t,other)), index=group.findIndex(other=>other.id===t.id),target=group[index+direction];
    if(target)reorder(t,target,direction===1);
  }
  const commentEntries=detail?.events.filter(e=>e.kind==="comment")??[];
  function CommentBadge({task}:{task:OverviewTask}){
    const count=unreadCount(task.id);
    // History stays accessible even when everything is read; distinguish the
    // subdued history count from an orange unread notification.
    if(!task.commentCount)return null;
    return <button type="button" className={"canonical-comment-badge "+(count?"unread":"history")} onClick={()=>choose(task,true)} aria-label={task.taskNo+": "+(count?count+(count===1?" neuer Kommentar":" neue Kommentare"):"Kommentarverlauf öffnen")}>{count?"● "+count+(count===1?" neuer Kommentar":" neue Kommentare"):"Kommentare ansehen"}</button>;
  }
  return <main className="demo canonical-board">
    <Styles/>
    <style>{`
    .canonical-board .canonical-connect{margin:15px 0;padding:15px;border:1px solid #c7dcef;border-radius:12px;background:#fff}.canonical-board .canonical-visuals{display:grid;gap:12px}.canonical-board .canonical-visuals figure{margin:0}.canonical-board .canonical-visuals img{max-width:100%;height:auto;display:block;border-radius:8px}.canonical-board .canonical-text{white-space:pre-wrap;overflow-wrap:anywhere}.canonical-board .canonical-task-controls{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.canonical-board .canonical-primary{background:#08659f;color:#fff;border-color:#08659f}.canonical-board .canonical-done{min-height:44px;padding:0 16px;font-weight:700;border-radius:10px}.canonical-board .canonical-status{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.canonical-board .canonical-backup{margin:0 0 12px}
    .canonical-board .blue-brief,.canonical-board .blue-brief h3,.canonical-board .blue-brief .where,.canonical-board .blue-brief strong,.canonical-board .blue-brief .canonical-text{color:#fff}.canonical-board .blue-brief h3{font-size:19px;line-height:1.35;margin-bottom:10px}.canonical-board .blue-brief .canonical-text{font-size:17px;line-height:1.6;margin:12px 0}.canonical-board .blue-brief .where{font-size:14px;line-height:1.45}
    .canonical-board .task-new{display:inline-flex;align-items:center;justify-content:center;background:#b85c00;color:#fff;border:1px solid #a14d00;border-radius:6px;padding:2px 7px;font-size:11px;font-weight:750;line-height:1.35;white-space:nowrap}
    .canonical-board .portal-heading{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
    .canonical-board .demonav button{display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left}.canonical-board .demonav .project-count{flex:none;min-width:24px;padding:2px 7px;border-radius:12px;background:#e5f0f8;color:#15466b;text-align:center;font-size:12px;font-weight:750;line-height:1.5}.canonical-board .demonav .project-count.empty{background:#edf1f4;color:#65768a}.canonical-board .archive-meta .archive-person{font-weight:750;color:#264361}.canonical-board .archive-meta .archive-date{display:block;color:#506983}
    .canonical-board button.canonical-inbox-trigger{margin-left:auto;background:#fff;border:1px solid #b9d2e5;border-radius:10px;padding:10px 15px;font-weight:750;color:#18466a;min-height:44px}
    .canonical-board button.canonical-inbox-trigger.unread,.canonical-board button.canonical-comment-badge.unread{background:#b85c00;color:#fff;border:1px solid #a14d00}
    .canonical-board .canonical-inbox{margin:12px 0 18px;background:#fff;border:1px solid #cbddec;border-radius:13px;padding:16px;box-shadow:0 4px 18px #143d6612}
    .canonical-board .canonical-inbox-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}.canonical-board .canonical-inbox-top h2{font-size:19px;margin:0;color:#193b58}
    .canonical-board .canonical-inbox-list{display:grid;gap:10px;max-height:440px;overflow:auto;padding:2px}.canonical-board .canonical-inbox-entry{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 16px;border:1px solid #dce7f0;border-left:4px solid #b85c00;border-radius:9px;padding:12px;background:#fffaf6;min-width:0}.canonical-board .canonical-inbox-entry p{margin:5px 0;white-space:pre-wrap;overflow-wrap:anywhere}.canonical-board .canonical-inbox-entry small{display:block;color:#566a7c;line-height:1.45}
    .canonical-board .canonical-inbox-actions{display:flex;flex-direction:column;justify-content:center;gap:6px}.canonical-board .canonical-inbox-actions button,.canonical-board button.canonical-comment-action{display:inline-flex;align-items:center;justify-content:center;align-self:flex-start;width:auto;min-width:0;min-height:28px;font-size:12px;line-height:1.3;font-weight:650;border-radius:6px;padding:4px 8px;white-space:nowrap}.canonical-board button.canonical-comment-action{margin-top:6px}.canonical-board .comment-entry .canonical-comment-actions{display:flex;justify-content:flex-end;align-items:center}.canonical-board .comment-entry .canonical-comment-action{background:#eef6fb;color:#1b5c86;border:1px solid #cddfea}.canonical-board .canonical-comment-badge{display:inline-flex;align-items:center;justify-content:center;border-radius:7px;font-size:12px;font-weight:750;padding:6px 10px;min-height:30px;line-height:1.3;text-align:center}.canonical-board .canonical-comment-badge.history{background:#eaf2f9;color:#3a5875;border-color:#d3e1ed}.canonical-board .task-comment-row{justify-content:flex-end}.canonical-board .comment-entry[data-unread=true]{border-left:4px solid #b85c00}.canonical-board .comment-entry[data-focused=true]{outline:2px solid #b85c00;outline-offset:3px;scroll-margin-top:16px}
    .canonical-board .archive-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;padding:0;background:transparent;border:0}.canonical-board .archive-grid>p{grid-column:1/-1;padding:12px;margin:0;background:white;border-radius:8px}.canonical-board .archive-item{display:flex;flex-direction:column;min-width:0;gap:6px}.canonical-board .archive-item .archive-card{flex:1}.canonical-board .archive-grid .archive-card{display:flex;flex-direction:column;align-items:stretch;gap:8px;width:100%;min-width:0;text-align:left;padding:12px 13px;background:#fff;border:1px solid #d0deee;border-left:4px solid var(--theme-start,#38a4ed);border-radius:9px;box-shadow:0 2px 6px #193c6210;overflow-wrap:anywhere}.canonical-board .archive-grid .archive-card:hover,.canonical-board .archive-grid .archive-card[aria-current=true]{border-color:#458ac6;background:#f4f9ff}.canonical-board .archive-card .archive-top{display:flex;justify-content:space-between;align-items:center;gap:7px;flex-wrap:wrap;font-size:12px;color:#506983}.canonical-board .archive-card .archive-status{background:#e0f6e8;color:#126b3a;border-radius:20px;padding:3px 8px;font-weight:700;white-space:nowrap}.canonical-board .archive-card .archive-title{font-size:15px;line-height:1.35;font-weight:750;color:#142740;min-height:2.7em}.canonical-board .archive-card .archive-meta{display:grid;gap:4px;color:#455e79;font-size:12px;line-height:1.35;border-top:1px solid #e1e9f3;padding-top:8px}.canonical-board .archive-card .archive-meta b{color:#264361}
    @media(max-width:1120px){.canonical-board .archive-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:680px){.canonical-board .archive-grid{grid-template-columns:1fr}.canonical-board .canonical-inbox-entry{grid-template-columns:1fr}.canonical-board .canonical-inbox-actions{flex-direction:row;flex-wrap:wrap}.canonical-board button.canonical-inbox-trigger{margin-left:0}}
    `}</style>
    <header className="portal-heading"><span className="portal-mark" aria-hidden="true">▤</span><h1 className="portal-title">IT-Projektportal</h1><small aria-live="polite">{online?"Gemeinsamer Stand · synchronisiert":sync.mode==="connected"?"Gemeinsamer Stand · nicht verbunden":"Noch nicht verbunden"}</small>{online&&<button type="button" className={"canonical-inbox-trigger "+(unread.length?"unread":"")} aria-expanded={inboxOpen} aria-controls="akunya-comment-inbox" onClick={()=>setInboxOpen(v=>!v)}>{unread.length?"● Neue Kommentare ("+unread.length+")":inboxIncomplete?"Kommentare werden geprüft …":"Kommentar-Posteingang (0)"}</button>}</header>
    {online&&inboxOpen&&<section id="akunya-comment-inbox" className="canonical-inbox" aria-label="Kommentar-Posteingang">
      <div className="canonical-inbox-top"><h2>Neue Kommentare · {unread.length}</h2><div>{unread[0]&&<button type="button" className="canonical-primary canonical-comment-action" onClick={()=>openInboxItem(unread[0])}>Nächsten Kommentar öffnen →</button>} <button type="button" onClick={()=>setInboxOpen(false)}>Schließen</button></div></div>
      {readError&&<p role="status">Lesestatus kann in diesem Browser nicht dauerhaft gespeichert werden.</p>}
      {inboxIncomplete&&<p role="status">{sync.commentFeedError?"Einige Kommentare konnten noch nicht geladen werden. Sie werden erneut geprüft.":"Kommentare werden abgeglichen …"}</p>}
      {!unread.length&&!inboxIncomplete&&<p>Alle Kommentare gelesen. Neue Nachrichten erscheinen hier automatisch.</p>}
      <div className="canonical-inbox-list">{unread.map(item=>{const task=tasks.find(t=>t.id===item.taskId);if(!task)return null;return <article key={item.key} className="canonical-inbox-entry"><div><small>{projectName(task)} · {task.taskNo}</small><strong>{task.title}</strong><small>{item.actorName||(item.actorRole==="it"?"IT":"Verwaltung")} · {pretty(item.createdAt)}</small><p>{item.body}</p></div><div className="canonical-inbox-actions"><button type="button" className="canonical-primary" onClick={()=>openInboxItem(item)}>Zur Aufgabe →</button><button type="button" onClick={()=>markRead([item.key])}>✓ Gelesen</button></div></article>;})}</div>
    </section>}
    {sync.notice&&<p className="device-alert" role="status">{sync.notice}</p>}
    {sync.connection&&<p className="team-notice" role="status">{sync.connection} Aktionen sind bis zur bestätigten Verbindung gesperrt.</p>}
    {!online&&<section className="canonical-connect" aria-label="Gemeinsamer Stand">
      {showEnrollment?<><p>Gerät einmalig für Akunya freischalten. Du bleibst auf dieser Seite.</p><button type="button" className="canonical-primary" disabled={sync.busy} onClick={()=>void activate()}>{sync.busy?"Gerät wird geprüft …":"Gerät verbinden"}</button></>:invitation.kind==="invalid"?<p role="status">Diese Gerätefreigabe ist ungültig. Es werden keine Aufgaben oder Kommentare geladen.</p>:sync.mode==="unconnected"?<p>Dieses Gerät ist nicht für den gemeinsamen Arbeitsstand eingerichtet. Es werden keine Aufgaben oder Kommentare geladen.</p>:<p role="status">{sync.connection?"Der gemeinsame Arbeitsstand wird erneut abgefragt.":"Gemeinsamer Arbeitsstand wird geprüft …"}</p>}
    </section>}
    <details className="canonical-backup"><summary>Browser-Daten sichern</summary><p>Vorhandene Einträge aus der früheren Vorschau sichern, ohne sie hochzuladen oder zu verändern.</p><button type="button" onClick={sync.backup}>Lokalen Stand sichern</button></details>
    {online&&<>
    <div className="demolayout"><nav className="demonav" aria-label="Projekte"><p className="navigation-label">Projekte</p><button aria-current={!project} onClick={()=>chooseProject("")}><span>Alle Projekte</span><span className={"project-count "+(!openCount("")?"empty":"")} aria-label={openCount("")+" offene Aufgaben"}>{openCount("")}</span></button>{sync.snapshot?.projects.map(p=><button key={p.code} aria-current={project===p.code} onClick={()=>chooseProject(p.code)}><span>{p.name}</span><span className={"project-count "+(!openCount(p.code)?"empty":"")} aria-label={openCount(p.code)+" offene Aufgaben"}>{openCount(p.code)}</span></button>)}</nav>
    <section><div className="listbar"><button aria-pressed={view==="pipeline"} onClick={()=>chooseView("pipeline")}>Pipeline</button><button aria-pressed={view==="review"} onClick={()=>chooseView("review")}>Zur Kontrolle · {shortlist.filter(t=>t.state==="review").length}</button><button aria-pressed={view==="done"} onClick={()=>chooseView("done")}>Erledigt & geprüft · {shortlist.filter(t=>t.state==="done").length}</button></div>
    {view==="pipeline"?<>
      <div className="demolanes" id="akunya-pipeline-karten">{visibleLanes.map((lane,i)=><section className="demolane" key={i} data-stage={i}><div className="lane-head"><h3>{layers[i]}</h3><span>{lane.length}</span></div>{lane.filter(t=>displayed.has(t.id)).map(t=>{
        const peers=tasks.filter(other=>sameCanonicalOrderGroup(t,other)),index=peers.findIndex(other=>other.id===t.id);
        const movable=role==="owner"&&canChange&&i!==3;
        return <div className="stage-item" key={t.id} style={themeVars(theme(t))} data-drop={drop?.id===t.id?(drop.after?"after":"before"):undefined} onDragOver={e=>{
          const source=tasks.find(item=>item.id===drag.current);
          if(!movable||!source||source.id===t.id||!sameCanonicalOrderGroup(source,t))return;
          e.preventDefault();e.dataTransfer.dropEffect="move";const rect=e.currentTarget.getBoundingClientRect();setDrop({id:t.id,after:e.clientY>=rect.top+rect.height/2});
        }} onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))setDrop(null);}} onDrop={e=>{
          const source=tasks.find(item=>item.id===drag.current);
          if(!movable||!source||!sameCanonicalOrderGroup(source,t))return;
          e.preventDefault();const rect=e.currentTarget.getBoundingClientRect();reorder(source,t,e.clientY>=rect.top+rect.height/2);finishDrag();
        }}><button className="stage-card" draggable={movable} aria-current={selected?.id===t.id} onClick={()=>choose(t)} onDragStart={e=>{if(!movable){e.preventDefault();return;}drag.current=t.id;e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",t.id);}} onDragEnd={finishDrag}><Icon id={t.taskNo}/><span className="tile-info"><small>{projectName(t)}</small><span className="tile-title">{t.title}</span><span className="tile-id">{t.taskNo}</span>{newTask(t)&&<span className="task-new">Neu</span>}{t.priority!=="normal"&&<span className="priority-badge" data-priority={t.priority}>{priorityName[t.priority]}</span>}</span></button>
        {role==="owner"&&<div className="card-move"><button type="button" aria-label={t.taskNo+" nach oben"} disabled={!movable||index<=0} onClick={()=>shift(t,-1)}>↑</button><button type="button" aria-label={t.taskNo+" nach unten"} disabled={!movable||index>=peers.length-1} onClick={()=>shift(t,1)}>↓</button></div>}
        {t.commentCount>0&&<div className="task-comment-row"><CommentBadge task={t}/></div>}</div>;
      })}</section>)}</div>
      {fromRows.length>4&&<div className="pipeline-more"><span>{expanded?fromRows.length:4} von {fromRows.length} Aufgaben</span><button type="button" aria-controls="akunya-pipeline-karten" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?"Weniger anzeigen":"Weiterlesen"}</button></div>}
    </>:<><section className="archive-grid" aria-label={view==="done"?"Erledigte Aufgaben":"Aufgaben zur Kontrolle"}>{filter.length?archiveShown.map(t=><div className="archive-item" style={themeVars(theme(t))} key={t.id}><button className="archive-card" type="button" aria-current={selected?.id===t.id} onClick={()=>choose(t)}><span className="archive-top"><span>{projectName(t)} · {t.taskNo}</span><span className="archive-status">{stateNames[t.state]}</span></span><span className="archive-title">{t.title}</span><span className="archive-meta">{t.legacyArchive&&view==="done"?<><span><b>Übernommener lokaler Altstand</b></span><span><b>Erledigt von:</b> Person nicht protokolliert<span className="archive-date">{t.legacyArchive.done||"Zeitpunkt nicht protokolliert"}</span></span><span><b>Geprüft von:</b> Person nicht protokolliert<span className="archive-date">{t.legacyArchive.checked||"Zeitpunkt nicht protokolliert"}</span></span></>:<><span><b>Zur Kontrolle von:</b> <span className="archive-person">{t.reviewActor||(t.reviewAt?"IT (Name nicht protokolliert)":"Nicht protokolliert")}</span><span className="archive-date">{t.reviewAt?pretty(t.reviewAt):"Zeitpunkt nicht protokolliert"}</span></span>{view==="done"&&<span><b>Geprüft von:</b> <span className="archive-person">{t.doneActor||(t.doneAt?"Verwaltung (Name nicht protokolliert)":"Nicht protokolliert")}</span><span className="archive-date">{t.doneAt?pretty(t.doneAt):"Zeitpunkt nicht protokolliert"}</span></span>}</>}</span></button><CommentBadge task={t}/></div>):<p>Keine Aufgaben in dieser Ansicht.</p>}</section>{filter.length>archiveColumns*3&&<div className="pipeline-more"><button type="button" onClick={()=>setArchiveExpanded(v=>!v)}>{archiveExpanded?"Weniger anzeigen":"Mehr anzeigen"}</button></div>}</>}
    {!selected?<p className="democard">{initialTask&&!targetResolved?"Die verlinkte Aufgabe ist hier nicht verfügbar.":"Keine Aufgabe in dieser Ansicht ausgewählt."}</p>:<article className="democard dossier">
    <header className="dossier-head themed-detail" style={themeVars(theme(selected))}><div><p className="dossier-id">{selected.taskNo} · {projectName(selected)}</p><h2>{selected.title}</h2></div><div className="canonical-status"><span className="statepill go">{stateNames[selected.state]}</span>{writeable&&role==="owner"&&selected.state==="review"&&detail?.wireActions.includes("done")&&<button type="button" className="canonical-primary canonical-done" onClick={()=>void changeStatus("done")}>✓ Erledigt & geprüft</button>}<label className="priority-inline">Priorität <select aria-label="Priorität" value={selected.priority} onChange={e=>choosePriority(e.target.value)} disabled={role!=="owner"||!writeable||!detail?.wireActions.includes("priority")}><option value="urgent">Dringend</option><option value="high">Hoch</option><option value="normal">Normal</option></select></label></div></header>
    <div className="dossier-grid"><section className="dossier-visual"><TaskVisual detail={detail}>{builtInVisual(selected)}</TaskVisual></section><div>
    <section className="workbox blue-brief" aria-label="Arbeitsauftrag für die IT"><h3>Arbeitsauftrag für die IT</h3><p className="where">{selected.area||projectName(selected)}</p><p className="canonical-text">{detail?.brief||"Arbeitsauftrag wird geladen …"}</p>{detail?.acceptance&&<p className="canonical-text"><strong>Test:</strong> {detail.acceptance}</p>}</section>
    <section className="comment-stack" ref={commentSection} tabIndex={-1} data-task-id={selected.id} aria-label={"Kommentare zu "+selected.taskNo}><h3>Kommentare {unreadCount(selected.id)>0&&<span className="task-new">{unreadCount(selected.id)} neu</span>}</h3>
      {commentEntries.map(n=>{const key=inboxKey(selected.id,n.id),isUnread=unreadKeys.has(key),item=unread.find(e=>e.key===key);return <div className={"feedback comment-entry "+(n.actorRole==="it"?"it-box":"owner-box")} key={n.id} tabIndex={-1} data-comment-key={key} data-unread={isUnread} data-focused={focusedComment===key}><b>{n.actorName||(n.actorRole==="it"?"IT":n.actorRole==="owner"||n.actorRole==="admin"?"Verwaltung":"Team")}</b> <span>{pretty(n.createdAt)}</span>{isUnread&&<span className="task-new">Ungelesen</span>}<p>{n.body}</p>{item&&<div className="canonical-comment-actions"><button type="button" className="canonical-comment-action" aria-label={unread.length>1?"Als gelesen markieren und zum nächsten ungelesenen Kommentar":"Als gelesen markieren"} onClick={()=>markAndNext(item)}>{unread.length>1?"✓ Gelesen & weiter →":"✓ Gelesen"}</button></div>}</div>;})}
      {detail&&commentEntries.length===0&&<p>Keine Kommentare vorhanden.</p>}
      {writeable&&detail?.wireActions.includes("comment")&&<form className="comment-composer" onSubmit={e=>{e.preventDefault();void send("comment");}}><textarea aria-label="Kommentar" rows={2} maxLength={4000} value={memo[selected.id]??""} onChange={e=>{const value=e.target.value;setMemo(old=>({...old,[selected.id]:value}));}} placeholder="Kommentar …"/><button type="submit" disabled={!(memo[selected.id]??"").trim()}>Senden</button></form>}
      {writeable&&<div className="canonical-task-controls">
        {role==="it"&&detail?.wireActions.includes("working")&&<button type="button" onClick={()=>void changeStatus("working")}>In Bearbeitung</button>}
        {role==="it"&&detail?.wireActions.includes("review")&&<button type="button" className="canonical-primary" onClick={()=>void send("review")}>Fertig zur Kontrolle</button>}
        {role==="owner"&&detail?.wireActions.includes("changes")&&<button type="button" disabled={!(memo[selected.id]??"").trim()} onClick={()=>void send("requestChanges")}>Mit Kommentar zurück zur IT</button>}
        {role==="owner"&&Object.entries(assignmentActions).filter(([key])=>detail?.wireActions.includes(key)).map(([key,label])=><button type="button" key={key} onClick={()=>void changeStatus(key as CanonicalState)}>{label}</button>)}
      </div>}
    </section></div></div></article>}
    </section></div></>}
  </main>;
}
