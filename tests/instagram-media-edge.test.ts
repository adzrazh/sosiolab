import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {verifyInstagramMediaEdge} from '../packages/providers/instagram-media-edge.js';
const bytes=Buffer.from('fixture JPEG bytes'),checksum=createHash('sha256').update(bytes).digest('hex'),url='https://sosiolab.example/provider-media/instagram/'+'a'.repeat(43)+'.jpg';
test('IG media edge checks actual bytes through HTTPS with no-store and no redirects',async()=>{
 for(const cache of ['BYPASS','DYNAMIC',null])await verifyInstagramMediaEdge(url,checksum,async(input,init)=>{assert.equal(String(input),url);assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');return new Response(bytes,{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store',...(cache?{'CF-Cache-Status':cache}:{})}});});
});
test('IG media edge rejects caching, wrong bytes, non-JPEG and private transport errors without disclosing URL',async()=>{
 for(const [status,headers,body] of [[200,{'CF-Cache-Status':'HIT'},bytes],[200,{'CF-Cache-Status':'MISS'},bytes],[200,{Age:'10'},bytes],[200,{'Cache-Control':'public'},bytes],[200,{'Content-Type':'text/html'},bytes],[200,{},Buffer.from('wrong')],[302,{},bytes]] as const){
  await assert.rejects(verifyInstagramMediaEdge(url,checksum,async()=>new Response(body,{status,headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store',...headers}})),{message:'instagram_media_edge_unconfirmed'});
 }
 await assert.rejects(verifyInstagramMediaEdge(url,checksum,async()=>{throw new Error('PRIVATE '+url);}),{message:'instagram_media_edge_unconfirmed'});
 await assert.rejects(verifyInstagramMediaEdge(url,checksum,async()=>new Response(new Uint8Array(5*1024*1024+1),{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store'}})),{message:'instagram_media_edge_unconfirmed'});
});
