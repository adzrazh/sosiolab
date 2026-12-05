import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import type {InjectOptions} from 'fastify';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {instagramGateway} from '../packages/providers/instagram-oauth.js';
import {totpCode} from '../packages/security/totp.js';
import {InstagramOperationsService} from '../packages/domain/instagram-operations.js';
test('routine HTTP requires owner/CSRF/Origin/key, keeps pause, and exposes no credentials',async()=>{
 const f=await instagramWorkerFixture(),origin='https://sosiolab.example',password='Fixture-'+randomUUID();
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const config={clientId:f.appId,clientSecret:'fixture-only',redirectUri:origin+'/oauth/instagram/callback'};
 const app=await buildServer({pool:f.pool,origin,providerVault:f.vault,instagramPublishingClient:f.client,instagramOAuth:{...config,client:f.oauth,gateway:instagramGateway(f.oauth,config)}}),jar:Record<string,string>={};
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;return r;}
 try{
  const path='/api/v1/instagram-publishing/accounts/'+f.connection.account_id,body={expected_binding_version:1,expected_operation_version:0,reviewed_account:true,no_other_publisher:true,duration_days:7};
  let csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;
  assert.equal((await req({url:path+'/check',method:'POST',headers:{origin,'x-csrf-token':csrf},payload:{}})).statusCode,401);
  const login=await req({url:'/api/v1/auth/login',method:'POST',headers:{origin,'x-csrf-token':csrf},payload:{email:f.owner+'@example.invalid',password,totp:totpCode(f.secret,Math.floor(Date.now()/30000))}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
  const headers={origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()};
  assert.equal((await req({url:path+'/check',method:'POST',headers:{origin},payload:{}})).statusCode,403);
  assert.equal((await req({url:path+'/check',method:'POST',headers:{...headers,origin:'https://foreign.invalid'},payload:{}})).statusCode,403);
  assert.equal((await req({url:path.replace(f.connection.account_id!,f.account.id)+'/check',method:'POST',headers,payload:{}})).statusCode,409);
  await f.ready();const check=await req({url:path+'/check',method:'POST',headers,payload:{}});assert.equal(check.statusCode,200);assert.equal(check.headers['cache-control'],'no-store');assert.equal(/fixture-long|ciphertext|access_token|subject_id/.test(check.body),false);
  assert.equal((await req({url:path+'/permit',method:'POST',headers:{origin,'x-csrf-token':csrf},payload:body})).statusCode,400);
  const grant=await req({url:path+'/permit',method:'POST',headers,payload:body});assert.equal(grant.statusCode,200);assert.equal(grant.headers['cache-control'],'no-store');
  assert.equal((await req({url:path+'/permit',method:'POST',headers,payload:body})).json().permit.id,grant.json().permit.id);
  const status=(await req({url:'/api/v1/instagram-publishing/operations?brand_id='+f.brand})).json().operations;
  assert.equal(status.routine_permission_available,true);assert.equal(status.accounts[0].paused,true);assert.equal(status.accounts[0].routine.permit.id,grant.json().permit.id);
  const otherApp=await new InstagramOperationsService(f.pool,{configured:true,runtimeEnabled:true,appId:'999999'}).read(f.principal,f.brand);assert.equal(otherApp.accounts[0].routine?.permit,null);assert.equal(otherApp.accounts[0].routine?.gate_ready,false);
  assert.equal((await req({url:path+'/revoke-permit',method:'POST',headers,payload:{}})).statusCode,200);
  assert.equal((await req({url:path+'/permit',method:'POST',headers,payload:body})).json().permit.id,grant.json().permit.id);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,0);
  assert.equal(f.state.published,0);assert.equal(f.state.refreshed,0);
 }finally{await app.close();await f.close();}
});
