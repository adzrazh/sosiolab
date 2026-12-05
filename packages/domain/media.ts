import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink,lstat,open } from 'node:fs/promises';
import {constants} from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import sharp from 'sharp';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../database/index.js';
import { DomainError, type Principal } from './index.js';
import { authorizeBrand, accessibleBrandIds } from './access.js';
import {inspectFacebookReelVideo,inspectInstagramVideo,MAX_VIDEO_BYTES,VideoValidationError,type VideoMetadata} from '../providers/instagram-video.js';
export {MAX_VIDEO_BYTES} from '../providers/instagram-video.js';

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
const MAX_PIXELS = 16000000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const STORAGE_KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(?:webp|mp4)$/;

export interface AssetDTO {
  id: string;
  brand_id: string;
  filename: string;
  mime: 'image/webp'|'video/mp4';
  video?:VideoMetadata;
  bytes: number;
  width: number;
  height: number;
  checksum: string;
  rights_note: string;
  state: 'ready';
  created_at: string;
  created_by_type?: 'owner' | 'ai';
  created_by_principal_id?: string | null;
}
interface AssetRow extends Omit<AssetDTO, 'created_at'> { workspace_id: string; storage_key: string; created_at: Date }
export interface MediaUploadInput { filename: string; rights_note: string; bytes: Buffer; facebookReel?:true }

function notFound(): DomainError { return new DomainError(404,'not_found','Aset tidak ditemukan.'); }
function invalid(message='Unggah gambar PNG, JPEG atau WebP yang valid.'): DomainError { return new DomainError(422,'media_invalid',message); }
function dto(row:AssetRow):AssetDTO {
  return {id:row.id,brand_id:row.brand_id,filename:row.filename,mime:row.mime,bytes:row.bytes,width:row.width,height:row.height,checksum:row.checksum,rights_note:row.rights_note,state:row.state,created_at:row.created_at.toISOString(),created_by_type:row.created_by_type??'owner',created_by_principal_id:row.created_by_principal_id??null,...row.video?{video:row.video}:{}};
}
export function cleanMediaFilename(value:unknown):string {
  // Filename control ranges are intentional input rejection.
  // eslint-disable-next-line no-control-regex
  if(typeof value!=='string' || !value.trim() || value.length>180 || /[\\/\u0000-\u001f\u007f]/u.test(value) || value==='.' || value==='..') throw invalid('Nama file tidak valid. Gunakan nama tanpa path.');
  return value.trim();
}
export function mediaRights(value:unknown):string {
  // eslint-disable-next-line no-control-regex
  if(typeof value!=='string' || !value.trim() || value.trim().length>2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw invalid('Catatan hak penggunaan media wajib diisi (maksimum 2000 karakter).');
  return value.trim();
}
export function imageKind(bytes:Buffer):'png'|'jpeg'|'webp'|null {
  if(bytes.length>=8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if(bytes.length>=3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'jpeg';
  if(bytes.length>=12 && bytes.subarray(0,4).toString('ascii')==='RIFF' && bytes.subarray(8,12).toString('ascii')==='WEBP') return 'webp';
  return null;
}
export async function canonicalImage(input:Buffer):Promise<{bytes:Buffer;width:number;height:number}> {
  const kind=imageKind(input);
  if(!kind)throw invalid();
  try {
    const image=sharp(input,{limitInputPixels:MAX_PIXELS,failOn:'warning',animated:true});
    const metadata=await image.metadata();
    if(metadata.format!==kind || !metadata.width || !metadata.height || metadata.width>8192 || metadata.height>8192 || metadata.width*metadata.height>MAX_PIXELS || (metadata.pages??1)!==1) throw invalid('Gambar harus statis, maksimum 8192 piksel per sisi dan 16 megapiksel.');
    const result=await image.rotate().webp({lossless:true,effort:3}).toBuffer({resolveWithObject:true});
    if(result.data.length>MAX_MEDIA_BYTES)throw new DomainError(413,'asset_too_large','Gambar final melebihi batas 5 MiB.');
    return {bytes:result.data,width:result.info.width,height:result.info.height};
  } catch(error) {
    if(error instanceof DomainError)throw error;
    throw invalid('Gambar tidak dapat dibaca atau melewati batas ukuran/dimensi.');
  }
}

export function validateMediaSource(input:MediaUploadInput, expectedMime?:string):{filename:string;rights_note:string} {
  if(!input || typeof input!=='object' || !Buffer.isBuffer(input.bytes) || !input.bytes.length)throw invalid();
  if(input.bytes.length>MAX_MEDIA_BYTES)throw new DomainError(413,'asset_too_large','Batas unggah gambar adalah 5 MiB.');
  const filename=cleanMediaFilename(input.filename);
  const rightsNote=mediaRights(input.rights_note);
  const kind=imageKind(input.bytes);
  const extension=filename.toLowerCase().split('.').at(-1);
  if(!kind || !(kind==='jpeg'?['jpg','jpeg']:[kind]).includes(extension??'') || (expectedMime && expectedMime!==`image/${kind}`))throw invalid('Ekstensi, MIME dan isi gambar harus cocok: PNG, JPEG atau WebP.');
  return {filename,rights_note:rightsNote};
}

export class MediaService {
  private readonly storageRoot:string;
  constructor(private readonly pool:Pool,storageRoot:string) { this.storageRoot=resolve(storageRoot); }

  private path(key:string):string {
    if(!STORAGE_KEY.test(key))throw new DomainError(503,'storage_unavailable','Aset lokal belum dapat dibaca.');
    const path=resolve(this.storageRoot,key);
    if(!path.startsWith(this.storageRoot+sep))throw new DomainError(503,'storage_unavailable','Aset lokal belum dapat dibaca.');
    return path;
  }
  private async row(client:Pool|PoolClient,principal:Principal,id:string):Promise<AssetRow> {
    if(!ID.test(id))throw notFound();
    const result=await client.query<AssetRow>('SELECT * FROM assets WHERE workspace_id=$1 AND id=$2',[principal.workspaceId,id]);
    if(!result.rows[0])throw notFound();
    await authorizeBrand(client,principal,result.rows[0].brand_id,'media:read');
    return result.rows[0];
  }
  async list(principal:Principal,brandId?:string):Promise<AssetDTO[]> {
    const ids=brandId?[brandId]:await accessibleBrandIds(this.pool,principal,'media:read');
    if(brandId)await authorizeBrand(this.pool,principal,brandId,'media:read');
    const result=await this.pool.query<AssetRow>(`SELECT a.* FROM assets a JOIN brands b ON b.id=a.brand_id AND b.workspace_id=a.workspace_id
      WHERE a.workspace_id=$1 AND b.archived_at IS NULL AND a.brand_id=ANY($2::uuid[]) ORDER BY a.created_at DESC,a.id`,[principal.workspaceId,ids]);
    return result.rows.map(dto);
  }
  async get(principal:Principal,id:string):Promise<AssetDTO> { return dto(await this.row(this.pool,principal,id)); }
  async read(principal:Principal,id:string):Promise<{asset:AssetDTO;bytes:Buffer}> {
    return this.readForApproval(this.pool,principal,id);
  }
  async readForApproval(client:Pool|PoolClient,principal:Principal,id:string):Promise<{asset:AssetDTO;bytes:Buffer}> {
    const row=await this.row(client,principal,id);
    let bytes:Buffer;
    try {
      const path=this.path(row.storage_key);let parent=this.storageRoot;
      for(const part of ['',...row.storage_key.split('/').slice(0,-1)]){if(part)parent=resolve(parent,part);const info=await lstat(parent);if(!info.isDirectory()||info.isSymbolicLink())throw new Error();}
      const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size!==row.bytes)throw new Error();
      const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{if((await handle.stat()).size!==row.bytes)throw new Error();bytes=await handle.readFile();}finally{await handle.close();}
    }
    catch { throw new DomainError(503,'storage_unavailable','File aset lokal belum tersedia.'); }
    if(bytes.length!==row.bytes || createHash('sha256').update(bytes).digest('hex')!==row.checksum)throw new DomainError(503,'storage_unavailable','Integritas file aset belum dapat diverifikasi.');
    // Re-evaluate authorization after disk IO rather than returning bytes under a stale grant.
    await authorizeBrand(client,principal,row.brand_id,'media:read');
    return {asset:dto(row),bytes};
  }
  async upload(principal:Principal,brandId:string,input:MediaUploadInput,idempotencyKey:string, completion?:(client:PoolClient,asset:AssetDTO)=>Promise<void>):Promise<AssetDTO> {
    await authorizeBrand(this.pool,principal,brandId,'media:write');
    if(!KEY.test(idempotencyKey))throw new DomainError(422,'idempotency_key_required','Idempotency-Key 8–128 karakter diperlukan.');
    const isVideo=input.filename?.toLowerCase().endsWith('.mp4');
    if(isVideo&&principal.type!=='owner')throw new DomainError(403,'owner_required','Unggah video hanya tersedia untuk owner.');
    const {filename,rights_note:rightsNote}=isVideo?{filename:cleanMediaFilename(input.filename),rights_note:mediaRights(input.rights_note)}:validateMediaSource(input);
    if(isVideo&&(!Buffer.isBuffer(input.bytes)||!input.bytes.length||input.bytes.length>MAX_VIDEO_BYTES))throw new DomainError(413,'asset_too_large','Video maksimal 50 MiB.');
    const hash=createHash('sha256').update(JSON.stringify({brand_id:brandId,filename,rights_note:rightsNote,...input.facebookReel?{profile:'facebook_reel'}:{}})).update(input.bytes).digest('hex');
    let image:{bytes:Buffer;width:number;height:number;video?:VideoMetadata};
    if(isVideo){
      try{
        const owned=Buffer.from(input.bytes);
        const inspect=input.facebookReel?inspectFacebookReelVideo:inspectInstagramVideo;
        image={bytes:owned,...await inspect(owned)};
      }
      catch(error){
        if(!(error instanceof VideoValidationError))throw error;
        if(error.unavailable)throw new DomainError(503,'media_probe_unavailable',error.message);
        throw invalid(error.message);
      }
    }
    else image=await canonicalImage(input.bytes);
    const checksum=createHash('sha256').update(image.bytes).digest('hex');
    const fileState:{path?:string}={};
    try {
      return await transaction(this.pool,async client=>{
        await authorizeBrand(client,principal,brandId,'media:write',true);
        const actorId=principal.type==='owner'?principal.userId:principal.principalId;
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${principal.workspaceId}:${principal.type}:${actorId}:media.upload:${idempotencyKey}`]);
        const existing=await client.query<{request_hash:string;response:AssetDTO}>(`SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation='media.upload' AND key=$4`,[principal.workspaceId,principal.type,actorId,idempotencyKey]);
        if(existing.rows[0]) {
          if(existing.rows[0].request_hash!==hash)throw new DomainError(409,'idempotency_conflict','Kunci unggah sudah dipakai untuk data berbeda.');
          if(completion)await completion(client,existing.rows[0].response);
          return existing.rows[0].response;
        }
        const id=randomUUID();
        const storageKey=`${principal.workspaceId}/${brandId}/${id}.${isVideo?'mp4':'webp'}`;
        const path=this.path(storageKey);
        await mkdir(dirname(path),{recursive:true,mode:0o700});
        await writeFile(path,image.bytes,{flag:'wx',mode:0o600});
        fileState.path=path;
        const created=await client.query<AssetRow>(`INSERT INTO assets(id,workspace_id,brand_id,storage_key,filename,mime,bytes,width,height,checksum,rights_note,created_by,created_by_type,created_by_principal_id,video)
          VALUES($1,$2,$3,$4,$5,$14,$6,$7,$8,$9,$10,$11,$12,$13,$15) RETURNING *`,[id,principal.workspaceId,brandId,storageKey,filename,image.bytes.length,image.width,image.height,checksum,rightsNote,principal.type==='owner'?principal.userId:null,principal.type,principal.type==='ai'?principal.principalId:null,isVideo?'video/mp4':'image/webp',image.video?JSON.stringify(image.video):null]);
        const asset=dto(created.rows[0]);
        if(completion)await completion(client,asset);
        await client.query(`INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,'media.uploaded',$6,$7)`,[randomUUID(),principal.type,actorId,principal.workspaceId,brandId,id,JSON.stringify({checksum,width:image.width,height:image.height,bytes:image.bytes.length})]);
        await client.query(`INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,$2,$3,'media.upload',$4,$5,$6)`,[principal.workspaceId,principal.type,actorId,idempotencyKey,hash,JSON.stringify(asset)]);
        return asset;
      });
    } catch(error) {
      if(fileState.path) {
        // A commit error can be uncertain. Preserve bytes unless the DB proves no asset exists.
        const relative=fileState.path.slice(this.storageRoot.length+1).split(sep).join('/');
        try {
          const saved=await this.pool.query('SELECT id FROM assets WHERE workspace_id=$1 AND storage_key=$2',[principal.workspaceId,relative]);
          if(saved.rowCount===0)await unlink(fileState.path).catch(()=>undefined);
        } catch { /* Retain an unreferenced local file for later reconciliation rather than lose committed bytes. */ }
      }
      if(error instanceof DomainError)throw error;
      throw new DomainError(503,'storage_unavailable','Media belum berhasil disimpan. Coba lagi dengan kunci permintaan yang sama.');
    }
  }
}
