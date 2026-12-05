import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ThreadsClient} from '../packages/providers/threads.js';
import {verifyThreadsPublication,type PublicationExpected} from '../packages/providers/threads-publication-proof.js';
const expected:PublicationExpected={postId:'17959513632251386',userId:'29205364892481524',username:'fixture_account',text:'Fixture approved text.',snapshotHash:'a'.repeat(64),scheduledAt:'2026-10-24T07:00:00Z',sendStartedAt:'2026-10-24T07:00:08Z',completedAt:'2026-10-24T07:00:10Z',observedPermalink:'https://www.threads.com/@fixture_account/post/Fixture123'},now=new Date('2026-10-24T08:00:00Z');
const publication={id:expected.postId,owner:{id:expected.userId},username:expected.username,text:expected.text,timestamp:'2026-10-24T07:00:09Z',permalink:'https://www.threads.net/@fixture_account/post/Fixture123'};
function client(change:Record<string,unknown>={}){let calls=0;return {get calls(){return calls;},client:new ThreadsClient(async(url,init)=>{calls++;assert.equal(url.origin,'https://graph.threads.com');assert.equal(url.pathname,'/v1.0/'+expected.postId);assert.equal(init.method,'GET');assert.equal(init.body,undefined);assert.equal(init.redirect,'error');return new Response(JSON.stringify({...publication,...change}),{headers:{'content-type':'application/json'}});})};}
test('publication proof links exact stored ID, owner, text, timestamp and observed official permalink with one GET',async()=>{
 const f=client(),proof=await verifyThreadsPublication(f.client,'fixture-private-token',expected,now);assert.equal(proof.verified,true);assert.equal(f.calls,1);
 if(proof.verified){assert.equal(proof.remote_id,expected.postId);assert.equal(proof.timestamp,'2026-10-24T07:00:09.000Z');assert.equal(proof.text_sha256.length,64);}
 assert.equal(JSON.stringify(proof).includes('fixture-private-token'),false);assert.equal(JSON.stringify(proof).includes(expected.text),false);
});
test('publication proof rejects wrong ID/owner/username/text/time/permalink without broad matching',async()=>{
 for(const change of [{id:'999'},{owner:{id:'999'}},{username:'different'},{text:'Changed'},{timestamp:'2026-10-23T07:00:09Z'},{timestamp:'2026-10-24T07:01:00Z'},{permalink:'https://www.threads.com/@fixture_account/post/Different'},{permalink:'https://evil.invalid/@fixture_account/post/Fixture123'},{permalink:publication.permalink+'?access_token=fixture-private-token'}]){
  const f=client(change);assert.equal((await verifyThreadsPublication(f.client,'fixture-private-token',expected,now)).verified,false);assert.equal(f.calls,1);
 }
});
test('publication proof fails closed before HTTP for invalid expectations and redacts transport errors',async()=>{
 for(const change of [{postId:'bad'},{observedPermalink:'https://evil.invalid/post'},{snapshotHash:'bad'},{sendStartedAt:'2026-10-24T06:59:59Z'},{completedAt:'2026-10-25T07:00:10Z'}]){const f=client();assert.deepEqual(await verifyThreadsPublication(f.client,'fixture-private-token',{...expected,...change},now),{verified:false,reason:'expected_invalid'});assert.equal(f.calls,0);}
 const c=new ThreadsClient(async()=>{throw new Error('fixture-private-token and raw error');});assert.deepEqual(await verifyThreadsPublication(c,'fixture-private-token',expected,now),{verified:false,reason:'provider_unavailable'});
});
