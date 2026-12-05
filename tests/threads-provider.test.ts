import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ThreadsClient,type ThreadsFetch,THREADS_GRAPH_ORIGIN} from '../packages/providers/threads.js';
const json=(data:unknown,status=200,headers:Record<string,string>={})=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json',...headers}});
test('Threads protocol text creation explicitly disables auto publish and separates publish boundary with fixed host',async()=>{
 const calls:{url:URL;init:RequestInit}[]=[];const fetcher:ThreadsFetch=async(url,init)=>{calls.push({url,init});return json({id:calls.length===1?'123':'456'});};const client=new ThreadsClient(fetcher);
 assert.deepEqual(await client.createTextContainer({userId:'42',accessToken:'fixture-token',text:'Konten fixture lokal.'}),{ok:true,value:{id:'123'}});
 assert.equal(calls.length,1);assert.equal(calls[0].url.origin,THREADS_GRAPH_ORIGIN);assert.equal(calls[0].url.pathname,'/v1.0/42/threads');assert.equal(calls[0].url.search,'');assert.equal(new URLSearchParams(calls[0].init.body as string).get('auto_publish_text'),'false');assert.equal(new URLSearchParams(calls[0].init.body as string).get('media_type'),'TEXT');assert.equal((calls[0].init.headers as Record<string,string>).Authorization,'Bearer fixture-token');
 assert.deepEqual(await client.publishContainer({userId:'42',containerId:'123',accessToken:'fixture-token'}),{outcome:'published',remote_id:'456'});assert.equal(calls[1].url.pathname,'/v1.0/42/threads_publish');assert.equal(calls.length,2);
 const before=calls.length;assert.equal((await client.createTextContainer({userId:'https://foreign.invalid',accessToken:'fixture-token',text:'test'})).ok,false);assert.equal(calls.length,before);
});
test('Threads token contracts, profile/status/limits parse bounded fields and reject unsupported authorization redirects',async()=>{
 const calls:URL[]=[];const client=new ThreadsClient(async(url,init)=>{calls.push(url);if(url.pathname==='/oauth/access_token'){assert.equal(new URLSearchParams(init.body as string).get('grant_type'),'authorization_code');return json({access_token:'fixture-short',user_id:'42'});}if(url.pathname==='/access_token'||url.pathname==='/refresh_access_token')return json({access_token:'fixture-long',token_type:'bearer',expires_in:5184000});if(url.pathname.endsWith('/me'))return json({id:'42',username:'fixture'});if(url.pathname.endsWith('threads_publishing_limit'))return json({data:[{quota_usage:3,config:{quota_total:250,quota_duration:86400}}]});return json({id:'123',status:'FINISHED'});});
 const auth=client.authorizationUrl({clientId:'123',redirectUri:'https://example.invalid/oauth/threads/callback',state:'a'.repeat(43)});assert.equal(auth.ok,true);if(auth.ok){const u=new URL(auth.value);assert.equal(u.hostname,'www.threads.com');assert.equal(u.searchParams.get('scope'),'threads_basic,threads_content_publish');}
 assert.equal(client.authorizationUrl({clientId:'123',redirectUri:'http://localhost/callback',state:'a'.repeat(43)}).ok,false);
 assert.equal((await client.exchangeCode({clientId:'123',clientSecret:'fixture-secret',redirectUri:'https://example.invalid/callback',code:'fixture-code'})).ok,true);
 assert.equal((await client.exchangeLongLived({clientSecret:'fixture-secret',accessToken:'fixture-short'})).ok,true);assert.equal((await client.refreshToken({accessToken:'fixture-long'})).ok,true);
 assert.deepEqual(await client.profile({accessToken:'fixture-long'}),{ok:true,value:{id:'42',username:'fixture'}});assert.equal((await client.containerStatus({containerId:'123',accessToken:'fixture-long'})).ok,true);assert.equal((await client.publishingLimit({userId:'42',accessToken:'fixture-long'})).ok,true);
 assert.ok(calls.every(u=>u.origin===THREADS_GRAPH_ORIGIN));
});
test('Threads publish transport/timeout/5xx/malformed/redirect/oversize outcomes are uncertain once without retry or raw errors',async()=>{
 const secret='fixture-private-transport-token';
 for(const response of [()=>json({error:{message:secret,code:2}},500),()=>json({id:'123',error:secret}),()=>new Response('not JSON '+secret),()=>new Response('',{status:302,headers:{location:'https://foreign.invalid/'+secret}}),()=>json({id:'123'},200,{'content-length':'999999'}),()=>Promise.reject(new Error(secret))]){
  let count=0;const client=new ThreadsClient(async()=>{count++;return response();});const result=await client.publishContainer({userId:'42',containerId:'123',accessToken:secret});assert.equal(result.outcome,'uncertain');assert.equal(count,1);assert.equal(JSON.stringify(result).includes(secret),false);
 }
 let count=0;const timeout=new ThreadsClient(async()=>{count++;return new Promise<Response>(()=>undefined);},{timeoutMs:20});const result=await timeout.publishContainer({userId:'42',containerId:'123',accessToken:secret});assert.equal(result.outcome,'uncertain');assert.equal(count,1);
 const reject=new ThreadsClient(async()=>json({error:{code:190,message:secret}},401));assert.equal((await reject.publishContainer({userId:'42',containerId:'123',accessToken:secret})).outcome,'rejected');
 const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(65537));controller.close();}});const oversized=new ThreadsClient(async()=>new Response(stream));assert.equal((await oversized.publishContainer({userId:'42',containerId:'123',accessToken:secret})).outcome,'uncertain');
});
test('Threads provider errors retain only numeric metadata and safe retry bounds; permalink cannot redirect to arbitrary host',async()=>{
 const client=new ThreadsClient(async()=>json({error:{code:613,error_subcode:9,message:'fixture-secret',error_user_msg:'fixture-secret'}},429,{'retry-after':'9999999'}));const result=await client.profile({accessToken:'fixture-secret'});assert.deepEqual(result,{ok:false,error:{stage:'profile',kind:'rate_limit',http_status:429,provider_code:613,provider_subcode:9,retry_after_seconds:86400}});
 const publication=new ThreadsClient(async()=>json({id:'123',owner:{id:'42'},username:'fixture',text:'Teks',timestamp:'2026-10-23T00:00:00Z',permalink:'https://foreign.invalid/token'}));const r=await publication.publication({postId:'123',accessToken:'fixture-secret'});assert.equal(r.ok,true);if(r.ok)assert.equal(r.value.permalink,null);
});


test('Threads numeric identifiers retain exact JSON digits across token, profile and inspection responses',async()=>{
 const exact='28643684488624221';
 const client=new ThreadsClient(async(url)=>{
  const path=new URL(url).pathname;
  const raw=path==='/oauth/access_token'?'{"access_token":"fixture-short","user_id":'+exact+'}':
   path==='/v1.0/me'?'{"id":'+exact+',"username":"fixture"}':
   '{"data":{"is_valid":true,"app_id":1165943799343413,"user_id":'+exact+',"expires_at":1900000000,"scopes":["threads_basic","threads_content_publish"]}}';
  return new Response(raw);
 });
 const short=await client.exchangeCode({clientId:'1165943799343413',clientSecret:'fixture-secret',code:'fixture-code',redirectUri:'https://oauth.sosiolab.invalid/callback'});
 assert.equal(short.ok,true);if(short.ok)assert.equal(short.value.user_id,exact);
 const profile=await client.profile({accessToken:'fixture-short'});assert.equal(profile.ok,true);if(profile.ok)assert.equal(profile.value.id,exact);
 const inspected=await client.debugToken({accessToken:'fixture-short',appAccessToken:'fixture-short'});assert.equal(inspected.ok,true);
 if(inspected.ok){assert.equal(inspected.value.user_id,exact);assert.equal(inspected.value.app_id,'1165943799343413');assert.equal(inspected.value.expires_at,1900000000);}
 for(const invalid of ['0','-1','1.25','1e16','12345678901234567890123456789012345678901']){
  const malformed=new ThreadsClient(async()=>new Response('{"access_token":"fixture","user_id":'+invalid+'}'));
  const result=await malformed.exchangeCode({clientId:'123',clientSecret:'fixture',code:'fixture',redirectUri:'https://oauth.sosiolab.invalid/callback'});
  assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error.kind,'malformed_response');
 }
});
