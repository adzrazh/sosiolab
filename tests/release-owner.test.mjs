import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runRelease} from '../scripts/install-production-owner.mjs';
import {verifyPublicRelease} from '../deploy/release-public-check.mjs';
import {createHash} from 'node:crypto';
import {URL} from 'node:url';
const {Response}=globalThis;
test('owner release orders both offsite proofs before activation and never runs an extra phase',()=>{
 const calls=[];assert.equal(runRelease((cmd,args)=>{calls.push([cmd,args]);return 0;},{command:'fixed-root-bootstrap'},'pinned-node','/workspace'),true);
 assert.equal(calls.length,5);assert.ok(calls[0][1].at(-1).endsWith(' prebackup'));assert.equal(calls[1][0],'pinned-node');assert.ok(calls[2][1].at(-1).endsWith(' prepare'));assert.equal(calls[3][0],'pinned-node');assert.ok(calls[4][1].at(-1).endsWith(' activate'));
});
test('each failed owner phase or offsite transfer stops without retries or activation',()=>{
 for(let fail=0;fail<5;fail++){let count=0;assert.equal(runRelease(()=>count++===fail?1:0,{command:'fixed-root-bootstrap'},'pinned-node','/workspace'),false);assert.equal(count,fail+1);}
});
test('classified dependency resume reuses prior backup and stops at any failed remaining phase',()=>{
 const calls=[];assert.equal(runRelease((cmd,args)=>{calls.push([cmd,args]);return 0;},{command:'fixed-root-bootstrap',resume_dependencies:true},'pinned-node','/workspace'),true);
 assert.equal(calls.length,3);assert.ok(calls[0][1].at(-1).endsWith(' resume-dependencies'));assert.equal(calls[1][0],'pinned-node');assert.ok(calls[2][1].at(-1).endsWith(' activate'));
 for(let fail=0;fail<3;fail++){let count=0;assert.equal(runRelease(()=>count++===fail?1:0,{command:'fixed-root-bootstrap',resume_dependencies:true},'pinned-node','/workspace'),false);assert.equal(count,fail+1);}
});
test('backup55 recovery neither rebuilds dependencies nor reruns migration phases',()=>{
 const calls=[];assert.equal(runRelease((cmd,args)=>{calls.push([cmd,args]);return 0;},{command:'fixed-root-bootstrap',repair_backup55:true},'pinned-node','/workspace'),true);
 assert.equal(calls.length,3);assert.ok(calls[0][1].at(-1).endsWith(' repair-backup55'));assert.equal(calls[1][0],'pinned-node');assert.ok(calls[2][1].at(-1).endsWith(' activate'));
});
test('normalized backup window resume performs only online backup, offsite and activation',()=>{
 const c={command:'fixed-root-bootstrap',resume_backup55:true},calls=[];
 assert.equal(runRelease((cmd,args)=>{calls.push([cmd,args]);return 0;},c,'pinned-node','/workspace'),true);
 assert.equal(calls.length,3);assert.ok(calls[0][1].at(-1).endsWith(' resume-backup55'));assert.equal(calls[1][0],'pinned-node');assert.ok(calls[2][1].at(-1).endsWith(' activate'));
 for(let fail=0;fail<3;fail++){let count=0;assert.equal(runRelease(()=>count++===fail?1:0,c,'pinned-node','/workspace'),false);assert.equal(count,fail+1);}
});
test('HTTPS verification binds exact assets and checks authentication without owner cookies',async()=>{
 const text='synthetic public asset',hash=createHash('sha256').update(text).digest('hex'),paths=[];
 function request(url,options){paths.push(url);assert.equal(options.headers.Cookie,undefined);const path=new URL(url).pathname;
  if(path==='/assets/fixture.js')return new Response(text);
  if(path==='/health')return Response.json({status:'ok'});
  if(path==='/login')return new Response('login',{headers:{'Cache-Control':'no-store'}});
  if(path==='/app')return new Response(null,{status:302,headers:{Location:'/login'}});
  return new Response(null,{status:401,headers:{'Cache-Control':'no-store'}});
 }
 const result=await verifyPublicRelease({'dist/client/assets/fixture.js':hash},request);assert.equal(result.assets,1);assert.equal(paths.length,5);
 await assert.rejects(verifyPublicRelease({'dist/client/assets/fixture.js':'a'.repeat(64)},request),/asset_checksum/);
 await assert.rejects(verifyPublicRelease({'dist/client/assets/../escape.js':hash},request),/asset_path/);
 await assert.rejects(verifyPublicRelease({'dist/client/assets/fixture.js':hash},url=>new URL(url).pathname==='/app'?new Response('leak'):request(url,{headers:{}})),/private_redirect/);
});
