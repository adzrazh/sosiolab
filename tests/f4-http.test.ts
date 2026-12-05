import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import type {InjectOptions} from 'fastify';
import {schedulerFixture} from './scheduler-fixture.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
test('Threads simulation HTTP preserves owner/session CSRF boundary and never returns state, ciphertext or token',async t=>{
 const f=await schedulerFixture(),origin='http://127.0.0.1:4310',password='Fixture-'+randomUUID(),email=`${f.owner}@example.invalid`;
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,providerVault:new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture')});
 const jar:Record<string,string>={};let csrf='';
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>`${k}=${v}`).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;else delete jar[c.name];return r;}
 const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
 async function login(){csrf=(await req({method:'GET',url:'/api/v1/auth/csrf'})).json().csrfToken;const r=await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(r.statusCode,200);csrf=r.json().csrfToken;}
 let attempt='',connection='',version=0;
 try{
  await t.test('private reads/mutations require owner session and CSRF, live callback does not exist',async()=>{
   for(const url of ['/api/v1/connections','/api/v1/connections/readiness'])assert.equal((await req({method:'GET',url})).statusCode,401);
   await login();assert.equal((await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/threads/simulations`,headers:{origin},payload:{}})).statusCode,403);
   assert.equal((await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/threads/simulations`,headers:{...headers(),origin:'https://foreign.invalid'},payload:{}})).statusCode,403);
   assert.equal((await req({method:'GET',url:'/oauth/threads/callback?code=fixture&state=fixture'})).statusCode,404);
   const r=await req({method:'GET',url:'/api/v1/connections/readiness'});assert.equal(r.json().readiness.live_ready,false);assert.equal(r.json().readiness.simulation_ready,true);assert.equal(r.headers['cache-control'],'no-store');
  });
  await t.test('start stores raw state only in path scoped HttpOnly cookie, complete consumes it, confirm requires explicit review',async()=>{
   const start=await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/threads/simulations`,headers:headers(),payload:{}});assert.equal(start.statusCode,201);attempt=start.json().attempt.id;connection=start.json().attempt.connection_id;
   const stateCookie=start.cookies.find(c=>c.name.startsWith('sosiolab_threads_'))!;assert.ok(stateCookie.httpOnly);assert.equal(stateCookie.path,`/api/v1/connections/threads/simulations/${attempt}/complete`);assert.equal(start.body.includes(stateCookie.value),false);
   const complete=await req({method:'POST',url:`/api/v1/connections/threads/simulations/${attempt}/complete`,headers:headers(),payload:{scenario:'success'}});assert.equal(complete.statusCode,200);assert.equal(complete.json().connection.state,'awaiting_confirmation');version=complete.json().connection.version;
   assert.equal((await req({method:'POST',url:`/api/v1/connections/threads/simulations/${attempt}/complete`,headers:headers(),payload:{scenario:'success'}})).statusCode,403);
   assert.equal((await req({method:'POST',url:`/api/v1/connections/${connection}/confirm`,headers:headers(),payload:{expected_version:version,reviewed_identity:false}})).statusCode,422);
   const confirm=await req({method:'POST',url:`/api/v1/connections/${connection}/confirm`,headers:headers(),payload:{expected_version:version,reviewed_identity:true}});assert.equal(confirm.statusCode,200);assert.equal(confirm.json().connection.publishing_paused,true);version=confirm.json().connection.version;
   assert.equal((await req({method:'POST',url:`/api/v1/connections/${connection}/disconnect`,headers:headers(),payload:{expected_version:version+10}})).statusCode,409);
   for(const field of ['token_ciphertext','candidate_token_ciphertext','state_hash','session_hash','access_token'])assert.equal(confirm.body.includes(field),false);
   const disconnect=await req({method:'POST',url:`/api/v1/connections/${connection}/disconnect`,headers:headers(),payload:{expected_version:version}});assert.equal(disconnect.statusCode,200);assert.equal(disconnect.json().connection.state,'disconnected');
  });
  await t.test('a new owner login session cannot finish an older flow even with its cookie; unsupported fields and foreign IDs deny',async()=>{
   const a=await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/threads/simulations`,headers:headers(),payload:{}});await login();
   assert.equal((await req({method:'POST',url:`/api/v1/connections/threads/simulations/${a.json().attempt.id}/complete`,headers:headers(),payload:{scenario:'success'}})).statusCode,403);
   assert.equal((await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/threads/simulations`,headers:headers(),payload:{access_token:'fixture',mode:'live'}})).statusCode,422);
   assert.equal((await req({method:'GET',url:`/api/v1/connections?brand_id=${randomUUID()}`})).statusCode,404);
   assert.equal((await req({method:'GET',url:`/api/v1/connections/${randomUUID()}`})).statusCode,404);
   const text=JSON.stringify((await f.pool.query('SELECT metadata FROM audit_events')).rows);assert.equal(text.includes(password),false);assert.equal(text.includes('ciphertext'),false);
  });
 }finally{await app.close();await f.close();}
});
