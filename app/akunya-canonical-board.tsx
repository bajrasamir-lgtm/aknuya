"use client";

import {useEffect,useRef,useState,type ComponentType,type CSSProperties,type ReactNode} from "react";
import {useCanonicalAkunya,type AkunyaCanonicalConfig,type CanonicalDetail,type OverviewTask} from "./akunya-canonical-sync";
import type {CanonicalState} from "./akunya-canonical-contract";
import type {AkunyaInvitation} from "./akunya-invitation";

const layers=["Gesammelt","Freigegeben","In Bearbeitung","Zur Kontrolle","Fertiggestellt"];
export const canonicalStage:Record<CanonicalState,number>={collected:0,preparing:0,approval:0,released:1,working:2,changes:2,review:3,done:4};
const priorityRank={urgent:0,high:1,normal:2};
const priorityName={urgent:"Dringend",high:"Hoch",normal:"Normal"};
const themes:Record<string,string>={cm:"CM",ig:"Inspire Gold",inspire_gold:"Inspire Gold",if:"Inspire Flex",inspire_flex:"Inspire Flex",hco:"HCO · Halal Community",crm:"CRM",zk:"ZK-Check",pm:"Pocket Muslim"};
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
  themeVars:(project:string)=>CSSProperties;builtInVisual:(task:OverviewTask)=>ReactNode;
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

export function CanonicalAkunyaBoard({config,initialTask,invitation,onInvitationUsed,Styles,Icon,Bubble,themeVars,builtInVisual}:Props){
  const sync=useCanonicalAkunya(config);
  const [project,setProject]=useState("");
  const [view,setView]=useState<"pipeline"|"review"|"done">("pipeline");
  const [picked,pick]=useState<string|null>(null);
  const [expanded,expand]=useState(false);
  const [jump,setJump]=useState<string|null>(null);
  const [drop,setDrop]=useState<{id:string;after:boolean}|null>(null);
  const drag=useRef<string|null>(null), commentSection=useRef<HTMLElement|null>(null);
  const [targetResolved,setTargetResolved]=useState(!initialTask);
  const [memo,setMemo]=useState<Record<string,string>>({});
  const tasks=[...(sync.snapshot?.tasks??[])].sort((a,b)=>a.position-b.position||priorityRank[a.priority]-priorityRank[b.priority]||a.taskNo.localeCompare(b.taskNo,undefined,{numeric:true}));
  const shortlist=tasks.filter(t=>!project||t.projectCode===project);
  const filter=shortlist.filter(t=>view==="done"?t.state==="done":view==="review"?t.state==="review":t.state!=="done");
  // Explicit selections and deep links do not silently open a different task.
  const selected=picked?filter.find(t=>t.id===picked)??null:initialTask&&!targetResolved?null:filter[0]??null;
  const detail=selected&&sync.detail?.id===selected.id?sync.detail:null;
  const role=sync.snapshot?.role;
  const online=!!sync.snapshot&&!sync.connection;
  const showEnrollment=config.enrollment&&invitation.kind==="valid"&&!online&&(sync.mode==="unconnected"||sync.deviceDenied);
  async function activate(){
    if(!showEnrollment||invitation.kind!=="valid"||document.visibilityState!=="visible"||window.self!==window.top)return;
    try{await sync.enroll(invitation.code);}
    finally{onInvitationUsed();}
  }
  const canChange=online&&!sync.busy;
  const writeable=canChange&&!!detail;
  const visibleLanes=layers.slice(0,4).map((_,i)=>shortlist.filter(t=>canonicalStage[t.state]===i));
  const fromRows=Array.from({length:Math.max(0,...visibleLanes.map(l=>l.length))},(_,i)=>visibleLanes.flatMap(l=>l[i]?[l[i].id]:[])).flat();
  const displayed=new Set(expanded?fromRows:fromRows.slice(0,4));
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
      target.focus({preventScroll:true});target.scrollIntoView({block:"start"});setJump(null);
    });
    return ()=>cancelAnimationFrame(frame);
  },[jump,selected?.id]);

  function choose(t:OverviewTask,comments=false){pick(t.id);if(comments)setJump(t.id);}
  function chooseView(v:typeof view){if(v===view)return;setTargetResolved(true);setView(v);pick(null);setJump(null);}
  function chooseProject(p:string){setTargetResolved(true);setProject(p);pick(null);expand(false);setJump(null);}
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
    const ok=await sync.mutate(intent,{id:selected.id,version:selected.version,...(text?{text}:{})});
    if(ok)clearAfter(selected.id,text);
  }
  async function changeStatus(s:CanonicalState){
    if(!selected||!writeable||!detail?.wireActions.includes(s))return;
    if(s==="done"&&role!=="owner"||s==="working"&&role!=="it")return;
    const ok=await sync.mutate("state",{id:selected.id,version:selected.version,state:s});
    if(ok&&s==="done")setView("done");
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
  return <main className="demo canonical-board">
    <Styles/>
    <style>{`
    .canonical-board .canonical-connect{margin:15px 0;padding:15px;border:1px solid #c7dcef;border-radius:12px;background:#fff}.canonical-board .canonical-visuals{display:grid;gap:12px}.canonical-board .canonical-visuals figure{margin:0}.canonical-board .canonical-visuals img{max-width:100%;height:auto;display:block;border-radius:8px}.canonical-board .canonical-text{white-space:pre-wrap;overflow-wrap:anywhere}.canonical-board .canonical-task-controls{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.canonical-board .canonical-primary{background:#08659f;color:#fff;border-color:#08659f}.canonical-board .canonical-status{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.canonical-board .canonical-backup{margin:0 0 12px}
    `}</style>
    <header className="portal-heading"><span className="portal-mark" aria-hidden="true">▤</span><h1 className="portal-title">IT-Projektportal</h1><small aria-live="polite">{online?"Gemeinsamer Stand · synchronisiert":sync.mode==="connected"?"Gemeinsamer Stand · nicht verbunden":"Noch nicht verbunden"}</small></header>
    {sync.notice&&<p className="device-alert" role="status">{sync.notice}</p>}
    {sync.connection&&<p className="team-notice" role="status">{sync.connection} Aktionen sind bis zur bestätigten Verbindung gesperrt.</p>}
    {!online&&<section className="canonical-connect" aria-label="Gemeinsamer Stand">
      {showEnrollment?<><p>Gerät einmalig für Akunya freischalten. Du bleibst auf dieser Seite.</p><button type="button" className="canonical-primary" disabled={sync.busy} onClick={()=>void activate()}>{sync.busy?"Gerät wird geprüft …":"Gerät verbinden"}</button></>:invitation.kind==="invalid"?<p role="status">Diese Gerätefreigabe ist ungültig. Es werden keine Aufgaben oder Kommentare geladen.</p>:sync.mode==="unconnected"?<p>Dieses Gerät ist nicht für den gemeinsamen Arbeitsstand eingerichtet. Es werden keine Aufgaben oder Kommentare geladen.</p>:<p role="status">{sync.connection?"Der gemeinsame Arbeitsstand wird erneut abgefragt.":"Gemeinsamer Arbeitsstand wird geprüft …"}</p>}
    </section>}
    <details className="canonical-backup"><summary>Browser-Daten sichern</summary><p>Vorhandene Einträge aus der früheren Vorschau sichern, ohne sie hochzuladen oder zu verändern.</p><button type="button" onClick={sync.backup}>Lokalen Stand sichern</button></details>
    {online&&<>
    <div className="demolayout"><nav className="demonav" aria-label="Projekte"><p className="navigation-label">Projekte</p><button aria-current={!project} onClick={()=>chooseProject("")}>Alle Projekte</button>{sync.snapshot?.projects.map(p=><button key={p.code} aria-current={project===p.code} onClick={()=>chooseProject(p.code)}>{p.name}</button>)}</nav>
    <section><div className="listbar"><button aria-pressed={view==="pipeline"} onClick={()=>chooseView("pipeline")}>Pipeline</button><button aria-pressed={view==="review"} onClick={()=>chooseView("review")}>Zur Kontrolle · {shortlist.filter(t=>t.state==="review").length}</button><button aria-pressed={view==="done"} onClick={()=>chooseView("done")}>Fertiggestellt · {shortlist.filter(t=>t.state==="done").length}</button></div>
    {view==="pipeline"?<>
      <div className="demolanes" id="akunya-pipeline-karten">{visibleLanes.map((lane,i)=><section className="demolane" key={i} data-stage={i}><div className="lane-head"><h3>{layers[i]}</h3><span>{lane.length}</span></div>{lane.filter(t=>displayed.has(t.id)).map(t=>{
        const peers=tasks.filter(other=>sameCanonicalOrderGroup(t,other)),index=peers.findIndex(other=>other.id===t.id);
        const movable=role==="owner"&&canChange;
        return <div className="stage-item" key={t.id} style={themeVars(theme(t))} data-drop={drop?.id===t.id?(drop.after?"after":"before"):undefined} onDragOver={e=>{
          const source=tasks.find(item=>item.id===drag.current);
          if(!movable||!source||source.id===t.id||!sameCanonicalOrderGroup(source,t))return;
          e.preventDefault();e.dataTransfer.dropEffect="move";const rect=e.currentTarget.getBoundingClientRect();setDrop({id:t.id,after:e.clientY>=rect.top+rect.height/2});
        }} onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))setDrop(null);}} onDrop={e=>{
          const source=tasks.find(item=>item.id===drag.current);
          if(!movable||!source||!sameCanonicalOrderGroup(source,t))return;
          e.preventDefault();const rect=e.currentTarget.getBoundingClientRect();reorder(source,t,e.clientY>=rect.top+rect.height/2);finishDrag();
        }}><button className="stage-card" draggable={movable} aria-current={selected?.id===t.id} onClick={()=>choose(t)} onDragStart={e=>{if(!movable){e.preventDefault();return;}drag.current=t.id;e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",t.id);}} onDragEnd={finishDrag}><Icon id={t.taskNo}/><span className="tile-info"><small>{projectName(t)}</small><span className="tile-title">{t.title}</span><span className="tile-id">{t.taskNo}</span>{t.priority!=="normal"&&<span className="priority-badge" data-priority={t.priority}>{priorityName[t.priority]}</span>}</span></button>
        {role==="owner"&&<div className="card-move"><button type="button" aria-label={t.taskNo+" nach oben"} disabled={!movable||index<=0} onClick={()=>shift(t,-1)}>↑</button><button type="button" aria-label={t.taskNo+" nach unten"} disabled={!movable||index>=peers.length-1} onClick={()=>shift(t,1)}>↓</button></div>}
        {t.commentCount>0&&<div className="task-comment-row"><Bubble taskId={t.taskNo} count={t.commentCount} onClick={()=>choose(t,true)}/></div>}</div>;
      })}</section>)}</div>
      {fromRows.length>4&&<div className="pipeline-more"><span>{expanded?fromRows.length:4} von {fromRows.length} Aufgaben</span><button type="button" aria-controls="akunya-pipeline-karten" aria-expanded={expanded} onClick={()=>expand(!expanded)}>{expanded?"Weniger anzeigen":"Weiterlesen"}</button></div>}
    </>:<section className="democard done-list" aria-label={view==="done"?"Fertiggestellte Aufgaben":"Aufgaben zur Kontrolle"}>{filter.length?filter.map(t=><div className="archive-task-row" key={t.id}><button type="button" onClick={()=>choose(t)}><small>{projectName(t)} · {t.taskNo}</small>{t.title}</button><Bubble taskId={t.taskNo} count={t.commentCount} onClick={()=>choose(t,true)}/></div>):<p>Keine Aufgaben in dieser Ansicht.</p>}</section>}
    {!selected?<p className="democard">{initialTask&&!targetResolved?"Die verlinkte Aufgabe ist hier nicht verfügbar.":"Keine Aufgabe in dieser Ansicht ausgewählt."}</p>:<article className="democard dossier">
    <header className="dossier-head themed-detail" style={themeVars(theme(selected))}><div><p className="dossier-id">{selected.taskNo} · {projectName(selected)}</p><h2>{selected.title}</h2></div><div className="canonical-status"><span className="statepill go">{stateNames[selected.state]}</span><label className="priority-inline">Priorität <select aria-label="Priorität" value={selected.priority} onChange={e=>choosePriority(e.target.value)} disabled={role!=="owner"||!writeable||!detail?.wireActions.includes("priority")}><option value="urgent">Dringend</option><option value="high">Hoch</option><option value="normal">Normal</option></select></label></div></header>
    <div className="dossier-grid"><section className="dossier-visual"><TaskVisual detail={detail}>{builtInVisual(selected)}</TaskVisual></section><div>
    <section className="workbox blue-brief" aria-label="Arbeitsauftrag für die IT"><h3>Arbeitsauftrag für die IT</h3><p className="where">{selected.area||projectName(selected)}</p><p className="canonical-text">{detail?.brief||"Arbeitsauftrag wird geladen …"}</p>{detail?.acceptance&&<p className="canonical-text"><strong>Test:</strong> {detail.acceptance}</p>}</section>
    <section className="comment-stack" ref={commentSection} tabIndex={-1} data-task-id={selected.id} aria-label={"Kommentare zu "+selected.taskNo}><h3>Kommentare</h3>
      {commentEntries.map(n=><div className={"feedback comment-entry "+(n.actorRole==="it"?"it-box":"owner-box")} key={n.id}><b>{n.actorRole==="it"?"IT":n.actorRole==="owner"||n.actorRole==="admin"?"Verwaltung":"Team"}</b> <span>{pretty(n.createdAt)}</span><p>{n.body}</p></div>)}
      {detail&&commentEntries.length===0&&<p>Keine Kommentare vorhanden.</p>}
      {writeable&&detail?.wireActions.includes("comment")&&<form className="comment-composer" onSubmit={e=>{e.preventDefault();void send("comment");}}><textarea aria-label="Kommentar" rows={2} maxLength={4000} value={memo[selected.id]??""} onChange={e=>{const value=e.target.value;setMemo(old=>({...old,[selected.id]:value}));}} placeholder="Kommentar …"/><button type="submit" disabled={!(memo[selected.id]??"").trim()}>Senden</button></form>}
      {writeable&&<div className="canonical-task-controls">
        {role==="it"&&detail?.wireActions.includes("working")&&<button type="button" onClick={()=>void changeStatus("working")}>In Bearbeitung</button>}
        {role==="it"&&detail?.wireActions.includes("review")&&<button type="button" className="canonical-primary" onClick={()=>void send("review")}>Fertig zur Kontrolle</button>}
        {role==="owner"&&detail?.wireActions.includes("done")&&<button type="button" className="canonical-primary" onClick={()=>void changeStatus("done")}>Abnehmen und fertigstellen</button>}
        {role==="owner"&&detail?.wireActions.includes("changes")&&<button type="button" disabled={!(memo[selected.id]??"").trim()} onClick={()=>void send("requestChanges")}>Mit Kommentar zurück zur IT</button>}
        {role==="owner"&&Object.entries(assignmentActions).filter(([key])=>detail?.wireActions.includes(key)).map(([key,label])=><button type="button" key={key} onClick={()=>void changeStatus(key as CanonicalState)}>{label}</button>)}
      </div>}
    </section></div></div></article>}
    </section></div></>}
  </main>;
}
