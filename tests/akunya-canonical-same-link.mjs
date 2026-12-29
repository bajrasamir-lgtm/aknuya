// Run with Node 24: node tests/akunya-canonical-same-link.mjs
// Tests the actual transport parsers and order builder, not a live database.
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
const read=(name)=>readFileSync(new URL("../app/"+name,import.meta.url),"utf8");
const base=read("akunya-canonical-contract.ts");
const sync=read("akunya-canonical-sync.ts").replaceAll(/^import .*;\n/gm,"");
const board=read("akunya-canonical-board.tsx");
const helpers=board.slice(board.indexOf("const layers="),board.indexOf("type Props="));
const fixture="import assert from \"node:assert/strict\";\nconst id=\"e0f021d6-f58c-4fb5-bfd5-572710cac1c1\";\nconst second=\"64346001-c675-46f3-bcad-81417f47742f\";\nconst projects=[{code:\"crm\",name:\"CRM\"}];\nconst task={id,task_no:\"CRM-099\",project_code:\"crm\",area:\"Testing\",title:\"Synthetic review\",state:\"released\",priority:\"normal\",version:1,comment_count:0,position:0};\nconst snapshot=(role,...tasks)=>parseAkunyaStagingSnapshot({role,projects,tasks});\nconst itReady=snapshot(\"it\",{...task,actions:[\"comment\",\"working\"]}).tasks[0];\nassert.equal(canonicalStage[itReady.state],1);\nassert.deepEqual(itReady.actions,[\"comment\",\"start\"]);\nconst itWorking=snapshot(\"it\",{...task,state:\"working\",version:2,actions:[\"review\",\"comment\"]}).tasks[0];\nassert.deepEqual(itWorking.actions,[\"comment\",\"requestReview\"]);\nconst ownerReview=snapshot(\"owner\",{...task,state:\"review\",version:3,comment_count:1,actions:[\"comment\",\"changes\",\"done\"]}).tasks[0];\nassert.equal(ownerReview.commentCount,1);\nassert.deepEqual(ownerReview.actions,[\"comment\",\"accept\",\"requestChanges\"]);\nconst ownerDetail=parseAkunyaStagingDetail({task:{...task,brief:\"Synthetic brief\",actions:[\"comment\",\"changes\",\"done\"]},visual:null,events:[{id:\"31\",event_kind:\"comment\",actor_role:\"it\",body:\"Synthetic comment\",created_at:\"2026-01-01T00:00:00Z\"}]},id);\nassert.equal(ownerDetail.events[0].id,\"31\");\nassert.equal(ownerDetail.events[0].body,\"Synthetic comment\");\nassert.throws(()=>parseAkunyaStagingDetail({task:{id:second},events:[]},id),\"cannot jump to incorrect task\");\nconst ownerDone=snapshot(\"owner\",{...task,state:\"done\",version:4,comment_count:1,actions:[\"comment\"]}).tasks[0];\nassert.equal(canonicalStage[ownerDone.state],4);\nassert.equal(ownerDone.commentCount,1,\"comment survives archive\");\nassert.equal(snapshot(\"it\",{...task,state:\"review\",actions:[\"done\"]}).tasks[0].actions.length,0);\nassert.equal(snapshot(\"owner\",{...task,state:\"review\"}).tasks[0].actions.length,0,\"no invented capabilities\");\nassert.throws(()=>snapshot(\"owner\",{...task,project_code:\"not_scoped\",actions:[\"done\"]}));\nconst peer=snapshot(\"owner\",{...task,id:second,task_no:\"CRM-100\",position:1,actions:[]}).tasks[0];\nconst order=buildCanonicalOrder([itReady,peer],itReady,peer,true);\nassert.deepEqual(order.ids,[second,id]);\nassert.deepEqual(order.versions,{[id]:1,[second]:1});\nassert.equal(buildCanonicalOrder([itReady,{...peer,state:\"review\"}],itReady,{...peer,state:\"review\"},true),null);\nassert.equal(snapshot(\"owner\",...Array.from({length:17},(_,i)=>({...task,id:\"e0f021d6-f58c-4fb5-bfd5-\"+String(i+1).padStart(12,\"0\"),task_no:i===16?\"HCO-003\":\"DEMO-\"+(i+1),position:i,actions:[]}))).tasks.length,17,\"no hardcoded task list\");\nassert.equal(readAkunyaBoot(\"http://localhost\").kind,\"legacy\",\"disabled by default\");\nconsole.log(\"18 synthetic wire assertions passed; two role fixtures only, no live server requests.\");\n";

const hcoScenario = `
const hco={...task, task_no:"HCO-005", project_code:"hco", title:"Synthetic fee-table card"};
const hcoProject={code:"hco", name:"HCO · Halal Community"};
const visual={before_png:"iVBORw0KGgo=",reference_url:null,addition:"Synthetic preview only"};
for (const role of ["owner","it"]) {
  const state=parseAkunyaStagingSnapshot({role,projects:[hcoProject],tasks:[hco]});
  const linked=state.tasks.find(t=>t.taskNo==="HCO-005");
  assert.equal(linked?.id, id);
  assert.equal(linked?.state,"released");
  assert.equal(parseAkunyaStagingDetail({task:hco,visual,events:[]},linked.id).visual.before, visual.before_png);
  assert.throws(()=>parseAkunyaStagingSnapshot({role, projects, tasks:[hco]}));
}
console.log("8 synthetic HCO-005 role, scope and preview checks passed.");
`;
const env={...process.env,NEXT_PUBLIC_AKUNYA_CANONICAL_STAGING:"",NEXT_PUBLIC_VERCEL_ENV:"",NODE_ENV:"test"};
const result=spawnSync(process.execPath,["--input-type=module-typescript"],{input:[base,sync,helpers,fixture,hcoScenario].join("\n"),stdio:["pipe","inherit","inherit"],env});
process.exitCode=result.status??1;
