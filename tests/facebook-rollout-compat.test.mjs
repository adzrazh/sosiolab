import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes,randomUUID} from 'node:crypto';
import {databaseSnapshot} from '../deploy/facebook-guard.mjs';
const root=resolve('.local/facebook-effective'),module=path=>import(pathToFileURL(root+'/'+path).href);
test('effective production Facebook overlay retains legacy scheduler/IG handlers and 30 active Threads snapshots; only new Page is paused',async()=>{
 const manifest=JSON.parse(await readFile('.local/facebook-package/facebook-manifest.json','utf8'));
 for(const name of ['packages/domain/scheduler.ts','apps/worker/threads.ts','apps/worker/instagram.ts','packages/domain/instagram-connections.ts','packages/domain/instagram-operations.ts','packages/domain/threads-operations.ts'])assert.equal(name in manifest.new_hashes,false);
 const beforeRoot=resolve('.local/facebook-before'),{livePilotFixture}=await import(pathToFileURL(beforeRoot+'/tests/live-pilot-fixture.ts').href),f=await livePilotFixture();
 try{
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n,15);for(let day=0;day<30;day++)await f.delivery(day*1440);
  for(const table of ['live_workspace_controls','live_brand_controls','live_account_controls'])await f.pool.query(`UPDATE ${table} SET paused=false`);
  async function proof(dir=root,count=17){const c=await f.pool.connect();try{await c.query('BEGIN TRANSACTION READ ONLY');const r=await databaseSnapshot(c,dir,count);await c.query('ROLLBACK');return r;}finally{c.release();}}
  const before=await proof(beforeRoot,15);assert.equal(before.threads_pending,30);const calls=f.calls.length;
  const {migrate}=await module('packages/database/index.ts');await migrate(f.pool);assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n,17);
  const {InstagramOperationsService}=await module('packages/domain/instagram-operations.ts');assert.equal((await new InstagramOperationsService(f.pool,{configured:false,runtimeEnabled:false}).read(f.principal,f.brand)).routine_permission_available,false);
  const {FacebookConnectionService}=await module('packages/domain/facebook-connections.ts'),{facebookProvider}=await module('tests/facebook-fixture.ts'),{TokenVault}=await module('packages/security/token-vault.ts'),provider=facebookProvider(),vault=new TokenVault(new Map([['facebook-fixture',randomBytes(32)]]),'facebook-fixture'),service=new FacebookConnectionService(f.pool,vault,{gateway:provider.gateway});
  const {buildServer}=await module('apps/web/server/app.ts'),app=await buildServer({pool:f.pool,origin:'https://fixture.invalid',providerVault:f.vault});
  try{for(const url of ['/api/v1/facebook/readiness','/api/v1/facebook/connections','/api/v1/publishing-calendar'])assert.equal((await app.inject({url})).statusCode,401);assert.equal((await app.inject({url:'/app/accounts/facebook'})).statusCode,302);assert.equal((await app.inject({url:'/oauth/facebook/callback'})).statusCode,404);}finally{await app.close();}
  const after=await proof();assert.equal(after.content_schedule_sha256,before.content_schedule_sha256);
  const session='a'.repeat(64),s=await service.start(f.principal,session,f.brand,{},randomUUID()),r=await service.complete(f.principal,session,s.attempt.id,s.state,'fixture'),connected=await service.mutate(f.principal,r.id,{expected_version:r.version,candidate_id:r.candidates[0].id,reviewed_identity:true},randomUUID(),'confirm');
  assert.equal(connected.publishing_paused,true);assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM deliveries WHERE provider='threads' AND status='scheduled'")).rows[0].n,30);assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM instagram_operating_permits')).rows[0].n,0);
 }finally{await f.close();}
});
