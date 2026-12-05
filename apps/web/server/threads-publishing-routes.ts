import {ThreadsMediaService,threadsMediaProofMatches,type ThreadsPublication} from '../../../packages/domain/threads-media.js';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Pool} from 'pg';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import {requireResourceId} from '../../../packages/domain/access.js';
import {EditorialService} from '../../../packages/domain/editorial.js';
import {SchedulerService} from '../../../packages/domain/scheduler.js';
import {ThreadsOperations} from '../../../packages/domain/threads-operations.js';
import {ConnectionService} from '../../../packages/domain/connections.js';
import {ThreadsMaintenance} from '../../worker/threads-maintenance.js';
import {loadOperationSender} from '../../../packages/providers/operation-notification.js';
import {readThreadsCredential} from '../../../packages/providers/threads-credentials.js';
import type {TokenVault} from '../../../packages/security/token-vault.js';
import type {ThreadsOAuthOptions} from './threads-oauth-routes.js';
import type {OwnerSession} from './auth.js';
interface Options{pool:Pool;vault?:TokenVault;oauth?:ThreadsOAuthOptions;enabled:boolean;automaticScheduling?:boolean;storageRoot:string;authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;principal(session:OwnerSession):Principal}
export async function registerThreadsPublishing(app:FastifyInstance,options:Options){
 const media=new ThreadsMediaService(options.pool,options.storageRoot),editorial=new EditorialService(options.pool,{liveThreads:true,threadsMedia:media}),scheduler=new SchedulerService(options.pool,{mode:'live',enabled:options.enabled,threadsMedia:media,automaticScheduling:options.automaticScheduling});
 const operations=new ThreadsOperations(options.pool,Boolean(options.automaticScheduling));
 async function available(){return Boolean(options.vault&&options.oauth&&(await options.pool.query("SELECT to_regclass('live_activation_evidence') AS name")).rows[0].name);}
 async function actor(request:FastifyRequest,reply:FastifyReply){const session=await options.authenticate(request,reply);if(!session)return null;if(!await available())throw new DomainError(503,'threads_publishing_unavailable','Persiapan penerbitan Threads belum terpasang pada server ini.');return options.principal(session);}
 function key(request:FastifyRequest){const k=request.headers['idempotency-key'];if(typeof k!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');return k;}
 async function realAccount(p:Principal,input:unknown){const id=(input as {account_id?:unknown}|null)?.account_id;requireResourceId(id);if(!(await options.pool.query('SELECT id FROM social_accounts WHERE workspace_id=$1 AND id=$2 AND NOT is_mock AND provider=\'threads\'',[p.workspaceId,id])).rowCount)throw new DomainError(404,'not_found','Akun Threads tidak ditemukan.');}
 app.get('/api/v1/threads-publishing/readiness',async(request,reply)=>{
  const session=await options.authenticate(request,reply);if(!session)return;
  return {readiness:{available:await available(),runtime_enabled:options.enabled,format:'text',formats:['text','image','video','carousel'],media_requires_separate_permit:!options.automaticScheduling,automatic_scheduling:Boolean(options.automaticScheduling),new_accounts_paused:true,activation_required:!options.automaticScheduling}};
 });
 app.get<{Querystring:{brand_id?:string}}>('/api/v1/threads-publishing/workspace',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;const brandId=request.query.brand_id;requireResourceId(brandId);
  return {accounts:await scheduler.schedulingAccounts(p,(await editorial.listAccounts(p,brandId)).filter(a=>!a.is_mock)),contents:await editorial.listContent(p,brandId),deliveries:await scheduler.list(p,{brand_id:brandId}),health:await scheduler.health(p)};
 });
 app.get<{Querystring:{brand_id?:string}}>('/api/v1/threads-publishing/operations',async(request,reply)=>{const p=await actor(request,reply);if(!p)return;requireResourceId(request.query.brand_id);return {operations:await operations.status(p,request.query.brand_id)};});
 app.post<{Params:{id:string}}>('/api/v1/threads-publishing/accounts/:id/permit',async(request,reply)=>{const p=await actor(request,reply);if(!p)return;if(!options.enabled)throw new DomainError(409,'live_runtime_disabled','Penerbitan belum diaktifkan pada server.');return {permit:await operations.permit(p,request.params.id,request.body,key(request))};});
 app.post<{Params:{id:string}}>('/api/v1/threads-publishing/accounts/:id/revoke-permit',async(request,reply)=>{const p=await actor(request,reply);if(!p)return;await operations.revoke(p,request.params.id);return {revoked:true};});
 app.post('/api/v1/threads-publishing/notifications/test',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;
  if(!request.body||typeof request.body!=='object'||Object.keys(request.body).length)throw new DomainError(422,'payload_invalid','Tujuan notifikasi memakai konfigurasi privat server.');
  let send;try{send=process.env.NODE_ENV==='production'?await loadOperationSender('/etc/sosiolab/keys/operation-notification.json'):null;}catch{send=null;}
  if(!send)throw new DomainError(503,'notification_unconfigured','Kanal notifikasi SosioLab belum dikonfigurasi.');
  const maintenance=new ThreadsMaintenance(options.pool,new ConnectionService(options.pool,options.vault,{mode:'live',liveGateway:options.oauth!.gateway}),send);
  if(!await maintenance.test(p.workspaceId))throw new DomainError(503,'notification_test_failed','Notifikasi belum terkirim. Periksa kanal yang dikonfigurasi.');
  return {delivered:true};
 });
 for(const action of ['preflight','approve'] as const)app.post<{Params:{id:string}}>(`/api/v1/threads-publishing/content/:id/${action}`,async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;await realAccount(p,request.body);
  if(action==='preflight')return {preflight:await editorial.preflight(p,request.params.id,request.body)};
  return {approval:await editorial.approve(p,request.params.id,request.body,key(request))};
 });
 app.post<{Params:{id:string}}>('/api/v1/threads-publishing/approvals/:id/schedule',async(request,reply)=>{const p=await actor(request,reply);if(p)return reply.code(201).send({delivery:await scheduler.schedule(p,request.params.id,request.body,key(request))});});
 app.post('/api/v1/threads-publishing/controls',async(request,reply)=>{const p=await actor(request,reply);if(p)return {control:await scheduler.setControl(p,request.body,key(request))};});
 app.get<{Params:{id:string}}>('/api/v1/threads-publishing/deliveries/:id/result',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;const d=await scheduler.get(p,request.params.id);
  if(d.status!=='published'||!d.remote_id)throw new DomainError(409,'publication_unconfirmed','Posting ini belum memiliki hasil terbit yang dapat diperiksa.');
  const row=(await options.pool.query("SELECT * FROM provider_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND provider_account_id=$4 AND NOT is_mock AND state='connected' AND token_expires_at>clock_timestamp()",[p.workspaceId,d.brand_id,d.account_id,d.provider_account_id])).rows[0];
  if(!row?.token_ciphertext)throw new DomainError(409,'publication_lookup_unavailable','Koneksi perlu diperiksa. Hasil tersimpan tidak dikirim ulang.');
  const credential=readThreadsCredential(options.vault!.open({workspaceId:p.workspaceId,brandId:d.brand_id,connectionId:row.id,purpose:'threads_access_token'},row.token_ciphertext),options.oauth!.clientId,d.provider_account_id,new Date());
  if(!credential)throw new DomainError(409,'publication_lookup_unavailable','Akses perlu diperiksa. Hasil tersimpan tidak dikirim ulang.');
  const expected=(await options.pool.query('SELECT snapshot FROM deliveries WHERE workspace_id=$1 AND id=$2',[p.workspaceId,d.id])).rows[0];
  const result=await options.oauth!.client.publication({postId:d.remote_id,accessToken:credential.accessToken,includeMedia:Boolean(expected?.snapshot.threads_publication)});
  const post=result.ok?result.value:null,attempt=d.attempts.find(a=>a.outcome==='published'&&a.remote_id===d.remote_id);
  const timestamp=post?Date.parse(post.timestamp):NaN;
  const path=post?.permalink?new URL(post.permalink).pathname:'',prefix=post?'/@'+post.username+'/post/':'';
  if(!post?.permalink||!threadsMediaProofMatches(expected?.snapshot.threads_publication as ThreadsPublication|undefined,post)||new URL(post.permalink).port||!path.startsWith(prefix)||!/^[-A-Za-z0-9_]+\/?$/.test(path.slice(prefix.length))||post.id!==d.remote_id||post.owner_id!==d.provider_account_id||post.username!==row.username||post.text!==expected?.snapshot.variant.text||!attempt?.completed_at||timestamp<Date.parse(attempt.send_started_at)-15000||timestamp>Date.parse(attempt.completed_at)+15000)
   throw new DomainError(409,'publication_lookup_unavailable','Tautan dan hasil posting belum dapat diverifikasi. Status tersimpan dipertahankan; jangan mengirim ulang.');
  return {result:{remote_id:post.id,permalink:post.permalink,published_at:post.timestamp}};
 });
 for(const action of ['cancel','requeue'] as const)app.post<{Params:{id:string}}>(`/api/v1/threads-publishing/deliveries/:id/${action}`,async(request,reply)=>{const p=await actor(request,reply);if(p)return {delivery:await scheduler[action](p,request.params.id,request.body,key(request))};});
 app.post<{Params:{id:string}}>('/api/v1/threads-publishing/deliveries/:id/reconcile',async(request,reply)=>{
  const p=await actor(request,reply);if(!p)return;const delivery=await scheduler.get(p,request.params.id);
  const lookup=async(remoteId:string)=>{
   const row=(await options.pool.query("SELECT * FROM provider_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND provider_account_id=$4 AND NOT is_mock AND state='connected' AND token_expires_at>clock_timestamp()",[p.workspaceId,delivery.brand_id,delivery.account_id,delivery.provider_account_id])).rows[0];
   if(!row?.token_ciphertext)return null;
   const credential=readThreadsCredential(options.vault!.open({workspaceId:p.workspaceId,brandId:delivery.brand_id,connectionId:row.id,purpose:'threads_access_token'},row.token_ciphertext),options.oauth!.clientId,delivery.provider_account_id,new Date());if(!credential)return null;
   const expected=(await options.pool.query('SELECT snapshot FROM deliveries WHERE workspace_id=$1 AND id=$2',[p.workspaceId,delivery.id])).rows[0];
   const result=await options.oauth!.client.publication({postId:remoteId,accessToken:credential.accessToken,includeMedia:Boolean(expected?.snapshot.threads_publication)});return result.ok?result.value:null;
  };
  return {delivery:await scheduler.reconcileThreads(p,delivery.id,request.body,key(request),lookup)};
 });
}
