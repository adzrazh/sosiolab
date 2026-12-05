import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Pool} from 'pg';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import {InstagramConnectionService} from '../../../packages/domain/instagram-connections.js';
import type {TokenVault} from '../../../packages/security/token-vault.js';
import type {InstagramGateway,InstagramOAuthClient} from '../../../packages/providers/instagram-oauth.js';
import type {OwnerSession} from './auth.js';
export interface InstagramOAuthOptions {client:InstagramOAuthClient;gateway:InstagramGateway;clientId:string;redirectUri:string}
interface Options {pool:Pool;vault?:TokenVault;oauth?:InstagramOAuthOptions;automaticScheduling?:boolean;publishingEnabled?:boolean;authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;principal(session:OwnerSession):Principal}
const cookieName=(id:string)=>`sosiolab_instagram_${id.replaceAll('-','')}`;
const cookieOptions={path:'/oauth/instagram',httpOnly:true,sameSite:'lax' as const,secure:true};
function key(r:FastifyRequest){const v=r.headers['idempotency-key'];if(typeof v!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');return v;}
export async function registerInstagramRoutes(app:FastifyInstance,o:Options){
 const service=new InstagramConnectionService(o.pool,o.vault,{gateway:o.oauth?.gateway,automaticScheduling:o.automaticScheduling});
 app.get('/api/v1/instagram/readiness',async(request,reply)=>{const s=await o.authenticate(request,reply);if(!s)return;return {readiness:{connection_ready:Boolean(o.oauth),publishing_ready:Boolean(o.publishingEnabled),automatic_scheduling:Boolean(o.automaticScheduling),reason:o.automaticScheduling?'Konten yang dijadwalkan owner disetujui untuk terbit otomatis. Jeda manual dan koneksi akun tetap berlaku.':o.publishingEnabled?'Penerbitan Instagram tersedia melalui jadwal dan kendali akun.':o.oauth?'Login Instagram tersedia. Akun baru tetap dijeda; penerbitan IG belum tersedia.':'Instagram belum dikonfigurasi. Koneksi Threads tetap dapat digunakan.'}};});
 app.get<{Querystring:{brand_id?:string}}>('/api/v1/instagram/connections',async(request,reply)=>{
  const s=await o.authenticate(request,reply);if(!s)return;
  const query=request.query;if(Object.keys(query).some(k=>k!=='brand_id')||query.brand_id!==undefined&&typeof query.brand_id!=='string')throw new DomainError(422,'payload_invalid','Filter brand tidak valid.');
  return {connections:await service.list(o.principal(s),query.brand_id)};
 });
 for(const operation of ['confirm','refresh','disconnect'] as const)app.post<{Params:{id:string}}>(`/api/v1/instagram/connections/:id/${operation}`,async(request,reply)=>{
  const s=await o.authenticate(request,reply);if(!s)return;
  if(operation!=='disconnect'&&!o.oauth)throw new DomainError(503,'instagram_not_configured','Koneksi Instagram belum disiapkan.');
  return {connection:await service.mutate(o.principal(s),request.params.id,request.body,key(request),operation)};
 });
 if(!o.oauth)return;
 const oauth=o.oauth;
 app.post<{Params:{id:string}}>('/api/v1/brands/:id/connections/instagram/oauth',async(request,reply)=>{
  const s=await o.authenticate(request,reply);if(!s)return;
  const result=await service.start(o.principal(s),s.tokenHash,request.params.id,request.body,key(request));
  reply.setCookie(cookieName(result.attempt.id),result.state,{...cookieOptions,maxAge:600});
  return reply.code(201).send({attempt:result.attempt,redirect_path:`/oauth/instagram/authorize/${result.attempt.id}`});
 });
 app.get<{Params:{id:string}}>('/oauth/instagram/authorize/:id',async(request,reply)=>{
  const s=await o.authenticate(request,reply);if(!s)return;const state=request.cookies[cookieName(request.params.id)]??'';
  const pending=await service.pending(o.principal(s),s.tokenHash,state);if(pending.id!==request.params.id)throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
  return reply.code(303).redirect(oauth.client.authorizationUrl({clientId:oauth.clientId,redirectUri:oauth.redirectUri,state}));
 });
 app.get('/oauth/instagram/callback',async(request,reply)=>{
  try{
   const s=await o.authenticate(request,reply);if(!s)return;const q=request.query as Record<string,unknown>;
   if(typeof q.state!=='string'||typeof q.code!=='string'&&q.error!=='access_denied')return reply.code(303).redirect('/app/accounts/instagram?oauth=failed');
   const pending=await service.pending(o.principal(s),s.tokenHash,q.state);
   if(request.cookies[cookieName(pending.id)]!==q.state)return reply.code(303).redirect('/app/accounts/instagram?oauth=failed');
   reply.clearCookie(cookieName(pending.id),cookieOptions);
   await service.complete(o.principal(s),s.tokenHash,pending.id,q.state,q.error==='access_denied'?null:q.code as string);
   return reply.code(303).redirect('/app/accounts/instagram?oauth=checked');
  }catch{return reply.code(303).redirect('/app/accounts/instagram?oauth=failed');}
 });
}
