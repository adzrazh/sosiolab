import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import sharp from 'sharp';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {InstagramRoutineService} from '../packages/domain/instagram-routine.js';
import {InstagramPublishingClient} from '../packages/providers/instagram-publishing.js';
import {InstagramWorker} from '../apps/worker/instagram.js';
import type {VariantInput} from '../packages/domain/editorial-types.js';
import {buildServer} from '../apps/web/server/app.js';
import {createPool} from '../packages/database/index.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
const exec=promisify(execFile),require=createRequire(import.meta.url);
export async function formatVideo(folder:string){const path=join(folder,'fixture.mp4');await exec(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i','color=c=purple:s=360x640:r=30','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-use_editlist','0','-an','-y',path],{timeout:20000,windowsHide:true,maxBuffer:65536});return readFile(path);}
async function fixture(automaticScheduling=false){
 const f=await instagramWorkerFixture({automaticScheduling}),posts:Record<string,unknown>[]=[],state={type:'reel',text:'A Reel, never a feed photo.',proof:'REELS',media:'VIDEO',lose:false,afterCreate:undefined as undefined|(()=>Promise<void>)};
 const client=new InstagramPublishingClient(async(url,init)=>{
  if(url.pathname.endsWith('/content_publishing_limit'))return Response.json({data:[{quota_usage:0,config:{quota_total:100,quota_duration:86400}}]});
  if(url.pathname.endsWith('/media')){const body=JSON.parse(String(init.body));posts.push(body);if(body.image_url||body.video_url){const cap=new URL(body.image_url??body.video_url);const data=await f.cap.readMedia(cap.pathname.split('/').at(-1)!.slice(0,-4));assert.equal(data.mime,body.video_url?'video/mp4':'image/jpeg');}await state.afterCreate?.();if(state.lose)throw new Error('fixture lost response');return Response.json({id:String(880000+posts.length)});}
  if(url.pathname.endsWith('/media_publish')){posts.push({publish:true});return Response.json({id:'990099'});}
  if(url.pathname==='/v26.0/990099')return Response.json({id:'990099',owner:{id:f.providerId},caption:state.text,media_type:state.media,media_product_type:state.proof,permalink:state.proof==='STORY'?'https://www.instagram.com/stories/fixture_ig/990099/':`https://www.instagram.com/${state.proof==='REELS'?'reel':'p'}/fixture123/`,timestamp:f.clock.value.toISOString().replace(/\.\d{3}Z$/,'Z'),...(state.media==='CAROUSEL_ALBUM'?{children:{data:[{id:'701',media_type:'IMAGE'},{id:'702',media_type:'IMAGE'}]}}:{})});
  return Response.json({id:url.pathname.split('/').at(-1),status_code:'FINISHED'});
 },'https://sosiolab.example');
 const ops=new InstagramRoutineService(f.pool,{appId:f.appId,vault:f.vault,identity:f.oauth,publishing:client,now:()=>f.clock.value,automaticScheduling});
 async function permit(formats=true){await f.ready();await ops.check(f.principal,f.connection.account_id!);const version=(await f.pool.query('SELECT version FROM instagram_account_clearances WHERE account_id=$1',[f.connection.account_id])).rows[0]?.version??0;return ops.permit(f.principal,f.connection.account_id!,{expected_binding_version:1,expected_operation_version:version,reviewed_account:true,no_other_publisher:true,duration_days:7,...formats?{reviewed_formats:true}:{}},randomUUID());}
 async function prepare(variant:VariantInput,ids:string[]=[]){state.text=variant.text;const content=await f.editorial.createContent(f.principal,f.brand,{editorial_mode:'direct',title:'',brief:'',profile_revision_id:null,sources:[],variants:[variant]},randomUUID());const body={expected_version:1,provider:'instagram' as const,account_id:f.connection.account_id!,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true as const,instagram_image_ids:ids,instagram_ai_generated:false};const {reviewed_snapshot:_reviewed,...proposal}=body;const check=await f.editorial.preflight(f.principal,content.id,proposal);assert.equal(check.ready,true);const approval=await f.editorial.approve(f.principal,content.id,body,randomUUID());const delivery=await f.scheduler.schedule(f.principal,approval.id,{expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1},randomUUID());return {content,approval,delivery};}
 async function enable(delivery:{scheduled_at:string}){for(const scope of ['workspace','brand','account'] as const)await f.control(scope,false);f.clock.value=new Date(delivery.scheduled_at);await f.ready();}
 const worker=()=>new InstagramWorker(f.pool,client,f.oauth,f.vault,f.appId,f.scheduler,f.cap,{now:()=>f.clock.value,verifyMedia:async(url)=>{await f.cap.read(new URL(url).pathname.split('/').at(-1)!.slice(0,-4));}});
 return {...f,posts,state,ops,permit,prepare,enable,formatWorker:worker};
}

test('owner-scheduled Carousel, Reel and Story publish their exact format without a routine permit or second approval',async()=>{
 for(const kind of ['carousel','reel','story'] as const){const f=await fixture(true);try{
  let variant:VariantInput,ids:string[]=[];
  if(kind==='reel'){
   const asset=await f.media.upload(f.principal,f.brand,{filename:'scheduled-reel.mp4',rights_note:'Fixture owned',bytes:await formatVideo(f.directory)},randomUUID());
   variant={provider:'instagram',format:'video',text:'Scheduled Reel.',alt_text:'',asset_ids:[asset.id],instagram:{type:'reel',share_to_feed:false}};
  }else{
   const story=kind==='story',asset=await f.media.upload(f.principal,f.brand,{filename:'scheduled.png',rights_note:'Fixture owned',bytes:await sharp({create:{width:story?360:400,height:story?640:500,channels:3,background:'#223344'}}).png().toBuffer()},randomUUID());
   const assets=story?[asset]:[f.asset,asset];
   ids=(await Promise.all(assets.map(a=>f.images.prepare(f.principal,a.id,{expected_checksum:a.checksum,is_ai_generated:false,...story?{placement:'story' as const}:{}},randomUUID())))).map(i=>i.id);
   variant={provider:'instagram',format:story?'image':'carousel',text:story?'':'Scheduled carousel.',alt_text:'Owned fixture.',asset_ids:assets.map(a=>a.id),instagram:{type:story?'story':'post',share_to_feed:false}};
   f.state.proof=story?'STORY':'FEED';f.state.media=story?'IMAGE':'CAROUSEL_ALBUM';
  }
  const item=await f.prepare(variant,ids);f.clock.value=new Date(item.delivery.scheduled_at);assert.equal((await f.ops.maintain()).checked,1);
  await f.formatWorker().runOnce();await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published',kind);
  assert.equal(f.posts.filter(p=>p.publish).length,1);assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits')).rowCount,0);
  assert.equal(f.posts[kind==='carousel'?2:0].media_type,kind==='reel'?'REELS':kind==='story'?'STORIES':'CAROUSEL');
 }finally{await f.close();}}
});
test('MP4 is inspected server-side; Reel placement/feed flag persists and worker sends REELS with no feed fallback',async()=>{
 const f=await fixture();try{
  const bytes=await formatVideo(f.directory),asset=await f.media.upload(f.principal,f.brand,{filename:'reel.mp4',rights_note:'Fixture video rights.',bytes},randomUUID());assert.equal(asset.mime,'video/mp4');assert.equal(asset.video?.codec,'h264');assert.ok(asset.video!.duration>=3);
  await assert.rejects(f.media.upload(f.principal,f.brand,{filename:'fake.mp4',rights_note:'Fixture',bytes:Buffer.from('not a video')},randomUUID()));
  await assert.rejects(f.media.upload({type:'ai',workspaceId:f.workspace,principalId:randomUUID()},f.brand,{filename:'reel.mp4',rights_note:'Fixture',bytes},randomUUID()));
  await f.permit();const variant:VariantInput={provider:'instagram',format:'video',text:f.state.text,alt_text:'',asset_ids:[asset.id],instagram:{type:'reel',share_to_feed:false}},item=await f.prepare(variant);
  assert.deepEqual(item.content.revision.variants[0].instagram,{type:'reel',share_to_feed:false});assert.equal((item.approval.snapshot.instagram_publication as {share_to_feed:boolean}).share_to_feed,false);
  await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');assert.equal(f.posts[0].media_type,'REELS');assert.equal(f.posts[0].share_to_feed,false);assert.ok(f.posts[0].video_url);assert.equal(f.posts.filter(p=>p.publish).length,1);await f.formatWorker().runOnce();assert.equal(f.posts.length,2);
 }finally{await f.close();}
});
test('a video published back as FEED stays needs_review; lost Reel create response never retries or creates image post',async()=>{
 for(const lost of [false,true]){const f=await fixture();try{const asset=await f.media.upload(f.principal,f.brand,{filename:'reel.mp4',rights_note:'Fixture',bytes:await formatVideo(f.directory)},randomUUID());await f.permit();f.state.proof='FEED';f.state.lose=lost;const item=await f.prepare({provider:'instagram',format:'video',text:f.state.text,alt_text:'',asset_ids:[asset.id],instagram:{type:'reel',share_to_feed:true}});await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'needs_review');assert.equal(f.posts[0].media_type,'REELS');assert.equal(f.posts[0].share_to_feed,true);await f.formatWorker().runOnce();assert.equal(f.posts.filter(p=>p.media_type).length,1);assert.equal(f.posts.filter(p=>p.publish).length,lost?0:1);}finally{await f.close();}}
});
test('Carousel creates ordered children and one parent and preserves each fetch capability',async()=>{
 const f=await fixture();try{const a=f.asset,b=await f.media.upload(f.principal,f.brand,{filename:'second.png',rights_note:'Fixture',bytes:await sharp({create:{width:400,height:500,channels:3,background:'#112233'}}).png().toBuffer()},randomUUID());const images=await Promise.all([b,a].map(asset=>f.images.prepare(f.principal,asset.id,{expected_checksum:asset.checksum,is_ai_generated:false},randomUUID())));await f.permit();f.state.proof='FEED';f.state.media='CAROUSEL_ALBUM';const item=await f.prepare({provider:'instagram',format:'carousel',text:'Carousel fixture',alt_text:'Two example images.',asset_ids:[b.id,a.id],instagram:{type:'post',share_to_feed:false}},images.map(i=>i.id));await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');assert.equal(f.posts[0].is_carousel_item,true);assert.equal(f.posts[1].is_carousel_item,true);assert.deepEqual(f.posts[2].children,['880001','880002']);assert.equal(f.posts[2].media_type,'CAROUSEL');assert.equal(f.posts.filter(p=>p.publish).length,1);assert.equal((await f.pool.query('SELECT 1 FROM instagram_carousel_items WHERE delivery_id=$1',[item.delivery.id])).rowCount,2);
 }finally{await f.close();}
});

test('a lost carousel child or parent create response never retries and never publishes a partial carousel',async()=>{
 for(const loseAt of [1,3]){const f=await fixture();try{
  const b=await f.media.upload(f.principal,f.brand,{filename:'second.png',rights_note:'Fixture',bytes:await sharp({create:{width:400,height:500,channels:3,background:'#445566'}}).png().toBuffer()},randomUUID()),images=await Promise.all([f.asset,b].map(a=>f.images.prepare(f.principal,a.id,{expected_checksum:a.checksum,is_ai_generated:false},randomUUID())));await f.permit();f.state.proof='FEED';f.state.media='CAROUSEL_ALBUM';f.state.afterCreate=async()=>{f.state.lose=f.posts.length===loseAt;};const item=await f.prepare({provider:'instagram',format:'carousel',text:'No partial publication',alt_text:'Two images.',asset_ids:[f.asset.id,b.id],instagram:{type:'post',share_to_feed:false}},images.map(i=>i.id));await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'needs_review');assert.equal(f.posts.length,loseAt);assert.equal(f.posts.filter(p=>p.publish).length,0);await f.formatWorker().runOnce();assert.equal(f.posts.length,loseAt);
 }finally{await f.close();}}
});
test('Story is BUSINESS-only, has no silently discarded caption and sends STORIES with vertical JPEG',async()=>{
 const f=await fixture();try{const asset=await f.media.upload(f.principal,f.brand,{filename:'story.png',rights_note:'Fixture',bytes:await sharp({create:{width:360,height:640,channels:3,background:'#223344'}}).png().toBuffer()},randomUUID()),image=await f.images.prepare(f.principal,asset.id,{expected_checksum:asset.checksum,is_ai_generated:false,placement:'story'},randomUUID());await f.permit();f.state.proof='STORY';f.state.media='IMAGE';const variant:VariantInput={provider:'instagram',format:'image',text:'',alt_text:'Story image.',asset_ids:[asset.id],instagram:{type:'story',share_to_feed:false}},item=await f.prepare(variant,[image.id]);
  await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');assert.equal(f.posts[0].media_type,'STORIES');assert.equal(f.posts[0].caption,undefined);assert.equal(f.posts[0].share_to_feed,undefined);
  const draft=await f.editorial.createContent(f.principal,f.brand,{editorial_mode:'direct',title:'',brief:'',profile_revision_id:null,sources:[],variants:[{...variant,text:'This must not be discarded.'}]},randomUUID());await assert.rejects(f.editorial.approve(f.principal,draft.id,{expected_version:1,provider:'instagram',account_id:f.connection.account_id!,local_time:new Date(Date.now()+600000).toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true,instagram_image_ids:[image.id],instagram_ai_generated:false},randomUUID()));
 }finally{await f.close();}
});
test('old JPEG-only permits cannot activate new formats; media mismatch and cross-brand assets fail closed',async()=>{
 const f=await fixture();try{const asset=await f.media.upload(f.principal,f.brand,{filename:'reel.mp4',rights_note:'Fixture',bytes:await formatVideo(f.directory)},randomUUID());await f.permit(false);const item=await f.prepare({provider:'instagram',format:'video',text:f.state.text,alt_text:'',asset_ids:[asset.id],instagram:{type:'reel',share_to_feed:false}});await f.enable(item.delivery);await f.formatWorker().runOnce();assert.notEqual((await f.get(item.delivery.id)).status,'published');assert.equal((await f.pool.query('SELECT format_version FROM instagram_operating_permits WHERE revoked_at IS NULL')).rows[0].format_version,1);assert.equal(f.posts.length,0);
  await assert.rejects(f.editorial.createContent(f.principal,f.otherBrand,{editorial_mode:'direct',title:'',brief:'',sources:[],profile_revision_id:null,variants:[{provider:'instagram',format:'video',text:'Wrong brand',asset_ids:[asset.id],alt_text:'',instagram:{type:'reel',share_to_feed:false}}]},randomUUID()));
 }finally{await f.close();}
});
test('video capabilities are exact private MP4, ranged/no-store, bounded and immediately revoked by pause',async()=>{
 const f=await fixture();let app:Awaited<ReturnType<typeof buildServer>>|undefined;try{
  const bytes=await formatVideo(f.directory),asset=await f.media.upload(f.principal,f.brand,{filename:'private.mp4',rights_note:'Fixture',bytes},randomUUID());await f.permit();const item=await f.prepare({provider:'instagram',format:'video',text:'Capability fixture',asset_ids:[asset.id],alt_text:'',instagram:{type:'reel',share_to_feed:false}});await f.enable(item.delivery);const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);await f.scheduler.savePreparation(claim,'upload');const cap=await f.cap.issue(claim,asset.id),path=new URL(cap.url).pathname;
  app=await buildServer({pool:f.pool,origin:'https://sosiolab.example',storageRoot:f.directory,instagramMediaFetch:f.cap});
  const full=await app.inject({url:path});assert.equal(full.statusCode,200);assert.equal(full.headers['content-type'],'video/mp4');assert.equal(full.headers['cache-control'],'no-store');assert.deepEqual(full.rawPayload,bytes);
  const range=await app.inject({url:path,headers:{range:'bytes=0-15'}});assert.equal(range.statusCode,206);assert.deepEqual(range.rawPayload,bytes.subarray(0,16));assert.equal((await app.inject({url:path,headers:{range:'bytes=0-1,5-9'}})).statusCode,416);
  assert.equal((await app.inject({url:path.replace('.mp4','.jpg')})).statusCode,404);assert.equal((await app.inject({url:path+'?download=1'})).statusCode,404);
  await f.control('account',true);assert.equal((await app.inject({url:path})).statusCode,404);assert.equal((await f.pool.query('SELECT 1 FROM publish_attempts')).rowCount,0);
 }finally{await app?.close();await f.close();}
});
test('Story refuses Creator target; changing approved Reel feed option invalidates delivery before any create',async()=>{
 const f=await fixture();try{
  const asset=await f.media.upload(f.principal,f.brand,{filename:'story.png',rights_note:'Fixture',bytes:await sharp({create:{width:360,height:640,channels:3,background:'#667788'}}).png().toBuffer()},randomUUID()),image=await f.images.prepare(f.principal,asset.id,{expected_checksum:asset.checksum,is_ai_generated:false,placement:'story'},randomUUID());
  await f.pool.query("UPDATE instagram_connections SET account_type='MEDIA_CREATOR' WHERE account_id=$1",[f.connection.account_id]);
  const story=await f.editorial.createContent(f.principal,f.brand,{editorial_mode:'direct',title:'',brief:'',sources:[],profile_revision_id:null,variants:[{provider:'instagram',format:'image',text:'',asset_ids:[asset.id],alt_text:'Fixture Story',instagram:{type:'story',share_to_feed:false}}]},randomUUID());
  const input={expected_version:1,provider:'instagram',account_id:f.connection.account_id!,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',instagram_image_ids:[image.id],instagram_ai_generated:false};
  assert.ok((await f.editorial.preflight(f.principal,story.id,input)).issues.includes('instagram_story_business_required'));await assert.rejects(f.editorial.approve(f.principal,story.id,{...input,reviewed_snapshot:true},randomUUID()));
  await f.pool.query("UPDATE instagram_connections SET account_type='BUSINESS' WHERE account_id=$1",[f.connection.account_id]);await f.permit();
  const video=await f.media.upload(f.principal,f.brand,{filename:'reel.mp4',rights_note:'Fixture',bytes:await formatVideo(f.directory)},randomUUID()),variant:VariantInput={provider:'instagram',format:'video',text:'Exact placement',asset_ids:[video.id],alt_text:'',instagram:{type:'reel',share_to_feed:false}},item=await f.prepare(variant);
  await f.editorial.reviseContent(f.principal,item.content.id,{expected_version:1,editorial_mode:'direct',title:'',brief:'',sources:[],profile_revision_id:null,variants:[{...variant,instagram:{type:'reel',share_to_feed:true}}]},randomUUID());
  assert.ok((await f.editorial.getContent(f.principal,item.content.id)).approvals[0].invalidated_at);await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal(f.posts.length,0);assert.notEqual((await f.get(item.delivery.id)).status,'published');
 }finally{await f.close();}
});
test('typed adapter rejects invalid placement/media/URLs before HTTP and validates product type on proof',async()=>{
 let calls=0;const client=new InstagramPublishingClient(async()=>{calls++;return Response.json({id:'1'});},'https://sosiolab.example'),base={igUserId:'12345',accessToken:'fixture',type:'reel' as const,url:'https://sosiolab.example/provider-media/instagram/'+ 'A'.repeat(43)+'.mp4',mime:'video/mp4' as const,caption:'Fixture',altText:'',shareToFeed:false,isAiGenerated:false};
 for(const patch of [{url:'https://evil.invalid/movie.mp4'},{url:base.url+'?token=foo'},{type:'story' as const,shareToFeed:true},{mime:'image/jpeg' as const},{type:'carousel' as const,children:['1']},{type:'trial' as 'reel'}])await assert.rejects(client.createTypedContainer({...base,...patch}));assert.equal(calls,0);
});

test('video Story uses STORIES with video_url and rejects overlong or wrong-kind source metadata before approval',async()=>{
 const f=await fixture();try{
  const asset=await f.media.upload(f.principal,f.brand,{filename:'story.mp4',rights_note:'Fixture',bytes:await formatVideo(f.directory)},randomUUID());await f.permit();f.state.proof='STORY';f.state.media='VIDEO';
  const variant:VariantInput={provider:'instagram',format:'video',text:'',alt_text:'',asset_ids:[asset.id],instagram:{type:'story',share_to_feed:false}},item=await f.prepare(variant);await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');assert.equal(f.posts[0].media_type,'STORIES');assert.ok(f.posts[0].video_url);assert.equal(f.posts[0].caption,undefined);assert.equal(f.posts[0].share_to_feed,undefined);
  const {instagramVariantIssue}=await import('../packages/domain/instagram-publication.js');const saved=item.content.revision.variants[0];assert.ok(instagramVariantIssue({...saved,assets:[{...saved.assets[0],video:{duration:61,fps:30,codec:'h264',audio:null}}]}));assert.ok(instagramVariantIssue({...saved,instagram:{type:'post',share_to_feed:false}}));
 }finally{await f.close();}
});

test('restore57 preserves MP4 bytes, carousel checkpoints and explicit format grants while fencing scratch access',async()=>{
 const f=await fixture();let scratch:ReturnType<typeof createPool>|undefined;try{
  const b=await f.media.upload(f.principal,f.brand,{filename:'second.png',rights_note:'Fixture',bytes:await sharp({create:{width:400,height:500,channels:3,background:'#445566'}}).png().toBuffer()},randomUUID()),images=await Promise.all([f.asset,b].map(a=>f.images.prepare(f.principal,a.id,{expected_checksum:a.checksum,is_ai_generated:false},randomUUID())));
  const video=await f.media.upload(f.principal,f.brand,{filename:'restore.mp4',rights_note:'Fixture',bytes:await formatVideo(f.directory)},randomUUID());await f.permit();f.state.proof='FEED';f.state.media='CAROUSEL_ALBUM';const item=await f.prepare({provider:'instagram',format:'carousel',text:'Restore fixture',alt_text:'Two images.',asset_ids:[f.asset.id,b.id],instagram:{type:'post',share_to_feed:false}},images.map(i=>i.id));await f.enable(item.delivery);await f.formatWorker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');
  const source=new URL(process.env.TEST_DATABASE_URL!);source.searchParams.set('options',`-c search_path=${f.schema}`);const target=new URL(source);target.pathname='/sosiolab_restore_check';if(target.hostname!=='127.0.0.1'||target.port!=='55439'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid scratch target');
  const dir=resolve(f.directory,'backup'),restored=resolve(f.directory,'restored');await createLocalBackup(f.pool,source.toString(),process.env.PG_BIN,dir,f.directory);scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');assert.deepEqual(await verifyLocalRestore(target.toString(),process.env.PG_BIN,dir,restored),{tables:57,assets:6});
  assert.equal((await scratch.query('SELECT 1 FROM instagram_carousel_items WHERE delivery_id=$1 AND container_id IS NOT NULL',[item.delivery.id])).rowCount,2);assert.equal((await scratch.query('SELECT format_version,revoked_at FROM instagram_operating_permits')).rows[0].format_version,2);assert.ok((await scratch.query('SELECT revoked_at FROM instagram_operating_permits')).rows[0].revoked_at);assert.equal((await scratch.query('SELECT 1 FROM owner_mfa')).rowCount,0);
  const stored=(await f.pool.query('SELECT storage_key FROM assets WHERE id=$1',[video.id])).rows[0].storage_key;assert.deepEqual(await readFile(resolve(restored,stored)),(await f.media.read(f.principal,video.id)).bytes);assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,1);
 }finally{if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();}
});
