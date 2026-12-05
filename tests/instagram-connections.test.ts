import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import type {InjectOptions} from 'fastify';
import {InstagramOAuthClient,InstagramOAuthError,INSTAGRAM_SCOPES,instagramGateway,readInstagramCredential} from '../packages/providers/instagram-oauth.js';
import {InstagramConnectionService} from '../packages/domain/instagram-connections.js';
import {ConnectionService} from '../packages/domain/connections.js';
import {TokenVault,TokenVaultError} from '../packages/security/token-vault.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {runtimeConfig} from '../apps/web/server/runtime-config.js';
import {schedulerFixture} from './scheduler-fixture.js';
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
const errorKind=(kind:string)=>(e:unknown)=>e instanceof InstagramOAuthError&&e.kind===kind;
const domainCode=(code:string)=>(e:unknown)=>(e as {code?:string}).code===code;
const session='a'.repeat(64);
function provider(){
 const calls:string[]=[],config={clientId:'123456789',clientSecret:'fixture-instagram-secret',redirectUri:'https://oauth.sosiolab.invalid/oauth/instagram/callback'};
 const state={subject:'29205364892481529',profileSubject:undefined as string|undefined,user:'17841405793187219',username:'fixture_ig_owner',accountType:'BUSINESS',permissions:[...INSTAGRAM_SCOPES] as string[],flat:false,transport:false,authFailure:false};
 const client=new InstagramOAuthClient(async(url,init)=>{
  calls.push(url.pathname);assert.equal(init.redirect,'error');
  if(state.transport)throw new Error('fixture-sensitive-decoder-response');
  if(state.authFailure)return json({error:{code:190,message:'fixture-private-provider-message'}},401);
  if(url.pathname==='/oauth/access_token'){
   assert.equal(url.origin,'https://api.instagram.com');assert.equal(init.method,'POST');assert.ok(init.body instanceof FormData);
   assert.equal(init.body.get('client_secret'),config.clientSecret);assert.equal(init.body.get('grant_type'),'authorization_code');
   const value={access_token:'fixture-short',user_id:state.subject,permissions:state.permissions.join(',')};return json(state.flat?value:{data:[value]});
  }
  assert.equal(url.origin,'https://graph.instagram.com');
  if(url.pathname==='/access_token'){assert.equal(url.searchParams.get('grant_type'),'ig_exchange_token');return json({access_token:'fixture-long',token_type:'bearer',expires_in:5184000});}
  if(url.pathname==='/refresh_access_token'){assert.equal(url.searchParams.get('grant_type'),'ig_refresh_token');return json({access_token:'fixture-refreshed',token_type:'bearer',expires_in:5184000});}
  assert.equal(url.pathname,'/v26.0/me');assert.equal(url.searchParams.get('fields'),'id,user_id,username,account_type');
  return json({id:state.profileSubject??state.subject,user_id:state.user,username:state.username,account_type:state.accountType});
 });
 return {client,config,gateway:instagramGateway(client,config),state,calls};
}
function vault(){return new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture');}

test('Instagram Login uses minimal scopes, fixed endpoints, both identity IDs and an authenticated credential envelope',async()=>{
 const p=provider(),now=new Date(),url=new URL(p.client.authorizationUrl({clientId:p.config.clientId,redirectUri:p.config.redirectUri,state:'a'.repeat(43)}));
 assert.equal(url.origin,'https://www.instagram.com');assert.equal(url.searchParams.get('scope'),INSTAGRAM_SCOPES.join(','));assert.equal(url.searchParams.get('force_reauth'),'true');
 const identity=await p.gateway.exchange('fixture-code',now);assert.equal(identity.providerId,p.state.user);assert.equal(identity.subjectId,p.state.subject);assert.notEqual(identity.providerId,identity.subjectId);
 assert.deepEqual(p.calls,['/oauth/access_token','/access_token','/v26.0/me']);assert.equal(readInstagramCredential(identity.credential,p.config.clientId,p.state.user,now)?.subjectId,p.state.subject);
 assert.equal(readInstagramCredential(identity.credential,'999',p.state.user,now),null);assert.equal(readInstagramCredential(identity.credential,p.config.clientId,'999',now),null);
 assert.throws(()=>p.client.authorizationUrl({clientId:p.config.clientId,redirectUri:'http://localhost/callback',state:'a'.repeat(43)}),errorKind('invalid_input'));
 assert.equal('publish' in p.client,false);
});

test('exchange preserves numeric precision and rejects ambiguous payloads, unknown account types and ID mismatches',async()=>{
 const exact='29205364892481529';
 const numeric=new InstagramOAuthClient(async()=>new Response('{"data":[{"access_token":"fixture","user_id":'+exact+',"permissions":"instagram_business_basic"}]}'));
 assert.equal((await numeric.exchangeCode({clientId:'123',clientSecret:'fixture',redirectUri:'https://example.invalid/callback',code:'fixture'})).user_id,exact);
 for(const value of [{data:[]},{data:[{},{}]},{data:[{access_token:'fixture',user_id:'123',permissions:'instagram_business_basic'}],access_token:'conflicting'}, {access_token:'fixture',user_id:1.5,permissions:'instagram_business_basic'}]){
  const client=new InstagramOAuthClient(async()=>json(value));await assert.rejects(client.exchangeCode({clientId:'123',clientSecret:'fixture',redirectUri:'https://example.invalid/callback',code:'fixture'}),errorKind('malformed_response'));
 }
 const p=provider();p.state.flat=true;assert.equal((await p.gateway.exchange('fixture',new Date())).providerId,p.state.user);
 p.state.accountType='PERSONAL';await assert.rejects(p.gateway.exchange('fixture',new Date()),errorKind('account_type'));
 p.state.accountType='MEDIA_CREATOR';assert.equal((await p.gateway.exchange('fixture',new Date())).accountType,'MEDIA_CREATOR');
 p.state.profileSubject='999';await assert.rejects(p.gateway.exchange('fixture',new Date()),errorKind('identity_mismatch'));
 let calls=0;const mismatch=new InstagramOAuthClient(async()=>json(++calls===1?{access_token:'fixture',user_id:'123',permissions:INSTAGRAM_SCOPES}:{access_token:'fixture',token_type:'bearer',expires_in:5184000}));
 // An invalid profile cannot be mistaken for a valid grant.
 await assert.rejects(instagramGateway(mismatch,p.config).exchange('fixture',new Date()),errorKind('malformed_response'));
});

test('transport, timeout, redirect, malformed and oversized replies are safe single attempts with no raw messages',async()=>{
 for(const response of [()=>Promise.reject(new Error('fixture-private-message')),()=>new Response('fixture-private-message'),()=>new Response('',{status:302,headers:{location:'https://foreign.invalid'}}),()=>new Response('x',{headers:{'content-length':'100000'}}),()=>json({error:{code:190,message:'fixture-private-message'}},401)]){
  let calls=0;const client=new InstagramOAuthClient(async()=>{calls++;return response();});
  await assert.rejects(client.profile('fixture-private-token'),e=>{assert.ok(e instanceof InstagramOAuthError);assert.equal(JSON.stringify(e).includes('fixture-private'),false);return true;});assert.equal(calls,1);
 }
 const timeout=new InstagramOAuthClient(async()=>new Promise<Response>(()=>undefined),10);await assert.rejects(timeout.profile('fixture'),errorKind('timeout'));
 const huge=new InstagramOAuthClient(async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(65537));c.close();}})));
 await assert.rejects(huge.profile('fixture'),errorKind('response_too_large'));
});

test('refresh requires server envelope, same app and both IDs, valid lifetime and a full 24 hours before HTTP',async()=>{
 const p=provider(),now=new Date(),identity=await p.gateway.exchange('fixture',now),count=p.calls.length;
 for(const value of ['fixture-long',identity.credential])await assert.rejects(p.gateway.refresh(p.state.user,value,now),errorKind('invalid_input'));
 assert.equal(p.calls.length,count);
 const later=new Date(now.getTime()+86400000),refreshed=await p.gateway.refresh(p.state.user,identity.credential,later);
 assert.equal(refreshed.providerId,p.state.user);assert.deepEqual(refreshed.scopes,INSTAGRAM_SCOPES);assert.ok(refreshed.expiresAt>identity.expiresAt);
 p.state.user='999';await assert.rejects(p.gateway.refresh(identity.providerId,identity.credential,later),errorKind('identity_mismatch'));
 await assert.rejects(p.gateway.refresh(identity.providerId,identity.credential,new Date(now.getTime()+61*86400000)),errorKind('invalid_input'));
});

test('owner review creates only paused IG accounts; Threads storage, DTOs and target binding remain separate',async()=>{
 const f=await schedulerFixture(),p=provider(),v=vault(),service=new InstagramConnectionService(f.pool,v,{gateway:p.gateway});
 try{
  const started=await service.start(f.principal,session,f.brand,{},randomUUID());
  await assert.rejects(service.complete(f.principal,'b'.repeat(64),started.attempt.id,started.state,'fixture'),domainCode('oauth_state_invalid'));
  const preview=await service.complete(f.principal,session,started.attempt.id,started.state,'fixture-code');assert.equal(preview.state,'awaiting_confirmation');
  const count=p.calls.length;await assert.rejects(service.complete(f.principal,session,started.attempt.id,started.state,'fixture-code'));assert.equal(p.calls.length,count);
  await assert.rejects(service.mutate(f.principal,preview.id,{expected_version:preview.version},randomUUID(),'confirm'),domainCode('payload_invalid'));
  const request={expected_version:preview.version,reviewed_identity:true},requestKey=randomUUID(),connected=await service.mutate(f.principal,preview.id,request,requestKey,'confirm');
  assert.equal(connected.state,'connected');assert.equal(connected.publishing_paused,true);assert.equal(connected.provider_account_id,p.state.user);
  assert.equal((await service.mutate(f.principal,preview.id,request,requestKey,'confirm')).account_id,connected.account_id);
  const duplicate=await service.start(f.principal,session,f.otherBrand,{},randomUUID()),duplicateCandidate=await service.complete(f.principal,session,duplicate.attempt.id,duplicate.state,'fixture');
  await assert.rejects(service.mutate(f.principal,duplicateCandidate.id,{expected_version:duplicateCandidate.version,reviewed_identity:true},randomUUID(),'confirm'),domainCode('instagram_already_connected'));
  const account=(await f.pool.query('SELECT provider,is_mock,publishing_paused FROM social_accounts WHERE id=$1',[connected.account_id])).rows[0];assert.deepEqual(account,{provider:'instagram',is_mock:false,publishing_paused:true});
  await assert.rejects(f.pool.query('UPDATE social_accounts SET publishing_paused=false WHERE id=$1',[connected.account_id]));
  assert.equal((await f.pool.query('SELECT 1 FROM provider_connections')).rowCount,0);assert.deepEqual(await new ConnectionService(f.pool,v).list(f.principal),[]);
  const row=(await f.pool.query('SELECT token_ciphertext FROM instagram_connections WHERE id=$1',[preview.id])).rows[0];
  assert.throws(()=>v.open({workspaceId:f.workspace,brandId:f.brand,connectionId:preview.id,purpose:'threads_access_token'},row.token_ciphertext),e=>e instanceof TokenVaultError);
  const re=await service.start(f.principal,session,f.brand,{connection_id:preview.id},randomUUID());p.state.user='999';const wrong=await service.complete(f.principal,session,re.attempt.id,re.state,'fixture');
  assert.equal(wrong.reason,'identity_mismatch');assert.equal(wrong.account_id,connected.account_id);assert.equal(wrong.provider_account_id,connected.provider_account_id);
  const disconnected=await service.mutate(f.principal,preview.id,{expected_version:wrong.version},randomUUID(),'disconnect');assert.equal(disconnected.state,'disconnected');
  const visible=JSON.stringify({preview,connected,disconnected,audit:(await f.pool.query('SELECT metadata FROM audit_events')).rows});for(const secret of ['fixture-code','fixture-long',p.config.clientSecret,row.token_ciphertext,started.state,'authenticated_instagram_exchange'])assert.equal(visible.includes(secret),false);
  assert.equal((await f.pool.query('SELECT 1 FROM jobs')).rowCount,0);
 }finally{await f.close();}
});

test('scope denial, callback denial, expiry, supersession, AI and cross-brand access cannot confirm',async()=>{
 const f=await schedulerFixture(),p=provider(),clock={now:new Date()},service=new InstagramConnectionService(f.pool,vault(),{gateway:p.gateway,now:()=>clock.now});
 try{
  p.state.permissions=['instagram_business_basic'];const s=await service.start(f.principal,session,f.brand,{},randomUUID()),limited=await service.complete(f.principal,session,s.attempt.id,s.state,'fixture');assert.equal(limited.state,'limited');
  await assert.rejects(service.mutate(f.principal,limited.id,{expected_version:limited.version,reviewed_identity:true},randomUUID(),'confirm'),domainCode('connection_not_ready'));
  await assert.rejects(service.start(f.principal,session,f.otherBrand,{connection_id:limited.id},randomUUID()),domainCode('not_found'));
  const ai={type:'ai' as const,principalId:randomUUID(),workspaceId:f.workspace};await assert.rejects(service.list(ai),domainCode('forbidden'));
  const workspace=randomUUID();await f.pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)',[workspace,'Foreign']);await f.pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[f.owner,workspace]);await assert.rejects(service.get({...f.principal,workspaceId:workspace},limited.id),domainCode('not_found'));
  const denied=await service.start(f.principal,session,f.brand,{},randomUUID()),count=p.calls.length;assert.equal((await service.complete(f.principal,session,denied.attempt.id,denied.state,null)).state,'failed');assert.equal(p.calls.length,count);
  const expired=await service.start(f.principal,session,f.brand,{},randomUUID());clock.now=new Date(clock.now.getTime()+660000);await assert.rejects(service.complete(f.principal,session,expired.attempt.id,expired.state,'fixture'));assert.equal(p.calls.length,count);
  const replaced=await service.start(f.principal,session,f.brand,{connection_id:limited.id},randomUUID());await service.start(f.principal,session,f.brand,{connection_id:limited.id},randomUUID());await assert.rejects(service.complete(f.principal,session,replaced.attempt.id,replaced.state,'fixture'));
  p.state.accountType='PERSONAL';const personal=await service.start(f.principal,session,f.brand,{},randomUUID());assert.equal((await service.complete(f.principal,session,personal.attempt.id,personal.state,'fixture')).reason,'professional_required');
  assert.equal((await f.pool.query('SELECT 1 FROM social_accounts WHERE NOT is_mock')).rowCount,0);
 }finally{await f.close();}
});

test('concurrent callback consumes once and disconnect during exchange prevents candidate persistence',async()=>{
 const f=await schedulerFixture(),p=provider(),v=vault(),service=new InstagramConnectionService(f.pool,v,{gateway:p.gateway});
 try{
  const s=await service.start(f.principal,session,f.brand,{},randomUUID());const results=await Promise.allSettled([1,2].map(()=>service.complete(f.principal,session,s.attempt.id,s.state,'fixture')));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(p.calls.filter(path=>path==='/oauth/access_token').length,1);
  let entered!:()=>void,release!:()=>void;const ready=new Promise<void>(r=>{entered=r;}),wait=new Promise<void>(r=>{release=r;});
  const blocked=new InstagramConnectionService(f.pool,v,{gateway:{...p.gateway,exchange:async(code,now)=>{entered();await wait;return p.gateway.exchange(code,now);}}});
  const start=await blocked.start(f.principal,session,f.brand,{},randomUUID()),pending=blocked.complete(f.principal,session,start.attempt.id,start.state,'fixture');await ready;
  const current=await blocked.get(f.principal,start.attempt.connection_id);await blocked.mutate(f.principal,current.id,{expected_version:current.version},randomUUID(),'disconnect');release();await assert.rejects(pending,domainCode('connection_changed'));
  assert.equal((await blocked.get(f.principal,current.id)).state,'disconnected');assert.equal((await f.pool.query('SELECT 1 FROM instagram_oauth_attempts WHERE candidate_token_ciphertext IS NOT NULL AND connection_id=$1',[current.id])).rowCount,0);
 }finally{await f.close();}
});

test('HTTP OAuth owner flow has secure cookie, CSRF, state scrub, review, private page and disabled defaults',async()=>{
 const f=await schedulerFixture(),p=provider(),origin='https://oauth.sosiolab.invalid',v=vault(),password=`Test-${randomUUID()}`;
 const email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,providerVault:v,instagramOAuth:{...p.config,client:p.client,gateway:p.gateway}}),jar:Record<string,string>={};let csrf='';
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,value])=>`${k}=${value}`).join('; '),...options.headers}});for(const c of r.cookies){if(c.value)jar[c.name]=c.value;else delete jar[c.name];}return r;}
 const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
 try{
  assert.equal((await app.inject({url:'/app/accounts/instagram'})).headers.location,'/login');
  csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;const login=await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
  assert.equal((await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/instagram/oauth`,headers:{...headers(),origin:'https://foreign.invalid'},payload:{}})).statusCode,403);
  const start=await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/instagram/oauth`,headers:headers(),payload:{}});assert.equal(start.statusCode,201);
  const stateCookie=start.cookies.find(c=>c.name.startsWith('sosiolab_instagram_'))!;assert.equal(stateCookie.secure,true);assert.equal(stateCookie.httpOnly,true);
  const auth=await req({url:start.json().redirect_path}),url=new URL(String(auth.headers.location));assert.equal(url.origin,'https://www.instagram.com');const state=url.searchParams.get('state')!;
  const callbackPath=`/oauth/instagram/callback?code=fixture-code&state=${state}`,callback=await req({url:callbackPath});assert.equal(callback.headers.location,'/app/accounts/instagram?oauth=checked');assert.equal(callback.headers['cache-control'],'no-store');assert.equal(callback.headers['referrer-policy'],'no-referrer');
  const count=p.calls.length;assert.equal((await req({url:callbackPath})).headers.location,'/app/accounts/instagram?oauth=failed');assert.equal(p.calls.length,count);
  const record=(await req({url:'/api/v1/instagram/connections'})).json().connections[0];const confirmed=await req({method:'POST',url:`/api/v1/instagram/connections/${record.id}/confirm`,headers:headers(),payload:{expected_version:record.version,reviewed_identity:true}});assert.equal(confirmed.statusCode,200);assert.equal(confirmed.json().connection.publishing_paused,true);
  for(const secret of ['fixture-code','fixture-long',p.config.clientSecret,state])assert.equal((start.body+callback.body+confirmed.body).includes(secret),false);
  const disabled=await buildServer({pool:f.pool,origin,providerVault:v});try{assert.equal((await disabled.inject({url:'/oauth/instagram/callback'})).statusCode,404);}finally{await disabled.close();}
 }finally{await app.close();await f.close();}
});

test('Instagram runtime defaults off and rejects incomplete, non-HTTPS or mismatched callback configuration',()=>{
 assert.equal(runtimeConfig({}).instagram,undefined);
 assert.throws(()=>runtimeConfig({SOSIOLAB_INSTAGRAM_OAUTH_ENABLED:'yes'}));
 assert.throws(()=>runtimeConfig({SOSIOLAB_INSTAGRAM_OAUTH_ENABLED:'true',INSTAGRAM_APP_ID:'123',INSTAGRAM_APP_SECRET_FILE:'relative',INSTAGRAM_REDIRECT_URI:'https://foreign.invalid/callback'}));
});

test('IG refresh preserves a valid token on transient failure and identity failure requires reconnect without changing target',async()=>{
 const f=await schedulerFixture(),p=provider(),clock={now:new Date()},service=new InstagramConnectionService(f.pool,vault(),{gateway:p.gateway,now:()=>clock.now});
 try{
  const start=await service.start(f.principal,session,f.brand,{},randomUUID()),candidate=await service.complete(f.principal,session,start.attempt.id,start.state,'fixture');
  const connected=await service.mutate(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID(),'confirm'),saved=(await f.pool.query('SELECT token_ciphertext FROM instagram_connections WHERE id=$1',[candidate.id])).rows[0].token_ciphertext;
  const count=p.calls.length;await assert.rejects(service.mutate(f.principal,candidate.id,{expected_version:connected.version},randomUUID(),'refresh'),domainCode('refresh_not_ready'));assert.equal(p.calls.length,count);
  clock.now=new Date(clock.now.getTime()+86400000);p.state.transport=true;
  const transient=await service.mutate(f.principal,candidate.id,{expected_version:connected.version},randomUUID(),'refresh');assert.equal(transient.state,'connected');assert.equal(transient.reason,'refresh_retry_required');assert.equal((await f.pool.query('SELECT token_ciphertext FROM instagram_connections WHERE id=$1',[candidate.id])).rows[0].token_ciphertext,saved);
  const pausedCount=p.calls.length;await assert.rejects(service.mutate(f.principal,candidate.id,{expected_version:transient.version},randomUUID(),'refresh'));assert.equal(p.calls.length,pausedCount);
  p.state.transport=false;clock.now=new Date(clock.now.getTime()+900001);
  const renewed=await service.mutate(f.principal,candidate.id,{expected_version:transient.version},randomUUID(),'refresh');assert.equal(renewed.state,'connected');assert.equal(renewed.account_id,connected.account_id);assert.ok(Date.parse(renewed.token_expires_at!)>Date.parse(connected.token_expires_at!));
  clock.now=new Date(clock.now.getTime()+86400000);p.state.user='999';const changed=await service.mutate(f.principal,candidate.id,{expected_version:renewed.version},randomUUID(),'refresh');assert.equal(changed.state,'reconnect_required');assert.equal(changed.account_id,connected.account_id);assert.equal(changed.provider_account_id,connected.provider_account_id);assert.equal((await f.pool.query('SELECT token_ciphertext FROM instagram_connections WHERE id=$1',[candidate.id])).rows[0].token_ciphertext,null);
 }finally{await f.close();}
});
