import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {livePilotFixture} from './live-pilot-fixture.js';
import {DashboardService} from '../packages/domain/dashboard.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import type {InjectOptions} from 'fastify';
import {resolve} from 'node:path';

test('dashboard counts only real scoped Threads metadata and reads without side effects',async t=>{
 const f=await livePilotFixture(),service=new DashboardService(f.pool);
 try{
  await t.test('mock accounts/deliveries excluded, paused real account counted, empty brand is zero',async()=>{
   const mock=await f.approve();await new SchedulerService(f.pool).schedule(f.principal,mock.approval.id,mock.request,randomUUID());
   const s=await service.summary(f.principal);assert.equal(s.connected_accounts,1);assert.equal(s.queued_deliveries,0);assert.equal(s.published_deliveries,0);assert.ok(Number.isFinite(Date.parse(s.checked_at)));
   const empty=await service.summary(f.principal,f.otherBrand);assert.equal(empty.connected_accounts,0);assert.equal(empty.queued_deliveries,0);
  });
  await t.test('live scheduled and published totals follow brand; API calls and controls unchanged by reads',async()=>{
   const item=await f.delivery();assert.equal((await service.summary(f.principal,f.brand)).queued_deliveries,1);
   await f.enable(item);await f.worker().runOnce();assert.equal((await f.get(item)).status,'published');
   const controls=await f.scheduler.getControls(f.principal),calls=f.calls.length;
   const s=await service.summary(f.principal);assert.equal(s.published_deliveries,1);assert.equal(s.queued_deliveries,0);assert.equal(s.attention_deliveries,0);
   assert.equal((await service.summary(f.principal,f.otherBrand)).published_deliveries,0);
   assert.deepEqual(await f.scheduler.getControls(f.principal),controls);assert.equal(f.calls.length,calls);
  });
  await t.test('uncertain live delivery counted as attention without changing its result',async()=>{
   const item=await f.delivery(2);await f.evidence(item);f.clock.value=new Date(item.delivery.scheduled_at);f.state.result='timeout';await f.worker().runOnce();
   assert.equal((await f.get(item)).status,'needs_review');const calls=f.calls.length;
   const s=await service.summary(f.principal,f.brand);assert.equal(s.attention_deliveries,1);assert.equal(s.published_deliveries,1);assert.equal(f.calls.length,calls);
  });
  await t.test('expiry and disconnected state exclude credentials; no private metadata in DTO',async()=>{
   await f.pool.query('UPDATE provider_connections SET token_expires_at=clock_timestamp()-interval \'1 minute\' WHERE id=$1',[f.connection.id]);
   const s=await service.summary(f.principal);assert.equal(s.connected_accounts,0);
   assert.deepEqual(Object.keys(s).sort(),['attention_deliveries','checked_at','connected_accounts','published_deliveries','queued_deliveries']);
   await f.pool.query('UPDATE provider_connections SET state=\'reconnect_required\',token_expires_at=clock_timestamp()+interval \'1 day\' WHERE id=$1',[f.connection.id]);
   assert.equal((await service.summary(f.principal)).connected_accounts,0);
  });
  await t.test('owner membership, active brand and workspace boundaries enforced; AI denied',async()=>{
   const denied=(status:number)=>(e:unknown)=>e instanceof Error&&'status' in e&&e.status===status;
   await assert.rejects(service.summary({type:'ai',principalId:randomUUID(),workspaceId:f.workspace}),denied(403));
   await assert.rejects(service.summary({...f.principal,userId:randomUUID()}),denied(403));
   for(const id of ['',randomUUID(),'invalid'])await assert.rejects(service.summary(f.principal,id),denied(404));
   const foreignWorkspace=randomUUID(),foreignBrand=randomUUID();
   await f.pool.query('INSERT INTO workspaces(id,name) VALUES($1,\'Other workspace\')',[foreignWorkspace]);
   await f.pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[f.owner,foreignWorkspace]);
   await f.pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,\'Foreign brand\',\'foreign\')',[foreignBrand,foreignWorkspace]);
   await assert.rejects(service.summary(f.principal,foreignBrand),denied(404));
   const foreign=await service.summary({...f.principal,workspaceId:foreignWorkspace});assert.equal(foreign.published_deliveries,0);assert.equal(foreign.connected_accounts,0);
   await f.pool.query('UPDATE brands SET archived_at=clock_timestamp() WHERE id=$1',[f.brand]);
   await assert.rejects(service.summary(f.principal,f.brand),denied(404));
   assert.equal((await service.summary(f.principal)).published_deliveries,1);
  });
 }finally{await f.close();}
});

test('dashboard HTTP requires owner login, rejects foreign filter and serves a private guide',async()=>{
 const f=await livePilotFixture(),origin='http://127.0.0.1:4310',password='Fixture-'+randomUUID();
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,staticRoot:resolve('dist/client')}),jar:Record<string,string>={};
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;else delete jar[c.name];return r;}
 try{
  assert.equal((await req({method:'GET',url:'/api/v1/dashboard'})).statusCode,401);
  const privateGuide=await req({method:'GET',url:'/app/threads/guide'});assert.equal(privateGuide.statusCode,302);assert.equal(privateGuide.headers.location,'/login');
  const csrf=(await req({method:'GET',url:'/api/v1/auth/csrf'})).json().csrfToken;
  const login=await req({method:'POST',url:'/api/v1/auth/login',headers:{origin,'x-csrf-token':csrf},payload:{email:f.owner+'@example.invalid',password}});assert.equal(login.statusCode,200);
  const result=await req({method:'GET',url:'/api/v1/dashboard'});assert.equal(result.statusCode,200);assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.json().summary.connected_accounts,1);
  for(const id of [randomUUID(),'invalid',''])assert.equal((await req({method:'GET',url:'/api/v1/dashboard?brand_id='+id})).statusCode,404);
  assert.equal((await req({method:'GET',url:'/api/v1/dashboard?brand_id='+f.otherBrand})).json().summary.connected_accounts,0);
  assert.equal((await req({method:'GET',url:'/app/threads/guide'})).statusCode,200);
 }finally{await app.close();await f.close();}
});
