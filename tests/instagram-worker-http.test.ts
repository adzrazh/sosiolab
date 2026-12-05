import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import type {InjectOptions} from 'fastify';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {instagramGateway} from '../packages/providers/instagram-oauth.js';
import {runtimeConfig} from '../apps/web/server/runtime-config.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {createPool} from '../packages/database/index.js';
import {totpCode} from '../packages/security/totp.js';
import {resolve} from 'node:path';
test('private IG scheduling routes require owner/CSRF and expose only same-brand IG with publisher disabled',async()=>{
 const f=await instagramWorkerFixture(),origin='http://127.0.0.1:4312',password='Fixture-'+randomUUID(),email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,storageRoot:f.directory,secureCookies:true,providerVault:f.vault,instagramOAuth:{client:f.oauth,clientId:f.appId,redirectUri:'https://sosiolab.example/oauth/instagram/callback',gateway:instagramGateway(f.oauth,{clientId:f.appId,clientSecret:'fixture-secret',redirectUri:'https://sosiolab.example/oauth/instagram/callback'})}});
 const jar:Record<string,string>={};let csrf='';const req=async(o:InjectOptions)=>{const r=await app.inject({...o,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...o.headers}});for(const c of r.cookies){if(c.value)jar[c.name]=c.value;else delete jar[c.name];}return r;};const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
 try{
  assert.equal((await app.inject({url:'/api/v1/instagram-publishing/readiness'})).statusCode,401);
  csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;const login=await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password,totp:totpCode(f.secret,Math.floor(Date.now()/30000))}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
  const ready=await req({url:'/api/v1/instagram-publishing/readiness'});assert.equal(ready.headers['cache-control'],'no-store');assert.deepEqual(ready.json().readiness,{available:true,runtime_enabled:false,format:'image',formats:['image','carousel','reel','story'],new_accounts_paused:true,activation_required:true});
  const w=await req({url:'/api/v1/instagram-publishing/workspace?brand_id='+f.brand});assert.equal(w.statusCode,200);assert.equal(w.json().accounts.length,1);assert.equal(w.json().accounts[0].id,f.connection.account_id);assert.equal(w.body.includes('fixture-long'),false);assert.equal(w.body.includes('image_url'),false);
  const item=await f.delivery(),payload={expected_version:1,provider:'instagram',account_id:f.connection.account_id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',instagram_image_id:f.image.id};
  assert.equal((await req({method:'POST',url:`/api/v1/instagram-publishing/content/${item.content.id}/preflight`,headers:{...headers(),'x-csrf-token':'wrong'},payload})).statusCode,403);
  const check=await req({method:'POST',url:`/api/v1/instagram-publishing/content/${item.content.id}/preflight`,headers:headers(),payload});assert.equal(check.statusCode,200);assert.equal(check.json().preflight.ready,true);
  assert.equal((await req({method:'POST',url:`/api/v1/threads-publishing/deliveries/${item.delivery.id}/cancel`,headers:headers(),payload:{expected_version:item.delivery.version}})).statusCode,503);
  assert.equal((await req({method:'POST',url:'/api/v1/instagram-publishing/controls',headers:headers(),payload:{scope:'account',resource_id:f.connection.account_id,expected_version:1,paused:false}})).statusCode,409);
  assert.equal((await req({url:'/api/v1/instagram-publishing/workspace?brand_id='+randomUUID()})).statusCode,404);
  assert.equal((await app.inject({url:'/provider-media/instagram/'+'a'.repeat(43)+'.jpg'})).statusCode,404);assert.equal(f.state.created,0);assert.equal(f.state.published,0);
 }finally{await app.close();await f.close();}
});
test('runtime publisher is explicitly off and cannot enable without production OAuth and edge clearance',()=>{
 assert.equal(runtimeConfig({}).instagramPublishingEnabled,undefined);
 for(const env of [{SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED:'yes'},{SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED:'true'},{SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED:'true',SOSIOLAB_INSTAGRAM_MEDIA_EDGE_VERIFIED:'true'}])assert.throws(()=>runtimeConfig(env));
});
test('backup55 preserves IG publication proof and revokes identity clearances/capabilities only in scratch',async()=>{
 const f=await instagramWorkerFixture();let scratch:ReturnType<typeof createPool>|undefined;
 try{
  const item=await f.delivery();await f.enable(item);await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');
  const dir=resolve(f.directory,'backup');
  // Use the schema-scoped connection URL, never the Instagram connection UUID.
  const source=new URL(process.env.TEST_DATABASE_URL!);source.searchParams.set('options',`-c search_path=${f.schema}`);
  await createLocalBackup(f.pool,source.toString(),process.env.PG_BIN,dir,f.directory);
  const target=new URL(source);target.pathname='/sosiolab_restore_check';if(target.hostname!=='127.0.0.1'||target.port!=='55439'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid scratch target');
  scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
  const report=await verifyLocalRestore(target.toString(),process.env.PG_BIN,dir,resolve(f.directory,'restored'));assert.deepEqual(report,{tables:55,assets:2});
  assert.equal((await scratch.query('SELECT count(*)::int AS n FROM instagram_publish_results WHERE verified_at IS NOT NULL')).rows[0].n,1);assert.equal((await scratch.query('SELECT count(*)::int AS n FROM instagram_publish_checks WHERE revoked_at IS NULL')).rows[0].n,0);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM instagram_publish_checks WHERE revoked_at IS NULL')).rows[0].n,1);assert.equal((await f.get(item.delivery.id)).status,'published');
 }finally{if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();}
});
