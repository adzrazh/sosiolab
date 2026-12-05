import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FacebookPublishingClient,FacebookPublishingError} from '../packages/providers/facebook-publishing.js';

const cap='https://sosial.botmoni.com/provider-media/facebook/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.jpg';
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const origin='https://sosial.botmoni.com';
const client=(fetcher:(url:URL,init:RequestInit)=>Promise<Response>)=>new FacebookPublishingClient(fetcher,origin,100);

test('Facebook Page photo uses one authenticated POST and server capability URL',async()=>{
 let seen:{url:URL;init:RequestInit}|undefined;
 const c=client(async(url,init)=>{seen={url,init};return reply({id:'9001',post_id:'8001_9001'});});
 assert.deepEqual(await c.publishPhoto({pageId:'8001',accessToken:'secret-token',mediaUrl:cap,caption:'Caption'}),{outcome:'published',postId:'8001_9001',photoId:'9001'});
 assert.equal(seen?.url.href,'https://graph.facebook.com/v26.0/8001/photos');assert.equal(seen?.init.method,'POST');
 assert.equal((seen?.init.headers as Record<string,string>).Authorization,'Bearer secret-token');
 assert.equal(new URLSearchParams(String(seen?.init.body)).get('url'),cap);assert.equal(new URLSearchParams(String(seen?.init.body)).get('published'),'true');
 assert.equal(seen?.url.search,'');
});

test('rejects arbitrary or credential-bearing media URLs before provider request',async()=>{
 let calls=0;const c=client(async()=>{calls++;return reply({id:'1',post_id:'2'});});
 for(const mediaUrl of ['http://sosial.botmoni.com/provider-media/facebook/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.jpg',cap+'?access_token=bad','https://example.com/image.jpg'])
  await assert.rejects(c.publishPhoto({pageId:'8001',accessToken:'secret-token',mediaUrl,caption:'x'}),FacebookPublishingError);
 assert.equal(calls,0);
});

test('network timeout after photo request is ambiguous and never retried',async()=>{
 let calls=0;const c=new FacebookPublishingClient(async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,150));return reply({id:'1',post_id:'2'});},origin,10);
 assert.deepEqual(await c.publishPhoto({pageId:'8001',accessToken:'secret-token',mediaUrl:cap,caption:'x'}),{outcome:'ambiguous',reason:'facebook_publish_uncertain'});assert.equal(calls,1);
});

test('permission rejection is definitive and proof must bind Page, caption, timestamp and photo',async()=>{
 const denied=client(async()=>reply({error:{code:200}},403));
 assert.deepEqual(await denied.publishPhoto({pageId:'8001',accessToken:'secret-token',mediaUrl:cap,caption:'x'}),{outcome:'rejected',reason:'facebook_publish_rejected'});
 let proofUrl:URL|undefined;
 const c=client(async(url)=>{proofUrl=url;return reply({id:'8001_9001',from:{id:'8001'},message:'Caption',created_time:'2026-10-30T02:00:00+0000',attachments:{data:[{target:{id:'9001'},media:{image:{src:'https://scontent.example/image.jpg'}}}]}});});
 const proof=await c.photoProof({postId:'8001_9001',pageId:'8001',photoId:'9001',accessToken:'secret-token',caption:'Caption'});
 assert.equal(proof.postId,'8001_9001');assert.equal(proof.pageId,'8001');assert.equal(proof.message,'Caption');assert.equal(proof.photoId,'9001');
 assert.equal(proofUrl?.searchParams.get('fields'),'id,from,message,created_time,attachments{media,target}');assert.equal(proofUrl?.searchParams.has('access_token'),false);
 const wrong=client(async()=>reply({id:'8001_9001',from:{id:'9999'},message:'Caption',created_time:'2026-10-30T02:00:00Z',attachments:{data:[{target:{id:'9001'},media:{}}]}}));
 await assert.rejects(wrong.photoProof({postId:'8001_9001',pageId:'8001',photoId:'9001',accessToken:'secret-token',caption:'Caption'}),FacebookPublishingError);
});
