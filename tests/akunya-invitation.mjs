import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {extractAkunyaInvitation,makeAkunyaRpcRequest,completeAkunyaEnrollment} from "../app/akunya-invitation.ts";
const code="01".repeat(16),device="02".repeat(32);
const parsed=extractAkunyaInvitation("/","?task=DEMO-001","#akunya_invite="+code);
assert.deepEqual(parsed,{invitation:{kind:"valid",code},cleanPath:"/?task=DEMO-001"});
assert.equal(parsed.cleanPath.includes(code),false);
assert.deepEqual(extractAkunyaInvitation("/","?akunya_invite="+code+"&task=DEMO-001",""),{invitation:{kind:"invalid"},cleanPath:"/?task=DEMO-001"},"no query enrollment");
assert.equal(extractAkunyaInvitation("/","","#akunya_invite="+code+"&akunya_invite="+code).invitation.kind,"invalid");
assert.equal(extractAkunyaInvitation("/","","#akunya_invite="+code+"&access_token=demo").invitation.kind,"invalid");
assert.equal(extractAkunyaInvitation("/","","#akunya_invite=truncated").invitation.kind,"invalid");
assert.equal(extractAkunyaInvitation("/","","#ordinary-section").cleanPath,null);

let attempted=0,saved="";
await assert.rejects(()=>completeAkunyaEnrollment("short",async()=>{attempted++;},async()=>true,()=>{}));
assert.equal(attempted,0);
await assert.rejects(()=>completeAkunyaEnrollment(code,async()=>({ok:false}),async()=>true,()=>{saved="wrong";}));
await assert.rejects(()=>completeAkunyaEnrollment(code,async()=>({ok:true,device:"not-a-device"}),async()=>true,()=>{saved="wrong";}));
await assert.rejects(()=>completeAkunyaEnrollment(code,async()=>({ok:true,device}),async()=>{throw Error("expired or denied");},()=>{saved="wrong";}));
assert.equal(saved,"","failed/expired invite or rejected canonical load does not persist credential");
const good=await completeAkunyaEnrollment(code,async()=>({ok:true,device}),async()=>({authorized:true}),token=>{saved=token;});
assert.equal(saved,device);
assert.equal(good.snapshot.authorized,true);

const requests=[];
const server=createServer(async(req,res)=>{
  let body="";
  for await(const chunk of req)body+=chunk;
  requests.push({url:req.url,referer:req.headers.referer,body,method:req.method});
  res.end("{}");
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
try{
  const info=server.address(),origin="http://127.0.0.1:"+info.port;
  // Synthetic transport test: browser HTTP navigation does not include a fragment.
  await fetch(origin+"/?task=DEMO-001#akunya_invite="+code);
  const pair=makeAkunyaRpcRequest(origin,"pair",code);
  await fetch(pair.url,{...pair.init,referrer:origin+"/#akunya_invite="+code});
  assert.equal(requests[0].url,"/?task=DEMO-001");
  assert.equal(pair.init.referrerPolicy,"no-referrer");
  assert.equal(requests[1].url,"/rest/v1/rpc/akunya_canonical_v2");
  assert.equal(requests[1].referer,undefined);
  assert.equal(requests[1].method,"POST");
  assert.deepEqual(JSON.parse(requests[1].body),{p_action:"pair",p_code:code,p_args:{}});
} finally {server.close();}
console.log("21 same-link enrollment assertions passed; no real invitations or external requests.");
