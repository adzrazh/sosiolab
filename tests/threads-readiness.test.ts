import assert from 'node:assert/strict';
import {test} from 'node:test';
import {probeThreadsReadiness,threadsReadinessTransport} from '../packages/providers/threads-readiness.js';
import {THREADS_GRAPH_ORIGIN,type ThreadsFetch} from '../packages/providers/threads.js';
const userId='29205364892481524',appId='1165943799343413',postId='18000000000000001',accessToken='fixture-private-token',now=new Date('2026-10-24T04:20:00Z');
function fixture(patch:Record<string,unknown>={}){
 const paths:string[]=[],data:Record<string,unknown>={
  '/v1.0/me':{id:userId,username:'fixture_private_profile'},
  '/debug_token':{data:{user_id:userId,is_valid:true,expires_at:Math.floor(now.getTime()/1000)+3600,scopes:['threads_basic','threads_content_publish']}},
  [`/v1.0/${userId}/threads_publishing_limit`]:{data:[{quota_usage:0,config:{quota_total:250,quota_duration:86400}}]},
  '/v1.0/me/threads':{data:[{id:postId}],paging:{next:'https://untrusted.invalid/?access_token=fixture-private-token'}},
  [`/v1.0/${postId}`]:{id:postId,owner:{id:userId},username:'fixture_private_profile',text:'fixture-private-post',timestamp:now.toISOString(),permalink:'https://www.threads.com/@fixture/post/Fixture'},...patch
 };
 const fetcher:ThreadsFetch=async(url,init)=>{assert.equal(url.origin,THREADS_GRAPH_ORIGIN);assert.equal(init.method,'GET');assert.equal(init.body,undefined);paths.push(url.pathname);return new Response(JSON.stringify(data[url.pathname]),{headers:{'content-type':'application/json'}});};
 return {fetcher,paths};
}
test('Threads read-only readiness checks exact identity/quota/one post with no public effect or paging',async()=>{
 const f=fixture(),report=await probeThreadsReadiness(f.fetcher,{userId,appId,accessToken,now});
 assert.equal(report.read_only,true);assert.equal(report.public_effect_requests,0);assert.equal(report.identity_verified,true);
 assert.deepEqual(Object.values(report.steps).map(s=>s.status),Array(5).fill('passed'));assert.equal(f.paths.length,5);assert.deepEqual(report.quota,{usage:0,total:250,duration_seconds:86400});
 assert.deepEqual(report.shapes.publication,{id:'string',owner:'object',username:'string',text:'string',timestamp:'string',owner_id:'string'});
 const text=JSON.stringify(report);for(const secret of [accessToken,'fixture_private_profile','fixture-private-post',postId,'https://'])assert.equal(text.includes(secret),false);
});
test('Threads readiness stops after wrong user/app, missing scope or expiry without probing quota/posts',async()=>{
 for(const patch of [
  {'/v1.0/me':{id:'999',username:'fixture'}},
  {'/debug_token':{data:{user_id:userId,app_id:'999',is_valid:true,expires_at:Math.floor(now.getTime()/1000)+3600,scopes:['threads_basic','threads_content_publish']}}},
  {'/debug_token':{data:{user_id:userId,is_valid:true,expires_at:Math.floor(now.getTime()/1000)+3600,scopes:['threads_basic']}}},
  {'/debug_token':{data:{user_id:userId,is_valid:true,expires_at:Math.floor(now.getTime()/1000)-1,scopes:['threads_basic','threads_content_publish']}}}
 ]){const f=fixture(patch),report=await probeThreadsReadiness(f.fetcher,{userId,appId,accessToken,now});assert.equal(report.identity_verified,false);assert.ok(f.paths.length<=2);assert.equal(Object.values(report.steps).at(-1)?.status,'failed');}
});
test('Threads readiness fails closed on publication owner shape or target and keeps details redacted',async()=>{
 for(const owner of [userId,{id:'999'}]){const f=fixture({[`/v1.0/${postId}`]:{id:postId,owner,username:'fixture_private_profile',text:'fixture-private-post',timestamp:now.toISOString()}}),report=await probeThreadsReadiness(f.fetcher,{userId,appId,accessToken,now});assert.equal(report.steps.publication?.status,'failed');assert.equal(JSON.stringify(report).includes('fixture-private'),false);}
});
test('Threads readiness keeps missing posts untested, rejects invalid quota and never follows feed paging',async()=>{
 const f=fixture({'/v1.0/me/threads':{data:[],paging:{next:'https://untrusted.invalid'}}}),report=await probeThreadsReadiness(f.fetcher,{userId,appId,accessToken,now});assert.equal(report.steps.publication?.reason,'no_posts');assert.equal(f.paths.length,4);
 const bad=fixture({[`/v1.0/${userId}/threads_publishing_limit`]:{data:[{quota_usage:0,config:{quota_total:0,quota_duration:86400}}]}}),result=await probeThreadsReadiness(bad.fetcher,{userId,appId,accessToken,now});assert.equal(result.steps.publishing_limit?.status,'failed');assert.equal(result.quota,undefined);
});
test('Readiness transport refuses create/publish/refresh, arbitrary hosts/fields, and tokenized paging before HTTP',async()=>{
 let calls=0;const fetcher:ThreadsFetch=async()=>{calls++;return new Response('{}');},transport=threadsReadinessTransport(fetcher,userId,{});
 for(const [path,method] of [['/v1.0/'+userId+'/threads','POST'],['/v1.0/'+userId+'/threads_publish','POST'],['/refresh_access_token','GET'],['/v1.0/me?fields=id,username&access_token=fixture-private-token','GET'],['/v1.0/me?fields=threads_biography','GET']])await assert.rejects(transport(new URL(path,THREADS_GRAPH_ORIGIN),{method,redirect:'error'}));
 await assert.rejects(transport(new URL('https://untrusted.invalid/v1.0/me?fields=id,username'),{method:'GET',redirect:'error'}));assert.equal(calls,0);
});
test('Readiness transport redacts transport, malformed, oversized and redirect responses',async()=>{
 for(const mode of ['throw','malformed','oversize','redirect']){
  const fetcher:ThreadsFetch=async()=>{if(mode==='throw')throw new Error('fixture-private-http-url-and-token');return new Response(mode==='malformed'?'fixture-private-malformed':mode==='oversize'?'x'.repeat(65537):'{}',{status:mode==='redirect'?302:200});};
  const report=await probeThreadsReadiness(fetcher,{userId,appId,accessToken,now});assert.equal(report.steps.profile?.status,'failed');assert.equal(JSON.stringify(report).includes('fixture-private'),false);
 }
});
test('Readiness feed preserves original numeric ID digits before selecting a publication',async()=>{
 const f=fixture();const fetcher:ThreadsFetch=async(url,init)=>url.pathname==='/v1.0/me/threads'?new Response('{"data":[{"id":18000000000000001}]}'):f.fetcher(url,init);
 const report=await probeThreadsReadiness(fetcher,{userId,appId,accessToken,now});assert.equal(report.steps.publication?.status,'passed');assert.ok(f.paths.includes('/v1.0/'+postId));
});
