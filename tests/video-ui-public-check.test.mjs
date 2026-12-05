import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {waitForVideoWeb,checkVideoPublic} from '../deploy/video-ui-public-check.mjs';
const {URL,Response}=globalThis;

test('delayed HTTP readiness is awaited before immutable asset verification',async()=>{
 let health=0;const paths=[],waits=[],body='fixture';
 const request=async(url,options)=>{
  const path=new URL(url).pathname;paths.push(path);assert.equal(options.redirect,'manual');
  if(path==='/health')return ++health<3?new Response('',{status:502}):Response.json({status:'ok'});
  if(path==='/assets/fixture.js')return new Response(body);
  if(path==='/login')return new Response('',{headers:{'cache-control':'no-store'}});
  if(path==='/app')return new Response('',{status:302,headers:{location:'/login'}});
  if(path==='/api/v1/me')return new Response('',{status:401,headers:{'cache-control':'no-store'}});
  throw Error('unexpected request');
 };
 const result=await checkVideoPublic({'dist/client/assets/fixture.js':createHash('sha256').update(body).digest('hex')},request,async ms=>waits.push(ms));
 assert.equal(result.assets,1);assert.deepEqual(result.startup,{ready:true,attempts:3});assert.deepEqual(waits,[1000,1000]);
 assert.deepEqual(paths.slice(0,4),['/health','/health','/health','/assets/fixture.js']);
});
test('startup failure stops after bounded health GETs without attempting assets or sending content',async()=>{
 let n=0;await assert.rejects(waitForVideoWeb(async url=>{assert.equal(new URL(url).pathname,'/health');n++;return new Response('',{status:503});},async()=>{}),/web_readiness_timeout/);assert.equal(n,30);
});
test('wrong immutable asset remains a hard failure after readiness',async()=>{
 let assets=0;await assert.rejects(checkVideoPublic({'dist/client/assets/fixture.js':'a'.repeat(64)},async url=>{
  if(new URL(url).pathname==='/health')return Response.json({status:'ok'});assets++;return new Response('changed');
 },async()=>{}),/asset_checksum/);assert.equal(assets,1);
});
