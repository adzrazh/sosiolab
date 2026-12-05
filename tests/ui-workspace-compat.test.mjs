import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {databaseSnapshot} from '../deploy/ui-workspace-guard.mjs';
const root=resolve('.local/ui-workspace-effective');
const module=path=>import(pathToFileURL(root+'/'+path).href);
test('effective schema015 release preserves 30 real Threads snapshots and active controls while read models and private routes work',async()=>{
 const {livePilotFixture}=await module('tests/live-pilot-fixture.ts');const f=await livePilotFixture();
 try{
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n,15);
  for(let day=0;day<30;day++)await f.delivery(day*1440);
  // Fixture only: existing scheduled queues may be enabled; deployment must not require all-paused.
  for(const table of ['live_workspace_controls','live_brand_controls','live_account_controls'])await f.pool.query(`UPDATE ${table} SET paused=false`);
  const snapshot=async()=>{const rows=[];for(const t of ['content_items','content_revisions','approvals','deliveries','jobs','live_workspace_controls','live_brand_controls','live_account_controls'])rows.push((await f.pool.query(`SELECT to_jsonb(t) AS row FROM ${t} t ORDER BY to_jsonb(t)::text`)).rows);return rows;};
  const before=await snapshot(),calls=f.calls.length;
  const c=await f.pool.connect();try{await c.query('BEGIN TRANSACTION READ ONLY');const proof=await databaseSnapshot(c,root);assert.equal(proof.threads_pending,30);assert.equal(proof.schema,'015_instagram_worker.sql');assert.match(proof.content_schedule_sha256,/^[a-f0-9]{64}$/);await c.query('ROLLBACK');}finally{c.release();}
  const {DashboardService}=await module('packages/domain/dashboard.ts');const {PublishingCalendarService}=await module('packages/domain/publishing-calendar.ts');const {InstagramOperationsService}=await module('packages/domain/instagram-operations.ts');
  const overview=await new DashboardService(f.pool).overview(f.principal,f.brand,90);assert.equal(overview.totals.queued,30);assert.equal(overview.platforms.find(p=>p.provider==='threads').queued,30);
  const start=new Date(f.at.getTime()-86400000).toISOString().slice(0,10),end=new Date(f.at.getTime()+32*86400000).toISOString().slice(0,10);
  const calendar=await new PublishingCalendarService(f.pool).read(f.principal,{brand_id:f.brand,from:start,to:end,timezone:'UTC'});assert.equal(calendar.entries.length,30);assert.ok(calendar.entries.every(e=>!e.is_mock&&e.provider==='threads'));
  assert.equal((await new PublishingCalendarService(f.pool).read(f.principal,{brand_id:f.otherBrand,from:start,to:end,timezone:'UTC'})).entries.length,0);
  const ig=await new InstagramOperationsService(f.pool,{configured:false,runtimeEnabled:false}).read(f.principal,f.brand);assert.equal(ig.routine_permission_available,false);assert.equal(ig.accounts.length,0);
  const {buildServer}=await module('apps/web/server/app.ts');const app=await buildServer({pool:f.pool,origin:'http://127.0.0.1:4312',staticRoot:root+'/dist/client'});
  try{for(const url of ['/api/v1/dashboard/overview','/api/v1/publishing-calendar','/api/v1/instagram-publishing/operations'])assert.equal((await app.inject({method:'GET',url})).statusCode,401);for(const url of ['/app/brands/manage','/app/calendar/list','/app/overview'])assert.equal((await app.inject({method:'GET',url})).statusCode,302);}finally{await app.close();}
  assert.deepEqual(await snapshot(),before);assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);
 }finally{await f.close();}
});
