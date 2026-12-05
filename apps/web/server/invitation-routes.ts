import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {AuthService,OwnerSession} from './auth.js';
import {DomainError,type Principal} from '../../../packages/domain/index.js';
import type {InvitationService} from '../../../packages/domain/invitations.js';

export function registerInvitationRoutes(app:FastifyInstance,options:{
  auth:AuthService;service:InvitationService;origin:string;
  authenticate:(request:FastifyRequest,reply:FastifyReply)=>Promise<OwnerSession|null>;
}) {
  const principal=(s:OwnerSession):Principal=>({type:'owner',userId:s.userId,workspaceId:s.workspaceId});
  const limited=()=>new DomainError(429,'invitation_rate_limit','Terlalu banyak percobaan undangan. Coba lagi dalam 15 menit.');
  app.get('/api/v1/invitations',async(request,reply)=>{
    const s=await options.authenticate(request,reply);if(!s)return;
    return {invitations:await options.service.list(principal(s))};
  });
  app.post('/api/v1/invitations',async(request,reply)=>{
    const s=await options.authenticate(request,reply);if(!s)return;
    if(!await options.service.isAdministrator(principal(s)))throw new DomainError(403,'invitation_forbidden','Hanya administrator instalasi yang dapat mengelola undangan.');
    if(!await options.auth.invitationAllowed(request.ip,null)){reply.header('Retry-After','900');throw limited();}
    const key=request.headers['idempotency-key'];
    if(typeof key!=='string')throw new DomainError(400,'idempotency_key_required','Kunci permintaan undangan belum tersedia.');
    const result=await options.service.create(principal(s),request.body,key);
    return reply.code(result.token?201:200).send({invitation:result.invitation,invitation_url:result.token?`${options.origin}/invite#${result.token}`:null});
  });
  app.post<{Params:{id:string}}>('/api/v1/invitations/:id/revoke',async(request,reply)=>{
    const s=await options.authenticate(request,reply);if(!s)return;
    return options.service.revoke(principal(s),request.params.id);
  });
  async function publicRequest(request:FastifyRequest,reply:FastifyReply) {
    const session=await options.auth.session(request);
    if(!options.auth.validCsrf(request,session))throw new DomainError(403,'csrf_invalid','Sesi formulir berubah. Muat ulang dan coba lagi.');
    const token=(request.body as {token?:unknown}|null)?.token;
    if(!await options.auth.invitationAllowed(request.ip,token)){reply.header('Retry-After','900');throw limited();}
    if(session)throw new DomainError(409,'invitation_signed_in','Buka undangan di browser terpisah atau keluar dari akun yang sedang masuk dahulu.');
  }
  app.post('/api/v1/auth/invitations/prepare',async(request,reply)=>{
    await publicRequest(request,reply);
    const body=request.body as {token?:unknown}|null;
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='token'))throw new DomainError(400,'payload_invalid','Tautan undangan tidak valid.');
    return options.service.prepare(body.token);
  });
  app.post('/api/v1/auth/invitations/accept',async(request,reply)=>{
    await publicRequest(request,reply);
    return options.service.accept(request.body);
  });
}
