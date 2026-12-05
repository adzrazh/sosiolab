import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertPilotRow,assertLookupRequest,lookupInput,PILOT} from '../scripts/reconcile-instagram-pilot.mjs';
import {runInstagramOwnerFix} from '../scripts/run-instagram-owner-fix.mjs';
const row={id:PILOT.deliveryId,account_id:PILOT.accountId,brand_id:PILOT.brandId,provider:'instagram',is_mock:false,status:'needs_review',snapshot_hash:PILOT.snapshot,provider_account_id:PILOT.userId,current_provider:PILOT.userId,binding_version:1,current_binding:1,reported_remote_id:PILOT.mediaId,attempt_count:'1',lease_until:null,done:true,connection_state:'connected',snapshot:{instagram_image:{descriptor:{checksum:PILOT.imageSha}}}};
test('owner reconciliation guard pins the one completed existing delivery and never accepts a new send',()=>{
 assertPilotRow(row);assertPilotRow({...row,status:'published',remote_id:PILOT.mediaId,verified_at:'2026-10-26T05:00:00Z'});
 for(const change of [{id:'other'},{account_id:'other'},{brand_id:'other'},{provider:'threads'},{is_mock:true},{status:'scheduled'},{status:'publishing'},{current_binding:2},{provider_account_id:'123'},{reported_remote_id:'123'},{attempt_count:2},{lease_until:'active'},{done:false},{connection_state:'disconnected'},{snapshot_hash:'wrong'},{snapshot:{}},{status:'published',remote_id:PILOT.mediaId,verified_at:null}])assert.throws(()=>assertPilotRow({...row,...change}));
});
test('fresh proof transport allows exactly the identity and existing-media GETs',()=>{
 for(const path of ['/v26.0/me','/v26.0/'+PILOT.mediaId])assertLookupRequest('https://graph.instagram.com'+path+'?fields=id',{method:'GET'},0);
 for(const [url,init,count] of [['https://graph.instagram.com/v26.0/me',{method:'POST'},0],['https://graph.instagram.com/v26.0/me',{method:'GET'},2],['https://graph.instagram.com/v26.0/other',{method:'GET'},0],['https://graph.instagram.com/v26.0/me?access_token=private',{method:'GET'},0],['https://evil.invalid/v26.0/me',{method:'GET'},0]])assert.throws(()=>assertLookupRequest(url,init,count));
});
test('actual OAuth profile client is normalized to Bearer before the outbound GET guard',async()=>{
 const {InstagramOAuthClient}=await import('../packages/providers/instagram-oauth.ts');let calls=0;
 const c=new InstagramOAuthClient(async(url,init)=>{const [safe,request]=lookupInput(url,init,calls++);assert.equal(safe.searchParams.has('access_token'),false);assert.equal(request.headers.get('Authorization'),'Bearer fixture-private');return globalThis.Response.json({id:PILOT.subjectId,user_id:PILOT.userId,username:'terbitwebid',account_type:'BUSINESS'});});
 assert.equal((await c.profile('fixture-private')).id,PILOT.subjectId);assert.equal(calls,1);
 assert.throws(()=>lookupInput('https://evil.invalid/v26.0/me?access_token=private',{method:'GET'},0));
 assert.throws(()=>lookupInput('https://graph.instagram.com/v26.0/'+PILOT.mediaId+'?access_token=private',{method:'GET'},0));
});
test('owner updater uses forced TTY, one bounded update then PC offsite, with no retry',()=>{
 const h={shell_sha256:'a'.repeat(64),scheduler_sha256:'b'.repeat(64),cli_sha256:'c'.repeat(64)};
 for(const failed of [-1,0,1]){const calls=[];assert.equal(runInstagramOwnerFix((cmd,args)=>{calls.push({cmd,args});return calls.length-1===failed?1:0;},h),failed<0?0:1);assert.equal(calls.length,failed===0?1:2);assert.equal(calls[0].args[0],'-tt');assert.match(calls[0].args.at(-1),/fix-instagram-owner-proof\.sh a{64} b{64} c{64}$/);if(calls.length===2)assert.ok(calls[1].args[0].endsWith('offsite-sync.mjs'));}
 assert.throws(()=>runInstagramOwnerFix(()=>assert.fail('no SSH'),{...h,cli_sha256:'bad;'}));
});
