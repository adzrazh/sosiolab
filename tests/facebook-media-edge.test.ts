import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyFacebookMediaEdge} from '../packages/providers/facebook-media-edge.js';

const url='https://sosial.botmoni.com/provider-media/facebook/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.jpg';
const bytes=Buffer.from('fixture jpeg bytes');const checksum=createHash('sha256').update(bytes).digest('hex');
const response=(headers:Record<string,string>,body=bytes,status=200)=>new Response(body,{status,headers});

test('Facebook media edge requires exact JPEG, no-store, bypass and checksum',async()=>{
 let seen:Request|undefined;
 await verifyFacebookMediaEdge(url,checksum,async(input,init)=>{seen=new Request(input,init);return response({'content-type':'image/jpeg','cache-control':'private, no-store','cf-cache-status':'BYPASS','age':'0'});});
 assert.equal(seen?.cache,'no-store');
 for(const bad of [
  response({'content-type':'image/png','cache-control':'no-store','cf-cache-status':'BYPASS'}),
  response({'content-type':'image/jpeg','cache-control':'private','cf-cache-status':'BYPASS'}),
  response({'content-type':'image/jpeg','cache-control':'no-store','cf-cache-status':'HIT'}),
  response({'content-type':'image/jpeg','cache-control':'no-store','cf-cache-status':'BYPASS'},Buffer.from('other bytes')),
 ])await assert.rejects(verifyFacebookMediaEdge(url,checksum,async()=>bad),/facebook_media_edge_unconfirmed/);
});
