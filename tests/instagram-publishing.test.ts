import assert from 'node:assert/strict';
import {test} from 'node:test';
import {InstagramPublishingClient,InstagramPublishingError,instagramImageTextValid,instagramPermalink} from '../packages/providers/instagram-publishing.js';
const origin='https://media.sosiolab.invalid',token='fixture-private-token',actor='29205364892481529',container='17900000000000001',media='17900000000000002';
const input={igUserId:actor,accessToken:token,imageUrl:`${origin}/provider-media/instagram/${'a'.repeat(43)}.jpg`,caption:'Fixture gambar, bukan posting nyata.',altText:'Kotak berwarna.',isAiGenerated:true};
const kind=(expected:string)=>(e:unknown)=>e instanceof InstagramPublishingError&&e.kind===expected;

test('IG image protocol uses only fixed graph host, Bearer and JSON with distinct create/status/publish/read requests',async()=>{
 const paths:string[]=[];
 const client=new InstagramPublishingClient(async(url,init)=>{
  paths.push(url.pathname);assert.equal(url.origin,'https://graph.instagram.com');assert.equal(url.searchParams.has('access_token'),false);
  assert.equal((init.headers as Record<string,string>).Authorization,`Bearer ${token}`);assert.equal(init.redirect,'error');
  if(url.pathname.endsWith('/media')){assert.equal(init.method,'POST');assert.deepEqual(JSON.parse(String(init.body)),{image_url:input.imageUrl,caption:input.caption,alt_text:input.altText,is_ai_generated:true});return new Response(`{"id":${container}}`);}
  if(url.pathname===`/v26.0/${container}`){assert.equal(init.method,'GET');assert.equal(url.searchParams.get('fields'),'id,status_code');return new Response(JSON.stringify({id:container,status_code:'FINISHED'}));}
  if(url.pathname.endsWith('/media_publish')){assert.deepEqual(JSON.parse(String(init.body)),{creation_id:container});return new Response(JSON.stringify({id:media}));}
  assert.equal(url.pathname,`/v26.0/${media}`);return new Response(`{"id":${media},"owner":{"id":17841405793187219},"caption":"Fixture gambar, bukan posting nyata.","media_type":"IMAGE","permalink":"https://www.instagram.com/p/FIXTURE_123/","timestamp":"2026-10-25T05:00:00+0000"}`);
 },origin);
 assert.deepEqual(await client.createImageContainer(input),{id:container});assert.deepEqual(await client.containerStatus({containerId:container,accessToken:token}),{id:container,status:'FINISHED'});
 assert.deepEqual(await client.publishContainer({igUserId:actor,containerId:container,accessToken:token}),{outcome:'published',remote_id:media});
 const result=await client.publication({mediaId:media,accessToken:token});assert.equal(result.owner_id,'17841405793187219');assert.equal(result.timestamp,'2026-10-25T05:00:00.000Z');assert.equal(paths.length,4);
});

test('external URL, oversized caption/alt, broad fields and malformed IDs are rejected before network',async()=>{
 let calls=0;const c=new InstagramPublishingClient(async()=>{calls++;throw new Error('should not call');},origin);
 for(const imageUrl of ['http://media.sosiolab.invalid/provider-media/instagram/'+ 'a'.repeat(43)+'.jpg','https://foreign.invalid/image.jpg',input.imageUrl+'?secret=x',origin+'/api/v1/assets/private/file',input.imageUrl+'#x'])await assert.rejects(c.createImageContainer({...input,imageUrl}),kind('invalid_input'));
 for(const changed of [{caption:'a'.repeat(2201)},{altText:'a'.repeat(1001)},{igUserId:'../me'},{isAiGenerated:'true'}])await assert.rejects(c.createImageContainer({...input,...changed} as typeof input),kind('invalid_input'));
 assert.equal(calls,0);assert.equal(instagramImageTextValid('😀'.repeat(2200),'x'.repeat(1000)),true);assert.equal(instagramImageTextValid('#'.repeat(31),''),false);assert.equal(instagramImageTextValid('@'.repeat(21),''),false);
 for(const value of ['http://localhost','https://127.0.0.1','https://[::1]','https://user:pass@safe.invalid','https://safe.invalid/path'])assert.throws(()=>new InstagramPublishingClient(async()=>new Response('{}'),value));
});

test('every documented container status is distinct; unknown/mismatched containers fail closed',async()=>{
 for(const status of ['IN_PROGRESS','FINISHED','PUBLISHED','ERROR','EXPIRED']){const c=new InstagramPublishingClient(async()=>new Response(JSON.stringify({id:container,status_code:status})),origin);assert.equal((await c.containerStatus({containerId:container,accessToken:token})).status,status);}
 for(const payload of [{id:container,status_code:'UNKNOWN'},{id:media,status_code:'FINISHED'}]){const c=new InstagramPublishingClient(async()=>new Response(JSON.stringify(payload)),origin);await assert.rejects(c.containerStatus({containerId:container,accessToken:token}),kind('malformed_response'));}
});

test('publish transport/timeout/5xx/redirect/malformed outcomes are uncertain and never retried',async()=>{
 const responders=[async()=>{throw new Error('PRIVATE-ERROR-'+token);},async()=>new Response('{broken'),async()=>new Response(JSON.stringify({error:{code:2,is_transient:true,message:token}}),{status:503}),async()=>new Response('',{status:302}),async()=>new Response(JSON.stringify({id:'invalid'})),async()=>new Response('x'.repeat(65537))];
 for(const responder of responders){let calls=0;const c=new InstagramPublishingClient(async()=>{calls++;return responder();},origin);const result=await c.publishContainer({igUserId:actor,containerId:container,accessToken:token});assert.equal(result.outcome,'ambiguous');assert.equal(calls,1);assert.equal(JSON.stringify(result).includes(token),false);}
 let calls=0;const timeout=new InstagramPublishingClient(async()=>{calls++;return new Promise<Response>(()=>{});},origin,5);assert.equal((await timeout.publishContainer({igUserId:actor,containerId:container,accessToken:token})).outcome,'ambiguous');assert.equal(calls,1);
 for(const status of [400,401,403,429]){const c=new InstagramPublishingClient(async()=>new Response(JSON.stringify({error:{code:status===401?190:100,message:token}}),{status}),origin);assert.equal((await c.publishContainer({igUserId:actor,containerId:container,accessToken:token})).outcome,'rejected');}
});

test('result parsing requires exact media/owner/image/time and a safe canonical Instagram post permalink',async()=>{
 const base={id:media,owner:{id:'17841405793187219'},caption:'Fixture',media_type:'IMAGE',permalink:'https://www.instagram.com/p/FIXTURE_123/',timestamp:'2026-10-25T05:00:00Z'};
 for(const changed of [{id:container},{owner:null},{media_type:'VIDEO'},{timestamp:'bad'},{permalink:'https://instagram.com.evil.invalid/p/a/'},{permalink:base.permalink+'?token=private'}]){const c=new InstagramPublishingClient(async()=>new Response(JSON.stringify({...base,...changed})),origin);await assert.rejects(c.publication({mediaId:media,accessToken:token}),kind('malformed_response'));}
 for(const link of ['https://www.instagram.com/p/a/','https://instagram.com/p/Ab_-12/'])assert.equal(instagramPermalink(link),link);
 assert.equal(instagramPermalink('https://www.instagram.com/reel/a/'),null);
});

test('IG quota comes from the exact official response config and rejects missing/ambiguous limits',async()=>{
 const c=new InstagramPublishingClient(async(url,init)=>{assert.equal(url.pathname,`/v26.0/${actor}/content_publishing_limit`);assert.equal(url.searchParams.get('fields'),'config,quota_usage');assert.equal(init.method,'GET');return Response.json({data:[{quota_usage:17,config:{quota_total:83,quota_duration:7200}}]});},origin);
 assert.deepEqual(await c.publishingLimit({igUserId:actor,accessToken:token}),{quota_usage:17,quota_total:83,quota_duration:7200});
 for(const data of [[],[{}],[{quota_usage:1,config:{quota_total:0,quota_duration:86400}}],[{quota_usage:1,config:{quota_total:100}}],[{},{}]]){const bad=new InstagramPublishingClient(async()=>Response.json({data}),origin);await assert.rejects(bad.publishingLimit({igUserId:actor,accessToken:token}),kind('malformed_response'));}
});
