import type {InstagramPublicationPlan} from '../../packages/domain/instagram-publication.js';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import type {WorkerClaim,PreparationFailure} from '../../packages/domain/scheduler-types.js';
import type {InstagramMediaFetchService} from '../../packages/domain/instagram-media-fetch.js';
import {InstagramPublishingClient,InstagramPublishingError} from '../../packages/providers/instagram-publishing.js';
import {InstagramOAuthClient,INSTAGRAM_SCOPES,readInstagramCredential} from '../../packages/providers/instagram-oauth.js';
import {TokenVault} from '../../packages/security/token-vault.js';
import type {WorkerEvent,WorkerStage} from './runtime.js';
import {verifyInstagramMediaEdge} from '../../packages/providers/instagram-media-edge.js';
interface Options {
 workerId?:string;now?:()=>Date;
 /** In-process test seam only. Runtime entrypoints never supply this. */
 wait?:(milliseconds:number)=>Promise<void>;
 verifyMedia?:(url:string,checksum:string)=>Promise<void>;
 onStage?:(stage:WorkerStage,claim:WorkerClaim)=>Promise<void>;onEvent?:(event:WorkerEvent)=>void;
}
class CredentialUnavailable extends Error{constructor(){super('instagram_credential_unavailable');}}
/** No secret/URL/HTTP response is returned to the caller or written to events. */
export class InstagramWorker {
 readonly workerId:string;
 constructor(private readonly pool:Pool,private readonly client:InstagramPublishingClient,private readonly identity:InstagramOAuthClient,private readonly vault:TokenVault,private readonly appId:string,private readonly scheduler:SchedulerService,private readonly media:InstagramMediaFetchService,private readonly options:Options={}){
  this.workerId=options.workerId??randomUUID();
  if(!/^[1-9][0-9]{0,31}$/.test(appId)||!this.scheduler.isLive||this.scheduler.liveProvider!=='instagram'||!/^[a-f0-9-]{36}$/.test(this.workerId))throw new Error('instagram_worker_configuration_invalid');
 }
 private now(){return this.options.now?.()??new Date();}
 private event(event:WorkerEvent['event'],id?:string){this.options.onEvent?.({event,worker_id:this.workerId,...(id?{delivery_id:id}:{})});}
 private async stage(stage:WorkerStage,claim:WorkerClaim){await this.options.onStage?.(stage,claim);}
 private async credential(claim:WorkerClaim){
  const row=(await this.pool.query(`SELECT c.*,k.subject_id,k.path_user_id,k.app_id FROM instagram_connections c
   JOIN social_accounts a ON a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.id=c.account_id
   JOIN deliveries d ON d.workspace_id=a.workspace_id AND d.brand_id=a.brand_id AND d.account_id=a.id
   JOIN jobs j ON j.delivery_id=d.id
   JOIN instagram_publish_checks k ON k.workspace_id=a.workspace_id AND k.brand_id=a.brand_id AND k.account_id=a.id
     AND k.binding_version=a.binding_version AND k.provider_account_id=a.provider_account_id AND k.revoked_at IS NULL AND k.checked_at<=$8 AND k.valid_until>$8 AND k.app_id=$9
   WHERE d.id=$1 AND d.workspace_id=$2 AND d.brand_id=$3 AND d.account_id=$4 AND d.provider_account_id=$5
   AND a.provider='instagram' AND d.provider='instagram' AND NOT a.is_mock AND NOT d.is_mock
   AND a.provider_account_id=d.provider_account_id AND a.binding_version=d.binding_version
   AND c.provider_account_id=d.provider_account_id AND c.state='connected' AND c.token_ciphertext IS NOT NULL AND c.token_expires_at>$8
   AND j.claim_token=$6 AND j.worker_id=$7 AND NOT j.done AND j.lease_until>$8 ORDER BY k.checked_at DESC LIMIT 1`,
   [claim.delivery_id,claim.owner.workspaceId,claim.delivery.brand_id,claim.delivery.account_id,claim.delivery.provider_account_id,claim.token,claim.worker_id,this.now(),this.appId])).rows[0];
  if(!row)throw new CredentialUnavailable();
  let credential;try{credential=readInstagramCredential(this.vault.open({workspaceId:row.workspace_id,brandId:row.brand_id,connectionId:row.id,purpose:'instagram_access_token'},row.token_ciphertext),this.appId,claim.delivery.provider_account_id,this.now());}catch{throw new CredentialUnavailable();}
  if(!credential||credential.expiresAt<=this.now().getTime()+15000||credential.subjectId!==row.subject_id||![credential.userId,credential.subjectId].includes(row.path_user_id)||INSTAGRAM_SCOPES.some(s=>!credential.scopes.includes(s)||!row.granted_scopes.includes(s)))throw new CredentialUnavailable();
  const profile=await this.identity.profile(credential.accessToken);
  if(profile.id!==credential.subjectId||profile.user_id!==credential.userId||profile.username!==row.username||profile.account_type!==row.account_type)throw new CredentialUnavailable();
  return {accessToken:credential.accessToken,path:row.path_user_id as string};
 }
 async runOnce():Promise<boolean>{
  await this.scheduler.workerHeartbeat(this.workerId,'idle');await this.scheduler.recoverExpired();const claim=await this.scheduler.claim(this.workerId);if(!claim)return false;
  let lost=false,renewing=false,attemptId:string|null=null,createStarted=false;
  const renew=async()=>{if(renewing)return;renewing=true;try{if(!await this.scheduler.heartbeat(claim))lost=true;await this.scheduler.workerHeartbeat(this.workerId,'working',claim.delivery_id);}catch{lost=true;}finally{renewing=false;}};
  const timer=setInterval(()=>{void renew();},5000);timer.unref();
  try{
   await this.scheduler.workerHeartbeat(this.workerId,'working',claim.delivery_id);await this.stage('claimed',claim);
   if(lost||!await this.scheduler.savePreparation(claim,'validation'))return true;
   let credential=await this.credential(claim);
   if(lost||!await this.scheduler.savePreparation(claim,'upload'))return true;
   const checkpoint=await this.scheduler.instagramPreparation(claim);if(!checkpoint)return true;
   let container=checkpoint.container_id;
   if(!checkpoint.create&&!container){await this.scheduler.preparationUncertain(claim);return true;}
   if(checkpoint.create){
    createStarted=true;
    const plan=claim.snapshot.instagram_publication as InstagramPublicationPlan|undefined;
    const variant=claim.snapshot.variant as {text:string;alt_text:string};
    if(plan){
     const links:string[]=[];
     for(let position=0;position<plan.items.length;position++){
      const item=plan.items[position],carousel=plan.items.length>1;
      const checkpoint=carousel?await this.scheduler.instagramCarouselItem(claim,position):undefined;
      if(carousel&&(!checkpoint||!checkpoint.create)){await this.scheduler.preparationUncertain(claim);return true;}
      const selected=item.kind==='image'?item.image.id:item.asset.id,checksum=item.kind==='image'?item.image.descriptor.checksum:item.asset.checksum;
      const cap=await this.media.issue(claim,selected);
      await (this.options.verifyMedia??verifyInstagramMediaEdge)(cap.url,checksum);
      if(lost||!await this.scheduler.savePreparation(claim,'upload'))return true;
      const common={igUserId:credential.path,accessToken:credential.accessToken,caption:variant.text,altText:variant.alt_text,isAiGenerated:plan.is_ai_generated};
      const id=plan.type==='post'&&!carousel?(await this.client.createImageContainer({...common,imageUrl:cap.url})).id:
       (await this.client.createTypedContainer({...common,type:carousel?'carousel_item':plan.type==='reel'?'reel':'story',url:cap.url,mime:item.kind==='image'?'image/jpeg':'video/mp4',shareToFeed:plan.share_to_feed,...carousel?{caption:''}:{}})).id;
      if(carousel){
       if(!await this.scheduler.instagramCarouselItem(claim,position,id))return true;
       let ready=false;
       for(let poll=0;poll<5;poll++){
        if(lost||!await this.scheduler.savePreparation(claim,'upload'))return true;
        const state=await this.client.containerStatus({containerId:id,accessToken:credential.accessToken});
        if(state.status==='FINISHED'){ready=true;break;}
        if(state.status!=='IN_PROGRESS')throw new InstagramPublishingError('status','rejected');
        if(poll<4){await(this.options.wait?.(60000)??new Promise<void>(r=>setTimeout(r,60000)));await renew();}
       }
       if(!ready){await this.scheduler.preparationUncertain(claim);return true;}links.push(id);
      }else container=id;
     }
     if(plan.items.length>1){
      if(lost||!await this.scheduler.savePreparation(claim,'upload'))return true;
      container=(await this.client.createTypedContainer({igUserId:credential.path,accessToken:credential.accessToken,type:'carousel',caption:variant.text,altText:variant.alt_text,shareToFeed:false,isAiGenerated:plan.is_ai_generated,children:links})).id;
     }
    }else{
     const cap=await this.media.issue(claim),image=claim.snapshot.instagram_image as {descriptor:{checksum:string};is_ai_generated:boolean};
     await (this.options.verifyMedia??verifyInstagramMediaEdge)(cap.url,image.descriptor.checksum);
     if(lost||!await this.scheduler.savePreparation(claim,'upload'))return true;
     container=(await this.client.createImageContainer({igUserId:credential.path,accessToken:credential.accessToken,imageUrl:cap.url,caption:variant.text,altText:variant.alt_text,isAiGenerated:image.is_ai_generated})).id;
    }
    if(!container||!await this.scheduler.instagramContainer(claim,container))return true;
   }
   if(!container)throw new Error('instagram_container_unavailable');
   const processingStarted=this.now().getTime();let finished=false;
   for(let poll=0;poll<5;poll++){
    if(lost||this.now().getTime()>processingStarted+300000||!await this.scheduler.savePreparation(claim,'processing',container))return true;
    const status=await this.client.containerStatus({containerId:container,accessToken:credential.accessToken});
    if(status.status==='FINISHED'){finished=true;break;}
    if(status.status==='PUBLISHED'||!checkpoint.create){await this.scheduler.preparationUncertain(claim);return true;}
    if(status.status!=='IN_PROGRESS')throw new InstagramPublishingError('status','rejected');
    if(poll<4){await (this.options.wait?.(60000)??new Promise<void>(r=>setTimeout(r,60000)));await renew();}
   }
   if(!finished){await this.scheduler.preparationUncertain(claim);return true;}
   if(lost||!await this.scheduler.savePreparation(claim,'ready',container))return true;
   await this.stage('prepared',claim);await this.stage('before_send',claim);
   credential=await this.credential(claim);
   const observed=this.now(),quota=await this.client.publishingLimit({igUserId:credential.path,accessToken:credential.accessToken});
   if(lost||!await this.scheduler.recordQuota(claim,quota,observed))return true;
   const attempt=await this.scheduler.beginSend(claim);if(!attempt)return true;attemptId=attempt.id;
   await this.stage('send_started',claim);
   if(lost||!await this.scheduler.sendPermission(claim,attempt.id)){await this.scheduler.complete(claim,attempt.id,{outcome:'ambiguous',reason:'worker_interrupted'});return true;}
   const result=await this.client.publishContainer({igUserId:credential.path,containerId:container,accessToken:credential.accessToken});
   await this.stage('effect_committed',claim);
   if(result.outcome!=='published')await this.scheduler.complete(claim,attempt.id,{outcome:result.outcome,reason:result.reason});
   else {
    if(!await this.scheduler.instagramReported(claim,attempt.id,result.remote_id))return true;
    const proof=await this.client.publication({mediaId:result.remote_id,accessToken:credential.accessToken,...claim.snapshot.instagram_publication?{typed:true}:{}});
    if(!await this.scheduler.instagramVerified(claim,attempt.id,proof))throw new Error('instagram_result_unverified');
    await this.scheduler.complete(claim,attempt.id,{outcome:'published',remote_id:result.remote_id});
   }
   await this.stage('result_committed',claim);this.event('processed',claim.delivery_id);return true;
  }catch(error){
   try{
    if(attemptId)await this.scheduler.complete(claim,attemptId,{outcome:'ambiguous',reason:'result_unavailable'});
    else if(createStarted)await this.scheduler.preparationUncertain(claim);
    else {
     const failure:PreparationFailure=error instanceof CredentialUnavailable?{kind:'permanent',reason:'instagram_credential_unavailable'}:
       error instanceof InstagramPublishingError&&error.kind==='rate_limit'?{kind:'rate_limit',reason:'instagram_rate_limit',retry_after_seconds:60}:
       {kind:'permanent',reason:'instagram_prepare_rejected'};
     await this.scheduler.preparationFailed(claim,failure);
    }
   }catch{/* Expired claims are recovered to review, preserving the durable boundary. */}
   this.event('cycle_failed',claim.delivery_id);return true;
  }finally{clearInterval(timer);while(renewing)await new Promise(r=>setTimeout(r,10));await this.scheduler.workerHeartbeat(this.workerId,'idle').catch(()=>this.event('cycle_failed'));}
 }
 async run(signal:AbortSignal,once=false){
  await this.scheduler.workerHeartbeat(this.workerId,'idle');this.event('started');
  try{do{if(signal.aborted)break;try{if(!await this.runOnce())this.event('idle');}catch{this.event('cycle_failed');}
   if(once||signal.aborted)break;await new Promise<void>(resolve=>{const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};const timer=setTimeout(finish,1000);signal.addEventListener('abort',finish,{once:true});});
  }while(!signal.aborted);}finally{await this.scheduler.workerHeartbeat(this.workerId,'stopped');this.event('stopped');}
 }
}
