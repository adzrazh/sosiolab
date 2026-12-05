import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Pool} from 'pg';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import {requireResourceId} from '../../../packages/domain/access.js';
import {EditorialService} from '../../../packages/domain/editorial.js';
import {SchedulerService} from '../../../packages/domain/scheduler.js';
import {InstagramImageService} from '../../../packages/domain/instagram-images.js';
import {InstagramOperationsService} from '../../../packages/domain/instagram-operations.js';
import {InstagramRoutineService} from '../../../packages/domain/instagram-routine.js';
import {readInstagramCredential} from '../../../packages/providers/instagram-oauth.js';
import {InstagramPublishingClient} from '../../../packages/providers/instagram-publishing.js';
import type {TokenVault} from '../../../packages/security/token-vault.js';
import type {InstagramOAuthOptions} from './instagram-routes.js';
import type {OwnerSession} from './auth.js';
interface Options{pool:Pool;vault?:TokenVault;oauth?:InstagramOAuthOptions;enabled:boolean;automaticScheduling?:boolean;origin:string;storageRoot:string;client?:InstagramPublishingClient;authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;principal(session:OwnerSession):Principal}
export async function registerInstagramPublishing(app:FastifyInstance,o:Options){
 const images=new InstagramImageService(o.pool,o.storageRoot),editorial=new EditorialService(o.pool,{liveInstagram:true,instagramImages:images}),scheduler=new SchedulerService(o.pool,{mode:'live',provider:'instagram',enabled:o.enabled,instagramImages:images,automaticScheduling:o.automaticScheduling,instagramAppId:o.oauth?.clientId});
 async function available(){return Boolean(o.vault&&o.oauth&&(await o.pool.query("SELECT to_regclass('instagram_publish_checks') IS NOT NULL AND to_regclass('instagram_operating_permits') IS NOT NULL AS ready")).rows[0].ready);}
 async function actor(request:FastifyRequest,reply:FastifyReply){const s=await o.authenticate(request,reply);if(!s)return null;if(!await available())throw new DomainError(503,'instagram_publishing_unavailable','Persiapan penerbitan Instagram belum terpasang.');return o.principal(s);}
 function key(request:FastifyRequest){const k=request.headers['idempotency-key'];if(typeof k!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');return k;}
 function routine(){return new InstagramRoutineService(o.pool,{appId:o.oauth!.clientId,vault:o.vault!,identity:o.oauth!.client,publishing:o.client??new InstagramPublishingClient(fetch,o.origin)});}
 for(const action of ['check','permit','revoke-permit'] as const)app.post<{Params:{id:string}}>(`/api/v1/instagram-publishing/accounts/:id/${action}`,async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;
  if(action==='permit')return {permit:await routine().permit(p,request.params.id,request.body,key(request))};
  if(action==='check')return {check:await routine().check(p,request.params.id)};
  await routine().revoke(p,request.params.id);return {revoked:true};
 });
 async function realAccount(p:Principal,input:unknown){const id=(input as {account_id?:unknown}|null)?.account_id;requireResourceId(id);if(!(await o.pool.query("SELECT 1 FROM social_accounts WHERE workspace_id=$1 AND id=$2 AND NOT is_mock AND provider='instagram'",[p.workspaceId,id])).rowCount)throw new DomainError(404,'not_found','Akun Instagram tidak ditemukan.');}
 app.get('/api/v1/instagram-publishing/readiness',async(request,reply)=>{if(!await o.authenticate(request,reply))return;return {readiness:{available:await available(),runtime_enabled:o.enabled,format:'image',formats:['image','carousel','reel','story'],automatic_scheduling:Boolean(o.automaticScheduling),new_accounts_paused:true,activation_required:!o.automaticScheduling}};});
 app.get<{Querystring:{brand_id?:string}}>('/api/v1/instagram-publishing/operations',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;requireResourceId(request.query.brand_id);
  return {operations:await new InstagramOperationsService(o.pool,{configured:Boolean(o.vault&&o.oauth),runtimeEnabled:o.enabled,automaticScheduling:o.automaticScheduling,appId:o.oauth?.clientId}).read(p,request.query.brand_id)};
 });
 app.get<{Querystring:{brand_id?:string}}>('/api/v1/instagram-publishing/workspace',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;requireResourceId(request.query.brand_id);
  return {accounts:await scheduler.schedulingAccounts(p,(await editorial.listAccounts(p,request.query.brand_id)).filter(a=>!a.is_mock&&a.provider==='instagram')),contents:await editorial.listContent(p,request.query.brand_id),deliveries:await scheduler.list(p,{brand_id:request.query.brand_id}),health:await scheduler.health(p)};
 });
 for(const action of ['preflight','approve'] as const)app.post<{Params:{id:string}}>(`/api/v1/instagram-publishing/content/:id/${action}`,async(request,reply)=>{const p=await actor(request,reply);if(!p)return;await realAccount(p,request.body);return action==='preflight'?{preflight:await editorial.preflight(p,request.params.id,request.body)}:{approval:await editorial.approve(p,request.params.id,request.body,key(request))};});
 app.post<{Params:{id:string}}>('/api/v1/instagram-publishing/approvals/:id/schedule',async(request,reply)=>{const p=await actor(request,reply);if(p)return reply.code(201).send({delivery:await scheduler.schedule(p,request.params.id,request.body,key(request))});});
 app.post('/api/v1/instagram-publishing/controls',async(request,reply)=>{const p=await actor(request,reply);if(p)return {control:await scheduler.setControl(p,request.body,key(request))};});
 for(const action of ['cancel','requeue'] as const)app.post<{Params:{id:string}}>(`/api/v1/instagram-publishing/deliveries/:id/${action}`,async(request,reply)=>{const p=await actor(request,reply);if(p)return {delivery:await scheduler[action](p,request.params.id,request.body,key(request))};});
 app.post<{Params:{id:string}}>('/api/v1/instagram-publishing/deliveries/:id/reconcile',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;const delivery=await scheduler.get(p,request.params.id);
  return {delivery:await scheduler.reconcileInstagram(p,delivery.id,request.body,key(request),async remoteId=>{
   const fail=()=>new DomainError(409,'provider_proof_unavailable','Akses atau bukti Instagram belum dapat diperiksa.');
   const row=(await o.pool.query("SELECT c.* FROM instagram_connections c JOIN social_accounts a ON a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.id=c.account_id WHERE c.workspace_id=$1 AND c.brand_id=$2 AND c.account_id=$3 AND c.provider_account_id=$4 AND a.provider_account_id=c.provider_account_id AND a.binding_version=$5 AND c.state='connected' AND c.token_expires_at>clock_timestamp()",[p.workspaceId,delivery.brand_id,delivery.account_id,delivery.provider_account_id,delivery.binding_version])).rows[0];
   if(!row?.token_ciphertext)throw fail();const cred=readInstagramCredential(o.vault!.open({workspaceId:p.workspaceId,brandId:delivery.brand_id,connectionId:row.id,purpose:'instagram_access_token'},row.token_ciphertext),o.oauth!.clientId,delivery.provider_account_id,new Date());if(!cred)throw fail();
   const profile=await o.oauth!.client.profile(cred.accessToken);if(profile.id!==cred.subjectId||profile.user_id!==cred.userId)throw fail();
   return (o.client??new InstagramPublishingClient(fetch,o.origin)).publication({mediaId:remoteId,accessToken:cred.accessToken,...((await o.pool.query('SELECT snapshot FROM deliveries WHERE workspace_id=$1 AND id=$2',[p.workspaceId,delivery.id])).rows[0]?.snapshot.instagram_publication?{typed:true}:{})});
  })};
 });
}
