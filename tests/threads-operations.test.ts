import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {livePilotFixture} from './live-pilot-fixture.js';
import {ThreadsOperations} from '../packages/domain/threads-operations.js';
import {ThreadsMaintenance,type OperationAlert} from '../apps/worker/threads-maintenance.js';
import {ConnectionService} from '../packages/domain/connections.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {newTotpSecret,totpCode} from '../packages/security/totp.js';
import {operationMessage,telegramAlertSender} from '../packages/providers/operation-notification.js';
import {ThreadsOAuthFailure} from '../packages/providers/threads-oauth-diagnostics.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import type {InjectOptions} from 'fastify';
import {mkdir,rm} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {createPool} from '../packages/database/index.js';

async function fixture(){
 const f=await livePilotFixture(),ops=new ThreadsOperations(f.pool),secret=newTotpSecret(),now=new Date(Date.now()-60000);
 await enrollOwnerMfa(f.pool,f.vault,f.owner,f.workspace,secret,totpCode(secret,Math.floor(now.getTime()/30000)),now);
 async function ready(at=new Date()){
  await f.pool.query(`INSERT INTO threads_operations_status(workspace_id,maintenance_at,backup_at,backup_sha256,offsite_at,offsite_backup_at,offsite_sha256,alert_tested_at,alert_healthy,disk_available_bytes)
   VALUES($1,$2,$2,$3,$2,$2,$3,$2,true,2147483648) ON CONFLICT(workspace_id) DO UPDATE SET maintenance_at=$2,backup_at=$2,offsite_at=$2,offsite_backup_at=$2,alert_tested_at=$2,alert_healthy=true`,[f.workspace,at,'a'.repeat(64)]);
  await f.scheduler.workerHeartbeat(randomUUID(),'idle');
  await f.pool.query('UPDATE worker_heartbeats SET last_heartbeat_at=$2 WHERE workspace_id=$1',[f.workspace,at]);
 }
 const input={expected_binding_version:1,expected_operation_version:0,reviewed_account:true,no_other_publisher:true};
 return {...f,ops,ready,input,secret};
}

test('media extension requires a separate owner declaration and leaves old text permit and all pause controls intact',async()=>{
 const f=await fixture();try{
  await f.ready();const first=await f.ops.permit(f.principal,f.connection.account_id!,f.input,randomUUID());
  let status=await f.ops.status(f.principal,f.brand);assert.equal(status.accounts[0].permit.media_enabled,false);
  const input={...f.input,expected_operation_version:status.accounts[0].operation_version,reviewed_media:true};
  const key=randomUUID(),next=await f.ops.permit(f.principal,f.connection.account_id!,input,key);assert.notEqual(next.id,first.id);assert.deepEqual(await f.ops.permit(f.principal,f.connection.account_id!,input,key),next);
  status=await f.ops.status(f.principal,f.brand);assert.equal(status.accounts[0].permit.media_enabled,true);assert.equal(status.accounts[0].publishing_paused,true);
  assert.equal((await f.pool.query('SELECT media_enabled FROM threads_operating_permits WHERE id=$1',[first.id])).rows[0].media_enabled,false);
  await f.ops.revoke(f.principal,f.connection.account_id!);assert.equal((await f.pool.query('SELECT 1 FROM threads_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
 }finally{await f.close();}
});
test('routine permit is owner/MFA/identity bound, defaults paused and preserves per-post snapshots',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.ops.permit(f.principal,f.connection.account_id!,f.input,randomUUID()),{code:'threads_operations_not_ready'});
  await f.ready();
  await assert.rejects(f.ops.permit({...f.principal,type:'ai',principalId:randomUUID()},f.connection.account_id!,f.input,randomUUID()));
  await assert.rejects(f.ops.permit(f.principal,f.connection.account_id!,{...f.input,expected_binding_version:2},randomUUID()));
  await assert.rejects(f.ops.permit(f.principal,randomUUID(),f.input,randomUUID()));
  await assert.rejects(f.ops.permit(f.principal,f.connection.account_id!,{...f.input,no_other_publisher:false},randomUUID()));
  const key=randomUUID(),permit=await f.ops.permit(f.principal,f.connection.account_id!,f.input,key);
  assert.equal((await f.ops.permit(f.principal,f.connection.account_id!,f.input,key)).id,permit.id);
  assert.equal((await f.connections.get(f.principal,f.connection.id)).publishing_paused,true);
  const first=await f.delivery(),second=await f.delivery(1);
  for(const scope of ['workspace','brand','account'] as const)await f.control(scope,false);
  f.clock.value=f.at;await f.ready(f.at);await f.worker().runOnce();assert.equal((await f.get(first)).status,'published');
  f.clock.value=new Date(f.at.getTime()+60000);await f.ready(f.clock.value);await f.worker().runOnce();assert.equal((await f.get(second)).status,'published');
  assert.equal(f.state.published,2);assert.equal((await f.pool.query('SELECT * FROM live_activation_evidence')).rowCount,0);
  await assert.rejects(f.pool.query('UPDATE threads_operating_permits SET valid_until=valid_until+interval \'1 day\' WHERE id=$1',[permit.id]));
 }finally{await f.close();}
});
test('routine gate fails closed on stale offsite, failed notification, fence, expiry and revocation before send',async()=>{
 for(const cause of ['offsite','notification','fence','expiry','revoke','edit'] as const){const f=await fixture();try{
  await f.ready();await f.ops.permit(f.principal,f.connection.account_id!,f.input,randomUUID());const item=await f.delivery();
  for(const scope of ['workspace','brand','account'] as const)await f.control(scope,false);
  f.clock.value=f.at;await f.ready(f.at);
  await f.worker(async stage=>{if(stage!=='before_send')return;
   if(cause==='offsite')await f.pool.query('UPDATE threads_operations_status SET offsite_backup_at=NULL');
   if(cause==='notification')await f.pool.query('UPDATE threads_operations_status SET alert_healthy=false');
   if(cause==='fence')await f.pool.query("UPDATE threads_account_clearances SET disposition='fenced',checked_at=$1",[new Date(f.at.getTime()-901000)]);
   if(cause==='expiry')f.clock.value=new Date(f.at.getTime()+31*86400000);
   if(cause==='revoke')await f.ops.revoke(f.principal,f.connection.account_id!);
   if(cause==='edit')await f.pool.query("UPDATE approvals SET invalidated_at=clock_timestamp(),invalidation_reason='fixture' WHERE id=$1",[item.approval.id]);
  }).runOnce();
  assert.equal(f.state.published,0,cause);assert.equal((await f.get(item)).attempts.length,0,cause);
 }finally{await f.close();}}
});
test('pilot account cannot self-declare away the legacy publisher fence',async()=>{
 const f=await fixture();try{await f.ready();const item=await f.delivery();await f.evidence(item);await assert.rejects(f.ops.permit(f.principal,f.connection.account_id!,f.input,randomUUID()));}finally{await f.close();}
});
test('maintenance dedupes notifications, emits recovery, and keeps paused accounts paused',async()=>{
 const f=await fixture(),sent:OperationAlert[]=[];try{
  const maintenance=new ThreadsMaintenance(f.pool,f.connections,async a=>{sent.push(a);return true;},()=>f.clock.value);
  await maintenance.tick({diskAvailable:2*1024**3});const initial=sent.length;assert.ok(initial>=3);
  await maintenance.tick({diskAvailable:2*1024**3});assert.equal(sent.length,initial);
  await f.ready();await maintenance.tick({diskAvailable:2*1024**3});assert.ok(sent.some(a=>a.code==='backup_stale'&&!a.active));
  assert.equal((await f.connections.get(f.principal,f.connection.id)).publishing_paused,true);
  assert.equal(f.state.published,0);assert.equal(f.calls.filter(p=>p.endsWith('/threads_publish')).length,0);
 }finally{await f.close();}
});
test('notification retries are bounded, redacted and do not require a publishing principal',async()=>{
 const f=await fixture();try{
  let calls=0;const maintenance=new ThreadsMaintenance(f.pool,f.connections,async()=>{calls++;throw new Error('fixture-private-secret');},()=>f.clock.value);
  for(let i=0;i<7;i++){await maintenance.tick({diskAvailable:2*1024**3});f.clock.value=new Date(f.clock.value.getTime()+901000);}
  const alerts=(await f.pool.query('SELECT * FROM threads_operation_alerts')).rows;assert.ok(alerts.every(a=>a.attempts===5));assert.equal(calls,alerts.length*5);
  assert.equal((await f.pool.query('SELECT alert_healthy FROM threads_operations_status')).rows[0].alert_healthy,false);
  assert.equal(JSON.stringify((await f.pool.query('SELECT metadata FROM audit_events')).rows).includes('fixture-private-secret'),false);
 }finally{await f.close();}
});
test('manual refresh and maintenance serialize, preserve valid token on transient failure and defer for cadence',async()=>{
 const f=await fixture();try{
  let count=0;
  const connections=new ConnectionService(f.pool,f.vault,{mode:'live',now:()=>f.clock.value,liveGateway:{...f.gateway,
   refreshStatus:(_id,plain)=>({ready:plain!=='fixture-refreshed',available_at:null,reason:plain==='fixture-refreshed'?'too_soon':'ready'}),
   refresh:async id=>{count++;return {providerId:id,name:'Fixture',username:'fixture',scopes:['threads_basic','threads_content_publish'],token:'fixture-refreshed',expiresAt:new Date(f.clock.value.getTime()+60*86400000)};}}});
  const original=await connections.get(f.principal,f.connection.id);
  const results=await Promise.allSettled([connections.refresh(f.principal,original.id,{expected_version:original.version},randomUUID()),connections.maintain()]);
  assert.equal(count,1);assert.ok(results.some(r=>r.status==='fulfilled'));await connections.maintain();assert.equal(count,1);
  assert.equal((await connections.get(f.principal,original.id)).publishing_paused,true);
 }finally{await f.close();}
});
test('notification transport sends fixed safe metadata and never follows redirects or exposes errors',async()=>{
 const token='123456:abcdefghijklmnopqrstuvwxyz',alert={code:'worker_stale',resource_id:randomUUID(),active:true,revision:1};
 const message=operationMessage(alert);assert.ok(!message.includes(token));assert.throws(()=>operationMessage({...alert,code:'arbitrary_secret'}));
 const send=telegramAlertSender({token,chatId:'123'},async(_url,init)=>{assert.equal(init?.redirect,'error');assert.ok((init?.body as string).includes('heartbeat'));assert.equal((init?.body as string).includes(token),false);return new Response('{"ok":true}');});
 assert.equal(await send(alert),true);assert.equal(await telegramAlertSender({token,chatId:'123'},async()=>{throw new Error(token);})(alert),false);
});
test('refresh transient failure retains encrypted access and respects retry cadence; definitive errors require reconnect',async()=>{
 for(const definitive of [false,true]){const f=await fixture();try{
  let calls=0;const service=new ConnectionService(f.pool,f.vault,{mode:'live',now:()=>f.clock.value,liveGateway:{...f.gateway,refreshStatus:()=>({ready:true,available_at:null,reason:'ready'}),refresh:async()=>{calls++;if(definitive)throw new ThreadsOAuthFailure('refresh','authentication');throw new Error('fixture-private-http');}}});
  const before=(await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[f.connection.id])).rows[0].token_ciphertext;
  await service.maintain();const after=(await f.pool.query('SELECT * FROM provider_connections WHERE id=$1',[f.connection.id])).rows[0];
  assert.equal(after.state,definitive?'reconnect_required':'connected');assert.equal(after.token_ciphertext,definitive?null:before);
  await service.maintain();assert.equal(calls,1);assert.equal(f.state.published,0);
 }finally{await f.close();}}
});
test('permit replay cannot revive revoked access; status and new routes enforce session/CSRF and never expose credentials',async()=>{
 const f=await fixture(),origin='https://fixture.invalid',password='Fixture-'+randomUUID();
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;
 const app=await buildServer({pool:f.pool,origin,providerVault:f.vault,threadsOAuth:{client:f.client,clientId:f.appId,redirectUri:origin+'/oauth/threads/callback',gateway:f.gateway},threadsPublishingEnabled:true});
 const jar:Record<string,string>={};let csrf='';
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;else delete jar[c.name];return r;}
 const headers=(key=randomUUID())=>({origin,'x-csrf-token':csrf,'idempotency-key':key});
 try{
  const url='/api/v1/threads-publishing/accounts/'+f.connection.account_id+'/permit';
  assert.equal((await req({url:'/api/v1/threads-publishing/operations?brand_id='+f.brand})).statusCode,401);
  assert.equal((await req({method:'POST',url,payload:f.input})).statusCode,403);
  csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;csrf=(await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password,totp:totpCode(f.secret,Math.floor(Date.now()/30000))}})).json().csrfToken;
  assert.equal((await req({method:'POST',url,payload:f.input})).statusCode,403);await f.ready();
  const key=randomUUID(),created=await req({method:'POST',url,headers:headers(key),payload:f.input});assert.equal(created.statusCode,200);
  const status=await req({url:'/api/v1/threads-publishing/operations?brand_id='+f.brand});assert.equal(status.statusCode,200);for(const forbidden of ['token_ciphertext','fixture-long','fixture-secret','fixture-code'])assert.equal(status.body.includes(forbidden),false);
  await f.ops.revoke(f.principal,f.connection.account_id!);
  const replay=await req({method:'POST',url,headers:headers(key),payload:f.input});assert.equal(replay.statusCode,200);assert.equal(replay.json().permit.id,created.json().permit.id);
  assert.equal((await f.pool.query('SELECT 1 FROM threads_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
  await assert.rejects(f.ops.permit(f.principal,f.connection.account_id!,f.input,randomUUID()));
  assert.equal((await req({url:'/api/v1/threads-publishing/operations?brand_id='+randomUUID()})).statusCode,404);
  const item=await f.delivery();const resultUrl=`/api/v1/threads-publishing/deliveries/${item.delivery.id}/result`;assert.equal((await req({url:resultUrl})).statusCode,409);
  await f.enable(item);await f.worker().runOnce();
  f.client.publication=async()=>({ok:true,value:{id:'900000001',owner_id:f.providerId,username:'fixture_threads',text:'Teks fixture yang telah disetujui.',permalink:'https://www.threads.com/@fixture_threads/post/FIX1',timestamp:f.at.toISOString()}});
  const result=await req({url:resultUrl});assert.equal(result.statusCode,200);assert.equal(result.json().result.permalink,'https://www.threads.com/@fixture_threads/post/FIX1');
  f.client.publication=async()=>({ok:true,value:{id:'900000001',owner_id:'123',username:'fixture_threads',text:'Teks fixture yang telah disetujui.',permalink:'https://www.threads.com/@fixture_threads/post/FIX1',timestamp:f.at.toISOString()}});
  assert.equal((await req({url:resultUrl})).statusCode,409);assert.equal(f.state.published,1);assert.equal((await f.get(item)).status,'published');
  assert.equal((await req({method:'POST',url:'/api/v1/threads-publishing/notifications/test',headers:headers(),payload:{chat_id:'forged'}})).statusCode,422);
 }finally{await app.close();await f.close();}
});
test('restore verifies all 57 tables and preserves published history while revoking routine permits and credentials only in scratch',async()=>{
 const f=await fixture(),directory=resolve('.local/test-operations-backup-'+randomUUID());let target:ReturnType<typeof createPool>|undefined;
 try{
  await f.ready();await f.ops.permit(f.principal,f.connection.account_id!,f.input,randomUUID());const item=await f.delivery();
  for(const scope of ['workspace','brand','account'] as const)await f.control(scope,false);f.clock.value=f.at;await f.ready(f.at);await f.worker().runOnce();
  assert.equal((await f.get(item)).status,'published');
  const source=new URL(process.env.TEST_DATABASE_URL!);source.searchParams.set('options',`-c search_path=${f.schema}`);
  await mkdir(directory,{recursive:true});await createLocalBackup(f.pool,source.toString(),process.env.PG_BIN,directory,resolve('.local/media'));
  const restore=new URL(source);restore.pathname='/sosiolab_restore_check';
  assert.equal(restore.hostname,'127.0.0.1');assert.equal(restore.port,'55439');assert.equal(restore.pathname,'/sosiolab_restore_check');
  // The test DB public schema predates the app schema; clear only the disposable local scratch namespace.
  target=createPool(restore.toString());await target.query('DROP SCHEMA public CASCADE');await target.query('CREATE SCHEMA public');
  const checked=await verifyLocalRestore(restore.toString(),process.env.PG_BIN,directory,resolve(directory,'restored-media'));assert.equal(checked.tables,57);
  assert.equal((await target.query('SELECT status,remote_id FROM deliveries WHERE id=$1',[item.delivery.id])).rows[0].remote_id,'900000001');
  assert.equal((await target.query('SELECT 1 FROM publish_attempts')).rowCount,1);
  assert.equal((await target.query('SELECT 1 FROM threads_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
  assert.equal((await target.query('SELECT 1 FROM owner_mfa')).rowCount,0);
  assert.equal((await target.query('SELECT 1 FROM provider_connections WHERE token_ciphertext IS NOT NULL')).rowCount,0);
  assert.equal((await target.query('SELECT 1 FROM social_accounts WHERE NOT publishing_paused')).rowCount,0);
  assert.equal((await target.query('SELECT 1 FROM threads_operations_status WHERE alert_tested_at IS NOT NULL OR maintenance_at IS NOT NULL')).rowCount,0);
  assert.equal((await f.pool.query('SELECT 1 FROM owner_mfa')).rowCount,1);
  assert.equal((await f.pool.query('SELECT 1 FROM threads_operating_permits WHERE revoked_at IS NULL')).rowCount,1);
  assert.equal((await f.connections.get(f.principal,f.connection.id)).state,'connected');
 }finally{
  if(target){await target.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await target.end();}
  await f.close();assert.equal(dirname(directory),resolve('.local'));await rm(directory,{recursive:true,force:true});
 }
});
