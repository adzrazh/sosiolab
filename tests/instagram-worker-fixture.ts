import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import sharp from 'sharp';
import {schedulerFixture} from './scheduler-fixture.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {EditorialService} from '../packages/domain/editorial.js';
import {InstagramImageService} from '../packages/domain/instagram-images.js';
import {InstagramMediaFetchService} from '../packages/domain/instagram-media-fetch.js';
import {MediaService} from '../packages/domain/media.js';
import {InstagramConnectionService} from '../packages/domain/instagram-connections.js';
import {InstagramOAuthClient,instagramGateway,INSTAGRAM_SCOPES} from '../packages/providers/instagram-oauth.js';
import {InstagramPublishingClient} from '../packages/providers/instagram-publishing.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {InstagramWorker} from '../apps/worker/instagram.js';
import type {WorkerStage} from '../apps/worker/runtime.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {newTotpSecret,totpCode} from '../packages/security/totp.js';
export async function instagramWorkerFixture(options:{automaticScheduling?:boolean;schemaVersion?:19|20}={}){
 const f=await schedulerFixture(options.schemaVersion),directory=await mkdtemp(resolve('.local','test-ig-worker-'));
 const clock={value:new Date()},vault=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture'),appId='2189865605278732',subjectId='29205364892481529',providerId='17841405793187219',origin='https://sosiolab.example';
 const state={refreshed:0,refreshHook:undefined as (()=>Promise<void>)|undefined,created:0,published:0,polls:0,statuses:['FINISHED'],result:'success',profileId:providerId,proofOwner:providerId,proofCaption:'JPEG fixture only.',usage:0,total:100,proofTime:'',remoteId:'990001',containerId:'880001'};const calls:string[]=[];
 const oauth=new InstagramOAuthClient(async url=>{
  if(url.pathname==='/oauth/access_token')return Response.json({access_token:'fixture-short',user_id:subjectId,permissions:INSTAGRAM_SCOPES});
  if(url.pathname==='/access_token')return Response.json({access_token:'fixture-long',token_type:'bearer',expires_in:5184000});
  if(url.pathname==='/refresh_access_token'){state.refreshed++;await state.refreshHook?.();return Response.json({access_token:'fixture-long',token_type:'bearer',expires_in:5184000});}
  assert.equal(url.pathname,'/v26.0/me');return Response.json({id:subjectId,user_id:state.profileId,username:'fixture_ig',account_type:'BUSINESS'});
 });
 const connections=new InstagramConnectionService(f.pool,vault,{gateway:instagramGateway(oauth,{clientId:appId,clientSecret:'fixture-secret',redirectUri:origin+'/oauth/instagram/callback'}),now:()=>clock.value});
 const started=await connections.start(f.principal,'a'.repeat(64),f.brand,{},randomUUID()),pending=await connections.pending(f.principal,'a'.repeat(64),started.state);
 const candidate=await connections.complete(f.principal,'a'.repeat(64),pending.id,started.state,'fixture-code');
 const connection=await connections.mutate(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID(),'confirm');
 const images=new InstagramImageService(f.pool,directory),media=new MediaService(f.pool,directory),editorial=new EditorialService(f.pool,{liveInstagram:true,instagramImages:images});
 const scheduler=new SchedulerService(f.pool,{mode:'live',provider:'instagram',enabled:true,instagramImages:images,automaticScheduling:options.automaticScheduling,instagramAppId:appId,now:()=>clock.value,random:()=>0});
 const cap=new InstagramMediaFetchService(f.pool,images,scheduler,origin,true);
 const client=new InstagramPublishingClient(async(url,init)=>{
  calls.push(init.method+' '+url.pathname);assert.equal(init.redirect,'error');assert.equal((init.headers as Record<string,string>).Authorization,'Bearer fixture-long');
  if(url.pathname.endsWith('/content_publishing_limit'))return Response.json({data:[{quota_usage:state.usage,config:{quota_total:state.total,quota_duration:86400}}]});
  if(url.pathname.endsWith('/media_publish')){state.published++;state.proofTime=clock.value.toISOString().replace(/\.\d{3}Z$/,'Z');if(state.result==='timeout')throw new Error('fixture-sensitive-http');if(state.result==='rejected')return Response.json({error:{code:190}},{status:401});return Response.json({id:state.remoteId});}
  if(url.pathname.endsWith('/media')){
   assert.equal(url.pathname,`/v26.0/${providerId}/media`);state.created++;const body=JSON.parse(String(init.body));assert.equal(body.caption,'JPEG fixture only.');assert.equal(body.is_ai_generated,true);
   const token=new URL(body.image_url).pathname.split('/').at(-1)!.slice(0,-4);assert.deepEqual(await cap.read(token),(await images.read(f.principal,image.id)).bytes);
   if(state.result==='create_timeout')throw new Error('fixture-sensitive-http');return Response.json({id:state.containerId});
  }
  if(url.pathname==='/v26.0/'+state.containerId){const status=state.statuses[Math.min(state.polls++,state.statuses.length-1)];return Response.json({id:state.containerId,status_code:status});}
  if(url.pathname==='/v26.0/'+state.remoteId){if(state.result==='proof_timeout')throw new Error('fixture-sensitive-http');return Response.json({id:state.remoteId,owner:{id:state.proofOwner},caption:state.proofCaption,media_type:'IMAGE',permalink:'https://www.instagram.com/p/fixture123/',timestamp:state.proofTime});}
  throw new Error('unexpected IG fixture path');
 },origin);
 const asset=await media.upload(f.principal,f.brand,{filename:'fixture.png',rights_note:'Fixture only.',bytes:await sharp({create:{width:400,height:500,channels:3,background:'#aabbcc'}}).png().toBuffer()},randomUUID());
 const image=await images.prepare(f.principal,asset.id,{expected_checksum:asset.checksum,is_ai_generated:true},randomUUID());
 const at=new Date(Math.floor((Date.now()+180000)/60000)*60000);
 const secret=newTotpSecret(),mfaTime=new Date(Date.now()-60000);await enrollOwnerMfa(f.pool,vault,f.owner,f.workspace,secret,totpCode(secret,Math.floor(mfaTime.getTime()/30000)),mfaTime);
 async function ready(){const n=clock.value;await f.pool.query(`INSERT INTO threads_operations_status(workspace_id,maintenance_at,backup_at,backup_sha256,offsite_at,offsite_backup_at,offsite_sha256,alert_tested_at,alert_healthy,disk_available_bytes) VALUES($1,$2,$2,$3,$2,$2,$3,$2,true,2147483648) ON CONFLICT(workspace_id) DO UPDATE SET maintenance_at=$2`,[f.workspace,n,'a'.repeat(64)]);await scheduler.workerHeartbeat(randomUUID(),'idle');}
 async function delivery(offset=0){
  const content=await editorial.createContent(f.principal,f.brand,{title:'IG fixture '+randomUUID(),brief:'Fixture only.',profile_revision_id:f.profile.id,sources:[{url:'https://fixture.invalid/source',note:'Fixture.',checked_at:new Date().toISOString().slice(0,10)}],variants:[{provider:'instagram',format:'image',text:'JPEG fixture only.',asset_ids:[asset.id],alt_text:'Fixture image.'}]},randomUUID());
  const approval=await editorial.approve(f.principal,content.id,{expected_version:1,provider:'instagram',account_id:connection.account_id,local_time:new Date(at.getTime()+offset*60000).toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true,instagram_image_id:image.id},randomUUID());
  const d=await scheduler.schedule(f.principal,approval.id,{expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1},randomUUID());return {content,approval,delivery:d};
 }
 async function evidence(item:Awaited<ReturnType<typeof delivery>>){
  const id=randomUUID(),now=clock.value;await f.pool.query('INSERT INTO live_activation_evidence(id,workspace_id,brand_id,account_id,approval_id,provider_account_id,binding_version,snapshot_hash,backup_sha256,fence_sha256,checked_by,valid_until) VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11)',[id,f.workspace,f.brand,connection.account_id,item.approval.id,providerId,item.approval.snapshot_hash,'a'.repeat(64),'b'.repeat(64),f.owner,new Date(now.getTime()+3600000)]);
  await f.pool.query('INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until) VALUES($1,$2,$3,$4,1,$5,$6,$5,$7,$8,$9,$10,$11)',[randomUUID(),f.workspace,f.brand,connection.account_id,providerId,subjectId,appId,'c'.repeat(64),f.owner,now,new Date(now.getTime()+3600000)]);return id;
 }
 async function control(scope:'workspace'|'brand'|'account',paused:boolean){const id=scope==='workspace'?f.workspace:scope==='brand'?f.brand:connection.account_id;const c=(await scheduler.getControls(f.principal)).find(c=>c.scope===scope&&c.resource_id===id)!;return scheduler.setControl(f.principal,{scope,resource_id:id,expected_version:c.version,paused},randomUUID());}
 async function enable(item:Awaited<ReturnType<typeof delivery>>){await ready();await evidence(item);for(const scope of ['workspace','brand','account'] as const)await control(scope,false);clock.value=new Date(item.delivery.scheduled_at);await ready();}
 function worker(onStage?:(stage:WorkerStage,claim:import('../packages/domain/scheduler-types.js').WorkerClaim)=>Promise<void>,service=scheduler){return new InstagramWorker(f.pool,client,oauth,vault,appId,service,cap,{now:()=>clock.value,onStage,verifyMedia:async(url,checksum)=>{const token=new URL(url).pathname.split('/').at(-1)!.slice(0,-4);assert.equal(createHash('sha256').update(await cap.read(token)).digest('hex'),checksum);},wait:async milliseconds=>{assert.equal(milliseconds,60000);clock.value=new Date(clock.value.getTime()+milliseconds);await ready();}});}
 return {...f,directory,vault,secret,appId,providerId,subjectId,clock,state,calls,oauth,connection,connections,images,media,image,asset,editorial,scheduler,cap,client,at,delivery,ready,evidence,enable,control,worker,get:(id:string)=>scheduler.get(f.principal,id),close:async()=>{await f.close();const target=resolve(directory);if(!target.startsWith(resolve('.local')+sep))throw new Error('Invalid cleanup');await rm(target,{recursive:true,force:true});}};
}
