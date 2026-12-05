import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {databaseSnapshot} from '../deploy/production-snapshot.mjs';
import {migrate} from '../packages/database/index.ts';
import {SchedulerService} from '../packages/domain/scheduler.ts';
import {ThreadsWorker} from '../apps/worker/threads.ts';

test('production candidate schema019 preserves 30 historical real Threads snapshots, targets, times and controls through upgrade',async()=>{
 const legacyRoot=resolve('.local/facebook-before'),productionRoot=resolve('.local/facebook-effective');
 const {livePilotFixture}=await import(pathToFileURL(legacyRoot+'/tests/live-pilot-fixture.ts').href),f=await livePilotFixture();
 try{
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n,15);
  const items=[];for(let day=0;day<30;day++)items.push(await f.delivery(day*1440));const ids=items.map(i=>i.delivery.id);
  for(const t of ['live_workspace_controls','live_brand_controls','live_account_controls'])await f.pool.query(`UPDATE ${t} SET paused=false`);
  async function snapshot(root,expected){const c=await f.pool.connect();try{await c.query('BEGIN TRANSACTION READ ONLY');return await databaseSnapshot(c,root,expected);}finally{await c.query('ROLLBACK');c.release();}}
  const production=await import(pathToFileURL(productionRoot+'/packages/database/index.ts').href);await production.migrate(f.pool);
  const before=await snapshot(productionRoot,17),calls=f.calls.length;
  await migrate(f.pool);await migrate(f.pool);
  const after=await snapshot(resolve('.'),19);
  assert.equal(before.content_schedule_sha256,after.content_schedule_sha256);assert.equal(after.threads_pending,30);
  const scheduler=new SchedulerService(f.pool,{mode:'live',enabled:true});
  for(const id of ids){const d=await scheduler.get(f.principal,id);assert.equal(d.status,'scheduled');assert.equal(d.is_mock,false);}
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM threads_operating_permits WHERE media_enabled')).rows[0].n,0);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM threads_media_fetches')).rows[0].n,0);
  assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);
  // Disposable provider fixture only: ensure a historical approved text snapshot is
  // accepted by the candidate worker and produces one send, never a duplicate.
  await f.enable(items[0]);
  const live=new SchedulerService(f.pool,{mode:'live',enabled:true,now:()=>f.clock.value,random:()=>0});
  const worker=new ThreadsWorker(f.pool,f.client,f.vault,f.appId,{scheduler:live,now:()=>f.clock.value});
  assert.equal(await worker.runOnce(),true);assert.equal((await live.get(f.principal,ids[0])).status,'published');
  assert.equal(f.state.published,1);assert.equal(await worker.runOnce(),false);assert.equal(f.state.published,1);
 }finally{await f.close();}
});
