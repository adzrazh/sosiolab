import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mediaShape,permitMediaGet,boundedResponse,RESULT_FIELDS,MINIMAL_FIELDS} from '../scripts/instagram-pilot-proof.mjs';
import {runInstagramProof} from '../scripts/run-instagram-pilot-proof-owner.mjs';
const {Response}=globalThis;
const expected={mediaId:'18111102392213851',userId:'17841456222140616',subjectId:'29013552911600872',username:'terbitwebid',shortcode:'De8c-QzCZ_X',captionSha:createHash('sha256').update('approved').digest('hex')};
const base={id:expected.mediaId,owner:{id:expected.userId},caption:'approved',media_type:'IMAGE',permalink:'https://www.instagram.com/p/De8c-QzCZ_X/',timestamp:'2026-10-26T04:44:13+0000',username:expected.username};
test('diagnostic accepts object/string owner shape and reports subject separately without raw body',()=>{
 for(const owner of [{id:expected.userId},expected.userId,{id:expected.subjectId},undefined,123]){
  const out=mediaShape(JSON.stringify({...base,owner,private_field:'do-not-print'}),200,expected);
  assert.equal(out.owner_matches_user,owner===expected.userId||owner?.id===expected.userId);assert.equal(out.owner_matches_subject,owner?.id===expected.subjectId);
  assert.equal(out.caption_matches,true);assert.equal(out.timestamp,'2026-10-26T04:44:13.000Z');assert.ok(!JSON.stringify(out).includes('do-not-print'));assert.ok(!JSON.stringify(out).includes('approved'));
 }
});
test('diagnostic distinguishes username permalink and refuses query/credentials/foreign paths',()=>{
 for(const [permalink,shape,match] of [['https://www.instagram.com/terbitwebid/p/De8c-QzCZ_X/','username',true],['https://www.instagram.com/other/p/De8c-QzCZ_X/','username',false],['https://www.instagram.com/p/De8c-QzCZ_X/?token=private','unsafe',false],['https://instagram.com.evil.invalid/p/x/','unsafe',false],['https://secret@instagram.com/p/De8c-QzCZ_X/','unsafe',false]]){
  const out=mediaShape(JSON.stringify({...base,permalink}),200,expected);assert.equal(out.permalink_shape,shape);assert.equal(out.permalink_matches_observed,match);assert.ok(!JSON.stringify(out).includes('private'));if(!match)assert.equal(out.permalink,undefined);
 }
});
test('diagnostic omits provider error messages, invalid JSON and unsafe values',()=>{
 assert.deepEqual(mediaShape(JSON.stringify({error:{code:100,message:'SECRET'}}),400,expected),{http_status:400,json_valid:true,error_code:100});
 assert.deepEqual(mediaShape('SECRET',200,expected),{http_status:200,json_valid:false});
 const out=mediaShape(JSON.stringify({...base,caption:'changed',timestamp:'secret',owner:null}),200,expected);assert.equal(out.caption_matches,false);assert.equal(out.timestamp_valid,false);assert.equal(out.owner_matches_user,false);
});
test('read-only boundary permits only fixed two field lists and two GETs on the exact media',()=>{
 for(const fields of [RESULT_FIELDS,MINIMAL_FIELDS])permitMediaGet('https://graph.instagram.com/v26.0/'+expected.mediaId+'?fields='+fields,{method:'GET'},0,expected.mediaId);
 for(const [url,init,count] of [['https://graph.instagram.com/v26.0/'+expected.mediaId+'?fields='+RESULT_FIELDS,{method:'POST'},0],['https://graph.instagram.com/v26.0/'+expected.mediaId+'?fields='+RESULT_FIELDS,{method:'GET'},2],['https://graph.instagram.com/v26.0/'+expected.mediaId+'?fields='+RESULT_FIELDS+'&access_token=secret',{method:'GET'},0],['https://evil.invalid/v26.0/'+expected.mediaId+'?fields='+RESULT_FIELDS,{method:'GET'},0],['https://graph.instagram.com/v26.0/1?fields='+RESULT_FIELDS,{method:'GET'},0]])assert.throws(()=>permitMediaGet(url,init,count,expected.mediaId));
});
test('response reader rejects oversized and redirect bodies',async()=>{
 assert.equal((await boundedResponse(new Response('{}'))).toString(),'{}');
 await assert.rejects(boundedResponse(new Response('x'.repeat(65537))));await assert.rejects(boundedResponse(new Response('',{status:302})));await assert.rejects(boundedResponse(new Response('{}',{headers:{'content-length':'65537'}})));
});
test('owner proof launcher has one forced-TTY command, hash pinning and no retries',()=>{
 const h={shell_sha256:'a'.repeat(64),source_sha256:'b'.repeat(64)},calls=[];assert.equal(runInstagramProof((cmd,args)=>{calls.push({cmd,args});return 1;},h),1);assert.equal(calls.length,1);assert.equal(calls[0].cmd,'ssh');assert.equal(calls[0].args[0],'-tt');assert.match(calls[0].args.at(-1),/probe-instagram-pilot\.sh a{64} b{64}$/);
 assert.throws(()=>runInstagramProof(()=>assert.fail('no SSH'),{...h,source_sha256:'bad;'}));
});
