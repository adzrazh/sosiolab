import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Pool} from 'pg';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import {requireResourceId} from '../../../packages/domain/access.js';
import {EditorialService} from '../../../packages/domain/editorial.js';
import {facebookReelMessages} from '../../../packages/domain/facebook-publication.js';
import {SchedulerService} from '../../../packages/domain/scheduler.js';
import type {OwnerSession} from './auth.js';

interface Options {
 pool:Pool;enabled:boolean;
 authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;
 principal(session:OwnerSession):Principal;
}

export async function registerFacebookPublishing(app:FastifyInstance,options:Options){
 const scheduler=new SchedulerService(options.pool,{mode:'live',provider:'facebook',enabled:options.enabled,automaticScheduling:true});
 const editorial=new EditorialService(options.pool,{liveFacebook:true,facebookReels:true});
 const base='/api/v1/facebook-publishing';
 async function actor(request:FastifyRequest,reply:FastifyReply){
  const session=await options.authenticate(request,reply);
  return session?options.principal(session):null;
 }
 async function available(workspace:string){
  if(!options.enabled)return false;
  return Boolean((await options.pool.query(`SELECT 1 FROM worker_heartbeats WHERE workspace_id=$1
   AND provider='facebook' AND NOT is_mock AND state IN ('idle','working')
   AND last_heartbeat_at > clock_timestamp()-interval '2 minutes' LIMIT 1`,[workspace])).rowCount);
 }
 async function requireAvailable(principal:Principal){
  if(!await available(principal.workspaceId))throw new DomainError(503,'facebook_publishing_unavailable','Antrean Reel Facebook belum siap. Kamu bisa menyimpan draf.');
 }
 function key(request:FastifyRequest){
  const value=request.headers['idempotency-key'];
  if(typeof value!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');
  return value;
 }

 app.get(base+'/readiness',async(request,reply)=>{
  const principal=await actor(request,reply);if(!principal)return;
  return {readiness:{available:await available(principal.workspaceId),automatic_scheduling:options.enabled,formats:['video']}};
 });
 app.get<{Querystring:{brand_id?:string}}>(base+'/workspace',async(request,reply)=>{
  const principal=await actor(request,reply);if(!principal)return;
  const brandId=request.query.brand_id;requireResourceId(brandId);
  const accounts=(await editorial.listAccounts(principal,brandId)).filter(account=>!account.is_mock&&account.provider==='facebook');
  const connected=await options.pool.query(`SELECT c.account_id FROM facebook_connections c JOIN social_accounts a
    ON (a.workspace_id,a.brand_id,a.id,a.provider_account_id)=(c.workspace_id,c.brand_id,c.account_id,c.provider_account_id)
    WHERE c.workspace_id=$1 AND c.brand_id=$2 AND c.state='connected' AND c.access_valid_until>clock_timestamp()
    AND c.token_ciphertext IS NOT NULL`,[principal.workspaceId,brandId]);
  const ids=new Set(connected.rows.map(row=>row.account_id));
  return {accounts:await scheduler.schedulingAccounts(principal,accounts.filter(account=>ids.has(account.id)))};
 });
 for(const action of ['preflight','approve'] as const)app.post<{Params:{id:string}}>(base+'/content/:id/'+action,async(request,reply)=>{
  const principal=await actor(request,reply);if(!principal)return;
  await requireAvailable(principal);
  const body=request.body as {provider?:unknown;account_id?:unknown}|null;
  if(body?.provider!=='facebook')throw new DomainError(422,'provider_invalid','Pilih kanal Facebook.');
  requireResourceId(body.account_id);
  const account=await options.pool.query(`SELECT 1 FROM social_accounts
   WHERE workspace_id=$1 AND id=$2 AND provider='facebook' AND NOT is_mock`,[principal.workspaceId,body.account_id]);
  if(!account.rowCount)throw new DomainError(404,'not_found','Facebook Page tidak ditemukan.');
  if(action==='approve')return {approval:await editorial.approve(principal,request.params.id,body,key(request))};
  const preflight=await editorial.preflight(principal,request.params.id,body);
  const issue=preflight.issues.find(code=>code.startsWith('facebook_reel_'));
  if(issue)throw new DomainError(422,issue,facebookReelMessages[issue]);
  return {preflight};
 });
 app.post<{Params:{id:string}}>(base+'/approvals/:id/schedule',async(request,reply)=>{
  const principal=await actor(request,reply);if(!principal)return;
  await requireAvailable(principal);
  return reply.code(201).send({delivery:await scheduler.schedule(principal,request.params.id,request.body,key(request))});
 });
 app.post<{Params:{id:string}}>(base+'/deliveries/:id/cancel',async(request,reply)=>{
  const principal=await actor(request,reply);if(!principal)return;
  return {delivery:await scheduler.cancel(principal,request.params.id,request.body,key(request))};
 });
 app.get<{Params:{id:string}}>(base+'/deliveries/:id/result',async(request,reply)=>{
  const principal=await actor(request,reply);if(!principal)return;
  const delivery=await scheduler.get(principal,request.params.id);
  if(delivery.status!=='published'||!delivery.remote_id)throw new DomainError(409,'publication_unconfirmed','Meta belum mengonfirmasi Reel terbit.');
  return {result:{remote_id:delivery.remote_id}};
 });
}
