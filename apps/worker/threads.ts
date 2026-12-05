import type {ThreadsMediaFetchService} from '../../packages/domain/threads-media-fetch.js';
import type {ThreadsMediaService,ThreadsPublication} from '../../packages/domain/threads-media.js';
import {verifyThreadsMediaEdge} from '../../packages/providers/threads-media-edge.js';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import type {PreparationFailure,WorkerClaim} from '../../packages/domain/scheduler-types.js';
import {ThreadsClient,THREADS_REQUIRED_SCOPES,type ThreadsResult} from '../../packages/providers/threads.js';
import {readThreadsCredential} from '../../packages/providers/threads-credentials.js';
import {TokenVault} from '../../packages/security/token-vault.js';
import type {WorkerEvent,WorkerStage} from './runtime.js';

interface ThreadsWorkerOptions {
 media?:ThreadsMediaFetchService;threadsMedia?:ThreadsMediaService;verifyMedia?:(url:string,checksum:string)=>Promise<void>;enabled?:boolean;workerId?:string;scheduler?:SchedulerService;now?:()=>Date;
 pollIntervalMs?:number;heartbeatIntervalMs?:number;
 onStage?:(stage:WorkerStage,claim:WorkerClaim)=>Promise<void>;onEvent?:(event:WorkerEvent)=>void;
}
class PreparationError extends Error{constructor(readonly failure:PreparationFailure){super('threads_preparation_failed');}}
function checked<T>(result:ThreadsResult<T>):T{
 if(result.ok)return result.value;
 const error=result.error;
 throw new PreparationError(error.kind==='rate_limit'?{kind:'rate_limit',reason:'threads_rate_limit',retry_after_seconds:error.retry_after_seconds??60}:
  ['transport','timeout','transient','malformed_response','response_too_large'].includes(error.kind)?{kind:'retryable',reason:'threads_prepare_retry'}:
  {kind:'permanent',reason:['authentication','permission'].includes(error.kind)?'threads_credential_unavailable':'threads_prepare_rejected'});
}
const unavailable=()=>new PreparationError({kind:'permanent',reason:'threads_credential_unavailable'});
function interval(value:number|undefined,fallback:number,min:number){const n=value??fallback;if(!Number.isSafeInteger(n)||n<min||n>60000)throw new Error('threads_worker_configuration_invalid');return n;}
/** Official API only. State, lease, authorization, quota reservation and pause live in the shared service. */
export class ThreadsWorker {
 readonly workerId:string;private readonly scheduler:SchedulerService;private readonly pollMs:number;private readonly heartbeatMs:number;
 private current:WorkerClaim|null=null;private leaseLost=false;private renewing=false;
 constructor(private readonly pool:Pool,private readonly client:ThreadsClient,private readonly vault:TokenVault,private readonly appId:string,private readonly options:ThreadsWorkerOptions={}){
  if(!/^[1-9][0-9]{0,39}$/.test(appId))throw new Error('threads_worker_configuration_invalid');
  this.workerId=options.workerId??randomUUID();if(!/^[a-f0-9-]{36}$/.test(this.workerId))throw new Error('threads_worker_configuration_invalid');
  this.scheduler=options.scheduler??new SchedulerService(pool,{mode:'live',enabled:options.enabled??false,threadsMedia:options.threadsMedia});
  if(!this.scheduler.isLive)throw new Error('threads_worker_mode_invalid');
  this.pollMs=interval(options.pollIntervalMs,1000,10);this.heartbeatMs=interval(options.heartbeatIntervalMs,5000,25);
 }
 private now(){return this.options.now?.()??new Date();}
 private event(event:WorkerEvent['event'],deliveryId?:string){this.options.onEvent?.({event,worker_id:this.workerId,...(deliveryId?{delivery_id:deliveryId}:{})});}
 private async stage(stage:WorkerStage,claim:WorkerClaim){await this.options.onStage?.(stage,claim);}
 private async renew(){
  if(this.renewing)return;this.renewing=true;
  try{if(this.current&&!await this.scheduler.heartbeat(this.current)){this.leaseLost=true;this.event('lease_lost',this.current.delivery_id);}await this.scheduler.workerHeartbeat(this.workerId,this.current?'working':'idle',this.current?.delivery_id);}
  catch{this.leaseLost=true;this.event('cycle_failed',this.current?.delivery_id);}finally{this.renewing=false;}
 }
 private async credential(claim:WorkerClaim):Promise<string>{
  if(claim.delivery.is_mock||claim.delivery.provider!=='threads')throw unavailable();
  const row=(await this.pool.query(`SELECT c.* FROM provider_connections c
   JOIN social_accounts a ON a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.id=c.account_id
   JOIN deliveries d ON d.workspace_id=a.workspace_id AND d.brand_id=a.brand_id AND d.account_id=a.id
   JOIN jobs j ON j.delivery_id=d.id
   WHERE d.id=$1 AND d.workspace_id=$2 AND d.brand_id=$3 AND d.account_id=$4 AND d.provider_account_id=$5
    AND a.provider_account_id=d.provider_account_id AND a.binding_version=d.binding_version
    AND NOT d.is_mock AND NOT a.is_mock AND NOT c.is_mock AND c.provider_account_id=d.provider_account_id
    AND c.state='connected' AND c.token_ciphertext IS NOT NULL AND c.token_expires_at>clock_timestamp()
    AND c.granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[]
    AND j.claim_token=$6 AND j.worker_id=$7 AND NOT j.done AND j.lease_until>clock_timestamp()`,
   [claim.delivery_id,claim.owner.workspaceId,claim.delivery.brand_id,claim.delivery.account_id,claim.delivery.provider_account_id,claim.token,claim.worker_id])).rows[0];
  if(!row)throw unavailable();
  let credential;
  try{credential=readThreadsCredential(this.vault.open({workspaceId:row.workspace_id,brandId:row.brand_id,connectionId:row.id,purpose:'threads_access_token'},row.token_ciphertext),this.appId,claim.delivery.provider_account_id,this.now());}catch{throw unavailable();}
  if(!credential||credential.expiresAt<=this.now().getTime()+15000)throw unavailable();
  return credential.accessToken;
 }
 private async verifyIdentity(accessToken:string,claim:WorkerClaim){
  const profile=checked(await this.client.profile({accessToken})),inspection=checked(await this.client.debugToken({accessToken,appAccessToken:accessToken}));
  if(profile.id!==claim.delivery.provider_account_id||inspection.user_id!==profile.id||!inspection.is_valid||inspection.app_id!==undefined&&inspection.app_id!==this.appId||inspection.expires_at*1000<=this.now().getTime()+15000||THREADS_REQUIRED_SCOPES.some(s=>!inspection.scopes.includes(s)))throw unavailable();
 }
 private async mediaContainer(claim:WorkerClaim,accessToken:string):Promise<string|null>{
  const plan=claim.snapshot.threads_publication as ThreadsPublication|undefined,variant=claim.snapshot.variant as {text:string;alt_text:string};
  if(!plan||!this.options.media)throw new PreparationError({kind:'permanent',reason:'threads_prepare_rejected'});
  const create=async(position:number,children?:string[]):Promise<string|null>=>{
   const intent=await this.scheduler.threadsMediaPreparation(claim,position);if(!intent||this.leaseLost)return null;
   if(intent.container_id)return intent.container_id;
   let result;
   if(children)result=await this.client.createCarouselContainer({userId:claim.delivery.provider_account_id,accessToken,text:variant.text,children});
   else{const item=plan.items[position<0?0:position],transport=await this.options.media!.issue(claim,item.asset.id);
    await (this.options.verifyMedia??verifyThreadsMediaEdge)(transport.url,item.checksum);
    if(this.leaseLost||!await this.scheduler.savePreparation(claim,'upload'))return null;
    result=await this.client.createMediaContainer({userId:claim.delivery.provider_account_id,accessToken,text:variant.text,altText:variant.alt_text,kind:item.mime==='video/mp4'?'VIDEO':'IMAGE',url:transport.url,carouselItem:position>=0});
   }
   // Unknown creation result cannot be retried into a replacement container.
   if(!result.ok){await this.scheduler.preparationUncertain(claim);return null;}
   return (await this.scheduler.threadsMediaPreparation(claim,position,result.value.id))?.container_id??null;
  };
  if(plan.format!=='carousel')return create(-1);
  const children:string[]=[];
  for(let position=0;position<plan.items.length;position++){
   const id=await create(position);if(!id)return null;children.push(id);
   const status=checked(await this.client.containerStatus({containerId:id,accessToken}));
   if(status.status==='IN_PROGRESS'){await this.scheduler.deferProcessing(claim);return null;}
   if(status.status!=='FINISHED'){await this.scheduler.preparationUncertain(claim);return null;}
  }
  return create(-1,children);
 }
 async runOnce():Promise<boolean>{
  await this.scheduler.recoverExpired();const claim=await this.scheduler.claim(this.workerId);if(!claim)return false;
  this.current=claim;this.leaseLost=false;let attemptId:string|null=null;
  try{
   await this.scheduler.workerHeartbeat(this.workerId,'working',claim.delivery_id);await this.stage('claimed',claim);
   if(this.leaseLost||!await this.scheduler.savePreparation(claim,'validation'))return true;
   let accessToken=await this.credential(claim);await this.verifyIdentity(accessToken,claim);
   let container=claim.delivery.preparation_container_id;
   if(!container){
    if(this.leaseLost||!await this.scheduler.savePreparation(claim,'upload'))return true;
    const variant=claim.snapshot.variant as {text:string;format:string;assets:unknown[]};
    if(variant.assets.length){container=await this.mediaContainer(claim,accessToken);if(!container)return true;}
    else {if(variant.format!=='text')throw new PreparationError({kind:'permanent',reason:'threads_prepare_rejected'});container=checked(await this.client.createTextContainer({userId:claim.delivery.provider_account_id,accessToken,text:variant.text})).id;}
   }
   if(this.leaseLost||!await this.scheduler.savePreparation(claim,'processing',container))return true;
   const processing=checked(await this.client.containerStatus({containerId:container,accessToken}));
   if(processing.status==='IN_PROGRESS'){await this.scheduler.deferProcessing(claim);return true;}
   if(processing.status==='PUBLISHED'){await this.scheduler.preparationUncertain(claim);return true;}
   if(processing.status!=='FINISHED')throw new PreparationError({kind:'permanent',reason:'threads_prepare_rejected'});
   if(this.leaseLost||!await this.scheduler.savePreparation(claim,'ready',container))return true;
   await this.stage('prepared',claim);await this.stage('before_send',claim);
   if(this.leaseLost||!await this.scheduler.savePreparation(claim,'ready',container))return true;
   accessToken=await this.credential(claim);await this.verifyIdentity(accessToken,claim);
   const observedAt=this.now(),quota=checked(await this.client.publishingLimit({userId:claim.delivery.provider_account_id,accessToken}));
   if(this.leaseLost||!await this.scheduler.recordQuota(claim,quota,observedAt))return true;
   if(quota.quota_usage>=quota.quota_total)throw new PreparationError({kind:'rate_limit',reason:'threads_rate_limit',retry_after_seconds:60});
   if(this.leaseLost)return true;
   const attempt=await this.scheduler.beginSend(claim);if(!attempt)return true;attemptId=attempt.id;
   await this.stage('send_started',claim);
   if(this.leaseLost||!await this.scheduler.sendPermission(claim,attempt.id)){
    await this.scheduler.complete(claim,attempt.id,{outcome:'ambiguous',reason:'worker_interrupted'});return true;
   }
   // No preparation, lookup or retry between durable attempt and this one public-effect request.
   const result=await this.client.publishContainer({userId:claim.delivery.provider_account_id,containerId:container,accessToken});
   await this.stage('effect_committed',claim);
   await this.scheduler.complete(claim,attempt.id,result.outcome==='published'?{outcome:'published',remote_id:result.remote_id,permalink_status:'not_supported'}:{outcome:result.outcome==='rejected'?'rejected':'ambiguous',reason:result.outcome==='rejected'?'threads_publish_rejected':'threads_publish_uncertain'});
   await this.stage('result_committed',claim);this.event('processed',claim.delivery_id);return true;
  }catch(error){
   try{
    if(attemptId)await this.scheduler.complete(claim,attemptId,{outcome:'ambiguous',reason:'result_unavailable'});
    else await this.scheduler.preparationFailed(claim,error instanceof PreparationError?error.failure:{kind:'retryable',reason:'threads_prepare_retry'});
   }catch{/* Lease recovery preserves a send boundary even if result storage is unavailable. */}
   this.event('cycle_failed',claim.delivery_id);return true;
  }finally{this.current=null;try{await this.scheduler.workerHeartbeat(this.workerId,'idle');}catch{this.event('cycle_failed');}}
 }
 async run(signal:AbortSignal,once=false):Promise<void>{
  await this.scheduler.workerHeartbeat(this.workerId,'idle');this.event('started');const timer=setInterval(()=>{void this.renew();},this.heartbeatMs);timer.unref();
  try{do{
   if(signal.aborted)break;
   try{if(!await this.runOnce())this.event('idle');}catch{this.event('cycle_failed');}
   if(once||signal.aborted)break;
   await new Promise<void>(resolve=>{const finish=()=>{clearTimeout(timeout);signal.removeEventListener('abort',finish);resolve();};const timeout=setTimeout(finish,this.pollMs);signal.addEventListener('abort',finish,{once:true});if(signal.aborted)finish();});
  }while(!signal.aborted);}finally{clearInterval(timer);while(this.renewing)await new Promise(resolve=>setTimeout(resolve,10));await this.scheduler.workerHeartbeat(this.workerId,'stopped');this.event('stopped');}
 }
}
