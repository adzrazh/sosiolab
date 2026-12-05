import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, mkdir, open, unlink} from 'node:fs/promises';
import {dirname, relative, resolve, sep} from 'node:path';
import type {Pool, PoolClient} from 'pg';
import {transaction} from '../database/index.js';
import {DomainError, type Principal} from './index.js';
import {authorizeBrand, requireResourceId} from './access.js';
import {MediaService} from './media.js';
import {InstagramMediaPreparationService} from './instagram-media.js';
import {instagramDescriptorHash,type InstagramImageDescriptor} from '../providers/instagram-image.js';
import type {VariantDTO,SnapshotAsset} from './editorial-types.js';
import {instagramPostType,instagramVariantIssue,type InstagramPublicationPlan} from './instagram-publication.js';
import {isDeepStrictEqual} from 'node:util';

export interface InstagramImageDTO {
 id:string; brand_id:string; source_asset_id:string; descriptor:InstagramImageDescriptor;
 transform_hash:string; is_ai_generated:boolean; created_at:string;
}
type Row=Omit<InstagramImageDTO,'created_at'> & {workspace_id:string; storage_key:string; checksum:string; bytes:number; source_checksum:string; created_at:Date};
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const missing=()=>new DomainError(404,'not_found','JPEG Instagram tidak ditemukan.');
const invalid=()=>new DomainError(422,'payload_invalid','Pilihan JPEG Instagram tidak valid.');
const storage=()=>new DomainError(503,'storage_unavailable','Integritas JPEG privat belum dapat diverifikasi.');
const dto=(r:Row):InstagramImageDTO=>({id:r.id,brand_id:r.brand_id,source_asset_id:r.source_asset_id,descriptor:r.descriptor,transform_hash:r.transform_hash,is_ai_generated:r.is_ai_generated,created_at:new Date(r.created_at).toISOString()});

/** Private storage shared by panel and future delegated callers. Never creates a public URL. */
export class InstagramImageService {
 private readonly root:string;
 private readonly preparation:InstagramMediaPreparationService;
 constructor(private readonly pool:Pool,root:string){this.root=resolve(root);this.preparation=new InstagramMediaPreparationService(new MediaService(pool,this.root));}
 private async filePath(key:string,create=false){
  if(!/^[a-f0-9-]{36}\/[a-f0-9-]{36}\/instagram\/[a-f0-9-]{36}\.jpg$/.test(key))throw storage();
  const path=resolve(this.root,key);if(!path.startsWith(this.root+sep))throw storage();
  let parent=this.root;
  for(const part of ['',...relative(this.root,dirname(path)).split(sep)]){
   if(part)parent=resolve(parent,part);
   if(create&&part)try{await mkdir(parent,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
   const info=await lstat(parent);if(!info.isDirectory()||info.isSymbolicLink())throw storage();
  }
  return path;
 }
 private async row(client:Pool|PoolClient,p:Principal,id:string){
  requireResourceId(id);
  const row=(await client.query('SELECT * FROM instagram_images WHERE workspace_id=$1 AND id=$2',[p.workspaceId,id])).rows[0] as Row|undefined;
  if(!row)throw missing();await authorizeBrand(client,p,row.brand_id,'media:read');return row;
 }
 private async bytes(row:Row){
  let handle;
  try{
   const path=await this.filePath(row.storage_key),link=await lstat(path);
   if(!link.isFile()||link.isSymbolicLink())throw storage();
   handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
   const info=await handle.stat();if(!info.isFile()||info.size!==row.bytes)throw storage();
   const bytes=await handle.readFile();
   if(bytes.length!==row.bytes||sha(bytes)!==row.checksum||instagramDescriptorHash(row.descriptor)!==row.transform_hash)throw storage();
   return bytes;
  }catch{throw storage();}finally{await handle?.close();}
 }
 async get(p:Principal,id:string){return dto(await this.row(this.pool,p,id));}
 async read(p:Principal,id:string){
  const actor={...p},row=await this.row(this.pool,actor,id),bytes=await this.bytes(row);
  await authorizeBrand(this.pool,actor,row.brand_id,'media:read');return {image:dto(row),bytes};
 }
 async prepare(p:Principal,assetId:string,input:unknown,key:string):Promise<InstagramImageDTO>{
  const actor={...p};requireResourceId(assetId);
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(key))throw new DomainError(422,'idempotency_key_required','Kunci persiapan diperlukan.');
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['expected_checksum','background','is_ai_generated','placement'].includes(k)))throw invalid();
  const v={...input} as Record<string,unknown>;
  if(v.placement!==undefined&&v.placement!=='story')throw invalid();
  if(typeof v.expected_checksum!=='string'||!/^[a-f0-9]{64}$/.test(v.expected_checksum)||typeof v.is_ai_generated!=='boolean'||v.background!==undefined&&(typeof v.background!=='string'||!/^#[a-fA-F0-9]{6}$/.test(v.background)))throw invalid();
  if(typeof v.background==='string')v.background=v.background.toLowerCase();
  const media=new MediaService(this.pool,this.root),source=await media.get(actor,assetId);
  await authorizeBrand(this.pool,actor,source.brand_id,'media:write');
  const intent=sha(JSON.stringify({assetId,expected_checksum:v.expected_checksum,background:v.background??null,is_ai_generated:v.is_ai_generated,...v.placement?{placement:v.placement}:{}})),actorId=actor.type==='owner'?actor.userId:actor.principalId;
  const image=await this.preparation.prepare(actor,{brand_id:source.brand_id,asset_id:assetId,expected_checksum:v.expected_checksum,options:{...v.background?{background:v.background as string}:{},...v.placement?{placement:'story' as const}:{}}});
  let written:string|undefined;
  try{return await transaction(this.pool,async client=>{
   await authorizeBrand(client,actor,source.brand_id,'media:write',true);
   await authorizeBrand(client,actor,source.brand_id,'media:read');
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor.workspaceId}:${actor.type}:${actorId}:instagram.image:${key}`]);
   const old=(await client.query("SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation='instagram.image' AND key=$4",[actor.workspaceId,actor.type,actorId,key])).rows[0];
   if(old){if(old.request_hash!==intent)throw new DomainError(409,'idempotency_conflict','Kunci ini sudah dipakai untuk pilihan gambar lain.');const row=await this.row(client,actor,old.response.id);await this.bytes(row);await authorizeBrand(client,actor,row.brand_id,'media:read');await authorizeBrand(client,actor,row.brand_id,'media:write');return dto(row);}
   const current=(await client.query("SELECT checksum FROM assets WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND state='ready' FOR SHARE",[actor.workspaceId,source.brand_id,assetId])).rows[0];
   if(current?.checksum!==image.descriptor.source_checksum)throw new DomainError(409,'asset_changed','Sumber gambar berubah.');
   const id=randomUUID(),storageKey=`${actor.workspaceId}/${source.brand_id}/instagram/${id}.jpg`;
   const path=await this.filePath(storageKey,true),handle=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
   written=path;try{await handle.writeFile(image.bytes);await handle.sync();}finally{await handle.close();}
   // Natural grant expiry can occur while fsync runs even when revocation rows are locked.
   await authorizeBrand(client,actor,source.brand_id,'media:write');await authorizeBrand(client,actor,source.brand_id,'media:read');
   const row=(await client.query(`INSERT INTO instagram_images(id,workspace_id,brand_id,source_asset_id,source_checksum,storage_key,checksum,bytes,descriptor,transform_hash,is_ai_generated,created_by_type,created_by_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,[id,actor.workspaceId,source.brand_id,assetId,image.descriptor.source_checksum,storageKey,image.descriptor.checksum,image.bytes.length,JSON.stringify(image.descriptor),image.transform_hash,v.is_ai_generated,actor.type,actorId])).rows[0] as Row;
   await client.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,'instagram.image_prepared',$6,$7)",[randomUUID(),actor.type,actorId,actor.workspaceId,source.brand_id,id,JSON.stringify({source_asset_id:assetId,checksum:row.checksum,transform_hash:row.transform_hash})]);
   await client.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,$2,$3,'instagram.image',$4,$5,$6)",[actor.workspaceId,actor.type,actorId,key,intent,JSON.stringify({id})]);
   return dto(row);
  });}catch(error){
   if(written){try{const key=relative(this.root,written).split(sep).join('/');if(!(await this.pool.query('SELECT 1 FROM instagram_images WHERE workspace_id=$1 AND storage_key=$2',[actor.workspaceId,key])).rowCount)await unlink(written);}catch{/* Uncertain commit retains bytes for reconciliation. */}}
   if(error instanceof DomainError)throw error;throw storage();
  }
 }
 async forApproval(client:PoolClient,p:Principal,id:string,brandId:string,asset:{id:string;checksum:string}){
  return (await this.readForApproval(client,p,id,brandId,asset)).image;
 }
 async readVideoForApproval(client:PoolClient,p:Principal,brandId:string,expected:SnapshotAsset){
  const result=await new MediaService(this.pool,this.root).readForApproval(client,p,expected.id),{asset}=result;
  const actual={id:asset.id,checksum:asset.checksum,mime:asset.mime,bytes:asset.bytes,width:asset.width,height:asset.height,rights_note:asset.rights_note,...asset.video?{video:asset.video}:{}};
  if(asset.brand_id!==brandId||asset.mime!=='video/mp4'||!isDeepStrictEqual(actual,expected))throw invalid();return result;
 }
 async publicationForApproval(client:PoolClient,p:Principal,brandId:string,variant:VariantDTO,ids:string[],ai:boolean):Promise<InstagramPublicationPlan>{
  if(instagramVariantIssue(variant)||typeof ai!=='boolean')throw invalid();
  const type=instagramPostType(variant),items:InstagramPublicationPlan['items']=[];let cursor=0;
  for(const asset of variant.assets){
   if(asset.mime==='video/mp4'){await this.readVideoForApproval(client,p,brandId,asset);items.push({kind:'video',asset});}
   else{const image=await this.forApproval(client,p,ids[cursor++]??'',brandId,asset);if(image.is_ai_generated!==ai||(type==='story')!==(image.descriptor.version==='instagram-story-jpeg-v1'))throw invalid();items.push({kind:'image',image});}
  }
  if(cursor!==ids.length)throw invalid();
  return {version:1,type,share_to_feed:type==='reel'&&variant.instagram?.share_to_feed===true,is_ai_generated:ai,items};
 }
 /** Use the caller's transaction throughout: nested pool acquisition can starve concurrent fetches. */
 async readForApproval(client:PoolClient,p:Principal,id:string,brandId:string,asset:{id:string;checksum:string}){
  const row=await this.row(client,p,id);
  if(row.brand_id!==brandId||row.source_asset_id!==asset.id||row.source_checksum!==asset.checksum)throw new DomainError(409,'instagram_image_changed','JPEG tidak cocok dengan gambar revisi ini.');
  const source=(await client.query("SELECT checksum FROM assets WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND state='ready' FOR SHARE",[p.workspaceId,brandId,asset.id])).rows[0];
  if(source?.checksum!==row.source_checksum)throw new DomainError(409,'instagram_image_changed','Sumber JPEG berubah.');
  const bytes=await this.bytes(row);await authorizeBrand(client,p,brandId,'media:read');return {image:dto(row),bytes};
 }
}
