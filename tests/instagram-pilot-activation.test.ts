import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {InstagramPilotActivation,type InstagramPilotTarget,type InstagramPilotProof} from '../packages/domain/instagram-pilot-activation.js';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';

async function fixture(){
 const f=await instagramWorkerFixture(),item=await f.delivery();
 f.clock.value=(await f.pool.query('SELECT clock_timestamp() AS value')).rows[0].value;
 await f.ready();
 const target:InstagramPilotTarget={brand_id:f.brand,content_id:item.content.id,account_id:f.connection.account_id!,provider_account_id:f.providerId,subject_id:f.subjectId,app_id:f.appId,binding_version:1,revision:1,scheduled_at:item.delivery.scheduled_at,text_sha256:createHash('sha256').update('JPEG fixture only.').digest('hex'),image_id:f.image.id,image_sha256:f.image.descriptor.checksum,transform_hash:f.image.transform_hash};
 const proof:InstagramPilotProof={backup_sha256:'a'.repeat(64),backup_created_at:f.clock.value.toISOString(),offsite_verified:true,source_verified:true,edge_verified:true,edge_sha256:'b'.repeat(64),account_id:f.connection.account_id!,provider_account_id:f.providerId,binding_version:1,subject_id:f.subjectId,path_user_id:f.providerId,app_id:f.appId,checked_at:f.clock.value.toISOString(),proof_sha256:'c'.repeat(64)};
 return {...f,item,target,proof,service:new InstagramPilotActivation(f.pool,f.images)};
}

test('IG pilot inspection is read-only and trusted exact proof enables only its approved snapshot',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
  await f.service.activate(f.principal,plan,f.proof);await f.service.activate(f.principal,plan,f.proof);
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,1);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_publish_checks')).rowCount,1);
  assert.equal((await f.scheduler.getControls(f.principal)).find(c=>c.resource_id===f.connection.account_id)!.paused,false);
  assert.equal(f.state.created+f.state.published,0);
  f.clock.value=new Date(f.item.delivery.scheduled_at);await f.ready();await f.worker().runOnce();
  assert.equal(f.state.published,1);assert.equal((await f.get(f.item.delivery.id)).status,'published');
 }finally{await f.close();}
});

test('IG pilot rejects mutated target, owner, image, caption, binding and schedule',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.service.inspect({type:'ai',principalId:randomUUID(),workspaceId:f.workspace},f.target));
  for(const change of [{account_id:randomUUID()},{provider_account_id:'999'},{binding_version:2},{brand_id:randomUUID()},{text_sha256:'d'.repeat(64)},{image_id:randomUUID()},{image_sha256:'d'.repeat(64)},{transform_hash:'d'.repeat(64)},{revision:2},{scheduled_at:new Date(Date.now()-1000).toISOString()}])await assert.rejects(f.service.inspect(f.principal,{...f.target,...change}));
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
 }finally{await f.close();}
});

test('IG pilot requires new exact backup/offsite, recent identity proof and a real IG heartbeat',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);
  for(const change of [{offsite_verified:false},{source_verified:false},{edge_verified:false},{backup_sha256:'d'.repeat(64)},{backup_created_at:new Date(0).toISOString()},{checked_at:new Date(Date.now()-360000).toISOString()},{checked_at:new Date(Date.now()+60000).toISOString()},{path_user_id:f.subjectId},{subject_id:'999'},{app_id:'999'},{account_id:randomUUID()},{binding_version:2}])await assert.rejects(f.service.activate(f.principal,plan,{...f.proof,...change}));
  await f.pool.query("UPDATE worker_heartbeats SET state='stopped' WHERE provider='instagram'");
  await assert.rejects(f.service.activate(f.principal,plan,f.proof));
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_publish_checks')).rowCount,0);
  assert.equal(f.state.created+f.state.published,0);
 }finally{await f.close();}
});

test('IG pilot stop pauses its scopes and revokes immutable proof; replay cannot resume',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);await f.service.activate(f.principal,plan,f.proof);await f.service.stop(f.principal,plan);
  assert.equal((await f.pool.query('SELECT 1 FROM social_accounts WHERE NOT is_mock AND NOT publishing_paused')).rowCount,0);
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence WHERE revoked_at IS NULL')).rowCount,0);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_publish_checks WHERE revoked_at IS NULL')).rowCount,0);
  await assert.rejects(f.service.activate(f.principal,plan,f.proof));
  f.clock.value=new Date(f.item.delivery.scheduled_at);await f.ready();await f.worker().runOnce();assert.equal(f.state.published,0);
 }finally{await f.close();}
});

test('IG pilot blocks additional queued work and invalidated approval',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);await f.delivery(1);await assert.rejects(f.service.activate(f.principal,plan,f.proof));
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
  await f.pool.query("UPDATE approvals SET invalidated_at=clock_timestamp(),invalidation_reason='fixture' WHERE id=$1",[plan.approval_id]);
  await assert.rejects(f.service.inspect(f.principal,f.target));
 }finally{await f.close();}
});

test('owner relative-time preparation uses real DB clock, WIB and paused controls without provider calls',async()=>{
 const f=await fixture();try{
  await f.scheduler.cancel(f.principal,f.item.delivery.id,{expected_version:f.item.delivery.version},randomUUID());
  const before=Date.now(),plan=await f.service.prepare(f.principal,{...f.target,delay_minutes:15},randomUUID());
  const after=Date.now(),at=Date.parse(plan.scheduled_at);
  assert.ok(at>=before+15*60000&&at<=after+16*60000);
  const d=await f.get(plan.delivery_id);assert.equal(d.timezone,'Asia/Jakarta');
  assert.equal((await f.scheduler.getControls(f.principal)).every(c=>c.paused),true);
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
  assert.equal(f.state.created+f.state.published,0);
  await assert.rejects(f.service.prepare(f.principal,{...f.target,delay_minutes:15},randomUUID()));
 }finally{await f.close();}
});
