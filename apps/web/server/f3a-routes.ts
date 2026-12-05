import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { resolve } from 'node:path';
import { DomainError, type Principal } from '../../../packages/domain/index.js';
import { DelegationService } from '../../../packages/domain/delegation.js';
import { UPLOAD_AUDIENCE } from '../../../packages/domain/delegation-types.js';
import { MediaService, MAX_MEDIA_BYTES } from '../../../packages/domain/media.js';
import { UploadService, VIDEO_UPLOAD_CHUNK_BYTES } from '../../../packages/domain/uploads.js';
import type { OwnerSession } from './auth.js';

interface Options {
  pool:Pool; origin:string; storageRoot:string; stagingRoot?:string;
  authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;
  principal(session:OwnerSession):Principal;
}
export async function registerF3ARoutes(app:FastifyInstance, options:Options):Promise<void> {
  const delegation=new DelegationService(options.pool);
  async function actor(request:FastifyRequest,reply:FastifyReply) {
    const session=await options.authenticate(request,reply);
    return session?options.principal(session):null;
  }
  app.get('/api/v1/ai/principals',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {principals:await delegation.listPrincipals(owner)};
  });
  app.post('/api/v1/ai/principals',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return reply.code(201).send({principal:await delegation.createPrincipal(owner,request.body)});
  });
  app.post<{Params:{id:string}}>('/api/v1/ai/principals/:id/state',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {principal:await delegation.setPrincipalState(owner,request.params.id,request.body)};
  });
  app.get('/api/v1/ai/grants',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {grants:await delegation.listGrants(owner)};
  });
  app.post('/api/v1/ai/grants',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return reply.code(201).send({grant:await delegation.createGrant(owner,request.body)});
  });
  app.patch<{Params:{id:string}}>('/api/v1/ai/grants/:id',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {grant:await delegation.updateGrant(owner,request.params.id,request.body)};
  });
  for(const action of ['enabled','revoke'] as const)app.post<{Params:{id:string}}>(`/api/v1/ai/grants/:id/${action}`,async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {grant:await (action==='enabled'?delegation.setGrantEnabled(owner,request.params.id,request.body):delegation.revokeGrant(owner,request.params.id,request.body))};
  });
  app.get('/api/v1/ai/credentials',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {credentials:await delegation.listCredentials(owner)};
  });
  app.post<{Params:{id:string}}>('/api/v1/ai/credentials/:id/revoke',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    return {credential:await delegation.revokeCredential(owner,request.params.id,request.body)};
  });
  // Native byte transfer only. Never accept a browser cookie or a model-supplied file path.
  const uploads=new UploadService(options.pool,new MediaService(options.pool,options.storageRoot),options.stagingRoot??resolve('.local/mcp-uploads'));
  function uploadKey(request:FastifyRequest){
    const value=request.headers['idempotency-key'];
    if(typeof value!=='string')throw new DomainError(422,'idempotency_key_required','Kunci unggahan diperlukan.');
    return value;
  }
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/video-uploads',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    if((request.body as {mime_type?:unknown}|null)?.mime_type!=='video/mp4')throw new DomainError(422,'upload_invalid','Pilih file video MP4.');
    return reply.code(201).send({upload:await uploads.prepare(owner,request.params.id,request.body,uploadKey(request))});
  });
  app.post<{Params:{id:string}}>('/api/v1/video-uploads/:id/finalize',async(request,reply)=>{
    const owner=await actor(request,reply);if(!owner)return;
    if((await uploads.get(owner,request.params.id)).mime_type!=='video/mp4')throw new DomainError(404,'not_found','Sesi upload video tidak ditemukan.');
    const profile=(request.body as {profile?:unknown}|undefined)?.profile;
    if(profile!==undefined&&profile!=='facebook_reel')throw new DomainError(422,'upload_invalid','Profil unggah video tidak valid.');
    return reply.code(201).send({asset:await uploads.finalize(owner,request.params.id,uploadKey(request),profile==='facebook_reel')});
  });
  await app.register(async browser=>{
    browser.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_request,body,done)=>done(null,body));
    const authenticated=new WeakMap<FastifyRequest,Principal>();
    browser.put<{Params:{id:string}}>('/api/v1/video-uploads/:id/chunk',{
      bodyLimit:VIDEO_UPLOAD_CHUNK_BYTES,
      onRequest:async(request,reply)=>{
        const owner=await actor(request,reply);
        if(owner)authenticated.set(request,owner);
      },
    },async(request)=>{
      const owner=authenticated.get(request);
      if(!owner)throw new DomainError(401,'authentication_required','Masuk sebagai operator untuk melanjutkan.');
      const offset=request.headers['upload-offset'];
      if(typeof offset!=='string'||!/^(0|[1-9][0-9]{0,8})$/.test(offset)||!Buffer.isBuffer(request.body)){
        throw new DomainError(422,'upload_invalid','Potongan MP4 atau posisi unggahan tidak valid.');
      }
      return {upload:await uploads.receiveVideoChunk(owner,request.params.id,Number(offset),request.body)};
    });
  });
  await app.register(async native=>{
    native.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_request,body,done)=>done(null,body));
    native.put<{Params:{id:string}}>('/internal/ai/uploads/:id/bytes',{bodyLimit:MAX_MEDIA_BYTES,onRequest:async(request,reply)=>{
      reply.header('Cache-Control','no-store').header('X-Robots-Tag','noindex, nofollow');
      if(request.headers.origin!==undefined||request.headers.host!==new URL(options.origin).host||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request.ip))throw new DomainError(403,'transfer_forbidden','Transfer hanya tersedia untuk klien lokal.');
      const authorization=request.headers.authorization;
      if(typeof authorization!=='string'||!/^Bearer [A-Za-z0-9_-]+$/.test(authorization))throw new DomainError(401,'authentication_required','Credential AI diperlukan.');
      // Validate before reading the body; authenticate again immediately before mutation.
      await delegation.authenticateCredential(authorization.slice(7),UPLOAD_AUDIENCE);
    }},async(request)=>{
      if(!Buffer.isBuffer(request.body))throw new DomainError(415,'media_type_invalid','Gunakan byte application/octet-stream.');
      const ai=await delegation.authenticateCredential(request.headers.authorization!.slice(7),UPLOAD_AUDIENCE);
      return {upload:await uploads.receiveBytes(ai,request.params.id,request.body)};
    });
  });
}
