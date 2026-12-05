import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { DomainError, type Principal } from '../../../packages/domain/index.js';
import { EditorialService } from '../../../packages/domain/editorial.js';
import { MediaService, MAX_MEDIA_BYTES,MAX_VIDEO_BYTES } from '../../../packages/domain/media.js';
import {InstagramImageService} from '../../../packages/domain/instagram-images.js';
import type { OwnerSession } from './auth.js';

interface F2Options {
  pool:Pool;
  storageRoot:string;
  authenticate(request:FastifyRequest,reply:FastifyReply):Promise<OwnerSession|null>;
  principal(session:OwnerSession):Principal;
}
function idempotency(request:FastifyRequest):string {
  const key=request.headers['idempotency-key'];
  if(typeof key!=='string')throw new DomainError(400,'idempotency_key_required','Kunci penyimpanan belum tersedia. Coba lagi.');
  return key;
}
function filter(value:unknown):string|undefined {
  if(value===undefined)return undefined;
  if(typeof value!=='string')throw new DomainError(422,'payload_invalid','Filter tidak valid.');
  return value;
}

export async function registerF2Routes(app:FastifyInstance,options:F2Options):Promise<void> {
  const images=new InstagramImageService(options.pool,options.storageRoot);
  const editorial=new EditorialService(options.pool,{instagramImages:images});
  const media=new MediaService(options.pool,options.storageRoot);
  await app.register(multipart,{preservePath:true,limits:{fileSize:MAX_MEDIA_BYTES,files:1,fields:1,parts:2,fieldSize:8000,fieldNameSize:80},throwFileSizeLimit:true});
  async function actor(request:FastifyRequest,reply:FastifyReply):Promise<Principal|null> {
    const session=await options.authenticate(request,reply);
    return session?options.principal(session):null;
  }
  app.get<{Params:{id:string}}>('/api/v1/brands/:id/profile-revisions',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {profiles:await editorial.getProfiles(principal,request.params.id)};
  });
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/profile-revisions',{bodyLimit:64*1024},async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const profile=await editorial.saveProfile(principal,request.params.id,request.body,idempotency(request));
    return reply.code(201).send({profile});
  });
  app.get<{Querystring:{brand_id?:string;provider?:string}}>('/api/v1/content',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {contents:await editorial.listContent(principal,filter(request.query.brand_id),filter(request.query.provider))};
  });
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/content',{bodyLimit:64*1024},async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const content=await editorial.createContent(principal,request.params.id,request.body,idempotency(request));
    return reply.code(201).send({content});
  });
  app.get<{Params:{id:string}}>('/api/v1/content/:id',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {content:await editorial.getContent(principal,request.params.id)};
  });
  app.get<{Params:{id:string}}>('/api/v1/content/:id/management',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {management:await editorial.contentManagement(principal,request.params.id)};
  });
  app.post<{Params:{id:string}}>('/api/v1/content/:id/archive',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {content:await editorial.archiveContent(principal,request.params.id,request.body,idempotency(request))};
  });
  app.get<{Params:{id:string}}>('/api/v1/content/:id/revisions',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {revisions:await editorial.getRevisions(principal,request.params.id)};
  });
  app.post<{Params:{id:string}}>('/api/v1/content/:id/revisions',{bodyLimit:64*1024},async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const content=await editorial.reviseContent(principal,request.params.id,request.body,idempotency(request));
    return reply.code(201).send({content});
  });
  app.get<{Params:{id:string}}>('/api/v1/brands/:id/mock-accounts',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {accounts:await editorial.listAccounts(principal,request.params.id)};
  });
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/mock-accounts',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const account=await editorial.createMockAccount(principal,request.params.id,request.body,idempotency(request));
    return reply.code(201).send({account});
  });
  app.post<{Params:{id:string}}>('/api/v1/content/:id/approvals',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const approval=await editorial.approve(principal,request.params.id,request.body,idempotency(request));
    return reply.code(201).send({approval});
  });
  app.get<{Querystring:{brand_id?:string;from?:string;to?:string}}>('/api/v1/calendar',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {events:await editorial.getCalendar(principal,{brand_id:filter(request.query.brand_id),from:filter(request.query.from),to:filter(request.query.to)})};
  });
  app.get<{Querystring:{brand_id?:string}}>('/api/v1/assets',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {assets:await media.list(principal,filter(request.query.brand_id))};
  });
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/assets',{bodyLimit:MAX_MEDIA_BYTES+16384},async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const key=idempotency(request);
    if(!request.isMultipart())throw new DomainError(422,'media_invalid','Gunakan unggah file gambar multipart.');
    let rightsNote:string|undefined;
    let filename:string|undefined;
    let bytes:Buffer|undefined;
    for await (const part of request.parts()) {
      if(part.type==='field') {
        if(part.fieldname!=='rights_note' || typeof part.value!=='string' || rightsNote!==undefined || part.valueTruncated)throw new DomainError(422,'media_invalid','Catatan hak media tidak valid.');
        rightsNote=part.value;
      } else {
        if(part.fieldname!=='file' || filename!==undefined) { part.file.resume(); throw new DomainError(422,'media_invalid','Kirim satu file gambar.'); }
        filename=part.filename;
        bytes=await part.toBuffer();
        if(part.file.truncated)throw new DomainError(413,'asset_too_large','Batas unggah gambar adalah 5 MiB.');
        if(!['image/png','image/jpeg','image/webp'].includes(part.mimetype))throw new DomainError(422,'media_invalid','Hanya gambar PNG, JPEG atau WebP yang didukung.');
        const detected=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216?'image/jpeg':bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'?'image/webp':null;
        if(detected!==part.mimetype)throw new DomainError(422,'media_invalid','Jenis MIME dan isi gambar tidak cocok.');
      }
    }
    if(!bytes || !filename || rightsNote===undefined)throw new DomainError(422,'media_invalid','File dan catatan hak penggunaan wajib diisi.');
    const asset=await media.upload(principal,request.params.id,{filename,rights_note:rightsNote,bytes},key);
    return reply.code(201).send({asset});
  });
  app.get<{Params:{id:string}}>('/api/v1/assets/:id/file',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const {asset,bytes}=await media.read(principal,request.params.id);
    return reply.type(asset.mime).header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Content-Disposition',`inline; filename="${asset.id}.${asset.mime==='video/mp4'?'mp4':'webp'}"`).send(bytes);
  });
  app.post<{Params:{id:string}}>('/api/v1/brands/:id/videos',{bodyLimit:MAX_VIDEO_BYTES+16384},async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    if(principal.type!=='owner')throw new DomainError(403,'owner_required','Video hanya untuk owner.');
    const key=idempotency(request);if(!request.isMultipart())throw new DomainError(422,'media_invalid','Gunakan unggah video multipart.');
    let filename:string|undefined,bytes:Buffer|undefined,rights:string|undefined;
    for await(const part of request.parts({limits:{fileSize:MAX_VIDEO_BYTES,files:1,fields:1,parts:2}})){
      if(part.type==='field'){if(part.fieldname!=='rights_note'||rights!==undefined||typeof part.value!=='string'||part.valueTruncated)throw new DomainError(422,'media_invalid','Catatan hak media tidak valid.');rights=part.value;}
      else{if(filename!==undefined||part.fieldname!=='file'||part.mimetype!=='video/mp4'||!part.filename.toLowerCase().endsWith('.mp4')){part.file.resume();throw new DomainError(422,'media_invalid','Kirim satu video MP4.');}filename=part.filename;bytes=await part.toBuffer();if(part.file.truncated)throw new DomainError(413,'asset_too_large','Video maksimal 50 MiB.');}
    }
    if(!filename||!bytes||rights===undefined)throw new DomainError(422,'media_invalid','Video dan hak penggunaan wajib diisi.');
    return reply.code(201).send({asset:await media.upload(principal,request.params.id,{filename,bytes,rights_note:rights},key)});
  });
  app.post<{Params:{id:string}}>('/api/v1/assets/:id/instagram-images',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return reply.code(201).send({image:await images.prepare(principal,request.params.id,request.body,idempotency(request))});
  });
  app.get<{Params:{id:string}}>('/api/v1/instagram/images/:id',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    return {image:await images.get(principal,request.params.id)};
  });
  app.get<{Params:{id:string}}>('/api/v1/instagram/images/:id/file',async(request,reply)=>{
    const principal=await actor(request,reply);if(!principal)return;
    const {bytes}=await images.read(principal,request.params.id);
    return reply.type('image/jpeg').header('Content-Disposition','inline; filename="instagram-preview.jpg"').send(bytes);
  });
}
