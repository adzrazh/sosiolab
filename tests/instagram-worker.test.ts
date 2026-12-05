import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
const code=(c:string)=>(e:unknown)=>(e as {code?:string}).code===c;
test('IG defaults paused/off and cannot be claimed/read/controlled by Threads; real approval requires JPEG',async()=>{
 const f=await instagramWorkerFixture();try{
  const item=await f.delivery(),off=new SchedulerService(f.pool,{mode:'live',provider:'instagram',instagramImages:f.images});
  assert.equal(await off.claim(randomUUID()),null);await assert.rejects(f.control('account',false),code('live_activation_required'));
  const threads=new SchedulerService(f.pool,{mode:'live',enabled:true});assert.deepEqual(await threads.list(f.principal),[]);await assert.rejects(threads.get(f.principal,item.delivery.id),code('not_found'));
  assert.equal((await threads.getControls(f.principal)).some(c=>c.resource_id===f.connection.account_id),false);
  await assert.rejects(threads.setControl(f.principal,{scope:'account',resource_id:f.connection.account_id,expected_version:1,paused:true},randomUUID()),code('not_found'));
  await assert.rejects(f.editorial.approve(f.principal,item.content.id,{expected_version:1,provider:'instagram',account_id:f.connection.account_id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true},randomUUID()),code('instagram_image_required'));
  assert.equal(f.state.created,0);assert.equal(f.state.published,0);
 }finally{await f.close();}
});
test('scheduled exact JPEG flows through capability, processing, one send and verified permalink',async()=>{
 const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);f.state.statuses=['IN_PROGRESS','IN_PROGRESS','FINISHED'];
  const threads=new SchedulerService(f.pool,{mode:'live',enabled:true,now:()=>f.clock.value});assert.equal(await threads.claim(randomUUID()),null);
  assert.equal(await f.worker().runOnce(),true);const result=await f.get(item.delivery.id);
  assert.equal(result.status,'published');assert.equal(result.permalink_status,null);assert.equal(result.attempts.length,1);assert.equal(result.remote_id,'990001');assert.equal(result.publication?.permalink,'https://www.instagram.com/p/fixture123/');assert.ok(result.publication?.verified_at);
  assert.equal(f.state.created,1);assert.equal(f.state.published,1);assert.equal(f.state.polls,3);assert.equal(await f.worker().runOnce(),false);
  const prep=(await f.pool.query('SELECT * FROM instagram_preparations')).rows[0];await assert.rejects(f.pool.query("UPDATE instagram_preparations SET container_id='880002' WHERE delivery_id=$1",[prep.delivery_id]),/immutable/);
  await assert.rejects(f.pool.query("UPDATE instagram_publish_results SET remote_id='990002'"),/immutable/);
  assert.equal(JSON.stringify((await f.pool.query('SELECT metadata FROM audit_events')).rows).includes('fixture-long'),false);
 }finally{await f.close();}
});
test('lost create and publish responses, invalid proof and lost proof lookup never retry a public effect',async()=>{
 for(const cause of ['create_timeout','timeout','proof_timeout','wrong_owner','wrong_caption'] as const){const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);f.state.result=cause;if(cause==='wrong_owner')f.state.proofOwner='123';if(cause==='wrong_caption')f.state.proofCaption='Other caption';
  await f.worker().runOnce();const result=await f.get(item.delivery.id);assert.equal(result.status,'needs_review',cause);assert.equal(f.state.created,1,cause);assert.equal(f.state.published,cause==='create_timeout'?0:1,cause);
  assert.equal(await f.worker().runOnce(),false);assert.equal((await f.get(item.delivery.id)).attempts.length,cause==='create_timeout'?0:1);
  if(cause==='proof_timeout'){assert.equal(result.publication?.reported_remote_id,'990001');assert.equal(result.publication?.verified_at,null);}
 }finally{await f.close();}}
});
test('processing is limited to five polls; crash before container response cannot recreate',async()=>{
 for(const crash of [false,true]){const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);
  if(crash){const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);await f.scheduler.savePreparation(claim,'upload');await f.scheduler.instagramPreparation(claim);f.clock.value=new Date(f.clock.value.getTime()+121000);await f.ready();}
  else f.state.statuses=['IN_PROGRESS'];
  await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'needs_review');assert.equal(f.state.created,crash?0:1);assert.equal(f.state.polls,crash?0:5);assert.equal(f.state.published,0);
 }finally{await f.close();}}
});
test('pause, revoked evidence, changed identity, invalidated approval and exhausted quota stop send',async()=>{
 for(const cause of ['pause','revoke','identity','approval','quota'] as const){const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);
  await f.worker(async stage=>{if(stage!=='before_send')return;if(cause==='pause')await f.control('account',true);if(cause==='revoke')await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=$1',[f.clock.value]);if(cause==='identity')f.state.profileId='123';if(cause==='approval')await f.pool.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='fixture'");if(cause==='quota')f.state.usage=f.state.total;}).runOnce();
  const result=await f.get(item.delivery.id);assert.equal(f.state.published,0,cause);assert.equal(result.attempts.length,0,cause);assert.notEqual(result.status,'published');
 }finally{await f.close();}}
});
test('reported remote ID survives proof failure and explicit owner reconciliation validates exact proof',async()=>{
 const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);f.state.result='proof_timeout';await f.worker().runOnce();const before=await f.get(item.delivery.id);
  f.clock.value=new Date(f.clock.value.getTime()+16000);f.state.result='success';const input={expected_version:before.version,decision:'confirm_published',remote_id:'990001',reviewed_provider:true},key=randomUUID();
  await assert.rejects(f.scheduler.reconcileInstagram(f.principal,item.delivery.id,{...input,decision:'confirm_not_published',remote_id:undefined},randomUUID(),async()=>{throw new Error('unused');}),code('provider_result_already_reported'));
  await assert.rejects(f.scheduler.reconcileInstagram(f.principal,item.delivery.id,input,randomUUID(),async()=>({...await f.client.publication({mediaId:'990001',accessToken:'fixture-long'}),owner_id:'123'})),code('provider_proof_mismatch'));
  const lookup=()=>f.client.publication({mediaId:'990001',accessToken:'fixture-long'}),result=await f.scheduler.reconcileInstagram(f.principal,item.delivery.id,input,key,lookup);
  assert.equal(result.status,'published');assert.ok(result.publication?.verified_at);assert.equal((await f.scheduler.reconcileInstagram(f.principal,item.delivery.id,input,key,lookup)).id,result.id);assert.equal(f.state.published,1);
 }finally{await f.close();}
});

test('app-scoped media owner is verified against send-time account identity, including review after expiry',async()=>{
 for(const review of [false,true]){const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);f.state.proofOwner=f.subjectId;
  if(review)f.state.result='proof_timeout';await f.worker().runOnce();
  if(review){
   const before=await f.get(item.delivery.id);assert.equal(before.status,'needs_review');
   const sent=f.clock.value;await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=$1',[new Date(sent.getTime()+1000)]);
   f.clock.value=new Date(sent.getTime()+86400000);f.state.result='success';
   const result=await f.scheduler.reconcileInstagram(f.principal,item.delivery.id,{expected_version:before.version,decision:'confirm_published',remote_id:'990001',reviewed_provider:true},randomUUID(),()=>f.client.publication({mediaId:'990001',accessToken:'fixture-long'}));
   assert.equal(result.status,'published');
  }else assert.equal((await f.get(item.delivery.id)).status,'published');
  assert.equal(f.state.published,1);assert.equal((await f.get(item.delivery.id)).attempts.length,1);
 }finally{await f.close();}}
});

test('app-scoped proof cannot use a different binding or identity/evidence revoked before send',async()=>{
 for(const cause of ['binding','check','evidence'] as const){const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);f.state.proofOwner=f.subjectId;f.state.result='proof_timeout';await f.worker().runOnce();
  const before=await f.get(item.delivery.id),sent=f.clock.value;f.clock.value=new Date(sent.getTime()+16000);f.state.result='success';
  if(cause==='binding'){
   f.state.proofOwner='12345';
   await f.pool.query(`INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until)
    SELECT $1,workspace_id,brand_id,account_id,binding_version+1,provider_account_id,'12345',path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until FROM instagram_publish_checks LIMIT 1`,[randomUUID()]);
  }
  else await f.pool.query(`UPDATE ${cause==='check'?'instagram_publish_checks':'live_activation_evidence'} SET revoked_at=$1`,[new Date(sent.getTime()-1000)]);
  await assert.rejects(f.scheduler.reconcileInstagram(f.principal,item.delivery.id,{expected_version:before.version,decision:'confirm_published',remote_id:'990001',reviewed_provider:true},randomUUID(),()=>f.client.publication({mediaId:'990001',accessToken:'fixture-long'})),code('provider_proof_mismatch'));
  assert.equal((await f.get(item.delivery.id)).status,'needs_review');assert.equal(f.state.published,1);
 }finally{await f.close();}}
});

test('claim concurrency is singular, a stale worker cannot renew or send, and wrong-provider heartbeat cannot satisfy readiness',async()=>{
 const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);
  const claims=await Promise.all(Array.from({length:8},()=>f.scheduler.claim(randomUUID()))),claimed=claims.filter(c=>c!==null);assert.equal(claimed.length,1);const old=claimed[0]!;
  const threads=new SchedulerService(f.pool,{mode:'live',enabled:true,now:()=>f.clock.value});assert.equal(await threads.heartbeat(old),false);
  await f.pool.query("UPDATE worker_heartbeats SET state='stopped' WHERE provider='instagram'");await threads.workerHeartbeat(randomUUID(),'idle');
  assert.equal((await f.pool.query('SELECT instagram_operations_ready($1,$2) AS ready',[f.workspace,f.clock.value])).rows[0].ready,false);
  await f.ready();await f.scheduler.savePreparation(old,'ready','880001');await f.scheduler.recordQuota(old,{quota_usage:0,quota_total:100,quota_duration:86400},f.clock.value);
  f.clock.value=new Date(f.clock.value.getTime()+121000);await f.ready();await f.scheduler.recoverExpired();assert.equal(await f.scheduler.heartbeat(old),false);assert.equal(await f.scheduler.beginSend(old),null);
  const fresh=await f.scheduler.claim(randomUUID());assert.ok(fresh);assert.notEqual(fresh.token,old.token);assert.equal(f.state.published,0);
 }finally{await f.close();}
});
test('stop immediately after durable send boundary prevents request; crash after effect preserves review without repeat',async()=>{
 for(const cause of ['stop','crash'] as const){const f=await instagramWorkerFixture();try{
  const item=await f.delivery();await f.enable(item);
  await f.worker(async stage=>{if(cause==='stop'&&stage==='send_started')await f.control('account',true);if(cause==='crash'&&stage==='effect_committed')throw new Error('fixture crash');}).runOnce();
  assert.equal((await f.get(item.delivery.id)).status,'needs_review');assert.equal(f.state.published,cause==='stop'?0:1);assert.equal((await f.get(item.delivery.id)).attempts.length,1);await f.worker().runOnce();assert.equal(f.state.published,cause==='stop'?0:1);
 }finally{await f.close();}}
});

test('IG automatic refresh respects 24h cadence and never resurrects a disconnected connection after HTTP',async()=>{
 for(const disconnect of [false,true]){const f=await instagramWorkerFixture();try{
  assert.deepEqual(await f.connections.maintain(f.appId),{refreshed:0,deferred:1,attention:0});assert.equal(f.state.refreshed,0);
  f.clock.value=new Date(f.clock.value.getTime()+86400001);
  if(disconnect)f.state.refreshHook=async()=>{const current=await f.connections.get(f.principal,f.connection.id);await f.connections.mutate(f.principal,current.id,{expected_version:current.version},randomUUID(),'disconnect');};
  const result=await f.connections.maintain(f.appId);assert.equal(f.state.refreshed,1);assert.equal(result.refreshed,disconnect?0:1);
  const connection=await f.connections.get(f.principal,f.connection.id);assert.equal(connection.state,disconnect?'disconnected':'connected');assert.equal(connection.publishing_paused,true);
  assert.deepEqual(await f.connections.maintain(f.appId),{refreshed:0,deferred:disconnect?0:1,attention:0});assert.equal(f.state.refreshed,1);
 }finally{await f.close();}}
});
