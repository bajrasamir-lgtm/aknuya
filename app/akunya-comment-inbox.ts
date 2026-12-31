export type InboxRole="owner"|"it";
export type InboxEvent={id:string;kind:string;body:string;actorRole:string;actorName:string;createdAt:string};
export type InboxTask={id:string;commentCount:number};
export type InboxThread={taskId:string;count:number;events:InboxEvent[]};
export type InboxReadState={seen:string[];initialized:string[]};
export type InboxItem=InboxEvent&{key:string;taskId:string};

export const blankInboxRead=():InboxReadState=>({seen:[],initialized:[]});
export function inboxKey(taskId:string,eventId:string){return taskId+":"+eventId;}
export function isIncoming(e:InboxEvent,role:InboxRole){
  if(e.kind!=="comment")return false;
  return role==="owner"?e.actorRole==="it":e.actorRole==="owner"||e.actorRole==="admin"||e.actorRole==="member";
}
function isOwn(e:InboxEvent,role:InboxRole){return e.kind==="comment"&&(role==="it"?e.actorRole==="it":e.actorRole==="owner"||e.actorRole==="admin"||e.actorRole==="member");}
function time(s:string){return Date.parse(s)||0;}
function compareEvents(a:InboxEvent,b:InboxEvent){
  return time(a.createdAt)-time(b.createdAt)||a.id.localeCompare(b.id,undefined,{numeric:true});
}
export function normalizeInboxRead(raw:unknown):InboxReadState{
  if(!raw||typeof raw!=="object")return blankInboxRead();
  const value=raw as Partial<InboxReadState>;
  const list=(x:unknown)=>Array.isArray(x)?[...new Set(x.filter((s):s is string=>typeof s==="string"&&s.length<=200))]:[];
  return {seen:list(value.seen),initialized:list(value.initialized)};
}
export function markInboxRead(state:InboxReadState,keys:string[]):InboxReadState{
  const next=new Set(state.seen); keys.forEach(k=>next.add(k));
  return next.size===state.seen.length?state:{...state,seen:[...next]};
}
// First-time migration only: an earlier incoming comment followed by an own
// reply in the same task is already handled. Never infer reads for new events
// after this thread's baseline, and never store any comment text locally.
export function initializeInboxRead(state:InboxReadState,threads:InboxThread[],role:InboxRole):InboxReadState{
  const initialized=new Set(state.initialized),seen=new Set(state.seen);
  for(const thread of threads){
    if(initialized.has(thread.taskId)||thread.events.filter(e=>e.kind==="comment").length!==thread.count)continue;
    initialized.add(thread.taskId);
    const comments=thread.events.filter(e=>e.kind==="comment").sort(compareEvents);
    let replyIndex=-1;
    comments.forEach((e,i)=>{if(isOwn(e,role))replyIndex=i;});
    comments.slice(0,Math.max(0,replyIndex)).filter(e=>isIncoming(e,role)).forEach(e=>seen.add(inboxKey(thread.taskId,e.id)));
  }
  return initialized.size===state.initialized.length&&seen.size===state.seen.length?state:{initialized:[...initialized],seen:[...seen]};
}
export function inboxItems(threads:InboxThread[],role:InboxRole,state:InboxReadState):InboxItem[]{
  const read=new Set(state.seen);
  return threads.flatMap(thread=>thread.events.filter(e=>isIncoming(e,role)).map(e=>({...e,taskId:thread.taskId,key:inboxKey(thread.taskId,e.id)})))
    .filter(e=>!read.has(e.key)).sort((a,b)=>compareEvents(b,a));
}
