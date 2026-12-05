import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {livePilotFixture} from './live-pilot-fixture.js';
import {InstagramRoutineService} from '../packages/domain/instagram-routine.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {newTotpSecret,totpCode} from '../packages/security/totp.js';
import {automaticSchedulingGate,runtimeConfig} from '../apps/web/server/runtime-config.js';
import {createPool} from '../packages/database/index.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {resolve} from 'node:path';

async function instagram(){
 const f=await instagramWorkerFixture({automaticScheduling:true});
 const routine=new InstagramRoutineService(f.pool,{appId:f.appId,vault:f.vault,identity:f.oauth,publishing:f.client,now:()=>f.clock.value,automaticScheduling:true});
 return {...f,routine};
}

test('owner schedule publishes Instagram without account permit, unpause or healthy offsite/notification',async()=>{
 const f=await instagram();try{
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);
  await f.ready();await f.pool.query('UPDATE threads_operations_status SET offsite_backup_at=NULL,backup_at=NULL,alert_healthy=false');
  assert.equal((await f.routine.maintain()).checked,1);
  await f.worker().runOnce();await f.worker().runOnce();
  const d=await f.get(item.delivery.id);assert.equal(d.status,'published');assert.equal(d.attempts.length,1);assert.equal(f.state.published,1);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits')).rowCount,0);
  const saved=(await f.pool.query('SELECT * FROM instagram_send_authorizations WHERE delivery_id=$1',[d.id])).rows[0];assert.equal(saved.permit_id,null);assert.equal(saved.approval_id,item.approval.id);
  assert.equal((await f.pool.query('SELECT publishing_paused FROM social_accounts WHERE id=$1',[f.connection.account_id])).rows[0].publishing_paused,true,'initial legacy pause is not mutated');
 }finally{await f.close();}
});

test('Instagram checks identity automatically with no send, retries transient check failures, rejects wrong owner proof',async()=>{
 const f=await instagram();try{
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);await f.ready();
  f.state.profileId='999999';assert.equal((await f.routine.maintain()).checked,0);
  await f.worker().runOnce();assert.equal(f.state.created,0);assert.equal((await f.get(item.delivery.id)).reason,'instagram_identity_pending');
  f.state.profileId=f.providerId;assert.equal((await f.routine.maintain()).checked,1);f.clock.value=new Date(f.clock.value.getTime()+6000);
  f.state.proofOwner='999999';await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'needs_review');
  await f.worker().runOnce();assert.equal(f.state.published,1);
 }finally{await f.close();}
});

test('manual pause and emergency stop remain authoritative for owner-scheduled Instagram',async()=>{
 for(const scope of ['account','brand','workspace'] as const){const f=await instagram();try{
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);await f.routine.maintain();await f.control(scope,true);
  await f.worker().runOnce();assert.equal(f.state.created,0,scope);assert.equal(f.state.published,0,scope);
  await f.control(scope,false);f.clock.value=new Date(f.clock.value.getTime()+6000);await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published',scope);
 }finally{await f.close();}}
 const f=await instagram();try{
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);await f.routine.maintain();
  const w=(await f.scheduler.getControls(f.principal)).find(c=>c.scope==='workspace')!;
  await f.scheduler.setControl(f.principal,{scope:'workspace',resource_id:f.workspace,expected_version:w.version,paused:true,emergency_stop:true},randomUUID());
  await f.worker().runOnce();assert.equal(f.state.published,0);assert.equal((await f.scheduler.getControls(f.principal)).find(c=>c.scope==='workspace')!.emergency_stop,true);
 }finally{await f.close();}
});

test('edit, disconnect, revoked permission, disabled owner and overdue schedule never send automatically',async()=>{
 for(const cause of ['edit','disconnect','revoke','owner','overdue'] as const){const f=await instagram();try{
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);await f.routine.maintain();
  if(cause==='edit')await f.pool.query("UPDATE approvals SET invalidated_at=clock_timestamp(),invalidation_reason='fixture' WHERE id=$1",[item.approval.id]);
  if(cause==='disconnect')await f.connections.mutate(f.principal,f.connection.id,{expected_version:f.connection.version},randomUUID(),'disconnect');
  if(cause==='revoke')await f.routine.revoke(f.principal,f.connection.account_id!);
  if(cause==='owner')await f.pool.query('UPDATE users SET disabled_at=clock_timestamp() WHERE id=$1',[f.owner]);
  if(cause==='overdue')f.clock.value=new Date(f.clock.value.getTime()+16*60000);
  await f.worker().runOnce();assert.equal(f.state.published,0,cause);assert.equal(f.state.created,0,cause);
 }finally{await f.close();}}
});

test('Instagram timeout stays needs_review with one attempt despite automatic scheduling',async()=>{
 const f=await instagram();try{
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);await f.routine.maintain();f.state.result='timeout';
  await f.worker().runOnce();await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'needs_review');assert.equal(f.state.published,1);
 }finally{await f.close();}
});

test('Instagram schedule beyond 30 days needs no renewed manual permission; a pause at send still wins',async()=>{
 const f=await instagram();try{
  const item=await f.delivery(31*1440);f.clock.value=new Date(item.delivery.scheduled_at);await f.routine.maintain();
  await f.worker(async stage=>{if(stage==='before_send')await f.control('account',true);}).runOnce();
  assert.equal(f.state.published,0);assert.equal((await f.get(item.delivery.id)).attempts.length,0);
  await f.control('account',false);f.clock.value=new Date(f.clock.value.getTime()+6000);await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');
 }finally{await f.close();}
});

test('backup and scratch restore retain scheduled-send proof and keep restored automatic schedules stopped',async()=>{
 const f=await instagram();let scratch:ReturnType<typeof createPool>|undefined;try{
  const item=await f.delivery(),future=await f.delivery(1);f.clock.value=new Date(item.delivery.scheduled_at);await f.routine.maintain();await f.worker().runOnce();
  const source=new URL(process.env.TEST_DATABASE_URL!);source.searchParams.set('options',`-c search_path=${f.schema}`);
  const dir=resolve(f.directory,'backup');await createLocalBackup(f.pool,source.toString(),process.env.PG_BIN,dir,f.directory);
  source.pathname='/sosiolab_restore_check';scratch=createPool(source.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
  assert.deepEqual(await verifyLocalRestore(source.toString(),process.env.PG_BIN,dir,resolve(f.directory,'restored')),{tables:55,assets:2});
  assert.equal((await scratch.query('SELECT permit_id FROM instagram_send_authorizations')).rows[0].permit_id,null);
  assert.equal((await scratch.query('SELECT owner_scheduled_ready($1,$2,$3,$4) AS ready',[f.workspace,f.brand,f.connection.account_id,future.approval.id])).rows[0].ready,false);
  assert.equal((await scratch.query('SELECT emergency_stop FROM live_workspace_controls WHERE workspace_id=$1',[f.workspace])).rows[0].emergency_stop,true);
  assert.equal((await f.get(item.delivery.id)).status,'published');assert.equal((await f.get(future.delivery.id)).status,'scheduled');
 }finally{if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();}
});

test('Threads owner schedule publishes despite stale backup/notification and no 30-day permit',async()=>{
 const f=await livePilotFixture({automaticScheduling:true});try{
  const secret=newTotpSecret(),n=new Date(Date.now()-60000);await enrollOwnerMfa(f.pool,f.vault,f.owner,f.workspace,secret,totpCode(secret,Math.floor(n.getTime()/30000)),n);
  const item=await f.delivery();f.clock.value=new Date(item.delivery.scheduled_at);
  await f.worker().runOnce();await f.worker().runOnce();assert.equal((await f.get(item)).status,'published');assert.equal(f.state.published,1);
  assert.equal((await f.pool.query('SELECT 1 FROM threads_operating_permits')).rowCount,0);
 }finally{await f.close();}
});

test('automatic policy requires explicit runtime configuration and migration; invalid flag rejected',async()=>{
 assert.throws(()=>runtimeConfig({SOSIOLAB_AUTOMATIC_SCHEDULING:'yes'}));
 assert.throws(()=>runtimeConfig({SOSIOLAB_AUTOMATIC_SCHEDULING:'true'}));
 assert.equal(runtimeConfig({}).automaticScheduling,undefined);
 const f=await instagram();try{await automaticSchedulingGate(f.pool,true);await f.pool.query("DELETE FROM schema_migrations WHERE name='020_owner_scheduled_publishing.sql'");await assert.rejects(automaticSchedulingGate(f.pool,true));await automaticSchedulingGate(f.pool,false);}finally{await f.close();}
});
