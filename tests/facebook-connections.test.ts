import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {resolve} from 'node:path';
import type {InjectOptions} from 'fastify';
import {FacebookOAuthClient,FacebookOAuthError,FACEBOOK_SCOPES,readFacebookCredential} from '../packages/providers/facebook-oauth.js';
import {FacebookConnectionService} from '../packages/domain/facebook-connections.js';
import {TokenVault,TokenVaultError} from '../packages/security/token-vault.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {runtimeConfig} from '../apps/web/server/runtime-config.js';
import {schedulerFixture} from './scheduler-fixture.js';
import {facebookProvider} from './facebook-fixture.js';
const session='a'.repeat(64),key=()=>randomUUID(),vault=()=>new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture');
const domain=(code:string)=>(e:unknown)=>(e as {code?:string}).code===code;
const kind=(code:string)=>(e:unknown)=>e instanceof FacebookOAuthError&&e.kind===code;

test('Facebook OAuth is server-only, minimal, paginated by trusted cursor and bound to app/user/Page',async()=>{
  const p=facebookProvider(),now=new Date(),url=new URL(p.client.authorizationUrl({clientId:p.config.clientId,redirectUri:p.config.redirectUri,state:'a'.repeat(43)}));
  assert.equal(url.origin,'https://www.facebook.com');assert.equal(url.pathname,'/v26.0/dialog/oauth');assert.equal(url.searchParams.get('scope'),FACEBOOK_SCOPES.join(','));assert.equal(url.searchParams.get('response_type'),'code');assert.equal('publish' in p.client,false);
  p.state.paging=true;const pages=await p.gateway.exchange('fixture-code',now);assert.equal(pages.length,2);assert.equal(pages[0].providerId,p.state.pageId);assert.equal(pages[0].subjectId,p.state.subjectId);assert.equal(pages[1].pageName,'Page Contoh B');
  const credential=readFacebookCredential(pages[0].credential,p.config.clientId,p.state.pageId,now)!;assert.ok(credential);assert.equal(credential.pageToken,`fixture-page-${p.state.pageId}`);assert.equal(pages[0].credential.includes('fixture-user-long'),false);
  assert.equal(readFacebookCredential(pages[0].credential,'999',p.state.pageId,now),null);assert.equal(readFacebookCredential(pages[0].credential,p.config.clientId,'999',now),null);
  const checked=await p.gateway.check(pages[0].providerId,pages[0].credential,now);assert.equal(checked.providerId,pages[0].providerId);assert.ok(checked.expiresAt<=pages[0].expiresAt);
  assert.throws(()=>p.client.authorizationUrl({clientId:p.config.clientId,redirectUri:'http://localhost/callback',state:'a'.repeat(43)}),kind('invalid_input'));
  p.state.profileId='999';await assert.rejects(p.gateway.check(pages[0].providerId,pages[0].credential,now),kind('identity_mismatch'));p.state.profileId=undefined;p.state.appId='999';await assert.rejects(p.gateway.exchange('fixture-code',now),kind('identity_mismatch'));
});

test('granular permissions are checked per selected Page; ID precision survives JSON numeric IDs',async()=>{
  const p=facebookProvider(),now=new Date();p.state.paging=true;p.state.granular=[{scope:'pages_manage_posts',target_ids:[p.state.secondPageId]}];
  const pages=await p.gateway.exchange('fixture',now);assert.equal(pages[0].scopes.includes('pages_manage_posts'),false);assert.equal(pages[1].scopes.includes('pages_manage_posts'),true);
  const c=JSON.stringify({version:1,provider:'facebook',appId:p.config.clientId,subjectId:p.state.subjectId,pageId:p.state.pageId,pageToken:'fixture',scopes:[...FACEBOOK_SCOPES],tasks:['CREATE_CONTENT'],expiresAt:now.getTime()+60000});
  const client=new FacebookOAuthClient(async(url)=>url.pathname.endsWith('/debug_token')?new Response('{"data":{"is_valid":true,"app_id":123456789,"user_id":29205364892481529,"profile_id":10234567891234567,"expires_at":0,"scopes":["pages_show_list","pages_read_engagement","pages_manage_posts"],"granular_scopes":[{"scope":"pages_manage_posts","target_ids":[10234567891234567]}]}}'):new Response('{"id":10234567891234567,"name":"Page Contoh"}'));
  assert.equal((await client.check(p.state.pageId,c,p.config,now)).providerId,p.state.pageId);
});

test('portfolio login requests discovery only when chosen and retains only the Page credential',async()=>{
  const p=facebookProvider(),now=new Date(),options={businessPortfolio:true};
  const direct=new URL(p.client.authorizationUrl({clientId:p.config.clientId,redirectUri:p.config.redirectUri,state:'a'.repeat(43)}));
  const business=new URL(p.client.authorizationUrl({clientId:p.config.clientId,redirectUri:p.config.redirectUri,state:'b'.repeat(43),...options}));
  assert.deepEqual(direct.searchParams.get('scope')?.split(','),[...FACEBOOK_SCOPES]);
  assert.equal(direct.searchParams.has('auth_type'),false);
  assert.deepEqual(business.searchParams.get('scope')?.split(','),[...FACEBOOK_SCOPES,'business_management']);
  assert.equal(business.searchParams.get('auth_type'),'rerequest');
  await assert.rejects(p.gateway.exchange('fixture-code',now,options),kind('business_permission_missing'));
  assert.equal(p.calls.some(path=>path.endsWith('/accounts')),false);
  p.state.scopes.push('business_management');
  p.state.paging=true;
  const pages=await p.gateway.exchange('fixture-code',now,options);
  assert.equal(pages.length,2);
  for(const page of pages){
    assert.deepEqual(page.scopes,[...FACEBOOK_SCOPES]);
    assert.doesNotMatch(page.credential,/business_management|fixture-user-long/);
    assert.ok(readFacebookCredential(page.credential,p.config.clientId,page.providerId,now));
  }
});

test('Facebook transport has bounded body/time, strict JSON/error and no response or secret in errors',async()=>{
  const p=facebookProvider(),now=new Date();
  for(const [response,expected] of [[new Response('{}'),'malformed_response'],[new Response('[]'),'malformed_response'],[new Response('private not JSON'),'malformed_response'],[new Response('a'.repeat(262145)),'response_too_large'],[new Response('',{status:302}),'redirect'],[new Response('{"error":{"code":190,"message":"private-response"}}',{status:401}),'authentication']] as const){const c=new FacebookOAuthClient(async()=>response);await assert.rejects(c.exchange('fixture-code',p.config,now),e=>kind(expected)(e)&&!String(e).includes('private-response')&&!String(e).includes(p.config.clientSecret));}
  const slow=new FacebookOAuthClient(async()=>new Promise<Response>(()=>undefined),1);await assert.rejects(slow.exchange('fixture',p.config,now),kind('timeout'));
  const badPage=new FacebookOAuthClient(async(url)=>{if(url.pathname.endsWith('/accounts'))return new Response('{"data":[{"id":"123","name":"bad","tasks":[],"access_token":null}]}');return new Response(JSON.stringify(url.pathname.endsWith('/debug_token')?{data:{is_valid:true,type:'USER',app_id:p.config.clientId,user_id:p.state.subjectId,scopes:[...FACEBOOK_SCOPES],expires_at:0}}:{access_token:'fixture',token_type:'bearer',expires_in:600}));});
  await assert.rejects(badPage.exchange('fixture',p.config,now),kind('malformed_response'));
});

test('Page review fixes brand/identity, encrypts each candidate, defaults paused and leaves Threads deliveries unchanged',async()=>{
  const f=await schedulerFixture(),p=facebookProvider(),v=vault(),service=new FacebookConnectionService(f.pool,v,{gateway:p.gateway});
  try{
    for(let n=0;n<3;n++)await f.delivery('success',n);
    const before=JSON.stringify((await f.pool.query('SELECT * FROM deliveries ORDER BY id')).rows);p.state.paging=true;
    const s=await service.start(f.principal,session,f.brand,{},key());await assert.rejects(service.pending(f.principal,'b'.repeat(64),s.state),domain('oauth_state_invalid'));
    const preview=await service.complete(f.principal,session,s.attempt.id,s.state,'fixture-code');assert.equal(preview.candidates.length,2);assert.equal(preview.state,'awaiting_confirmation');
    const first=preview.candidates[0],second=preview.candidates[1],cipher=(await f.pool.query('SELECT token_ciphertext FROM facebook_page_candidates WHERE id=$1',[first.id])).rows[0].token_ciphertext;
    for(const [candidateId,purpose] of [[second.id,'facebook_page_access_token'],[first.id,'instagram_access_token'],[first.id,'threads_access_token']] as const)assert.throws(()=>v.open({workspaceId:f.workspace,brandId:f.brand,connectionId:candidateId,purpose},cipher),e=>e instanceof TokenVaultError);
    const input={expected_version:preview.version,candidate_id:first.id,reviewed_identity:true},requestKey=key(),connected=await service.mutate(f.principal,preview.id,input,requestKey,'confirm'),count=p.calls.length;
    assert.equal(connected.state,'connected');assert.equal(connected.provider_account_id,first.provider_account_id);assert.equal(connected.publishing_paused,true);assert.equal((await service.mutate(f.principal,preview.id,input,requestKey,'confirm')).account_id,connected.account_id);assert.equal(p.calls.length,count);
    assert.equal((await f.pool.query('SELECT 1 FROM facebook_page_candidates WHERE token_ciphertext IS NOT NULL')).rowCount,0);await assert.rejects(f.pool.query('UPDATE social_accounts SET publishing_paused=false WHERE id=$1',[connected.account_id]));
    const re=await service.start(f.principal,session,f.brand,{connection_id:connected.id},key());p.state.pageId='999';p.state.paging=false;const wrong=await service.complete(f.principal,session,re.attempt.id,re.state,'fixture');assert.equal(wrong.reason,'identity_mismatch');assert.equal(wrong.provider_account_id,connected.provider_account_id);assert.equal(wrong.account_id,connected.account_id);
    assert.equal(JSON.stringify((await f.pool.query('SELECT * FROM deliveries ORDER BY id')).rows),before);
    const visible=JSON.stringify({preview,connected,wrong,audit:(await f.pool.query('SELECT metadata FROM audit_events')).rows});for(const secret of [s.state,'fixture-code','fixture-page-','fixture-user-',p.config.clientSecret,cipher])assert.equal(visible.includes(secret),false);
    assert.equal((await f.pool.query("SELECT 1 FROM provider_connections UNION ALL SELECT 1 FROM instagram_connections")).rowCount,0);
  }finally{await f.close();}
});

test('owner, workspace, brand, candidate, task/scope, duplicate Page, review expiry and replay guards reject invalid pairing',async()=>{
  const f=await schedulerFixture(),p=facebookProvider(),clock={now:new Date()},service=new FacebookConnectionService(f.pool,vault(),{gateway:p.gateway,now:()=>clock.now});
  async function preview(brand=f.brand){const s=await service.start(f.principal,session,brand,{},key());return service.complete(f.principal,session,s.attempt.id,s.state,'fixture');}
  const input=(r:Awaited<ReturnType<typeof preview>>)=>({expected_version:r.version,candidate_id:r.candidates[0].id,reviewed_identity:true});
  try{
    const a=await preview(),b=await preview(f.otherBrand);await assert.rejects(service.mutate(f.principal,a.id,{...input(a),candidate_id:b.candidates[0].id},key(),'confirm'),domain('connection_changed'));
    await assert.rejects(service.start(f.principal,session,f.otherBrand,{connection_id:a.id},key()),domain('not_found'));
    const ai={type:'ai' as const,principalId:randomUUID(),workspaceId:f.workspace};await assert.rejects(service.list(ai),domain('forbidden'));await assert.rejects(service.start(ai,session,f.brand,{},key()),domain('forbidden'));
    const workspace=key();await f.pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)',[workspace,'Foreign']);await f.pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[f.owner,workspace]);await assert.rejects(service.get({...f.principal,workspaceId:workspace},a.id),domain('not_found'));
    await service.mutate(f.principal,a.id,input(a),key(),'confirm');await assert.rejects(service.mutate(f.principal,b.id,input(b),key(),'confirm'),domain('facebook_already_connected'));
    p.state.scopes=['pages_show_list'];const limited=await preview();assert.ok(limited.candidates[0].missing_scopes.length);await assert.rejects(service.mutate(f.principal,limited.id,input(limited),key(),'confirm'),domain('facebook_page_not_ready'));
    p.state.scopes=[...FACEBOOK_SCOPES];p.state.tasks=['ANALYZE'];const task=await preview();assert.equal(task.candidates[0].can_create_content,false);await assert.rejects(service.mutate(f.principal,task.id,input(task),key(),'confirm'),domain('facebook_page_not_ready'));
    p.state.tasks=['CREATE_CONTENT'];const expired=await preview();clock.now=new Date(clock.now.getTime()+600001);await assert.rejects(service.mutate(f.principal,expired.id,input(expired),key(),'confirm'),domain('connection_changed'));
    const s=await service.start(f.principal,session,f.brand,{},key()),count=p.calls.length;await service.complete(f.principal,session,s.attempt.id,s.state,null);assert.equal(p.calls.length,count);await assert.rejects(service.complete(f.principal,session,s.attempt.id,s.state,'fixture'),domain('oauth_state_invalid'));
    const replaced=await service.start(f.principal,session,f.brand,{},key());await service.start(f.principal,session,f.brand,{connection_id:replaced.attempt.connection_id},key());await assert.rejects(service.complete(f.principal,session,replaced.attempt.id,replaced.state,'fixture'),domain('oauth_state_invalid'));
  }finally{await f.close();}
});

test('callback is consumed once; disconnect during exchange or fresh confirm cannot revive access',async()=>{
  const f=await schedulerFixture(),p=facebookProvider(),v=vault(),service=new FacebookConnectionService(f.pool,v,{gateway:p.gateway});
  try{
    const s=await service.start(f.principal,session,f.brand,{},key()),results=await Promise.allSettled([1,2].map(()=>service.complete(f.principal,session,s.attempt.id,s.state,'fixture')));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(p.calls.filter(path=>path==='/v26.0/oauth/access_token').length,2);
    for(const phase of ['exchange','confirm'] as const){
      let entered!:()=>void,release!:()=>void;const ready=new Promise<void>(r=>{entered=r;}),wait=new Promise<void>(r=>{release=r;});
      const blocked=new FacebookConnectionService(f.pool,v,{gateway:{exchange:async(code,now)=>{if(phase==='exchange'){entered();await wait;}return p.gateway.exchange(code,now);},check:async(page,credential,now)=>{if(phase==='confirm'){entered();await wait;}return p.gateway.check(page,credential,now);}}});
      const start=await blocked.start(f.principal,session,f.brand,{},key());
      let pending:Promise<unknown>;
      if(phase==='exchange')pending=blocked.complete(f.principal,session,start.attempt.id,start.state,'fixture');else{const r=await blocked.complete(f.principal,session,start.attempt.id,start.state,'fixture');pending=blocked.mutate(f.principal,r.id,{expected_version:r.version,candidate_id:r.candidates[0].id,reviewed_identity:true},key(),'confirm');}
      await ready;const current=await blocked.get(f.principal,start.attempt.connection_id);await blocked.mutate(f.principal,current.id,{expected_version:current.version},key(),'disconnect');release();await assert.rejects(pending,domain('connection_changed'));assert.equal((await blocked.get(f.principal,current.id)).state,'disconnected');assert.equal((await f.pool.query('SELECT 1 FROM facebook_page_candidates WHERE connection_id=$1 AND token_ciphertext IS NOT NULL',[current.id])).rowCount,0);
    }
  }finally{await f.close();}
});

test('read checks retain access on transport failures and clear it on revoked permission without moving target',async()=>{
  const f=await schedulerFixture(),p=facebookProvider(),service=new FacebookConnectionService(f.pool,vault(),{gateway:p.gateway});
  try{
    const s=await service.start(f.principal,session,f.brand,{},key()),r=await service.complete(f.principal,session,s.attempt.id,s.state,'fixture'),connected=await service.mutate(f.principal,r.id,{expected_version:r.version,candidate_id:r.candidates[0].id,reviewed_identity:true},key(),'confirm');
    const saved=(await f.pool.query('SELECT token_ciphertext FROM facebook_connections WHERE id=$1',[r.id])).rows[0].token_ciphertext as string;
    p.state.transport=true;const transient=await service.mutate(f.principal,r.id,{expected_version:connected.version},key(),'check');assert.equal(transient.state,'connected');assert.equal(transient.reason,'check_retry_required');
    p.state.transport=false;p.state.scopes=['pages_show_list'];const revoked=await service.mutate(f.principal,r.id,{expected_version:transient.version},key(),'check');assert.equal(revoked.state,'reconnect_required');assert.equal(revoked.account_id,connected.account_id);assert.equal(revoked.provider_account_id,connected.provider_account_id);assert.equal((await f.pool.query('SELECT token_ciphertext FROM facebook_connections WHERE id=$1',[r.id])).rows[0].token_ciphertext,null);
    await f.pool.query("UPDATE facebook_connections SET state='connected',token_ciphertext=$2 WHERE id=$1",[r.id,saved.slice(0,-2)+'??']);const calls=p.calls.length;
    const corrupt=await service.mutate(f.principal,r.id,{expected_version:revoked.version},key(),'check');assert.equal(corrupt.state,'reconnect_required');assert.equal(p.calls.length,calls);assert.equal((await f.pool.query('SELECT token_ciphertext FROM facebook_connections WHERE id=$1',[r.id])).rows[0].token_ciphertext,null);
  }finally{await f.close();}
});

test('HTTP OAuth enforces owner session/CSRF/cookies/query scrub and defaults disabled',async()=>{
  const f=await schedulerFixture(),p=facebookProvider(),origin='https://oauth.sosiolab.invalid',v=vault(),password=`Test-${key()}`,jar:Record<string,string>={};let csrf='';
  const email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
  const app=await buildServer({pool:f.pool,origin,providerVault:v,facebookOAuth:{...p.config,client:p.client,gateway:p.gateway}});
  async function req(o:InjectOptions){const r=await app.inject({...o,headers:{cookie:Object.entries(jar).map(([k,value])=>`${k}=${value}`).join('; '),...o.headers}});for(const c of r.cookies){if(c.value)jar[c.name]=c.value;else delete jar[c.name];}return r;}
  const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':key()});
  try{
    assert.equal((await app.inject({url:'/app/accounts/facebook'})).headers.location,'/login');assert.equal((await app.inject({url:'/api/v1/facebook/connections'})).statusCode,401);
    csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;const login=await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
    assert.equal((await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/facebook/oauth`,headers:{...headers(),origin:'https://foreign.invalid'},payload:{}})).statusCode,403);
    const start=await req({method:'POST',url:`/api/v1/brands/${f.brand}/connections/facebook/oauth`,headers:headers(),payload:{}});assert.equal(start.statusCode,201);const cookie=start.cookies.find(c=>c.name.startsWith('sosiolab_facebook_'))!;assert.equal(cookie.secure,true);assert.equal(cookie.httpOnly,true);assert.equal(cookie.sameSite,'Lax');
    const auth=await req({url:start.json().redirect_path}),url=new URL(String(auth.headers.location)),state=url.searchParams.get('state')!;assert.equal(url.origin,'https://www.facebook.com');assert.equal(start.body.includes(state),false);
    const cb=`/oauth/facebook/callback?code=fixture-code&state=${state}`,callback=await req({url:cb});assert.equal(callback.headers.location,'/app/accounts/facebook?oauth=checked');assert.equal(callback.headers['cache-control'],'no-store');assert.equal(callback.headers['referrer-policy'],'no-referrer');const calls=p.calls.length;assert.equal((await req({url:cb})).headers.location,'/app/accounts/facebook?oauth=failed');assert.equal(p.calls.length,calls);
    const list=await req({url:`/api/v1/facebook/connections?brand_id=${f.brand}`}),record=list.json().connections[0];assert.equal(list.body.includes('fixture-page-'),false);assert.equal((await req({method:'POST',url:`/api/v1/facebook/connections/${record.id}/confirm`,headers:headers(),payload:{expected_version:record.version,candidate_id:record.candidates[0].id,reviewed_identity:true}})).statusCode,200);
    assert.equal((await req({url:`/api/v1/facebook/connections?brand_id=${f.otherBrand}`})).json().connections.length,0);
    const startUrl=`/api/v1/brands/${f.otherBrand}/connections/facebook/oauth`;
    assert.equal((await req({method:'POST',url:startUrl,headers:headers(),payload:{business_portfolio:'true'}})).statusCode,422);
    const startBusiness=await req({method:'POST',url:startUrl,headers:headers(),payload:{business_portfolio:true}});
    assert.equal(startBusiness.statusCode,201);
    assert.match(startBusiness.cookies.find(c=>c.name.startsWith('sosiolab_facebook_'))!.value,/\.business$/);
    const businessAuth=await req({url:startBusiness.json().redirect_path});
    const businessUrl=new URL(String(businessAuth.headers.location));
    assert.equal(businessUrl.searchParams.get('scope'),[...FACEBOOK_SCOPES,'business_management'].join(','));
    const businessState=businessUrl.searchParams.get('state')!;
    assert.match(businessState,/^[A-Za-z0-9_-]{43}$/);
    assert.equal((await req({url:`/oauth/facebook/callback?code=fixture&state=${businessState}`})).headers.location,'/app/accounts/facebook?oauth=checked');
    const declined=(await req({url:`/api/v1/facebook/connections?brand_id=${f.otherBrand}`})).json().connections[0];
    assert.equal(declined.reason,'business_permission_missing');
    assert.equal(declined.account_id,null);
    p.state.scopes.push('business_management');
    const retry=await req({method:'POST',url:startUrl,headers:headers(),payload:{connection_id:declined.id,business_portfolio:true}});
    const retryAuth=await req({url:retry.json().redirect_path});
    const retryState=new URL(String(retryAuth.headers.location)).searchParams.get('state');
    assert.equal((await req({url:`/oauth/facebook/callback?code=fixture&state=${retryState}`})).headers.location,'/app/accounts/facebook?oauth=checked');
    const portfolio=(await req({url:`/api/v1/facebook/connections?brand_id=${f.otherBrand}`})).json().connections;
    assert.equal(portfolio.length,1);
    assert.equal(portfolio[0].state,'awaiting_confirmation');
    assert.equal(portfolio[0].account_id,null);
    assert.equal(portfolio[0].candidates[0].page_name,'Page Contoh A');
    assert.deepEqual(portfolio[0].candidates[0].granted_scopes,[...FACEBOOK_SCOPES]);
    const disabled=await buildServer({pool:f.pool,origin,providerVault:v});try{const r=await disabled.inject({url:'/api/v1/facebook/readiness',headers:{cookie:Object.entries(jar).map(([k,value])=>`${k}=${value}`).join('; ')}});assert.equal(r.json().readiness.connection_ready,false);assert.equal((await disabled.inject({url:'/oauth/facebook/callback'})).statusCode,404);}finally{await disabled.close();}
  }finally{await app.close();await f.close();}
});

test('runtime Facebook flag requires production HTTPS, exact callback and separate secret file',()=>{
  assert.equal(runtimeConfig({}).facebook,undefined);for(const value of ['yes','TRUE','1'])assert.throws(()=>runtimeConfig({SOSIOLAB_FACEBOOK_OAUTH_ENABLED:value}));assert.throws(()=>runtimeConfig({SOSIOLAB_FACEBOOK_OAUTH_ENABLED:'true'}));
  const env={NODE_ENV:'production',DATABASE_URL:'postgres://sosiolab_app:fixture@127.0.0.1/sosiolab',APP_ORIGIN:'https://oauth.sosiolab.invalid',SOSIOLAB_PROVIDER_KEYRING_FILE:resolve('.local/fixture-keys'),SOSIOLAB_MEDIA_ROOT:resolve('.local/fixture-media'),SOSIOLAB_STAGING_ROOT:resolve('.local/fixture-staging'),PUBLIC_POLICY_APPROVED:'true',PUBLIC_OPERATOR_NAME:'Fixture Operator',PUBLIC_CONTACT_EMAIL:'ops@sosiolab.org',PUBLIC_AUDIT_RETENTION_DAYS:'90',PUBLIC_BACKUP_RETENTION_DAYS:'30',SOSIOLAB_FACEBOOK_OAUTH_ENABLED:'true',FACEBOOK_APP_ID:'123456789',FACEBOOK_APP_SECRET_FILE:resolve('.local/fixture-facebook-secret'),FACEBOOK_REDIRECT_URI:'https://oauth.sosiolab.invalid/oauth/facebook/callback'};
  assert.equal(runtimeConfig(env).facebook?.clientId,'123456789');assert.throws(()=>runtimeConfig({...env,FACEBOOK_REDIRECT_URI:'https://foreign.invalid/callback'}));assert.throws(()=>runtimeConfig({...env,FACEBOOK_APP_SECRET_FILE:''}));
});
