import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {schedulerFixture} from './scheduler-fixture.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {EditorialService} from '../packages/domain/editorial.js';
import {ConnectionService} from '../packages/domain/connections.js';
import {ThreadsClient} from '../packages/providers/threads.js';
import {threadsOAuthGateway} from '../packages/providers/threads-oauth.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {ThreadsWorker} from '../apps/worker/threads.js';
import type {WorkerStage} from '../apps/worker/runtime.js';
export async function livePilotFixture(options:{automaticScheduling?:boolean}={}){
 const f=await schedulerFixture(),vault=new TokenVault(new Map([['test',randomBytes(32)]]),'test'),appId='1165943799343413',providerId='29205364892481524',clock={value:new Date()};
 const state={created:0,published:0,processing:'FINISHED',quota:250,usage:0,result:'success',profileId:providerId};
 const calls:string[]=[];
 const client=new ThreadsClient(async(url,init)=>{
  const path=url.pathname;calls.push(path);let data:unknown;
  if(path==='/oauth/access_token')data={access_token:'fixture-short',user_id:providerId};
  else if(path==='/access_token')data={access_token:'fixture-long',token_type:'bearer',expires_in:5184000};
  else if(path==='/v1.0/me')data={id:state.profileId,username:'fixture_threads'};
  else if(path==='/debug_token')data={data:{is_valid:true,user_id:providerId,expires_at:Math.floor(Date.now()/1000)+5184000,scopes:['threads_basic','threads_content_publish']}};
  else if(path.endsWith('/threads_publishing_limit'))data={data:[{quota_usage:state.usage,config:{quota_total:state.quota,quota_duration:86400}}]};
  else if(path.endsWith('/threads_publish')){
   state.published++;
   if(state.result==='timeout')throw new Error('fixture-private-http-details');
   if(state.result==='5xx')return new Response(JSON.stringify({error:{code:2,message:'fixture-private-http-details'}}),{status:503});
   if(state.result==='rejected')return new Response(JSON.stringify({error:{code:190,message:'fixture-private-http-details'}}),{status:401});
   data={id:String(900000000+state.published)};
  }else if(path.endsWith('/threads')){
   assert.equal(init.method,'POST');const body=new URLSearchParams(init.body as string);assert.equal(body.get('auto_publish_text'),'false');assert.equal(body.get('text'),'Teks fixture yang telah disetujui.');
   data={id:String(800000000+(++state.created))};
  }else if(/^\/v1\.0\/800000\d+$/.test(path))data={id:path.split('/').at(-1),status:state.processing};
  else throw new Error('Unexpected fixture provider operation');
  return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
 });
 const gateway=threadsOAuthGateway(client,{clientId:appId,clientSecret:'fixture-secret',redirectUri:'https://fixture.invalid/oauth/callback'});
 const connections=new ConnectionService(f.pool,vault,{mode:'live',liveGateway:gateway,now:()=>clock.value}),editorial=new EditorialService(f.pool,{liveThreads:true});
 const scheduler=new SchedulerService(f.pool,{mode:'live',enabled:true,automaticScheduling:options.automaticScheduling,now:()=>clock.value,random:()=>0});
 const session='a'.repeat(64),started=await connections.start(f.principal,session,f.brand,{},randomUUID()),candidate=await connections.complete(f.principal,session,started.attempt.id,started.state,'fixture-code');
 const connection=await connections.confirm(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID());
 const at=new Date(Math.floor((Date.now()+180000)/60000)*60000);
 async function delivery(offset=0){
  const content=await editorial.createContent(f.principal,f.brand,{title:'Threads fixture '+randomUUID(),brief:'Fixture saja.',profile_revision_id:f.profile.id,sources:[{url:'https://fixture.invalid/source',note:'Sumber fiktif.',checked_at:new Date().toISOString().slice(0,10)}],variants:[{provider:'threads',format:'text',text:'Teks fixture yang telah disetujui.',asset_ids:[],alt_text:''}]},randomUUID());
  const approval=await editorial.approve(f.principal,content.id,{expected_version:1,provider:'threads',account_id:connection.account_id,local_time:new Date(at.getTime()+offset*60000).toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true},randomUUID());
  const item=await scheduler.schedule(f.principal,approval.id,{expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1},randomUUID());
  return {content,approval,delivery:item};
 }
 async function evidence(item:Awaited<ReturnType<typeof delivery>>){
  const id=randomUUID();await f.pool.query('INSERT INTO live_activation_evidence(id,workspace_id,brand_id,account_id,approval_id,provider_account_id,binding_version,snapshot_hash,backup_sha256,fence_sha256,checked_by,valid_until) VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11)',[id,f.workspace,f.brand,connection.account_id,item.approval.id,providerId,item.approval.snapshot_hash,'a'.repeat(64),'b'.repeat(64),f.owner,new Date(Date.now()+3600000)]);return id;
 }
 async function control(scope:'workspace'|'brand'|'account',paused:boolean){const id=scope==='workspace'?f.workspace:scope==='brand'?f.brand:connection.account_id;const current=(await scheduler.getControls(f.principal)).find(c=>c.scope===scope&&c.resource_id===id)!;return scheduler.setControl(f.principal,{scope,resource_id:id,expected_version:current.version,paused},randomUUID());}
 async function enable(item:Awaited<ReturnType<typeof delivery>>){const id=await evidence(item);for(const scope of ['workspace','brand','account'] as const)await control(scope,false);clock.value=new Date(item.delivery.scheduled_at);return id;}
 function worker(onStage?:(stage:WorkerStage)=>Promise<void>,service=scheduler){return new ThreadsWorker(f.pool,client,vault,appId,{scheduler:service,now:()=>clock.value,onStage:onStage?async(stage)=>onStage(stage):undefined});}
 const get=(item:Awaited<ReturnType<typeof delivery>>)=>scheduler.get(f.principal,item.delivery.id);
 return {...f,vault,appId,providerId,clock,state,calls,client,gateway,connection,connections,editorial,scheduler,at,delivery,enable,evidence,control,worker,get};
}
