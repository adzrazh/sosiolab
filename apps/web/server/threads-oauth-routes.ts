import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Pool} from 'pg';
import {ConnectionService} from '../../../packages/domain/connections.js';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import type {TokenVault} from '../../../packages/security/token-vault.js';
import {ThreadsClient} from '../../../packages/providers/threads.js';
import type {ThreadsOAuthGateway} from '../../../packages/providers/threads-oauth.js';
import type {OwnerSession} from './auth.js';
export interface ThreadsOAuthOptions {client:ThreadsClient;gateway:ThreadsOAuthGateway;clientId:string;redirectUri:string}
interface Options {pool:Pool;vault?:TokenVault;oauth?:ThreadsOAuthOptions;authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;principal(session:OwnerSession):Principal}
const cookieName=(id:string)=>`sosiolab_threads_live_${id.replaceAll('-','')}`;
const cookieOptions={path:'/oauth/threads',httpOnly:true,sameSite:'lax' as const,secure:true};
export async function registerThreadsOAuth(app:FastifyInstance,o:Options):Promise<ConnectionService>{
 const service=new ConnectionService(o.pool,o.vault,{mode:'live',liveGateway:o.oauth?.gateway??{exchange:async()=>null,refresh:async()=>null}});
 if(!o.oauth)return service;
 const oauth=o.oauth;
 app.post<{Params:{id:string}}>('/api/v1/brands/:id/connections/threads/oauth',async(request,reply)=>{
  const session=await o.authenticate(request,reply);if(!session)return;
  const key=request.headers['idempotency-key'];if(typeof key!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');
  const result=await service.start(o.principal(session),session.tokenHash,request.params.id,request.body,key);
  reply.setCookie(cookieName(result.attempt.id),result.state,{...cookieOptions,maxAge:600});
  return reply.code(201).send({attempt:result.attempt,redirect_path:`/oauth/threads/authorize/${result.attempt.id}`});
 });
 app.get<{Params:{id:string}}>('/oauth/threads/authorize/:id',async(request,reply)=>{
  const session=await o.authenticate(request,reply);if(!session)return;
  const state=request.cookies[cookieName(request.params.id)]??'';
  const pending=await service.pendingAttempt(o.principal(session),session.tokenHash,state);
  if(pending.id!==request.params.id)throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
  const url=oauth.client.authorizationUrl({clientId:oauth.clientId,redirectUri:oauth.redirectUri,state});
  if(!url.ok)throw new DomainError(503,'oauth_not_ready','Konfigurasi izin belum siap.');
  return reply.code(303).redirect(url.value);
 });
 app.get('/oauth/threads/callback',async(request,reply)=>{
  // No query echo, referrer, request logging or raw errors, including failed/replayed callbacks.
  try{
   const session=await o.authenticate(request,reply);if(!session)return;
   const query=request.query as Record<string,unknown>;
   if(typeof query.state!=='string'||typeof query.code!=='string'&&query.error!=='access_denied')return reply.code(303).redirect('/app/accounts?oauth=failed');
   const pending=await service.pendingAttempt(o.principal(session),session.tokenHash,query.state);
   if(request.cookies[cookieName(pending.id)]!==query.state)return reply.code(303).redirect('/app/accounts?oauth=failed');
   reply.clearCookie(cookieName(pending.id),cookieOptions);
   await service.complete(o.principal(session),session.tokenHash,pending.id,query.state,query.error==='access_denied'?'denied':query.code as string);
   return reply.code(303).redirect('/app/accounts?oauth=checked');
  }catch{return reply.code(303).redirect('/app/accounts?oauth=failed');}
 });
 return service;
}
