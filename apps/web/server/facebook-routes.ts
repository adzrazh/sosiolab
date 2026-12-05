import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Pool} from 'pg';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import {FacebookConnectionService} from '../../../packages/domain/facebook-connections.js';
import type {TokenVault} from '../../../packages/security/token-vault.js';
import type {FacebookGateway,FacebookOAuthClient} from '../../../packages/providers/facebook-oauth.js';
import type {OwnerSession} from './auth.js';
export interface FacebookOAuthOptions {client:FacebookOAuthClient;gateway:FacebookGateway;clientId:string;redirectUri:string}
interface Options {pool:Pool;vault?:TokenVault;oauth?:FacebookOAuthOptions;authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;principal(session:OwnerSession):Principal}
const cookieName=(id:string)=>`sosiolab_facebook_${id.replaceAll('-','')}`;
const cookieOptions={path:'/oauth/facebook',httpOnly:true,sameSite:'lax' as const,secure:true};
function oauthCookie(value:string|undefined){
  const match=value?.match(/^([A-Za-z0-9_-]{43})(\.business)?$/);
  return {state:match?.[1]??'',businessPortfolio:Boolean(match?.[2])};
}
function key(r:FastifyRequest){const v=r.headers['idempotency-key'];if(typeof v!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');return v;}
export async function registerFacebookRoutes(app:FastifyInstance,o:Options){
  const service=new FacebookConnectionService(o.pool,o.vault,{gateway:o.oauth?.gateway});
  app.get('/api/v1/facebook/readiness',async(request,reply)=>{const s=await o.authenticate(request,reply);if(!s)return;return {readiness:{connection_ready:Boolean(o.oauth),publishing_ready:false,reason:o.oauth?'Login Facebook tersedia. Pilih Page untuk brand aktif; penerbitan tetap dijeda.':'Koneksi Facebook belum dikonfigurasi. Hubungkan Page setelah konfigurasi tersedia.'}};});
  app.get<{Querystring:{brand_id?:string}}>('/api/v1/facebook/connections',async(request,reply)=>{const s=await o.authenticate(request,reply);if(!s)return;const q=request.query;if(Object.keys(q).some(k=>k!=='brand_id')||q.brand_id!==undefined&&typeof q.brand_id!=='string')throw new DomainError(422,'payload_invalid','Filter brand tidak valid.');return {connections:await service.list(o.principal(s),q.brand_id)};});
  for(const operation of ['confirm','check','disconnect'] as const)app.post<{Params:{id:string}}>(`/api/v1/facebook/connections/:id/${operation}`,async(request,reply)=>{const s=await o.authenticate(request,reply);if(!s)return;return {connection:await service.mutate(o.principal(s),request.params.id,request.body,key(request),operation)};});
  if(!o.oauth)return;const oauth=o.oauth;
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/connections/facebook/oauth',async(request,reply)=>{
    const s=await o.authenticate(request,reply);if(!s)return;
    const {attempt,state,businessPortfolio}=await service.start(o.principal(s),s.tokenHash,request.params.id,request.body,key(request));
    reply.setCookie(cookieName(attempt.id),state+(businessPortfolio?'.business':''),{...cookieOptions,maxAge:600});
    return reply.code(201).send({attempt,redirect_path:`/oauth/facebook/authorize/${attempt.id}`});
  });
  app.get<{Params:{id:string}}>('/oauth/facebook/authorize/:id',async(request,reply)=>{
    const s=await o.authenticate(request,reply);if(!s)return;
    const context=oauthCookie(request.cookies[cookieName(request.params.id)]);
    const pending=await service.pending(o.principal(s),s.tokenHash,context.state);
    if(pending.id!==request.params.id)throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
    return reply.code(303).redirect(oauth.client.authorizationUrl({clientId:oauth.clientId,redirectUri:oauth.redirectUri,...context}));
  });
  app.get('/oauth/facebook/callback',async(request,reply)=>{
    try{
      const s=await o.authenticate(request,reply);if(!s)return;const q=request.query as Record<string,unknown>;
      if(typeof q.state!=='string'||typeof q.code!=='string'&&q.error!=='access_denied')return reply.code(303).redirect('/app/accounts/facebook?oauth=failed');
      const pending=await service.pending(o.principal(s),s.tokenHash,q.state);
      const context=oauthCookie(request.cookies[cookieName(pending.id)]);
      if(context.state!==q.state)return reply.code(303).redirect('/app/accounts/facebook?oauth=failed');
      reply.clearCookie(cookieName(pending.id),cookieOptions);
      await service.complete(o.principal(s),s.tokenHash,pending.id,q.state,q.error==='access_denied'?null:q.code as string,{businessPortfolio:context.businessPortfolio});
      return reply.code(303).redirect('/app/accounts/facebook?oauth=checked');
    }catch{return reply.code(303).redirect('/app/accounts/facebook?oauth=failed');}
  });
}
