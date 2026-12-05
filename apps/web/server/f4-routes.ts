import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Pool} from 'pg';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import {ConnectionService} from '../../../packages/domain/connections.js';
import type {TokenVault} from '../../../packages/security/token-vault.js';
import type {OwnerSession} from './auth.js';
import {registerThreadsOAuth,type ThreadsOAuthOptions} from './threads-oauth-routes.js';

interface Options {pool:Pool;origin:string;vault?:TokenVault;oauth?:ThreadsOAuthOptions;authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;principal(session:OwnerSession):Principal}
function idempotency(request:FastifyRequest):string{const key=request.headers['idempotency-key'];if(typeof key!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');return key;}
function only(input:unknown,keys:string[]):Record<string,unknown>{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw new DomainError(422,'payload_invalid','Field permintaan tidak didukung.');return input as Record<string,unknown>;}
const cookieName=(id:string)=>`sosiolab_threads_${id.replaceAll('-','')}`;
const cookiePath=(id:string)=>`/api/v1/connections/threads/simulations/${id}/complete`;
export async function registerF4Routes(app:FastifyInstance,options:Options):Promise<void>{
 const service=new ConnectionService(options.pool,options.vault);
 const live=await registerThreadsOAuth(app,options);
 async function connectionService(p:Principal,id:string):Promise<ConnectionService>{
  try{await service.get(p,id);return service;}catch(error){if(!(error instanceof DomainError)||error.status!==404)throw error;await live.get(p,id);return live;}
 }
 app.get('/api/v1/connections/readiness',async(request,reply)=>{
   const session=await options.authenticate(request,reply);if(!session)return;
   const active=(await options.pool.query('SELECT 1 FROM social_accounts a JOIN brands b ON b.workspace_id=a.workspace_id AND b.id=a.brand_id JOIN workspaces w ON w.id=a.workspace_id WHERE a.workspace_id=$1 AND NOT a.is_mock AND NOT a.publishing_paused AND NOT b.publishing_paused AND NOT w.publishing_paused LIMIT 1',[session.workspaceId])).rowCount;
   return {readiness:{simulation_ready:Boolean(options.vault),live_ready:Boolean(options.oauth),publishing_paused:!active,reason:options.oauth?'OAuth Threads tersedia. Akun baru tetap dijeda.':options.vault?'Simulasi lokal siap. Koneksi akun Threads nyata belum diaktifkan.':'Penyimpanan credential lokal belum disiapkan.'}};
 });
 app.get<{Querystring:{brand_id?:string}}>('/api/v1/connections',async(request,reply)=>{
   const session=await options.authenticate(request,reply);if(!session)return;
   const query=only(request.query,['brand_id']);if(query.brand_id!==undefined&&typeof query.brand_id!=='string')throw new DomainError(422,'payload_invalid','Filter brand tidak valid.');
   const p=options.principal(session);return {connections:[...await service.list(p,query.brand_id as string|undefined),...await live.list(p,query.brand_id as string|undefined)]};
 });
 app.get<{Params:{id:string}}>('/api/v1/connections/:id',async(request,reply)=>{
   const session=await options.authenticate(request,reply);if(!session)return;
   const p=options.principal(session);return {connection:await (await connectionService(p,request.params.id)).get(p,request.params.id)};
 });
 app.post<{Params:{id:string}}>('/api/v1/brands/:id/connections/threads/simulations',async(request,reply)=>{
   const session=await options.authenticate(request,reply);if(!session)return;
   const result=await service.start(options.principal(session),session.tokenHash,request.params.id,request.body,idempotency(request));
   reply.setCookie(cookieName(result.attempt.id),result.state,{path:cookiePath(result.attempt.id),httpOnly:true,sameSite:'lax',secure:options.origin.startsWith('https:'),maxAge:600});
   return reply.code(201).send({attempt:result.attempt});
 });
 app.post<{Params:{id:string}}>('/api/v1/connections/threads/simulations/:id/complete',async(request,reply)=>{
   const session=await options.authenticate(request,reply);if(!session)return;
   const body=only(request.body,['scenario']),state=request.cookies[cookieName(request.params.id)];
   const scenario=body.scenario??'success';if(typeof scenario!=='string'||!['success','missing_scope','denied','exchange_timeout','other_identity'].includes(scenario))throw new DomainError(422,'payload_invalid','Skenario simulasi tidak valid.');
   reply.clearCookie(cookieName(request.params.id),{path:cookiePath(request.params.id),httpOnly:true,sameSite:'lax',secure:options.origin.startsWith('https:')});
   return {connection:await service.complete(options.principal(session),session.tokenHash,request.params.id,state??'',scenario)};
 });
 for(const operation of ['confirm','refresh','disconnect'] as const)app.post<{Params:{id:string}}>(`/api/v1/connections/:id/${operation}`,async(request,reply)=>{
   const session=await options.authenticate(request,reply);if(!session)return;
   const p=options.principal(session),target=await connectionService(p,request.params.id);
   if(target===live&&!options.oauth&&operation!=='disconnect')throw new DomainError(503,'oauth_not_ready','OAuth Threads belum diaktifkan.');
   return {connection:await target[operation](p,request.params.id,request.body,idempotency(request))};
 });
 // Live routes exist only with explicit, server-owned configuration. Worker remains mock.
}
