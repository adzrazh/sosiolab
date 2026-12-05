import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {InstagramRoutineService} from '../packages/domain/instagram-routine.js';
import {ThreadsMaintenance} from '../apps/worker/threads-maintenance.js';
import {ConnectionService} from '../packages/domain/connections.js';
import {operationMessage} from '../packages/providers/operation-notification.js';
const input={expected_binding_version:1,expected_operation_version:0,reviewed_account:true,no_other_publisher:true,duration_days:30};
async function fixture(){const f=await instagramWorkerFixture(),ops=new InstagramRoutineService(f.pool,{appId:f.appId,vault:f.vault,identity:f.oauth,publishing:f.client,now:()=>f.clock.value});
 return {...f,ops,grant:async()=>{await f.ready();await ops.check(f.principal,f.connection.account_id!);return ops.permit(f.principal,f.connection.account_id!,input,randomUUID());},unpause:async()=>{for(const scope of ['workspace','brand','account'] as const)await f.control(scope,false);}};}
test('IG routine permit isolates owner/MFA/app/binding, stays paused, is immutable and replays without resurrection',async()=>{
 const f=await fixture();try{
  const id=f.connection.account_id!;
  await assert.rejects(f.ops.permit(f.principal,id,input,randomUUID()));await f.ready();
  await assert.rejects(f.ops.check({type:'ai',workspaceId:f.workspace,principalId:randomUUID()},id));
  await assert.rejects(f.ops.check({...f.principal,workspaceId:randomUUID()},id));
  await assert.rejects(f.ops.check(f.principal,f.account.id));
  await f.ops.check(f.principal,id);
  for(const patch of [{duration_days:31},{duration_days:0},{no_other_publisher:false},{expected_binding_version:2},{expected_operation_version:1},{extra:true}])await assert.rejects(f.ops.permit(f.principal,id,{...input,...patch},randomUUID()));
  const other=new InstagramRoutineService(f.pool,{appId:'999999',vault:f.vault,identity:f.oauth,publishing:f.client,now:()=>f.clock.value});await assert.rejects(other.permit(f.principal,id,input,randomUUID()));
  await f.pool.query("UPDATE threads_operations_status SET offsite_sha256=$1",['b'.repeat(64)]);await assert.rejects(f.ops.permit(f.principal,id,input,randomUUID()));await f.pool.query('UPDATE threads_operations_status SET offsite_sha256=backup_sha256');
  const key=randomUUID(),p=await f.ops.permit(f.principal,id,input,key);
  assert.equal((await f.ops.permit(f.principal,id,{...input},key)).id,p.id);
  await assert.rejects(f.ops.permit(f.principal,id,{...input,duration_days:2},key));
  assert.equal((await f.pool.query('SELECT publishing_paused FROM social_accounts WHERE id=$1',[id])).rows[0].publishing_paused,true);
  await assert.rejects(f.pool.query("UPDATE instagram_operating_permits SET valid_until=valid_until+interval '1 day'"));
  await f.ops.revoke(f.principal,id);assert.equal((await f.ops.permit(f.principal,id,input,key)).id,p.id);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
  await assert.rejects(f.ops.permit(f.principal,id,input,randomUUID()));
  assert.equal((await f.pool.query('SELECT 1 FROM threads_operating_permits')).rowCount,0);assert.equal(f.state.published,0);
 }finally{await f.close();}
});
test('one IG routine permit publishes multiple snapshots without pilot evidence, retaining historical owner proof',async()=>{
 const f=await fixture();try{
  await f.grant();const one=await f.delivery(),two=await f.delivery(1);await f.unpause();
  f.clock.value=new Date(one.delivery.scheduled_at);await f.ready();f.state.proofOwner=f.subjectId;
  await f.worker().runOnce();assert.equal((await f.get(one.delivery.id)).status,'published');
  f.clock.value=new Date(two.delivery.scheduled_at);await f.ready();f.state.remoteId='990002';f.state.containerId='880002';
  await f.worker(async stage=>{if(stage==='effect_committed'){f.clock.value=new Date(f.clock.value.getTime()+1000);await f.ops.revoke(f.principal,f.connection.account_id!);}}).runOnce();
  assert.equal((await f.get(two.delivery.id)).status,'published');assert.equal(f.state.published,2);
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_send_authorizations')).rowCount,2);
  await assert.rejects(f.pool.query('DELETE FROM instagram_send_authorizations'));
 }finally{await f.close();}
});
test('IG routine rechecks revoke/pause/edit/offsite/identity/expiry immediately before send',async()=>{
 for(const cause of ['revoke','pause','edit','offsite','identity','expiry','mfa'] as const){const f=await fixture();try{
  await f.grant();const item=await f.delivery();await f.unpause();f.clock.value=new Date(item.delivery.scheduled_at);await f.ready();
  await f.worker(async stage=>{if(stage!=='before_send')return;
   if(cause==='revoke')await f.ops.revoke(f.principal,f.connection.account_id!);
   if(cause==='pause')await f.control('account',true);
   if(cause==='edit')await f.pool.query("UPDATE approvals SET invalidated_at=clock_timestamp(),invalidation_reason='fixture' WHERE id=$1",[item.approval.id]);
   if(cause==='offsite')await f.pool.query('UPDATE threads_operations_status SET offsite_backup_at=NULL');
   if(cause==='identity')f.state.profileId='999999999';
   if(cause==='expiry')f.clock.value=new Date(f.clock.value.getTime()+31*86400000);
   if(cause==='mfa')await f.pool.query('DELETE FROM owner_mfa');
  }).runOnce();assert.equal(f.state.published,0,cause);assert.equal((await f.get(item.delivery.id)).attempts.length,0,cause);
 }finally{await f.close();}}
});
test('bounded identity maintenance renews expired checks only under active permit; disconnect race cannot store proof',async()=>{
 const f=await fixture();try{
  await f.grant();const checks=()=>f.pool.query('SELECT count(*)::integer AS n FROM instagram_publish_checks');const before=(await checks()).rows[0].n;
  assert.equal((await f.ops.maintain()).checked,0);
  // Advance logical time beyond check expiry; use the same clock in SQL selection by revoking the old check.
  await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp()');assert.equal((await f.ops.maintain()).checked,1);
  assert.equal((await checks()).rows[0].n,before+1);await f.ops.revoke(f.principal,f.connection.account_id!);
  assert.equal((await f.ops.maintain()).checked,0);
  f.state.profileId='999999';await assert.rejects(f.ops.check(f.principal,f.connection.account_id!));assert.equal((await checks()).rows[0].n,before+1);
  f.state.profileId=f.providerId;
  const client={publishingLimit:async()=>{await f.connections.mutate(f.principal,f.connection.id,{expected_version:(await f.connections.get(f.principal,f.connection.id)).version},randomUUID(),'disconnect');return {quota_usage:0,quota_total:100,quota_duration:86400};}};
  const raced=new InstagramRoutineService(f.pool,{appId:f.appId,vault:f.vault,identity:f.oauth,publishing:client,now:()=>f.clock.value});
  await assert.rejects(raced.check(f.principal,f.connection.account_id!));assert.equal((await checks()).rows[0].n,before+1);
 }finally{await f.close();}
});
test('lost IG routine publish response and restart leave needs_review with one attempt',async()=>{
 const f=await fixture();try{await f.grant();const item=await f.delivery();await f.unpause();f.clock.value=new Date(item.delivery.scheduled_at);await f.ready();f.state.result='timeout';await f.worker().runOnce();await f.worker().runOnce();const d=await f.get(item.delivery.id);assert.equal(d.status,'needs_review');assert.equal(d.attempts.length,1);assert.equal(f.state.published,1);}finally{await f.close();}
});
test('same-account reconnect revokes routine authority and cannot revive queued approvals or idempotent grants',async()=>{
 const f=await fixture();try{
  await f.ready();await f.ops.check(f.principal,f.connection.account_id!);const key=randomUUID();await f.ops.permit(f.principal,f.connection.account_id!,input,key);
  const item=await f.delivery();await f.unpause();
  const started=await f.connections.start(f.principal,'a'.repeat(64),f.brand,{connection_id:f.connection.id},randomUUID()),pending=await f.connections.pending(f.principal,'a'.repeat(64),started.state);
  const candidate=await f.connections.complete(f.principal,'a'.repeat(64),pending.id,started.state,'fixture-code');
  await f.connections.mutate(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID(),'confirm');
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
  assert.equal((await f.pool.query('SELECT publishing_paused FROM social_accounts WHERE id=$1',[f.connection.account_id])).rows[0].publishing_paused,true);
  await f.ops.permit(f.principal,f.connection.account_id!,input,key);assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
  f.clock.value=new Date(item.delivery.scheduled_at);await f.ready();await f.worker().runOnce();assert.equal(f.state.published,0);
 }finally{await f.close();}
});
test('maintenance renews identity under existing IG permit while paused and alerts on missing evidence',async()=>{
 const f=await fixture();try{
  await f.grant();await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp()');
  const sent:string[]=[],routine={maintain:async()=>{f.clock.value=new Date(f.clock.value.getTime()+1000);return f.ops.maintain();}};
  const noThreads={exchange:async()=>{throw new Error('unexpected_threads_exchange');},refresh:async()=>{throw new Error('unexpected_threads_refresh');}};
  const maintenance=new ThreadsMaintenance(f.pool,new ConnectionService(f.pool,f.vault,{mode:'live',liveGateway:noThreads}),async a=>{sent.push(operationMessage(a));return true;},()=>f.clock.value,{connections:f.connections,appId:f.appId,publishingEnabled:true,routine});
  await maintenance.tick({diskAvailable:2*1024**3});
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_publish_checks WHERE revoked_at IS NULL')).rowCount,1);
  assert.equal(sent.some(s=>s.includes('Identitas Instagram perlu diperiksa')),false);
  assert.equal((await f.pool.query('SELECT publishing_paused FROM social_accounts WHERE id=$1',[f.connection.account_id])).rows[0].publishing_paused,true);
  await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL');f.state.profileId='999999';
  await maintenance.tick({diskAvailable:2*1024**3});assert.ok(sent.some(s=>s.includes('Identitas Instagram perlu diperiksa')));assert.equal(f.state.published,0);
 }finally{await f.close();}
});
