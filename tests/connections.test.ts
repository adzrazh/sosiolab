import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {test} from 'node:test';
import {ConnectionService} from '../packages/domain/connections.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {schedulerFixture} from './scheduler-fixture.js';
import {simulateThreads} from '../packages/providers/threads-simulation.js';
const session='b'.repeat(64),vault=()=>new TokenVault(new Map([['test',randomBytes(32)]]),'test');
async function pair(f:Awaited<ReturnType<typeof schedulerFixture>>,s:ConnectionService){const start=await s.start(f.principal,session,f.brand,{},randomUUID());const candidate=await s.complete(f.principal,session,start.attempt.id,start.state,'success');const connected=await s.confirm(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID());return {start,candidate,connected};}
test('OAuth simulation binds hashed state to owner session and brand; replay/expiry/AI and missing key fail closed',async()=>{
 const f=await schedulerFixture();try{
  const s=new ConnectionService(f.pool,vault()),k=randomUUID(),a=await s.start(f.principal,session,f.brand,{},k);
  const db=(await f.pool.query('SELECT state_hash,session_hash FROM oauth_attempts WHERE id=$1',[a.attempt.id])).rows[0];assert.equal(db.state_hash,createHash('sha256').update(a.state).digest('hex'));assert.equal(db.session_hash,session);
  await assert.rejects(()=>s.start(f.principal,session,f.brand,{},k),{code:'connection_attempt_exists'});
  await assert.rejects(()=>s.complete(f.principal,'a'.repeat(64),a.attempt.id,a.state,'success'),{code:'oauth_state_invalid'});
  await assert.rejects(()=>s.complete(f.principal,session,a.attempt.id,'x'.repeat(43),'success'),{code:'oauth_state_invalid'});
  const c=await s.complete(f.principal,session,a.attempt.id,a.state,'success');assert.equal(c.state,'awaiting_confirmation');assert.equal(c.account_id,null);assert.ok(c.candidate);assert.equal(JSON.stringify(c).includes('ciphertext'),false);
  await assert.rejects(()=>s.complete(f.principal,session,a.attempt.id,a.state,'success'),{code:'oauth_state_invalid'});
  const expired=new ConnectionService(f.pool,vault(),{now:()=>new Date(Date.now()+700000)}),b=await s.start(f.principal,session,f.brand,{},randomUUID());await assert.rejects(()=>expired.complete(f.principal,session,b.attempt.id,b.state,'success'),{code:'oauth_state_invalid'});
  await assert.rejects(()=>s.list({type:'ai',workspaceId:f.workspace,principalId:randomUUID()}),{code:'forbidden'});
  await assert.rejects(()=>s.start(f.principal,session,f.otherBrand,{connection_id:c.id},randomUUID()),{code:'not_found'});
  await assert.rejects(()=>new ConnectionService(f.pool).start(f.principal,session,f.brand,{},randomUUID()),{code:'credential_storage_unavailable'});
 }finally{await f.close();}
});
test('confirm is explicit/concurrent-idempotent; ciphertext is sealed and refresh changes neither account binding nor paused state',async()=>{
 const f=await schedulerFixture();try{
  const v=vault(),s=new ConnectionService(f.pool,v),a=await s.start(f.principal,session,f.brand,{},randomUUID()),c=await s.complete(f.principal,session,a.attempt.id,a.state,'success');
  await assert.rejects(()=>s.confirm(f.principal,c.id,{expected_version:c.version,reviewed_identity:false},randomUUID()),{code:'payload_invalid'});
  const k=randomUUID(),result=await Promise.all([1,2].map(()=>s.confirm(f.principal,c.id,{expected_version:c.version,reviewed_identity:true},k)));assert.equal(result[0].account_id,result[1].account_id);
  const conn=result[0],row=(await f.pool.query('SELECT * FROM provider_connections WHERE id=$1',[conn.id])).rows[0],secret=v.open({workspaceId:f.workspace,brandId:f.brand,connectionId:conn.id,purpose:'threads_access_token'},row.token_ciphertext);assert.ok(secret.startsWith('fixture-threads-'));assert.equal(JSON.stringify(row).includes(secret),false);
  const r=await s.refresh(f.principal,conn.id,{expected_version:conn.version},randomUUID());assert.equal(r.account_id,conn.account_id);assert.equal(r.provider_account_id,conn.provider_account_id);assert.equal(r.publishing_paused,true);
  assert.equal((await f.pool.query('SELECT binding_version,publishing_paused FROM social_accounts WHERE id=$1',[conn.account_id])).rows[0].binding_version,1);
  await assert.rejects(f.pool.query('UPDATE provider_connections SET provider_account_id=$2 WHERE id=$1',[conn.id,'mock:different']),/immutable/);
  const text=JSON.stringify((await f.pool.query('SELECT metadata FROM audit_events')).rows);assert.equal(text.includes(secret),false);assert.equal(text.includes(row.token_ciphertext),false);
 }finally{await f.close();}
});
test('scope denial and uncertain exchange do not create an account; authorization state is consumed first',async()=>{
 const f=await schedulerFixture();try{
  const s=new ConnectionService(f.pool,vault());
  for(const scenario of ['missing_scope','denied','exchange_timeout']){const a=await s.start(f.principal,session,f.brand,{},randomUUID()),c=await s.complete(f.principal,session,a.attempt.id,a.state,scenario);assert.equal(c.account_id,null);assert.equal(c.state,scenario==='missing_scope'?'limited':'failed');await assert.rejects(()=>s.confirm(f.principal,c.id,{expected_version:c.version,reviewed_identity:true},randomUUID()));await assert.rejects(()=>s.complete(f.principal,session,a.attempt.id,a.state,'success'),{code:'oauth_state_invalid'});}
  assert.equal((await f.pool.query('SELECT account_id FROM provider_connections WHERE account_id IS NOT NULL')).rowCount,0);
 }finally{await f.close();}
});
test('reconnect cannot move immutable account, pending delivery or approval to another provider identity',async()=>{
 const f=await schedulerFixture();try{
  const s=new ConnectionService(f.pool,vault()),{connected:c}=await pair(f,s),item=await f.delivery('success',0,c.account_id!);
  const a=await s.start(f.principal,session,f.brand,{connection_id:c.id},randomUUID()),different=await s.complete(f.principal,session,a.attempt.id,a.state,'other_identity');assert.equal(different.account_id,c.account_id);assert.equal(different.provider_account_id,c.provider_account_id);assert.equal(different.reason,'provider_identity_changed');
  const d=await f.scheduler.get(f.principal,item.delivery.id);assert.equal(d.account_id,c.account_id);assert.equal(d.status,'scheduled');
  const b=await s.start(f.principal,session,f.brand,{connection_id:c.id},randomUUID()),candidate=await s.complete(f.principal,session,b.attempt.id,b.state,'success'),r=await s.confirm(f.principal,c.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID());assert.equal(r.account_id,c.account_id);assert.equal((await f.pool.query('SELECT * FROM provider_connections')).rowCount,1);
 }finally{await f.close();}
});
test('disconnect fences prepared work, clears all credential copies and blocks new approval while preserving in-flight evidence',async()=>{
 const f=await schedulerFixture();try{
  const s=new ConnectionService(f.pool,vault()),{connected:c}=await pair(f,s),item=await f.delivery('success',0,c.account_id!);await f.enable();f.clock.value=new Date(f.at);const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);
  const d=await s.disconnect(f.principal,c.id,{expected_version:c.version},randomUUID());assert.equal(d.state,'disconnected');assert.equal((await f.scheduler.get(f.principal,item.delivery.id)).status,'blocked');assert.equal((await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[c.id])).rows[0].token_ciphertext,null);
  await assert.rejects(()=>f.editorial.approve(f.principal,item.content.id,{expected_version:1,provider:'threads',account_id:c.account_id,local_time:new Date(f.at.getTime()+60000).toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true},randomUUID()),{code:'connection_not_ready'});
  const b=await s.start(f.principal,session,f.brand,{connection_id:c.id},randomUUID()),candidate=await s.complete(f.principal,session,b.attempt.id,b.state,'success'),reconnected=await s.confirm(f.principal,c.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID());assert.equal(reconnected.account_id,c.account_id);assert.equal((await f.scheduler.get(f.principal,item.delivery.id)).status,'blocked');
  const send=await f.delivery('success',2,c.account_id!);await f.enable();f.clock.value=new Date(send.approval.scheduled_at);const claim2=await f.scheduler.claim(randomUUID());assert.ok(claim2);await f.scheduler.savePreparation(claim2,'ready');const begin=await f.scheduler.beginSend(claim2);assert.ok(begin);await s.disconnect(f.principal,c.id,{expected_version:reconnected.version},randomUUID());assert.equal((await f.scheduler.get(f.principal,send.delivery.id)).status,'publishing');
 }finally{await f.close();}
});
test('disconnect during exchange cannot be overwritten by late candidate completion',async()=>{
 const f=await schedulerFixture();try{
  let release!:()=>void,entered!:()=>void;const barrier=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{entered=r;});
  const s=new ConnectionService(f.pool,vault(),{gateway:async(...args)=>{entered();await barrier;return simulateThreads(...args);}}),a=await s.start(f.principal,session,f.brand,{},randomUUID());
  const work=s.complete(f.principal,session,a.attempt.id,a.state,'success');await ready;const current=await s.get(f.principal,a.attempt.connection_id);await s.disconnect(f.principal,current.id,{expected_version:current.version},randomUUID());release();await assert.rejects(()=>work,{code:'connection_changed'});const done=await s.get(f.principal,current.id);assert.equal(done.state,'disconnected');assert.equal(done.candidate,null);
 }finally{await f.close();}
});
