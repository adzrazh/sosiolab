import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import type {InjectOptions} from 'fastify';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {InstagramOperationsService} from '../packages/domain/instagram-operations.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {instagramGateway} from '../packages/providers/instagram-oauth.js';
import {INSTAGRAM_SCOPES} from '../packages/providers/instagram-oauth.js';
import {totpCode} from '../packages/security/totp.js';
import {SchedulerService} from '../packages/domain/scheduler.js';

const denied=(status:number)=>(e:unknown)=>e instanceof Error&&'status' in e&&e.status===status;
test('IG readiness is owner scoped, read-only and never grants routine publication',async t=>{
 const f=await instagramWorkerFixture(),service=new InstagramOperationsService(f.pool,{configured:true,runtimeEnabled:true,appId:f.appId});
 try{
  const item=await f.delivery();await f.ready();await f.evidence(item);
  await f.pool.query('UPDATE instagram_connections SET quota_usage=1,quota_total=100,quota_duration=86400,quota_checked_at=clock_timestamp() WHERE account_id=$1',[f.connection.account_id]);
  const calls=f.calls.length;
  async function snapshot(){const result:unknown[]=[];for(const table of ['social_accounts','instagram_connections','live_account_controls','live_brand_controls','live_workspace_controls','deliveries','approvals','publish_attempts','live_activation_evidence','instagram_publish_checks','threads_operating_permits','threads_operations_status','audit_events'])result.push((await f.pool.query(`SELECT row_to_json(t) AS data FROM ${table} t ORDER BY row_to_json(t)::text`)).rows);return result;}
  const before=await snapshot();
  await t.test('whitelisted evidence and exact backup shown without writes or provider calls',async()=>{
   const r=await service.read(f.principal,f.brand);
   assert.equal(r.infrastructure_ready,true);assert.ok(r.checks.every(v=>v.ok));assert.equal(r.routine_permission_available,true);assert.equal(r.boot_status,'unverified');assert.equal(r.quota_status,'not_checked');
   assert.equal(r.accounts.length,1);const a=r.accounts[0];assert.equal(a.id,f.connection.account_id);assert.equal(a.paused,true);assert.equal(a.connection_ready,true);assert.equal(a.identity_check?.current,true);assert.equal(a.pilot_gate_ready,true);assert.ok(a.pilot_valid_until);assert.equal(a.quota?.usage,1);
   assert.deepEqual(Object.keys(a).sort(),['id','display_name','binding_version','paused','connection_ready','connection_state','connection_checked_at','token_expires_at','missing_scopes','identity_check','quota','pilot_gate_ready','pilot_valid_until','needs_review','routine'].sort());
   assert.equal(/ciphertext|fixture-long|accessToken|subject_id|proof_sha256/.test(JSON.stringify(r)),false);
   assert.equal(f.calls.length,calls);assert.deepEqual(await snapshot(),before);
  });
  await t.test('owner membership, workspace and active brand isolated; mock/Threads excluded',async()=>{
   assert.equal((await service.read(f.principal,f.otherBrand)).accounts.length,0);
   await assert.rejects(service.read({...f.principal,userId:randomUUID()},f.brand),denied(403));
   await assert.rejects(service.read({...f.principal,workspaceId:randomUUID()},f.brand),denied(403));
   await assert.rejects(service.read({type:'ai',principalId:randomUUID(),workspaceId:f.workspace},f.brand),denied(403));
   for(const id of ['',randomUUID(),'bad'])await assert.rejects(service.read(f.principal,id),denied(404));
   await f.pool.query('UPDATE brands SET archived_at=clock_timestamp() WHERE id=$1',[f.otherBrand]);
   await assert.rejects(service.read(f.principal,f.otherBrand),denied(404));
  });
  await t.test('same-age offsite for a different snapshot cannot pass',async()=>{
   await f.pool.query("UPDATE threads_operations_status SET offsite_sha256=$1",['b'.repeat(64)]);
   let r=await service.read(f.principal,f.brand);assert.equal(r.infrastructure_ready,false);assert.equal(r.checks.find(v=>v.code==='offsite')?.ok,false);
   await f.pool.query("UPDATE threads_operations_status SET offsite_sha256=backup_sha256,offsite_backup_at=backup_at-interval '1 second'");
   r=await service.read(f.principal,f.brand);assert.equal(r.checks.find(v=>v.code==='offsite')?.ok,false);
   await f.pool.query('UPDATE threads_operations_status SET offsite_backup_at=backup_at');
  });
  await t.test('fresh Threads/mock heartbeats cannot cover a stale or stopped IG worker',async()=>{
   await f.pool.query("UPDATE worker_heartbeats SET last_heartbeat_at=clock_timestamp()-interval '3 minutes'");
   const threads=new SchedulerService(f.pool,{mode:'live',provider:'threads',enabled:true});await threads.workerHeartbeat(randomUUID(),'idle');await new SchedulerService(f.pool).workerHeartbeat(randomUUID(),'idle');
   let r=await service.read(f.principal,f.brand);assert.equal(r.checks.find(v=>v.code==='worker')?.ok,false);
   await f.pool.query("UPDATE worker_heartbeats SET last_heartbeat_at=clock_timestamp(),state='stopped' WHERE provider='instagram'");
   r=await service.read(f.principal,f.brand);assert.equal(r.checks.find(v=>v.code==='worker')?.ok,false);
   await f.pool.query("UPDATE worker_heartbeats SET last_heartbeat_at=clock_timestamp()+interval '1 minute',state='idle' WHERE provider='instagram' AND NOT is_mock");
   r=await service.read(f.principal,f.brand);assert.equal(r.checks.find(v=>v.code==='worker')?.ok,false);
   await f.ready();
  });
  await t.test('each infrastructure freshness boundary fails closed including future evidence',async()=>{
   const patches:[string,string][]=[['maintenance',"maintenance_at=clock_timestamp()-interval '16 minutes'"],['maintenance',"maintenance_at=clock_timestamp()+interval '1 minute'"],['backup',"backup_at=clock_timestamp()-interval '27 hours'"],['offsite',"offsite_at=clock_timestamp()+interval '1 minute'"],['notification','alert_healthy=false'],['notification',"alert_tested_at=clock_timestamp()-interval '31 days'"],['disk','disk_available_bytes=1073741823']];
   const o=(await f.pool.query('SELECT * FROM threads_operations_status')).rows[0];
   for(const [code,patch] of patches){await f.pool.query('UPDATE threads_operations_status SET '+patch);const r=await service.read(f.principal,f.brand);assert.equal(r.checks.find(v=>v.code===code)?.ok,false,patch);assert.equal(r.infrastructure_ready,false,patch);await f.pool.query('UPDATE threads_operations_status SET maintenance_at=$1,backup_at=$2,offsite_at=$3,alert_tested_at=$4,alert_healthy=$5,disk_available_bytes=$6',[o.maintenance_at,o.backup_at,o.offsite_at,o.alert_tested_at,o.alert_healthy,o.disk_available_bytes]);}
  });
  await t.test('expired token, disconnected access and current binding never appear ready',async()=>{
   const expiry=(await f.pool.query('SELECT token_expires_at FROM instagram_connections')).rows[0].token_expires_at;
   await f.pool.query("UPDATE instagram_connections SET token_expires_at=clock_timestamp()-interval '1 second'");assert.equal((await service.read(f.principal,f.brand)).accounts[0].connection_ready,false);
   await f.pool.query("UPDATE instagram_connections SET token_expires_at=$1,state='reconnect_required'",[expiry]);assert.equal((await service.read(f.principal,f.brand)).accounts[0].connection_ready,false);
   await f.pool.query("UPDATE instagram_connections SET state='limited',granted_scopes='{}'");
   const limited=(await service.read(f.principal,f.brand)).accounts[0];assert.equal(limited.connection_ready,false);assert.equal(limited.missing_scopes.length,2);
   await f.pool.query("UPDATE instagram_connections SET state='connected',granted_scopes=$1",[INSTAGRAM_SCOPES]);
   const otherApp=new InstagramOperationsService(f.pool,{configured:true,runtimeEnabled:false,appId:'123'}),other=await otherApp.read(f.principal,f.brand);assert.equal(other.accounts[0].identity_check,null);assert.equal(other.accounts[0].pilot_gate_ready,false);
   await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp()');
   await f.pool.query(`INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until)
    VALUES($1,$2,$3,$4,2,$5,$6,$5,$7,$8,$9,clock_timestamp(),clock_timestamp()+interval '1 hour')`,[randomUUID(),f.workspace,f.brand,f.connection.account_id,f.providerId,f.subjectId,f.appId,'d'.repeat(64),f.owner]);
   const r=await service.read(f.principal,f.brand);assert.equal(r.accounts[0].identity_check,null);assert.equal(r.accounts[0].pilot_gate_ready,false);
  });
  assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);assert.equal(f.state.created,0);assert.equal(f.state.refreshed,0);
 }finally{await f.close();}
});

test('expired or revoked identity evidence is not represented as a current IG check',async()=>{
 const f=await instagramWorkerFixture();try{
  await f.pool.query(`INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until)
   VALUES($1,$2,$3,$4,1,$5,$6,$5,$7,$8,$9,clock_timestamp()-interval '2 hours',clock_timestamp()-interval '1 hour')`,[randomUUID(),f.workspace,f.brand,f.connection.account_id,f.providerId,f.subjectId,f.appId,'d'.repeat(64),f.owner]);
  const service=new InstagramOperationsService(f.pool,{configured:true,runtimeEnabled:false,appId:f.appId});let r=await service.read(f.principal,f.brand);
  assert.equal(r.accounts[0].identity_check?.current,false);assert.equal(r.accounts[0].pilot_gate_ready,false);assert.equal(r.infrastructure_ready,false);
  await f.pool.query(`INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until)
   VALUES($1,$2,$3,$4,1,$5,$6,$5,$7,$8,$9,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '2 hours')`,[randomUUID(),f.workspace,f.brand,f.connection.account_id,f.providerId,f.subjectId,f.appId,'e'.repeat(64),f.owner]);
  r=await service.read(f.principal,f.brand);assert.equal(r.accounts[0].identity_check?.current,false);
  await f.pool.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp()');r=await service.read(f.principal,f.brand);assert.equal(r.accounts[0].identity_check,null);
 }finally{await f.close();}
});

test('IG operations GET requires owner session and brand, is no-store and makes zero provider requests',async()=>{
 const f=await instagramWorkerFixture(),origin='https://sosiolab.example',password='Fixture-'+randomUUID();
 try{
  await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
  const config={clientId:f.appId,clientSecret:'fixture-only',redirectUri:origin+'/oauth/instagram/callback'};
  const app=await buildServer({pool:f.pool,origin,providerVault:f.vault,instagramOAuth:{...config,client:f.oauth,gateway:instagramGateway(f.oauth,config)}}),jar:Record<string,string>={};
  async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;return r;}
  try{
   const url='/api/v1/instagram-publishing/operations?brand_id='+f.brand,calls=f.calls.length;
   assert.equal((await req({url})).statusCode,401);
   const csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;
   const login=await req({url:'/api/v1/auth/login',method:'POST',headers:{origin,'x-csrf-token':csrf},payload:{email:f.owner+'@example.invalid',password,totp:totpCode(f.secret,Math.floor(Date.now()/30000))}});assert.equal(login.statusCode,200);
   const result=await req({url});assert.equal(result.statusCode,200);assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.json().operations.accounts.length,1);
   assert.equal((await req({url:'/api/v1/instagram-publishing/operations'})).statusCode,404);
   assert.equal((await req({url:url.replace(f.brand,randomUUID())})).statusCode,404);
   assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);assert.equal(f.state.refreshed,0);
  }finally{await app.close();}
 }finally{await f.close();}
});
