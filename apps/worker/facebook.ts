import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {Pool} from 'pg';
import {transaction} from '../../packages/database/index.js';
import type {FacebookReelPublication} from '../../packages/domain/facebook-publication.js';
import {DomainError} from '../../packages/domain/index.js';
import {MediaService} from '../../packages/domain/media.js';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import type {PreparationFailure, PublishResult, WorkerClaim} from '../../packages/domain/scheduler-types.js';
import {FACEBOOK_SCOPES,readFacebookCredential,type FacebookGateway} from '../../packages/providers/facebook-oauth.js';
import {FacebookPublishingError} from '../../packages/providers/facebook-publishing.js';
import type {FacebookReelsClient} from '../../packages/providers/facebook-reels.js';
import type {TokenVault} from '../../packages/security/token-vault.js';

class CredentialUnavailable extends Error {}
type ReelStatus = Awaited<ReturnType<FacebookReelsClient['status']>>;
function publishingStarted(status:ReelStatus) {
  return status.publish!=='not_started'||(status.publishState!==null&&status.publishState!=='draft');
}

export class FacebookReelWorker {
  private readonly workerId = randomUUID();
  private readonly media: MediaService;

  constructor(
    private readonly pool: Pool, private readonly scheduler: SchedulerService, private readonly client: FacebookReelsClient,
    private readonly gateway: FacebookGateway, private readonly vault: TokenVault, private readonly appId: string,
    storageRoot: string, private readonly wait: (milliseconds:number)=>Promise<unknown> = delay,
  ) {
    if(!scheduler.isLive || scheduler.liveProvider!=='facebook')throw new Error('facebook_worker_configuration_invalid');
    this.media=new MediaService(pool,storageRoot);
  }

  private async credential(claim: WorkerClaim) {
    const {brand_id,account_id,provider_account_id,binding_version}=claim.delivery;
    const row=(await this.pool.query(`SELECT c.id,c.token_ciphertext,c.page_name FROM facebook_connections c
      JOIN social_accounts a ON (a.id,a.workspace_id,a.brand_id)=(c.account_id,c.workspace_id,c.brand_id)
      WHERE c.workspace_id=$1 AND c.brand_id=$2 AND c.account_id=$3 AND c.provider_account_id=$4
      AND a.provider_account_id=$4 AND a.binding_version=$5 AND a.provider='facebook' AND NOT a.is_mock
      AND c.state='connected' AND c.token_ciphertext IS NOT NULL AND c.access_valid_until>clock_timestamp()
      AND c.granted_scopes @> $6::text[] AND c.tasks @> ARRAY['CREATE_CONTENT']::text[]`,
      [claim.owner.workspaceId,brand_id,account_id,provider_account_id,binding_version,FACEBOOK_SCOPES])).rows[0];
    if(!row)throw new CredentialUnavailable();
    try {
      const now=new Date();
      const secret=this.vault.open({workspaceId:claim.owner.workspaceId,brandId:brand_id,connectionId:row.id,purpose:'facebook_page_access_token'},row.token_ciphertext);
      const live=await this.gateway.check(provider_account_id,secret,now);
      const credential=readFacebookCredential(live.credential,this.appId,provider_account_id,now);
      if(live.providerId!==provider_account_id||!credential||credential.expiresAt<=now.getTime()+120_000)throw new CredentialUnavailable();
      return {pageId:provider_account_id,accessToken:credential.pageToken};
    } catch {
      throw new CredentialUnavailable();
    }
  }

  private async assetBytes(claim:WorkerClaim){
    const expected=(claim.snapshot.facebook_publication as FacebookReelPublication).asset;
    return transaction(this.pool,async client=>{
      const {asset,bytes}=await this.media.readForApproval(client,claim.owner,expected.id);
      if(asset.brand_id!==claim.delivery.brand_id||asset.mime!=='video/mp4'||asset.checksum!==expected.checksum||asset.bytes!==expected.bytes){
        throw new FacebookPublishingError('publish','invalid_input');
      }
      return bytes;
    });
  }

  private async proof(accessToken:string,videoId:string):Promise<PublishResult>{
    for(let index=0;index<10;index++){
      const state=await this.client.status(videoId,accessToken);
      if(state.publish==='complete'&&(state.publishState===null||state.publishState==='published'))return {outcome:'published',remote_id:videoId};
      if(state.publish==='error'||state.publishState==='error')return {outcome:'rejected',reason:'facebook_publish_rejected'};
      if(index<9)await this.wait(4000);
    }
    return {outcome:'ambiguous',reason:'facebook_publish_uncertain'};
  }

  async runOnce():Promise<boolean>{
    const claim=await this.scheduler.claim(this.workerId);
    if(!claim)return false;
    let attemptId:string|undefined;
    let renewing:Promise<boolean>|undefined;
    let lost=false;
    let step='claim';
    const report=(error:unknown)=>{
      const provider=error instanceof FacebookPublishingError?error:undefined;
      const kind=provider?.kind??(error instanceof CredentialUnavailable?'credential_unavailable':error instanceof DomainError&&error.code==='storage_unavailable'?'storage_unavailable':'internal');
      console.warn(JSON.stringify({event:'facebook_reel_step_failed',delivery_id:claim.delivery_id,step,kind,...provider?.details}));
    };
    const timer=setInterval(()=>{
      if(renewing)return;
      renewing=this.scheduler.heartbeat(claim).then(async owned=>{
        if(owned)await this.scheduler.workerHeartbeat(this.workerId,'working',claim.delivery_id);
        return owned;
      });
      void renewing.then(owned=>{if(!owned)lost=true;},()=>{lost=true;}).finally(()=>{renewing=undefined;});
    },5000);
    timer.unref();
    try {
      await this.scheduler.workerHeartbeat(this.workerId,'working',claim.delivery_id);
      if(!await this.scheduler.savePreparation(claim,'validation'))return true;
      step='credential';
      const {pageId,accessToken}=await this.credential(claim);
      if(lost||!await this.scheduler.savePreparation(claim,'upload'))return true;

      let videoId=claim.delivery.preparation_container_id;
      let uploadUrl:string|undefined;
      let state:ReelStatus|undefined;
      if(!videoId){
        step='start';
        ({videoId,uploadUrl}=await this.client.start(pageId,accessToken));
        if(lost||!await this.scheduler.savePreparation(claim,'upload',videoId))return true;
      }else{
        step='status_before_upload';
        state=await this.client.status(videoId,accessToken);
        if(publishingStarted(state)){
          await this.scheduler.preparationUncertain(claim);
          return true;
        }
      }
      const offset=!state||state.upload==='not_started'?0:state.upload==='in_progress'?state.uploadedBytes:undefined;
      if(offset!==undefined){
        step='asset';
        const bytes=await this.assetBytes(claim);
        if(lost||!await this.scheduler.savePreparation(claim,'upload',videoId))return true;
        if(offset>bytes.length)throw new FacebookPublishingError('publish','malformed_response');
        if(offset<bytes.length){
          step='upload';
          await this.client.upload(videoId,accessToken,bytes,{uploadUrl,offset});
        }
        step='status_after_upload';
        state=await this.client.status(videoId,accessToken);
        if(publishingStarted(state)){
          await this.scheduler.preparationUncertain(claim);
          return true;
        }
      }
      if(state?.upload!=='complete')throw new FacebookPublishingError('publish',state?.upload==='error'?'rejected':'transient');
      if(lost||!await this.scheduler.savePreparation(claim,'ready',videoId))return true;
      step='send_gate';
      const attempt=await this.scheduler.beginSend(claim);
      if(!attempt)return true;
      attemptId=attempt.id;
      if(lost||!await this.scheduler.sendPermission(claim,attempt.id)){
        await this.scheduler.complete(claim,attempt.id,{outcome:'ambiguous',reason:'worker_interrupted'});
        return true;
      }
      try {
        step='finish';
        await this.client.publish(pageId,videoId,accessToken,(claim.snapshot.variant as {text:string}).text);
      } catch(error) {
        report(error);
        if(error instanceof FacebookPublishingError&&['invalid_input','authentication','permission','rejected'].includes(error.kind)){
          await this.scheduler.complete(claim,attempt.id,{outcome:'rejected',reason:'facebook_publish_rejected'});
          return true;
        }
        // Only status reads follow an uncertain finish request.
      }
      step='proof';
      await this.scheduler.complete(claim,attempt.id,await this.proof(accessToken,videoId));
      return true;
    } catch(error) {
      report(error);
      if(attemptId)await this.scheduler.complete(claim,attemptId,{outcome:'ambiguous',reason:'facebook_publish_uncertain'});
      else {
        let failure:PreparationFailure={kind:'retryable',reason:'facebook_prepare_retry'};
        if(error instanceof CredentialUnavailable)failure={kind:'permanent',reason:'facebook_credential_unavailable'};
        else if(error instanceof FacebookPublishingError){
          if(error.kind==='rate_limit')failure={kind:'rate_limit',reason:'facebook_rate_limit',retry_after_seconds:60};
          if(['invalid_input','permission','authentication','rejected'].includes(error.kind))failure={kind:'permanent',reason:'facebook_prepare_rejected'};
        }
        await this.scheduler.preparationFailed(claim,failure);
      }
      return true;
    } finally {
      clearInterval(timer);
      await renewing?.catch(()=>undefined);
      await this.scheduler.workerHeartbeat(this.workerId,'idle');
    }
  }

  async run(signal:AbortSignal):Promise<void>{
    try {
      while(!signal.aborted){
        await this.scheduler.workerHeartbeat(this.workerId,'idle');
        if(!await this.runOnce())await delay(5000,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
      }
    } finally {
      await this.scheduler.workerHeartbeat(this.workerId,'stopped');
    }
  }
}
