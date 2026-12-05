import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {FacebookReelWorker} from '../apps/worker/facebook.js';
import {EditorialService} from '../packages/domain/editorial.js';
import {FacebookConnectionService} from '../packages/domain/facebook-connections.js';
import {MediaService} from '../packages/domain/media.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {FacebookReelsClient} from '../packages/providers/facebook-reels.js';
import {facebookReelIssue} from '../packages/domain/facebook-publication.js';
import {instagramVariantIssue} from '../packages/domain/instagram-publication.js';
import {threadsVariantIssue} from '../packages/domain/threads-media.js';
import type {VariantDTO} from '../packages/domain/editorial-types.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {facebookProvider} from './facebook-fixture.js';
import {schedulerFixture} from './scheduler-fixture.js';

test('Facebook owner schedules Reel, keeps legacy default pause and never retries an ambiguous publish',async()=>{
 const f=await schedulerFixture();
 const directory=await mkdtemp(join(tmpdir(),'sosiolab-facebook-reel-'));
 try{
  const vault=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture');
  const provider=facebookProvider(),session='a'.repeat(64),key=randomUUID;
  await f.pool.query('INSERT INTO owner_mfa(user_id,workspace_id,secret_ciphertext) VALUES($1,$2,$3)',
   [f.owner,f.workspace,vault.seal({workspaceId:f.workspace,userId:f.owner,purpose:'owner_totp'},'A'.repeat(32))]);
  const connections=new FacebookConnectionService(f.pool,vault,{gateway:provider.gateway});
  const login=await connections.start(f.principal,session,f.brand,{},key());
  const candidate=await connections.complete(f.principal,session,login.attempt.id,login.state,'fixture');
  const connection=await connections.mutate(f.principal,candidate.id,{expected_version:candidate.version,candidate_id:candidate.candidates[0].id,reviewed_identity:true},key(),'confirm');
  assert.ok(connection.account_id);
  const editor=new EditorialService(f.pool,{liveFacebook:true,facebookReels:true});
  const scheduler=new SchedulerService(f.pool,{mode:'live',provider:'facebook',enabled:true,automaticScheduling:true,now:()=>f.clock.value});
  const path=join(directory,'fixture.mp4'),require=createRequire(import.meta.url);
  await promisify(execFile)(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i','color=c=blue:s=540x960:r=30','-f','lavfi','-i','anoisesrc=sample_rate=48000:seed=42','-t','61.5','-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-ac','2','-b:a','192k','-movflags','+faststart','-use_editlist','0','-y',path],{timeout:30000,windowsHide:true});
  const bytes=await readFile(path);
  const media=new MediaService(f.pool,directory);
  const input={filename:'fixture.mp4',rights_note:'Video sintetis pengujian.',bytes};
  await assert.rejects(media.upload(f.principal,f.brand,input,key()),/Batas audio Reel adalah 128 kbps/);
  const asset=await media.upload(f.principal,f.brand,{...input,facebookReel:true},key());
  assert.ok(asset.video&&asset.video.duration>60&&(asset.video.audio_bitrate??0)>=128_000);
  let sequence=0,upload='not_started',publishing='not_started',mode:'confirmed'|'uncertain'='confirmed',finishCalls=0,startCalls=0;
  const client=new FacebookReelsClient(async(input,init)=>{
   const url=new URL(String(input)),headers=new Headers(init?.headers);
   assert.equal(init?.redirect,'error');
   if(url.origin==='https://rupload.facebook.com'){
    assert.match(url.pathname,/^\/video-upload\/v27\.0\/[0-9]+$/);
    assert.equal(headers.get('authorization'),'OAuth fixture-page-'+provider.state.pageId);
    assert.equal(headers.get('offset'),'0');
    assert.equal(headers.get('file_size'),String(bytes.length));
    assert.deepEqual(init?.body,bytes);
    upload='completed';
    return Response.json({success:true});
   }
   assert.equal(url.origin,'https://graph.facebook.com');
   assert.equal(headers.get('authorization'),'Bearer fixture-page-'+provider.state.pageId);
   if(init?.method==='POST'){
    assert.equal(url.pathname,`/v26.0/${provider.state.pageId}/video_reels`);
    assert.ok(init.body instanceof URLSearchParams);
    if(init.body.get('upload_phase')==='start'){
     startCalls++;upload='not_started';publishing='not_started';const videoId=String(++sequence+100);
     return Response.json({video_id:videoId,upload_url:`https://rupload.facebook.com/video-upload/v27.0/${videoId}`});
    }
    finishCalls++;
    assert.equal(init.body.get('description'),'Caption fixture');
    assert.equal(init.body.get('video_state'),'PUBLISHED');
    if(mode==='uncertain')throw new Error('fixture timed out');
    publishing='completed';
    return Response.json({success:true});
   }
   assert.equal(url.searchParams.get('fields'),'status');
   return Response.json({id:url.pathname.split('/').at(-1),status:{uploading_phase:{status:upload},publishing_phase:{status:publishing,...publishing==='completed'?{publish_status:'published'}:{}}}});
  });
  const worker=new FacebookReelWorker(f.pool,scheduler,client,provider.gateway,vault,provider.config.clientId,directory,async()=>{});
  async function schedule(minute:number){
   const content=await editor.createContent(f.principal,f.brand,{editorial_mode:'direct',variants:[{provider:'facebook',format:'video',text:'Caption fixture',asset_ids:[asset.id],alt_text:''}]},key());
   const [variant]=content.revision.variants;
   assert.equal(instagramVariantIssue({...variant,provider:'instagram',instagram:{type:'reel',share_to_feed:true}}),'variant_incomplete');
   assert.equal(threadsVariantIssue(variant),'variant_incomplete');
   const at=new Date(f.at.getTime()+minute*60_000);
   const intent={expected_version:1,provider:'facebook',account_id:connection.account_id,local_time:at.toISOString().slice(0,16),timezone:'UTC'};
   assert.equal((await editor.preflight(f.principal,content.id,intent)).ready,true);
   const approval=await editor.approve(f.principal,content.id,{...intent,reviewed_snapshot:true},key());
   const input={expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1};
   const idempotency=key(),delivery=await scheduler.schedule(f.principal,approval.id,input,idempotency);
   assert.equal((await scheduler.schedule(f.principal,approval.id,input,idempotency)).id,delivery.id);
   return {delivery,at};
  }
  const [first,second,cancelled]=[await schedule(0),await schedule(1),await schedule(2)];
  assert.equal(await worker.runOnce(),false);
  assert.equal(startCalls,0);
  assert.equal((await scheduler.cancel(f.principal,cancelled.delivery.id,{expected_version:cancelled.delivery.version},key())).status,'cancelled');
  f.clock.value=first.at;
  assert.equal(await worker.runOnce(),true);
  const published=await scheduler.get(f.principal,first.delivery.id);
  assert.equal(published.status,'published');
  assert.equal(published.remote_id,'101');
  assert.equal(finishCalls,1);
  mode='uncertain';
  f.clock.value=second.at;
  assert.equal(await worker.runOnce(),true);
  const uncertain=await scheduler.get(f.principal,second.delivery.id);
  assert.equal(uncertain.status,'needs_review');
  assert.equal(uncertain.attempts.length,1);
  f.clock.value=cancelled.at;
  assert.equal(await worker.runOnce(),false);
  assert.equal(finishCalls,2);
  assert.equal(startCalls,2);
 }finally{
  await f.close();
  await rm(directory,{recursive:true,force:true});
 }
});

test('Facebook Reel only accepts a Meta upload URL for its own video ID',async()=>{
 for(const upload_url of [
  'https://rupload.facebook.com/video-upload/v27.0/456',
  'https://rupload.facebook.com/video-upload/v27.0/123?extra=1',
  'https://rupload.facebook.com/video-upload/v27.0/123#fragment',
  'https://rupload.facebook.com:8443/video-upload/v27.0/123',
  'https://rupload.facebook.com.example.invalid/video-upload/v27.0/123',
  'http://rupload.facebook.com/video-upload/v27.0/123',
 ]){
  const client=new FacebookReelsClient(async()=>Response.json({video_id:'123',upload_url}));
  await assert.rejects(client.start('321','fixture-token'),/facebook_publish_malformed_response/);
 }
});

test('Facebook Reel accepts the documented inclusive 3–90 seconds',()=>{
 const asset={id:randomUUID(),checksum:'a'.repeat(64),bytes:1024,width:540,height:960,mime:'video/mp4' as const,rights_note:'Fixture'};
 const variant:VariantDTO={provider:'facebook',format:'video',text:'Fixture',alt_text:'',asset_ids:[asset.id],payload_hash:'b'.repeat(64),assets:[]};
 for(const [duration,expected] of [[2.99,'facebook_reel_duration'],[3,null],[60,null],[61,null],[90,null],[90.01,'facebook_reel_duration'],[119.833,'facebook_reel_duration']] as const){
  const video={duration,fps:30,codec:'h264' as const,audio:null};
  assert.equal(facebookReelIssue({...variant,assets:[{...asset,video}]}),expected);
 }
});

test('Facebook Reel allows a versionless Meta upload URL only for its own ID',async()=>{
 const uploadUrl='https://rupload.facebook.com/video-upload/123';
 const client=new FacebookReelsClient(async()=>Response.json({video_id:'123',upload_url:uploadUrl}));
 assert.deepEqual(await client.start('321','fixture-token'),{videoId:'123',uploadUrl});
});

test('Facebook Reel resumes a saved session at the provider-confirmed byte offset',async()=>{
 const bytes=Buffer.from('test video');
 const client=new FacebookReelsClient(async(input,init)=>{
  const url=new URL(String(input));
  if(url.origin==='https://graph.facebook.com')return Response.json({id:'123',status:{uploading_phase:{status:'in_progress',bytes_transfered:4},publishing_phase:{status:'not_started'}}});
  assert.equal(url.href,'https://rupload.facebook.com/video-upload/123');
  const headers=new Headers(init?.headers);
  assert.equal(headers.get('file_size'),String(bytes.length));
  assert.equal(headers.get('offset'),'4');
  assert.deepEqual(init?.body,bytes.subarray(4));
  return Response.json({success:true});
 });
 const state=await client.status('123','fixture-token');
 assert.equal(state.uploadedBytes,4);
 await client.upload('123','fixture-token',bytes,{offset:state.uploadedBytes});
});
