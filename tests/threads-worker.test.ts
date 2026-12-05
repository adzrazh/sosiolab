import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {livePilotFixture as fixture} from './live-pilot-fixture.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import type {DeliveryDTO} from '../packages/domain/scheduler-types.js';
import type {WorkerStage} from '../apps/worker/runtime.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import type {InjectOptions} from 'fastify';


test('Threads queue is default-off, requires activation evidence and cannot cross mock mode',async()=>{
 const f=await fixture();try{
  const item=await f.delivery();f.clock.value=f.at;
  assert.equal((await f.get(item)).is_mock,false);assert.equal(await f.worker().runOnce(),false);
  const calls=f.calls.length;
  const disabled=new SchedulerService(f.pool,{mode:'live',now:()=>f.clock.value});assert.equal(await f.worker(undefined,disabled).runOnce(),false);assert.equal(f.calls.length,calls);
  await assert.rejects(f.control('workspace',false),{code:'live_activation_required'});
  await assert.rejects(f.pool.query('UPDATE social_accounts SET publishing_paused=false WHERE id=$1',[f.connection.account_id]),e=>(e as {code:string}).code==='23514');
  await assert.rejects(new SchedulerService(f.pool).get(f.principal,item.delivery.id),{code:'not_found'});
  await assert.rejects(new SchedulerService(f.pool).schedule(f.principal,item.approval.id,{expected_approval_version:1,expected_revision:1,expected_snapshot_hash:item.approval.snapshot_hash,expected_binding_version:1},randomUUID()));
  assert.equal((await new SchedulerService(f.pool).list(f.principal)).length,0);
 }finally{await f.close();}
});
test('Threads worker commits one public send, preserves exact target and never auto-publishes container creation',async()=>{
 const f=await fixture();try{
  const item=await f.delivery();await f.enable(item);assert.equal(await f.worker().runOnce(),true);
  const result=await f.get(item);assert.equal(result.status,'published');assert.equal(result.provider_account_id,f.providerId);assert.equal(result.attempts.length,1);assert.equal(result.remote_id,'900000001');assert.equal(result.is_mock,false);
  assert.equal(f.state.published,1);assert.equal(f.state.created,1);assert.equal(await f.worker().runOnce(),false);
  assert.equal((await f.pool.query('SELECT * FROM mock_receipts')).rowCount,0);
  for(const row of (await f.pool.query('SELECT metadata FROM audit_events')).rows)for(const value of ['fixture-long','fixture-secret','fixture-code','fixture-private-http-details'])assert.equal(JSON.stringify(row).includes(value),false);
 }finally{await f.close();}
});
test('Threads processing resumes the stored container and does not burn preparation failure budget',async()=>{
 const f=await fixture();try{
  const item=await f.delivery();await f.enable(item);f.state.processing='IN_PROGRESS';await f.worker().runOnce();const progress=await f.get(item);assert.equal(progress.status,'preparing');assert.equal(progress.preparation_failures,0);assert.ok(progress.preparation_container_id);
  f.clock.value=new Date(f.clock.value.getTime()+6000);f.state.processing='FINISHED';await f.worker().runOnce();assert.equal((await f.get(item)).status,'published');assert.equal(f.state.created,1);assert.equal(f.state.published,1);
 }finally{await f.close();}
});
test('Threads pause and evidence revocation just before send prevent public effects',async()=>{
 for(const action of ['pause','revoke'] as const){const f=await fixture();try{
  const item=await f.delivery(),evidence=await f.enable(item);
  await f.worker(async stage=>{if(stage==='before_send'){if(action==='pause')await f.control('account',true);else await f.pool.query('UPDATE live_activation_evidence SET revoked_at=now() WHERE id=$1',[evidence]);}}).runOnce();
  assert.equal(f.state.published,0);assert.equal((await f.get(item)).attempts.length,0);
  if(action==='pause'){await f.control('account',false);f.clock.value=new Date(f.clock.value.getTime()+6000);await f.worker().runOnce();assert.equal(f.state.published,1);assert.equal(f.state.created,1);}
  else assert.equal((await f.get(item)).status,'blocked');
 }finally{await f.close();}}
});
test('Threads uncertain HTTP and interrupted result commit never retry publish across worker restart',async()=>{
 for(const failure of ['timeout','5xx','store_failure']){const f=await fixture();try{
  const item=await f.delivery();await f.enable(item);f.state.result=failure;
  await f.worker(async stage=>{if(stage==='effect_committed'&&failure==='store_failure')throw new Error('fixture result commit lost');}).runOnce();
  const result=await f.get(item);assert.equal(result.status,'needs_review');assert.equal(result.attempts.length,1);assert.equal(f.state.published,1);
  f.clock.value=new Date(f.clock.value.getTime()+121000);await f.worker().runOnce();assert.equal(f.state.published,1);assert.equal((await f.get(item)).status,'needs_review');
 }finally{await f.close();}}
});
test('Threads stale send deadline and wrong provider identity fail without a public request',async()=>{
 for(const failure of ['deadline','identity']){const f=await fixture();try{
  const item=await f.delivery();await f.enable(item);if(failure==='identity')f.state.profileId='999';
  await f.worker(async stage=>{if(stage==='send_started'&&failure==='deadline')f.clock.value=new Date(f.clock.value.getTime()+16000);}).runOnce();
  assert.equal(f.state.published,0);assert.equal((await f.get(item)).status,failure==='deadline'?'needs_review':'failed');
 }finally{await f.close();}}
});
test('Threads concurrent quota reservations allow at most one send for the last slot',async()=>{
 const f=await fixture();try{
  const first=await f.delivery(),second=await f.delivery(1);await f.enable(first);await f.evidence(second);f.clock.value=new Date(second.delivery.scheduled_at);f.state.quota=1;
  let arrived=0,release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
  const wait=async(stage:WorkerStage)=>{if(stage==='before_send'){if(++arrived===2)release();await barrier;}};
  await Promise.all([f.worker(wait).runOnce(),f.worker(wait).runOnce()]);
  const results:DeliveryDTO[]=await Promise.all([f.get(first),f.get(second)]);assert.equal(results.filter(r=>r.status==='published').length,1);assert.equal(results.filter(r=>r.status==='retry_wait').length,1);assert.equal(f.state.published,1);
 }finally{await f.close();}
});
test('Threads reconciliation requires owner review, request completion and verified exact provider evidence',async()=>{
 const f=await fixture();try{
  const item=await f.delivery();await f.enable(item);f.state.result='timeout';await f.worker().runOnce();let current=await f.get(item);
  const input={expected_version:current.version,decision:'confirm_published',remote_id:'900000001',reviewed_provider:true},key=randomUUID();
  const proof={owner_id:f.providerId,text:'Teks fixture yang telah disetujui.',timestamp:f.clock.value.toISOString()};
  await assert.rejects(f.scheduler.reconcileThreads(f.principal,current.id,input,key,async()=>proof),{code:'request_may_be_in_flight'});
  f.clock.value=new Date(f.clock.value.getTime()+16000);
  await assert.rejects(f.scheduler.reconcileThreads(f.principal,current.id,{...input,reviewed_provider:false},key,async()=>proof));
  await assert.rejects(f.scheduler.reconcileThreads(f.principal,current.id,input,key,async()=>({...proof,owner_id:'999'})),{code:'provider_proof_mismatch'});
  await assert.rejects(f.scheduler.reconcileThreads(f.principal,current.id,input,key,async()=>({...proof,timestamp:'2020-01-01T00:00:00Z'})),{code:'provider_proof_mismatch'});
  current=await f.scheduler.reconcileThreads(f.principal,current.id,input,key,async()=>proof);assert.equal(current.status,'published');
  const repeated=await f.scheduler.reconcileThreads(f.principal,current.id,input,key,async()=>{throw new Error('Replay must not call provider')});assert.equal(repeated.status,'published');assert.equal(f.state.published,1);
 }finally{await f.close();}
});
test('Threads live HTTP enforces session/CSRF, real account namespace and closed activation gate',async()=>{
 const f=await fixture(),origin='https://fixture.invalid',password='Fixture-'+randomUUID(),email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,providerVault:f.vault,threadsOAuth:{client:f.client,clientId:f.appId,redirectUri:origin+'/oauth/threads/callback',gateway:f.gateway}});
 const jar:Record<string,string>={};let csrf='';
 async function request(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;else delete jar[c.name];return r;}
 const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
 try{
  assert.equal((await request({url:'/api/v1/threads-publishing/readiness'})).statusCode,401);
  csrf=(await request({url:'/api/v1/auth/csrf'})).json().csrfToken;const login=await request({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});csrf=login.json().csrfToken;assert.equal(login.statusCode,200);
  const ready=(await request({url:'/api/v1/threads-publishing/readiness'})).json().readiness;assert.equal(ready.available,true);assert.equal(ready.runtime_enabled,false);
  const workspace=await request({url:'/api/v1/threads-publishing/workspace?brand_id='+f.brand});assert.equal(workspace.statusCode,200);assert.equal(workspace.json().accounts.length,1);assert.equal(workspace.json().accounts[0].is_mock,false);assert.equal(workspace.body.includes('fixture-long'),false);
  const item=await f.delivery();const body={expected_version:1,provider:'threads',account_id:f.connection.account_id,local_time:item.approval.local_time,timezone:'UTC'};
  assert.equal((await request({method:'POST',url:`/api/v1/threads-publishing/content/${item.content.id}/approve`,payload:{...body,reviewed_snapshot:true}})).statusCode,403);
  assert.equal((await request({method:'POST',url:`/api/v1/threads-publishing/content/${item.content.id}/preflight`,headers:headers(),payload:{...body,account_id:f.account.id}})).statusCode,404);
  const approval=(await request({method:'POST',url:`/api/v1/threads-publishing/content/${item.content.id}/approve`,headers:headers(),payload:{...body,reviewed_snapshot:true}})).json().approval;assert.equal(approval.snapshot.is_mock,false);
  const scheduled=await request({method:'POST',url:`/api/v1/threads-publishing/approvals/${approval.id}/schedule`,headers:headers(),payload:{expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1}});assert.equal(scheduled.statusCode,201);assert.equal(scheduled.json().delivery.id,item.delivery.id);
  assert.equal((await request({method:'POST',url:'/api/v1/threads-publishing/controls',headers:headers(),payload:{scope:'workspace',resource_id:f.workspace,expected_version:0,paused:false}})).statusCode,409);
  assert.equal(f.state.published,0);assert.equal((await f.pool.query('SELECT id FROM jobs')).rowCount,1);
 }finally{await app.close();await f.close();}
});
