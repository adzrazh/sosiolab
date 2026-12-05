import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {PilotActivation,type PilotTarget} from '../packages/domain/pilot-activation.js';
import {livePilotFixture} from './live-pilot-fixture.js';
const proof={backup_sha256:'a'.repeat(64),fence_sha256:'b'.repeat(64),offsite_verified:true,legacy_fenced:true};
async function fixture(){
 const f=await livePilotFixture(),item=await f.delivery();
 await f.pool.query('INSERT INTO owner_mfa(user_id,workspace_id,secret_ciphertext,last_step) VALUES($1,$2,$3,1)',[f.owner,f.workspace,f.vault.seal({workspaceId:f.workspace,userId:f.owner,purpose:'owner_totp'},'JBSWY3DPEHPK3PXP')]);
 const service=new PilotActivation(f.pool),target:PilotTarget={brand_id:f.brand,content_id:item.content.id,provider_account_id:f.providerId,revision:1,scheduled_at:item.delivery.scheduled_at,text_sha256:createHash('sha256').update('Teks fixture yang telah disetujui.').digest('hex')};
 return {...f,item,service,target};
}
test('pilot inspection is read-only; exact proof activates one approval through shared controls and is replay safe',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
  assert.equal(f.state.created+f.state.published,0);assert.equal((await f.scheduler.getControls(f.principal))[0].paused,true);
  await f.service.activate(f.principal,plan,proof);await f.service.activate(f.principal,plan,proof);
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,1);
  assert.equal((await f.scheduler.getControls(f.principal)).find(c=>c.resource_id===f.connection.account_id)!.paused,false);
  assert.equal((await f.scheduler.getControls(f.principal)).find(c=>c.resource_id===f.otherBrand)!.paused,true);
  assert.equal(f.state.created+f.state.published,0);
  f.clock.value=new Date(f.item.delivery.scheduled_at);await f.worker().runOnce();assert.equal(f.state.published,1);
 }finally{await f.close();}
});
test('pilot rejects wrong owner, target, text, time, missing MFA and unverified external receipts',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.service.inspect({type:'ai',principalId:randomUUID(),workspaceId:f.workspace},f.target));
  for(const change of [{brand_id:f.otherBrand},{provider_account_id:'999'},{text_sha256:'c'.repeat(64)},{revision:2},{scheduled_at:new Date(Date.now()-1000).toISOString()}])await assert.rejects(f.service.inspect(f.principal,{...f.target,...change}));
  const plan=await f.service.inspect(f.principal,f.target);
  for(const change of [{legacy_fenced:false},{offsite_verified:false},{backup_sha256:''},{fence_sha256:''}])await assert.rejects(f.service.activate(f.principal,plan,{...proof,...change}));
  await assert.rejects(f.service.activate(f.principal,{...plan,snapshot_hash:'d'.repeat(64)},proof));
  await f.pool.query('DELETE FROM owner_mfa WHERE user_id=$1',[f.owner]);await assert.rejects(f.service.inspect(f.principal,f.target));
  assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);assert.equal(f.state.published,0);
 }finally{await f.close();}
});
test('pilot stale approval fails closed; stop revokes immutable evidence and blocks replay',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);await f.service.activate(f.principal,plan,proof);
  await assert.rejects(f.service.activate(f.principal,plan,{...proof,backup_sha256:'c'.repeat(64)}));
  await f.service.stop(f.principal,plan);const controls=await f.scheduler.getControls(f.principal);assert.equal(controls[0].emergency_stop,true);assert.equal(controls[0].paused,true);
  assert.equal((await f.pool.query('SELECT 1 FROM workspaces WHERE NOT publishing_paused UNION ALL SELECT 1 FROM brands WHERE NOT publishing_paused UNION ALL SELECT 1 FROM social_accounts WHERE NOT publishing_paused')).rowCount,0);
  await assert.rejects(f.service.activate(f.principal,plan,proof));
  f.clock.value=new Date(f.item.delivery.scheduled_at);await f.worker().runOnce();assert.equal(f.state.published,0);
  await f.pool.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='fixture' WHERE id=$1",[plan.approval_id]);await assert.rejects(f.service.inspect(f.principal,f.target));
 }finally{await f.close();}
});
test('pilot disconnected target cannot receive activation evidence',async()=>{
 const f=await fixture();try{
  const plan=await f.service.inspect(f.principal,f.target);
  await f.pool.query("UPDATE provider_connections SET state='reconnect_required' WHERE id=$1",[f.connection.id]);
  await assert.rejects(f.service.activate(f.principal,plan,proof));assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
 }finally{await f.close();}
});
