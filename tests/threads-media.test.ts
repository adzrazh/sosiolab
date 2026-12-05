import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import sharp from 'sharp';
import {livePilotFixture} from './live-pilot-fixture.js';
import {MediaService} from '../packages/domain/media.js';
import {EditorialService} from '../packages/domain/editorial.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {ThreadsMediaService,threadsVariantIssue,threadsMediaProofMatches} from '../packages/domain/threads-media.js';
import {ThreadsMediaFetchService} from '../packages/domain/threads-media-fetch.js';
import {ThreadsClient} from '../packages/providers/threads.js';
import {ThreadsWorker} from '../apps/worker/threads.js';
import {buildServer} from '../apps/web/server/app.js';
import {registerThreadsMediaFetch} from '../apps/web/server/threads-media-routes.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {newTotpSecret,totpCode} from '../packages/security/totp.js';

async function fixture(automaticScheduling=false){
 const f=await livePilotFixture({automaticScheduling}),root=await mkdtemp(resolve('.local/f4j-test-')),media=new MediaService(f.pool,root),threadsMedia=new ThreadsMediaService(f.pool,root);
 const editorial=new EditorialService(f.pool,{liveThreads:true,threadsMedia}),scheduler=new SchedulerService(f.pool,{mode:'live',enabled:true,threadsMedia,automaticScheduling,now:()=>f.clock.value,random:()=>0});
 const transport=new ThreadsMediaFetchService(f.pool,threadsMedia,scheduler,'https://fixture.invalid',true);
 const posts:URLSearchParams[]=[],state={uncertain:false,publish:0,processing:false};
 const client=new ThreadsClient(async(url,init)=>{
  let data:unknown;const path=url.pathname;
  if(path==='/v1.0/me')data={id:f.providerId,username:'fixture_threads'};
  else if(path==='/debug_token')data={data:{is_valid:true,user_id:f.providerId,expires_at:Math.floor(Date.now()/1000)+5184000,scopes:['threads_basic','threads_content_publish']}};
  else if(path.endsWith('/threads_publishing_limit'))data={data:[{quota_usage:0,config:{quota_total:250,quota_duration:86400}}]};
  else if(path.endsWith('/threads_publish')){state.publish++;if(state.uncertain)throw Error('fixture private');data={id:'900000001'};}
  else if(path.endsWith('/threads')){const body=new URLSearchParams(String(init.body));assert.equal(body.get('auto_publish_text'),'false');posts.push(body);data={id:String(800000000+posts.length)};}
  else if(/^\/v1\.0\/800000\d+$/.test(path))data={id:path.split('/').at(-1),status:state.processing?'IN_PROGRESS':'FINISHED'};
  else throw Error('unexpected fixture path');
  return new Response(JSON.stringify(data));
 });
 const image=await media.upload(f.principal,f.brand,{filename:'fixture.png',rights_note:'Fixture synthetic owned',bytes:await sharp({create:{width:480,height:600,channels:4,background:'#7555aaaa'}}).png().toBuffer()},randomUUID());
 async function video(){const path=resolve(root,'fixture.mp4'),require=createRequire(import.meta.url);await promisify(execFile)(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i','color=c=purple:s=360x640:r=30','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-use_editlist','0','-an','-y',path],{windowsHide:true,timeout:20000});return media.upload(f.principal,f.brand,{filename:'fixture.mp4',rights_note:'Fixture synthetic owned',bytes:await readFile(path)},randomUUID());}
 async function delivery(ids=[image.id],text='Caption media fixture'){
  const assets=await Promise.all(ids.map(id=>media.get(f.principal,id))),format=ids.length>1?'carousel':assets[0].mime==='video/mp4'?'video':'image';
  const content=await editorial.createContent(f.principal,f.brand,{editorial_mode:'direct',title:'Threads media fixture',brief:'',profile_revision_id:null,sources:[],variants:[{provider:'threads',format,text,asset_ids:ids,alt_text:'Gambar fixture transparan'}]},randomUUID());
  const approval=await editorial.approve(f.principal,content.id,{expected_version:1,provider:'threads',account_id:f.connection.account_id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true},randomUUID());
  const delivery=await scheduler.schedule(f.principal,approval.id,{expected_approval_version:1,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1},randomUUID());return {content,approval,delivery};
 }
 async function permit(enabled=true){await f.pool.query(`INSERT INTO threads_operating_permits(id,workspace_id,brand_id,account_id,provider_account_id,binding_version,enabled_by,valid_until,media_enabled) VALUES($1,$2,$3,$4,$5,1,$6,clock_timestamp()+interval '1 hour',$7)`,[randomUUID(),f.workspace,f.brand,f.connection.account_id,f.providerId,f.owner,enabled]);}
 const worker=(onStage?:NonNullable<ConstructorParameters<typeof ThreadsWorker>[4]>['onStage'])=>new ThreadsWorker(f.pool,client,f.vault,f.appId,{scheduler,media:transport,threadsMedia,now:()=>f.clock.value,verifyMedia:async(url,checksum)=>{const bytes=(await transport.readMedia(new URL(url).pathname.split('/').at(-1)!.slice(0,-4))).bytes;assert.equal(createHash('sha256').update(bytes).digest('hex'),checksum);},onStage});
 async function close(){await f.close();const base=resolve('.local');if(!root.startsWith(base+sep))throw Error('cleanup path');await rm(root,{recursive:true,force:true});}
 return {...f,root,media,threadsMedia,editorial,scheduler,transport,posts,state,client,image,video,delivery,permit,worker,close};
}

test('owner-scheduled Threads media needs no second media permit and preserves carousel order',async()=>{
 const f=await fixture(true);try{
  const secret=newTotpSecret(),at=new Date(Date.now()-60000);await enrollOwnerMfa(f.pool,f.vault,f.owner,f.workspace,secret,totpCode(secret,Math.floor(at.getTime()/30000)),at);
  const video=await f.video(),item=await f.delivery([f.image.id,video.id]);f.clock.value=new Date(item.delivery.scheduled_at);
  await f.worker().runOnce();await f.worker().runOnce();assert.equal((await f.scheduler.get(f.principal,item.delivery.id)).status,'published');
  assert.equal(f.state.publish,1);assert.deepEqual(f.posts.map(p=>p.get('media_type')),['IMAGE','VIDEO','CAROUSEL']);
  assert.equal((await f.pool.query('SELECT 1 FROM threads_operating_permits')).rowCount,0);
 }finally{await f.close();}
});

test('Threads media approval derives immutable PNG, preserves transparency, media-only caption and exact source scope',async()=>{
 const f=await fixture();try{const item=await f.delivery([f.image.id],'');const plan=item.approval.snapshot.threads_publication as import('../packages/domain/threads-media.js').ThreadsPublication;assert.equal(plan.items[0].mime,'image/png');assert.equal(plan.items[0].asset.id,f.image.id);assert.notEqual(plan.items[0].checksum,f.image.checksum);assert.equal(item.approval.snapshot.variant&&((item.approval.snapshot.variant as {text:string}).text),'');
 await assert.rejects(f.editorial.createContent(f.principal,f.otherBrand,{editorial_mode:'direct',title:'wrong brand',brief:'',sources:[],profile_revision_id:null,variants:[{provider:'threads',format:'image',text:'',asset_ids:[f.image.id],alt_text:'x'}]},randomUUID()));
 }finally{await f.close();}
});
test('existing text permit never enables Threads media and missing alt/invalid media are rejected',async()=>{
 const f=await fixture();try{const item=await f.delivery();await f.permit(false);await f.enable(item);await f.worker().runOnce();assert.equal(f.posts.length,0);const result=await f.scheduler.get(f.principal,item.delivery.id);assert.equal(result.reason,'threads_media_permit_required');assert.equal(result.attempts.length,0);const variant=item.content.revision.variants[0];assert.equal(threadsVariantIssue({...variant,alt_text:''}),'media_incomplete');assert.equal(threadsVariantIssue({...variant,format:'video'}),'variant_incomplete');
 }finally{await f.close();}
});
test('Threads image and video publish exactly once through typed containers with no implicit text fallback',async()=>{
 for(const kind of ['image','video'] as const){const f=await fixture();try{const asset=kind==='video'?await f.video():f.image,item=await f.delivery([asset.id]);await f.permit();await f.enable(item);await f.worker().runOnce();const result=await f.scheduler.get(f.principal,item.delivery.id);assert.equal(result.status,'published');assert.equal(result.attempts.length,1);assert.equal(f.state.publish,1);assert.equal(f.posts[0].get('media_type'),kind.toUpperCase());assert.equal(f.posts[0].get('is_carousel_item'),'false');assert.equal(await f.worker().runOnce(),false);assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM threads_media_preparations')).rows[0].n,1);
 }finally{await f.close();}}
});
test('Threads mixed carousel resumes ordered child containers across processing, with one parent and public attempt',async()=>{
 const f=await fixture();try{const video=await f.video(),item=await f.delivery([f.image.id,video.id]);await f.permit();await f.enable(item);f.state.processing=true;await f.worker().runOnce();assert.equal(f.posts.length,1);f.clock.value=new Date(f.clock.value.getTime()+6000);f.state.processing=false;await f.worker().runOnce();assert.equal((await f.scheduler.get(f.principal,item.delivery.id)).status,'published');assert.deepEqual(f.posts.map(p=>p.get('media_type')),['IMAGE','VIDEO','CAROUSEL']);assert.equal(f.posts[2].get('children'),'800000001,800000002');assert.equal(f.posts[0].has('text'),false);assert.equal(f.state.publish,1);
 }finally{await f.close();}
});
test('Threads capability is unavailable after pause and exposes no media through private endpoint errors',async()=>{
 const f=await fixture();try{const item=await f.delivery();await f.permit();await f.enable(item);let cap='';await f.worker(async(stage,claim)=>{if(stage==='claimed'){await f.scheduler.savePreparation(claim,'upload');cap=(await f.transport.issue(claim,f.image.id)).url;await f.control('account',true);}}).runOnce();await assert.rejects(f.transport.readMedia(new URL(cap).pathname.split('/').at(-1)!.slice(0,-4)),{code:'not_found'});assert.equal(f.state.publish,0);assert.equal(f.posts.length,0);
 const app=await buildServer({pool:f.pool,origin:'http://127.0.0.1:4312',storageRoot:f.root});registerThreadsMediaFetch(app,f.transport);const response=await app.inject({method:'GET',url:new URL(cap).pathname});assert.equal(response.statusCode,404);assert.equal(response.headers['cache-control'],'no-store');await app.close();
 }finally{await f.close();}
});
test('Threads video capability supports exact ranges, enforces count/expiry and refuses tampered original bytes',async()=>{
 const f=await fixture();try{
  const video=await f.video(),item=await f.delivery([video.id]);await f.permit();await f.enable(item);const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);assert.equal(await f.scheduler.savePreparation(claim,'upload'),true);
  const cap=(await f.transport.issue(claim,video.id)).url,path=new URL(cap).pathname,token=path.split('/').at(-1)!.slice(0,-4);
  const app=await buildServer({pool:f.pool,origin:'http://127.0.0.1:4312',storageRoot:f.root});registerThreadsMediaFetch(app,f.transport);
  try{const part=await app.inject({method:'GET',url:path,headers:{range:'bytes=0-15'}});assert.equal(part.statusCode,206);assert.equal(part.rawPayload.length,16);assert.equal(part.headers['content-type'],'video/mp4');assert.equal(part.headers['cache-control'],'no-store');assert.equal((await app.inject({method:'GET',url:path,headers:{range:'bytes=1-0'}})).statusCode,416);
   await f.pool.query('UPDATE threads_media_fetches SET fetch_count=64 WHERE delivery_id=$1',[item.delivery.id]);await assert.rejects(f.transport.readMedia(token),{code:'not_found'});
   const next=await f.transport.issue(claim,video.id);f.clock.value=new Date(f.clock.value.getTime()+600001);await assert.rejects(f.transport.readMedia(new URL(next.url).pathname.split('/').at(-1)!.slice(0,-4)),{code:'not_found'});
  }finally{await app.close();}
  f.clock.value=new Date(item.delivery.scheduled_at);const next=await f.transport.issue(claim,video.id),row=(await f.pool.query('SELECT storage_key FROM assets WHERE id=$1',[video.id])).rows[0],file=resolve(f.root,row.storage_key);assert.ok(file.startsWith(f.root+sep));await writeFile(file,Buffer.from('tampered fixture'));await assert.rejects(f.transport.readMedia(new URL(next.url).pathname.split('/').at(-1)!.slice(0,-4)),{code:'not_found'});
 }finally{await f.close();}
});
test('Threads unknown create and public result never create replacement containers or duplicate public attempts',async()=>{
 for(const kind of ['create','publish'] as const){const f=await fixture();try{const item=await f.delivery();await f.permit();await f.enable(item);if(kind==='publish')f.state.uncertain=true;else {const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);await f.scheduler.savePreparation(claim,'upload');await f.scheduler.threadsMediaPreparation(claim,-1);f.clock.value=new Date(f.clock.value.getTime()+121000);}
 await f.worker().runOnce();assert.equal((await f.scheduler.get(f.principal,item.delivery.id)).status,'needs_review');f.clock.value=new Date(f.clock.value.getTime()+121000);await f.worker().runOnce();assert.equal(f.state.publish,kind==='publish'?1:0);assert.equal(f.posts.length,kind==='publish'?1:0);
 }finally{await f.close();}}
});
test('Threads media proof enforces type and carousel order, not just matching caption',()=>{
 const asset={id:randomUUID(),checksum:'a'.repeat(64),mime:'image/webp',bytes:5,width:480,height:600,rights_note:'owned'},image={asset,mime:'image/png' as const,checksum:'b'.repeat(64),bytes:10},video={...image,mime:'video/mp4' as const};const plan={version:1 as const,format:'carousel' as const,items:[image,video]};
 assert.equal(threadsMediaProofMatches(plan,{media_type:'TEXT_POST'}),false);assert.equal(threadsMediaProofMatches(plan,{media_type:'CAROUSEL_ALBUM',children:[{media_type:'VIDEO'},{media_type:'IMAGE'}]}),false);assert.equal(threadsMediaProofMatches(plan,{media_type:'CAROUSEL_ALBUM',children:[{media_type:'IMAGE'},{media_type:'VIDEO'}]}),true);
});
