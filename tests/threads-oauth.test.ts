import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import type {InjectOptions} from 'fastify';
import {ThreadsClient} from '../packages/providers/threads.js';
import {threadsOAuthGateway,ThreadsRefreshUnavailable} from '../packages/providers/threads-oauth.js';
import {ThreadsOAuthFailure,oauthDiagnosticCode,oauthDiagnosticLabel} from '../packages/providers/threads-oauth-diagnostics.js';
import {ConnectionService} from '../packages/domain/connections.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {schedulerFixture} from './scheduler-fixture.js';

function provider(){
 const calls:string[]=[],clientId='1165943799343413',secret='fixture-app-secret';
 const state={id:'123456789',appId:clientId as string|undefined,scope:['threads_basic','threads_content_publish'],throwExchange:false,longFailure:false,refreshFailure:'none' as 'none'|'transport'|'authentication',profileId:undefined as string|undefined,debug:{} as Record<string,unknown>};
 const client=new ThreadsClient(async(url,init)=>{
  const path=new URL(url).pathname;calls.push(path);
  if(state.throwExchange&&path==='/oauth/access_token')throw new Error('fixture-secret-must-not-escape');
  if(path==='/refresh_access_token'){
   assert.equal(url.searchParams.get('access_token'),'fixture-long-token');
   if(state.refreshFailure==='transport')throw new Error('fixture-secret-must-not-escape');
   if(state.refreshFailure==='authentication')return new Response(JSON.stringify({error:{code:190}}),{status:401});
  }
  if(path==='/oauth/access_token'){
   const body=new URLSearchParams(init.body as string);
   assert.equal(body.get('client_id'),clientId);assert.equal(body.get('client_secret'),secret);assert.equal(body.get('redirect_uri'),'https://oauth.sosiolab.invalid/oauth/threads/callback');
  }
  if(path==='/access_token'){
   assert.equal(url.searchParams.get('client_secret'),secret);assert.equal(url.searchParams.get('access_token'),'fixture-short');
   if(state.longFailure)return new Response(JSON.stringify({error:{code:190}}),{status:401});
  }
  const data=path==='/oauth/access_token'?{access_token:'fixture-short',user_id:state.id}:path==='/access_token'||path==='/refresh_access_token'?{access_token:'fixture-long-token',token_type:'bearer',expires_in:5184000}:path==='/v1.0/me'?{id:state.profileId??state.id,username:'fixture_owner'}:path==='/debug_token'?{data:{is_valid:true,app_id:state.appId,user_id:state.id,expires_at:Math.floor(Date.now()/1000)+5184000,scopes:state.scope,...state.debug}}:null;
  assert.ok(data,`Unexpected provider call: ${path}`);return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
 });
 const oauth={client,clientId,redirectUri:'https://oauth.sosiolab.invalid/oauth/threads/callback',gateway:threadsOAuthGateway(client,{clientId,clientSecret:secret,redirectUri:'https://oauth.sosiolab.invalid/oauth/threads/callback'})};
 return {oauth,calls,state,secret};
}
test('live missing-scope, denied and expired flows cannot confirm an account or repeat an exchange',async()=>{
 const f=await schedulerFixture(),p=provider(),vault=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture'),session='a'.repeat(64),clock={now:new Date()};
 const live=new ConnectionService(f.pool,vault,{mode:'live',liveGateway:p.oauth.gateway,now:()=>clock.now});
 try{
  p.state.appId=undefined;p.state.scope=['threads_basic'];const start=await live.start(f.principal,session,f.brand,{},randomUUID()),limited=await live.complete(f.principal,session,start.attempt.id,start.state,'fixture-code');assert.equal(limited.state,'limited');
  await assert.rejects(live.confirm(f.principal,limited.id,{expected_version:limited.version,reviewed_identity:true},randomUUID()));
  const denied=await live.start(f.principal,session,f.brand,{},randomUUID()),count=p.calls.length;
  assert.equal((await live.complete(f.principal,session,denied.attempt.id,denied.state,'denied')).state,'failed');assert.equal(p.calls.length,count);
  const expired=await live.start(f.principal,session,f.brand,{},randomUUID());clock.now=new Date(clock.now.getTime()+660000);
  await assert.rejects(live.complete(f.principal,session,expired.attempt.id,expired.state,'fixture-code'));assert.equal(p.calls.length,count);
  assert.equal((await f.pool.query('SELECT id FROM social_accounts WHERE NOT is_mock')).rowCount,0);
 }finally{await f.close();}
});
test('OAuth gateway verifies application, user, scope metadata and never calls publishing',async()=>{
 const p=provider(),now=new Date();assert.equal((await p.oauth.gateway.exchange(randomUUID(),'fixture-code',now))?.providerId,p.state.id);
 p.state.appId='999';await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',now),e=>e instanceof ThreadsOAuthFailure&&e.reason==='oauth_inspection_app_mismatch');
 p.state.appId=p.oauth.clientId;p.state.throwExchange=true;await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',now),e=>e instanceof ThreadsOAuthFailure&&e.reason==='oauth_code_exchange_transport');
 assert.equal(p.calls.some(path=>path.includes('threads_publish')||path.endsWith('/threads')),false);
});
test('refresh uses encrypted-envelope provenance, refuses legacy tokens and enforces a conservative cadence before HTTP',async()=>{
 const p=provider(),now=new Date();p.state.appId=undefined;
 const identity=await p.oauth.gateway.exchange(randomUUID(),'fixture-code',now);assert.equal(identity?.providerId,p.state.id);assert.ok(identity);
 assert.deepEqual(p.calls,['/oauth/access_token','/access_token','/v1.0/me','/debug_token']);
 const count=p.calls.length;
 await assert.rejects(p.oauth.gateway.refresh(p.state.id,'fixture-long-token',now),e=>e instanceof ThreadsRefreshUnavailable&&e.reason==='reconnect_required');
 await assert.rejects(p.oauth.gateway.refresh(p.state.id,identity.token,now),e=>e instanceof ThreadsRefreshUnavailable&&e.reason==='too_soon');assert.equal(p.calls.length,count);
 const later=new Date(now.getTime()+86400001);
 const refreshed=await p.oauth.gateway.refresh(p.state.id,identity.token,later);assert.equal(refreshed?.providerId,p.state.id);assert.ok(refreshed);
 assert.equal(p.oauth.gateway.refreshStatus?.(p.state.id,refreshed.token,later).reason,'too_soon');
 assert.equal(p.oauth.gateway.refreshStatus?.('999',refreshed.token,later).reason,'reconnect_required');
 const different=threadsOAuthGateway(p.oauth.client,{clientId:'999',clientSecret:'fixture-app-secret',redirectUri:p.oauth.redirectUri});
 await assert.rejects(different.refresh(p.state.id,identity.token,later),e=>e instanceof ThreadsRefreshUnavailable&&e.reason==='reconnect_required');
 p.state.appId='999';await assert.rejects(p.oauth.gateway.refresh(p.state.id,identity.token,later),e=>e instanceof ThreadsOAuthFailure&&e.reason==='oauth_inspection_app_mismatch');
});
test('fresh exchange still rejects malformed app IDs, inconsistent users, invalid and expired inspections',async()=>{
 const p=provider(),now=new Date();
 for(const value of [null,'',false,1.25,{},[]]){
  p.state.debug={app_id:value};await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',now),e=>e instanceof ThreadsOAuthFailure&&e.reason.startsWith('oauth_debug_token_malformed_response_app_id_'));
 }
 p.state.appId=undefined;
 for(const [debug,reason] of [[{is_valid:false},'oauth_inspection_invalid'],[{user_id:'999'},'oauth_inspection_user_mismatch'],[{expires_at:1},'oauth_inspection_expired']] as const){
  p.state.debug=debug;await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',now),e=>e instanceof ThreadsOAuthFailure&&e.reason===reason);
 }
 p.state.debug={};p.state.profileId='999';await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',now),e=>e instanceof ThreadsOAuthFailure&&e.reason==='oauth_inspection_user_mismatch');
});
test('live refresh preserves legacy and transient-failure credentials, enforces cooldown, and clears revoked access',async()=>{
 const f=await schedulerFixture(),p=provider(),vault=new TokenVault(new Map([['test',randomBytes(32)]]),'test'),clock={now:new Date()},session='a'.repeat(64);
 const service=new ConnectionService(f.pool,vault,{mode:'live',liveGateway:p.oauth.gateway,now:()=>clock.now});
 try{
  p.state.appId=undefined;
  const start=await service.start(f.principal,session,f.brand,{},randomUUID()),candidate=await service.complete(f.principal,session,start.attempt.id,start.state,'fixture-code');
  const connected=await service.confirm(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID());assert.equal(connected.refresh?.reason,'too_soon');
  const context={workspaceId:f.workspace,brandId:f.brand,connectionId:connected.id,purpose:'threads_access_token' as const};
  const saved=(await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[connected.id])).rows[0].token_ciphertext;
  const legacy=vault.seal(context,'fixture-long-token');await f.pool.query('UPDATE provider_connections SET token_ciphertext=$2 WHERE id=$1',[connected.id,legacy]);
  assert.equal((await service.get(f.principal,connected.id)).refresh?.reason,'reconnect_required');const count=p.calls.length;
  await assert.rejects(service.refresh(f.principal,connected.id,{expected_version:connected.version},randomUUID()),{code:'refresh_not_ready'});assert.equal(p.calls.length,count);
  assert.equal((await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[connected.id])).rows[0].token_ciphertext,legacy);
  await f.pool.query('UPDATE provider_connections SET token_ciphertext=$2 WHERE id=$1',[connected.id,saved]);
  clock.now=new Date(clock.now.getTime()+86400001);p.state.refreshFailure='transport';
  const transient=await service.refresh(f.principal,connected.id,{expected_version:connected.version},randomUUID());assert.equal(transient.state,'connected');assert.equal(transient.refresh?.reason,'retry_later');
  assert.equal((await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[connected.id])).rows[0].token_ciphertext,saved);
  const after=p.calls.length;await assert.rejects(service.refresh(f.principal,connected.id,{expected_version:transient.version},randomUUID()),{code:'refresh_not_ready'});assert.equal(p.calls.length,after);
  clock.now=new Date(clock.now.getTime()+900001);p.state.refreshFailure='authentication';
  const revoked=await service.refresh(f.principal,connected.id,{expected_version:transient.version},randomUUID());assert.equal(revoked.state,'reconnect_required');assert.equal(revoked.publishing_paused,true);
  assert.equal((await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[connected.id])).rows[0].token_ciphertext,null);
  const visible=JSON.stringify({connected,transient,revoked,audit:(await f.pool.query('SELECT metadata FROM audit_events')).rows});
  for(const secret of [saved,legacy,'fixture-long-token','fixture-code','fixture-app-secret','authenticated_code_exchange'])assert.equal(visible.includes(secret),false);
 }finally{await f.close();}
});
test('app binding cannot bypass failed client-authenticated exchanges',async()=>{
 const p=provider();p.state.appId=undefined;p.state.longFailure=true;
 await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',new Date()),e=>e instanceof ThreadsOAuthFailure&&e.reason==='oauth_token_exchange_authentication');
 assert.deepEqual(p.calls,['/oauth/access_token','/access_token']);
 p.calls.length=0;p.state.throwExchange=true;
 await assert.rejects(p.oauth.gateway.exchange(randomUUID(),'fixture-code',new Date()),e=>e instanceof ThreadsOAuthFailure&&e.reason==='oauth_code_exchange_transport');
 assert.deepEqual(p.calls,['/oauth/access_token']);
});
test('live service keeps real targets paused, isolates simulation, rejects session replay and preserves binding on reconnect',async()=>{
 const f=await schedulerFixture(),p=provider(),vault=new TokenVault(new Map([['test',randomBytes(32)]]),'test'),session='a'.repeat(64);
 const live=new ConnectionService(f.pool,vault,{mode:'live',liveGateway:p.oauth.gateway}),mock=new ConnectionService(f.pool,vault);
 try{
  const start=await live.start(f.principal,session,f.brand,{},randomUUID());
  await assert.rejects(live.complete(f.principal,'b'.repeat(64),start.attempt.id,start.state,'fixture-code'));
  const checked=await live.complete(f.principal,session,start.attempt.id,start.state,'fixture-code');assert.equal(checked.is_mock,false);assert.equal(checked.state,'awaiting_confirmation');
  await assert.rejects(live.complete(f.principal,session,start.attempt.id,start.state,'fixture-code'));
  await assert.rejects(mock.confirm(f.principal,checked.id,{expected_version:checked.version,reviewed_identity:true},randomUUID()));
  const confirmed=await live.confirm(f.principal,checked.id,{expected_version:checked.version,reviewed_identity:true},randomUUID());
  assert.equal(confirmed.publishing_paused,true);assert.equal(confirmed.mode,'live');
  const account=(await f.pool.query('SELECT * FROM social_accounts WHERE id=$1',[confirmed.account_id])).rows[0];assert.equal(account.is_mock,false);assert.equal(account.publishing_paused,true);
  assert.equal((await f.editorial.listAccounts(f.principal,f.brand)).some(a=>a.id===account.id),false);
  const re=await live.start(f.principal,session,f.brand,{connection_id:confirmed.id},randomUUID());p.state.id='777777';
  const mismatch=await live.complete(f.principal,session,re.attempt.id,re.state,'fixture-code');assert.equal(mismatch.reason,'provider_identity_changed');assert.equal(mismatch.account_id,account.id);assert.equal(mismatch.provider_account_id,account.provider_account_id);
  const out=await live.disconnect(f.principal,confirmed.id,{expected_version:mismatch.version},randomUUID());assert.equal(out.state,'disconnected');assert.equal((await f.pool.query('SELECT token_ciphertext FROM provider_connections WHERE id=$1',[out.id])).rows[0].token_ciphertext,null);
  assert.equal((await f.pool.query('SELECT id FROM jobs')).rowCount,0);
  assert.equal(JSON.stringify((await f.pool.query('SELECT metadata FROM audit_events')).rows).includes('fixture-long-token'),false);
 }finally{await f.close();}
});
test('real OAuth HTTP fixture redirects without echoing callback secrets, consumes state and confirms only after review',async()=>{
 const f=await schedulerFixture(),p=provider(),origin='https://oauth.sosiolab.invalid',vault=new TokenVault(new Map([['test',randomBytes(32)]]),'test');
 p.state.appId=undefined;
 const password=`Test-${randomUUID()}`,email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,providerVault:vault,threadsOAuth:p.oauth}),jar:Record<string,string>={};let csrf='';
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>`${k}=${v}`).join('; '),...options.headers}});for(const c of r.cookies){if(c.value)jar[c.name]=c.value;else delete jar[c.name];}return r;}
 const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
 try{
  csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;const login=await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
  const start=await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/threads/oauth`,headers:headers(),payload:{}});assert.equal(start.statusCode,201);assert.equal(start.body.includes('fixture-code'),false);
  const auth=await req({url:start.json().redirect_path});assert.equal(auth.statusCode,303);const url=new URL(String(auth.headers.location));assert.equal(url.origin,'https://www.threads.com');const state=url.searchParams.get('state')!;
  assert.equal(start.body.includes(state),false);const path=`/oauth/threads/callback?code=fixture-code&state=${encodeURIComponent(state)}`;
  const callback=await req({url:path});assert.equal(callback.statusCode,303);assert.equal(callback.headers.location,'/app/accounts?oauth=checked');assert.equal(callback.headers['cache-control'],'no-store');assert.equal(callback.body.includes(state),false);assert.equal(callback.body.includes('fixture-code'),false);
  const count=p.calls.length;assert.equal((await req({url:path})).headers.location,'/app/accounts?oauth=failed');assert.equal(p.calls.length,count);
  const list=(await req({url:`/api/v1/connections?brand_id=${f.brand}`})).json().connections;const candidate=list.find((c:{is_mock:boolean})=>!c.is_mock);assert.equal(candidate.state,'awaiting_confirmation');
  assert.equal((await req({method:'POST',url:`/api/v1/connections/${candidate.id}/confirm`,headers:headers(),payload:{expected_version:candidate.version,reviewed_identity:false}})).statusCode,422);
  const confirm=await req({method:'POST',url:`/api/v1/connections/${candidate.id}/confirm`,headers:headers(),payload:{expected_version:candidate.version,reviewed_identity:true}});assert.equal(confirm.statusCode,200);assert.equal(confirm.json().connection.publishing_paused,true);
  for(const value of [p.secret,'fixture-long-token',state,'fixture-code'])assert.equal(confirm.body.includes(value),false);
 }finally{await app.close();await f.close();}
});


test('OAuth diagnosis retains only closed stage and field types, never arbitrary errors or tokens',async()=>{
 const f=await schedulerFixture(),vault=new TokenVault(new Map([['test',randomBytes(32)]]),'test'),session='a'.repeat(64);
 try{
  const client=new ThreadsClient(async()=>new Response(JSON.stringify({access_token:'fixture-sensitive-token',user_id:1.25,extra:'fixture-secret'})));
  const gateway=threadsOAuthGateway(client,{clientId:'12345',clientSecret:'fixture-secret',redirectUri:'https://oauth.sosiolab.invalid/oauth/threads/callback'});
  const service=new ConnectionService(f.pool,vault,{mode:'live',liveGateway:gateway});
  const start=await service.start(f.principal,session,f.brand,{},randomUUID());
  const failed=await service.complete(f.principal,session,start.attempt.id,start.state,'fixture-code');
  assert.equal(failed.reason,'oauth_code_exchange_malformed_response_user_id_number');assert.equal(failed.state,'failed');assert.equal(failed.account_id,null);
  await assert.rejects(service.complete(f.principal,session,start.attempt.id,start.state,'fixture-code'));
  assert.equal(oauthDiagnosticCode(failed.reason),failed.reason);assert.match(oauthDiagnosticLabel(failed.reason)??'',/penukaran kode izin/);
  for(const bad of ['fixture-secret','oauth_code_exchange_fixture-secret','oauth_profile_malformed_response_id_fixture-secret','oauth_profile_transport?access_token=fixture-secret']){
   assert.equal(oauthDiagnosticCode(bad),null);assert.equal(oauthDiagnosticLabel(bad),null);assert.equal(new ThreadsOAuthFailure('profile',bad).reason,'exchange_unconfirmed');
  }
  const malicious=new ConnectionService(f.pool,vault,{mode:'live',liveGateway:{exchange:async()=>{throw new Error('fixture-secret')},refresh:async()=>null}});
  const retry=await malicious.start(f.principal,session,f.brand,{connection_id:failed.id},randomUUID());
  const generic=await malicious.complete(f.principal,session,retry.attempt.id,retry.state,'fixture-code');assert.equal(generic.reason,'exchange_unconfirmed');
  const visible=JSON.stringify({failed,generic,audit:(await f.pool.query('SELECT metadata FROM audit_events')).rows});
  for(const privateValue of ['fixture-sensitive-token','fixture-secret','fixture-code',start.state])assert.equal(visible.includes(privateValue),false);
 }finally{await f.close();}
});
