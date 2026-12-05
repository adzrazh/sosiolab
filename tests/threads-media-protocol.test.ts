import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ThreadsClient} from '../packages/providers/threads.js';
import {verifyThreadsMediaEdge} from '../packages/providers/threads-media-edge.js';
import {createHash} from 'node:crypto';
const input={userId:'123456789',accessToken:'fixture-private',text:'Caption',altText:'Alt',kind:'IMAGE' as const,url:`https://media.example.invalid/provider-media/threads/${'a'.repeat(43)}.png`,carouselItem:false};
test('Threads media adapter fixes host, type and child order, excludes credentials from URLs and refuses arbitrary media URLs',async()=>{
 const bodies:URLSearchParams[]=[],client=new ThreadsClient(async(url,init)=>{assert.equal(url.origin,'https://graph.threads.com');assert.equal(url.searchParams.has('access_token'),false);assert.equal(init.redirect,'error');bodies.push(new URLSearchParams(String(init.body)));return new Response('{"id":"800000000001"}');});
 assert.equal((await client.createMediaContainer(input)).ok,true);assert.equal(bodies[0].get('image_url'),input.url);assert.equal(bodies[0].get('alt_text'),'Alt');assert.equal(bodies[0].get('auto_publish_text'),'false');assert.equal(bodies[0].get('media_type'),'IMAGE');
 await client.createMediaContainer({...input,kind:'VIDEO',url:input.url.replace('.png','.mp4'),carouselItem:true});assert.equal(bodies[1].has('text'),false);assert.equal(bodies[1].has('image_url'),false);assert.equal(bodies[1].get('is_carousel_item'),'true');
 await client.createCarouselContainer({...input,children:['999','888']});assert.equal(bodies[2].get('children'),'999,888');assert.equal(bodies[2].get('media_type'),'CAROUSEL');
 for(const url of ['https://arbitrary.invalid/image.png',input.url+'?token=secret',input.url.replace('https:','http:'),input.url.replace('media.example.invalid','127.0.0.1')])assert.equal((await client.createMediaContainer({...input,url})).ok,false);
 assert.equal((await client.createCarouselContainer({...input,children:['999','999']})).ok,false);assert.equal(bodies.length,3);
});
test('Threads media GET proof requires typed complete ordered children and rejects malformed metadata',async()=>{
 let malformed=false;const client=new ThreadsClient(async(url)=>{assert.ok(url.searchParams.get('fields')?.includes('children{id,media_type}'));return new Response(JSON.stringify({id:'999',owner:{id:'123456789'},username:'fixture',text:'',permalink:'https://www.threads.com/@fixture/post/FIXTURE',timestamp:new Date().toISOString(),media_type:'CAROUSEL_ALBUM',children:{data:malformed?[{id:'111',media_type:'TEXT_POST'}]:[{id:'111',media_type:'IMAGE'},{id:'222',media_type:'VIDEO'}]}}));});
 const proof=await client.publication({postId:'999',accessToken:'fixture-private',includeMedia:true});assert.equal(proof.ok,true);if(proof.ok)assert.deepEqual(proof.value.children?.map(c=>c.media_type),['IMAGE','VIDEO']);malformed=true;assert.equal((await client.publication({postId:'999',accessToken:'fixture-private',includeMedia:true})).ok,false);
});
test('Threads edge checks exact approved bytes and rejects cached or redirected transport',async()=>{
 const bytes=Buffer.from('fixture bytes'),checksum=createHash('sha256').update(bytes).digest('hex');
 await verifyThreadsMediaEdge(input.url,checksum,async()=>new Response(bytes,{headers:{'Content-Type':'image/png','Cache-Control':'no-store','cf-cache-status':'DYNAMIC'}}));
 for(const headers of [{'Content-Type':'image/png','Cache-Control':'public'},{'Content-Type':'image/webp','Cache-Control':'no-store'},{'Content-Type':'image/png','Cache-Control':'no-store','cf-cache-status':'HIT'}])await assert.rejects(verifyThreadsMediaEdge(input.url,checksum,async()=>new Response(bytes,{headers:headers as Record<string,string>})),/threads_media_edge_unconfirmed/);
 await assert.rejects(verifyThreadsMediaEdge(input.url,'b'.repeat(64),async()=>new Response(bytes,{headers:{'Content-Type':'image/png','Cache-Control':'no-store'}})));
});
