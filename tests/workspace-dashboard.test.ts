import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import type {InjectOptions} from 'fastify';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {DashboardService} from '../packages/domain/dashboard.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {totpCode} from '../packages/security/totp.js';
import {livePilotFixture} from './live-pilot-fixture.js';

test('workspace overview also counts real Threads connections and queued deliveries',async()=>{
 const f=await livePilotFixture();try{
  await f.delivery();const d=await new DashboardService(f.pool).overview(f.principal,f.brand,30);
  assert.equal(d.totals.connected,1);assert.equal(d.totals.queued,1);assert.equal(d.platforms.find(p=>p.provider==='threads')?.connected,1);
  assert.equal(d.platforms.find(p=>p.provider==='instagram')?.connected,0);assert.equal(d.upcoming.length,1);assert.equal(d.upcoming[0].provider,'threads');
  assert.equal(f.state.published,0);
 }finally{await f.close();}
});

test('workspace dashboard counts real IG metadata, isolates brand/owner/workspace, bounds period and never mutates',async t=>{
 const f=await instagramWorkerFixture(),service=new DashboardService(f.pool);
 try{
  const item=await f.delivery();await f.enable(item);f.state.result='proof_timeout';await f.worker().runOnce();
  const calls=f.calls.length;
  async function snapshot(){const all=[];for(const table of ['social_accounts','instagram_connections','approvals','deliveries','jobs','publish_attempts','instagram_operating_permits','live_account_controls','audit_events'])all.push((await f.pool.query(`SELECT row_to_json(t) AS v FROM ${table} t ORDER BY row_to_json(t)::text`)).rows);return all;}
  const before=await snapshot();
  await t.test('IG included; mock accounts and other brands excluded; chart has a day for each date',async()=>{
   const d=await service.overview(f.principal,f.brand,7);assert.equal(d.totals.connected,1);assert.equal(d.totals.attention,1);assert.equal(d.totals.queued,0);
   assert.equal(d.accounts.length,1);assert.equal(d.accounts[0].id,f.connection.account_id);assert.equal(d.accounts[0].paused,false);
   assert.equal(d.platforms.find(p=>p.provider==='instagram')?.connected,1);assert.equal(d.platforms.find(p=>p.provider==='threads')?.connected,0);
   assert.equal(d.priorities[0].id,item.delivery.id);assert.equal(d.priorities[0].status,'needs_review');assert.equal(d.activity.length,7);
   assert.equal(d.timezone,'Asia/Jakarta');assert.equal((await service.overview(f.principal,f.otherBrand)).totals.connected,0);
   assert.equal((await service.overview(f.principal,undefined,90)).activity.length,90);
   assert.deepEqual(Object.keys(d.accounts[0]).sort(),['id','brand_id','provider','display_name','paused','connected'].sort());
   assert.equal(/ciphertext|fixture-long|access_token|subject_id|proof_sha256|token_expires_at/.test(JSON.stringify(d)),false);
   assert.equal(f.calls.length,calls);assert.deepEqual(await snapshot(),before);
  });
  await t.test('expiry and missing scopes are disconnected; invalid periods and foreign brands rejected',async()=>{
   await f.pool.query("UPDATE instagram_connections SET token_expires_at=clock_timestamp()-interval '1 day'");assert.equal((await service.overview(f.principal,f.brand)).totals.connected,0);
   await f.pool.query("UPDATE instagram_connections SET state='reconnect_required',token_expires_at=clock_timestamp()+interval '1 day',granted_scopes=ARRAY['instagram_business_basic']");assert.equal((await service.overview(f.principal,f.brand)).totals.connected,0);
   const denied=(status:number)=>(e:unknown)=>e instanceof Error&&'status' in e&&e.status===status;
   await assert.rejects(service.overview({type:'ai',principalId:randomUUID(),workspaceId:f.workspace},f.brand),denied(403));
   await assert.rejects(service.overview({...f.principal,workspaceId:randomUUID()}),denied(403));
   for(const brand of ['',randomUUID(),'bad'])await assert.rejects(service.overview(f.principal,brand),denied(404));
   for(const period of [0,6,8,91,NaN,Infinity,7.1])await assert.rejects(service.overview(f.principal,f.brand,period),denied(422));
   await f.pool.query('UPDATE brands SET archived_at=clock_timestamp() WHERE id=$1',[f.otherBrand]);await assert.rejects(service.overview(f.principal,f.otherBrand),denied(404));
  });
 }finally{await f.close();}
});
test('workspace dashboard HTTP is private, read-only and no-store; legacy summary contract remains available',async()=>{
 const f=await instagramWorkerFixture(),origin='http://127.0.0.1:4312',password='Fixture-'+randomUUID();
 try{
  await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
  const app=await buildServer({pool:f.pool,origin,providerVault:f.vault}),jar:Record<string,string>={};
  async function req(o:InjectOptions){const r=await app.inject({...o,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...o.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;return r;}
  try{
   const url='/api/v1/dashboard/overview?brand_id='+f.brand+'&days=30';assert.equal((await req({url})).statusCode,401);
   const csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;assert.equal((await req({url:'/api/v1/auth/login',method:'POST',headers:{origin,'x-csrf-token':csrf},payload:{email:f.owner+'@example.invalid',password,totp:totpCode(f.secret,Math.floor(Date.now()/30000))}})).statusCode,200);
   const r=await req({url});assert.equal(r.statusCode,200);assert.equal(r.headers['cache-control'],'no-store');assert.equal(r.json().overview.period_days,30);
   assert.equal((await req({url:url.replace(f.brand,randomUUID())})).statusCode,404);assert.equal((await req({url:url.replace('days=30','days=wrong')})).statusCode,422);
   assert.equal((await req({url:'/api/v1/dashboard'})).statusCode,200);assert.equal(f.state.created,0);assert.equal(f.state.published,0);
  }finally{await app.close();}
 }finally{await f.close();}
});
