import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../database/index.js';
import { DomainError, type Principal } from './index.js';
import { authorizeBrand, requireResourceId, type QueryClient } from './access.js';
import { MediaService, MAX_MEDIA_BYTES, MAX_VIDEO_BYTES, cleanMediaFilename, mediaRights, validateMediaSource, canonicalImage, type AssetDTO } from './media.js';

export const VIDEO_UPLOAD_CHUNK_BYTES = 1024 * 1024;
const VIDEO_UPLOAD_SMALL_CHUNK_BYTES = 256 * 1024;
const KEY = /^[A-Za-z0-9_-]{8,128}$/;
const STORAGE_KEY = /^[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.bin$/;
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const missing = () => new DomainError(404, 'not_found', 'Sesi upload tidak ditemukan.');
const invalid = (message: string) => new DomainError(422, 'upload_invalid', message);
const expired = () => new DomainError(410, 'upload_expired', 'Sesi upload telah kedaluwarsa. Siapkan sesi baru.');
const actorId = (principal: Principal) => principal.type === 'owner' ? principal.userId : principal.principalId;

export interface UploadInput {
  filename: string;
  mime_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4';
  byte_length: number;
  sha256: string;
  rights_note: string;
}
export interface UploadDTO extends UploadInput {
  id: string;
  brand_id: string;
  state: 'prepared' | 'received' | 'finalized' | 'expired';
  expires_at: string;
  asset_id: string | null;
  created_at: string;
  received_bytes?: number;
}
interface UploadRow extends Omit<UploadDTO, 'expires_at' | 'created_at'> {
  workspace_id: string;
  created_by_type: 'owner' | 'ai';
  created_by: string | null;
  created_by_principal_id: string | null;
  storage_key: string;
  expires_at: Date;
  created_at: Date;
}
function dto(row: UploadRow, now: number): UploadDTO {
  return { id: row.id, brand_id: row.brand_id, filename: row.filename, mime_type: row.mime_type, byte_length: row.byte_length, sha256: row.sha256, rights_note: row.rights_note, state: row.state !== 'finalized' && row.expires_at.getTime() <= now ? 'expired' : row.state, expires_at: row.expires_at.toISOString(), asset_id: row.asset_id, created_at: row.created_at.toISOString(), ...(row.mime_type==='video/mp4'?{received_bytes:row.received_bytes}:{}) };
}
function key(value: string): void {
  if (!KEY.test(value)) throw new DomainError(422, 'idempotency_key_required', 'Idempotency-Key 8–128 karakter diperlukan.');
}
function normalize(input: unknown): UploadInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Metadata upload diperlukan.');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(field => !['filename', 'mime_type', 'byte_length', 'sha256', 'rights_note'].includes(field))) throw invalid('Field upload tidak didukung.');
  const filename = cleanMediaFilename(value.filename);
  const rights_note = mediaRights(value.rights_note);
  if (!['image/png', 'image/jpeg', 'image/webp', 'video/mp4'].includes(value.mime_type as string)) throw invalid('Jenis media tidak didukung.');
  const mime_type = value.mime_type as UploadInput['mime_type'];
  const extension = filename.toLowerCase().split('.').at(-1);
  if (!(mime_type === 'image/jpeg' ? ['jpg', 'jpeg'] : [mime_type.slice(6)]).includes(extension ?? '')) throw invalid('Ekstensi dan MIME harus cocok.');
  if (!Number.isSafeInteger(value.byte_length) || Number(value.byte_length) <= 0) throw invalid('Jumlah byte harus positif.');
  const video=mime_type==='video/mp4';
  if (Number(value.byte_length) > (video?MAX_VIDEO_BYTES:MAX_MEDIA_BYTES)) throw new DomainError(413, 'asset_too_large', video?'Batas unggah video adalah 50 MiB.':'Batas unggah gambar adalah 5 MiB.');
  if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) throw invalid('SHA256 harus berupa 64 karakter hex huruf kecil.');
  return { filename, mime_type, byte_length: Number(value.byte_length), sha256: value.sha256, rights_note };
}

export class UploadService {
  private readonly stagingRoot: string;
  private readonly now: () => number;
  constructor(private readonly pool: Pool, private readonly media: MediaService, stagingRoot: string, options: { now?: () => number } = {}) {
    this.stagingRoot = resolve(stagingRoot);
    this.now = options.now ?? Date.now;
  }
  private path(storageKey: string): string {
    if (!STORAGE_KEY.test(storageKey)) throw new DomainError(503, 'storage_unavailable', 'Sesi upload belum dapat dibaca.');
    const path = resolve(this.stagingRoot, storageKey);
    if (!path.startsWith(this.stagingRoot + sep)) throw new DomainError(503, 'storage_unavailable', 'Sesi upload belum dapat dibaca.');
    return path;
  }
  private async row(client: QueryClient, principal: Principal, id: string, lock = false): Promise<UploadRow> {
    requireResourceId(id);
    // Actor binding deliberately denies even the owner when accessing a session created by AI.
    const result = await client.query<UploadRow>('SELECT * FROM asset_uploads WHERE workspace_id=$1 AND id=$2 AND created_by_type=$3 AND COALESCE(created_by,created_by_principal_id)=$4', [principal.workspaceId, id, principal.type, actorId(principal)]);
    const row = result.rows[0];
    if (!row) throw missing();
    await authorizeBrand(client, principal, row.brand_id, 'media:write', lock);
    if (!lock) return row;
    return (await client.query<UploadRow>('SELECT * FROM asset_uploads WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [principal.workspaceId, id])).rows[0];
  }
  private live(row: UploadRow): void {
    if (row.state === 'expired' || (row.state !== 'finalized' && row.expires_at.getTime() <= this.now())) throw expired();
  }
  private validateBytes(row: UploadRow, bytes: Buffer): void {
    if (!Buffer.isBuffer(bytes) || bytes.length !== row.byte_length || digest(bytes) !== row.sha256) throw invalid('Jumlah byte atau checksum tidak sesuai sesi upload.');
    if(row.mime_type!=='video/mp4')validateMediaSource({ filename: row.filename, rights_note: row.rights_note, bytes }, row.mime_type);
  }
  async prepare(principal: Principal, brandId: string, input: unknown, idempotencyKey: string): Promise<UploadDTO> {
    const data = normalize(input);
    const video=data.mime_type==='video/mp4';
    if(video&&principal.type!=='owner')throw new DomainError(403,'owner_required','Unggah video hanya untuk owner.');
    key(idempotencyKey);
    return transaction(this.pool, async client => {
      await authorizeBrand(client, principal, brandId, 'media:write', true);
      const requestHash = digest(JSON.stringify({ brand_id: brandId, ...data }));
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${principal.workspaceId}:${principal.type}:${actorId(principal)}:upload.prepare:${idempotencyKey}`]);
      const existing = await client.query('SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation=$4 AND key=$5', [principal.workspaceId, principal.type, actorId(principal), 'upload.prepare', idempotencyKey]);
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== requestHash) throw new DomainError(409, 'idempotency_conflict', 'Kunci upload sudah dipakai untuk metadata berbeda.');
        return dto(await this.row(client, principal, existing.rows[0].response.id), this.now());
      }
      if(video)await this.reserveVideo(client,principal);
      const id = randomUUID();
      const row = (await client.query<UploadRow>(`INSERT INTO asset_uploads(id,workspace_id,brand_id,created_by_type,created_by,created_by_principal_id,filename,mime_type,byte_length,sha256,rights_note,storage_key,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`, [id, principal.workspaceId, brandId, principal.type, principal.type === 'owner' ? principal.userId : null, principal.type === 'ai' ? principal.principalId : null, data.filename, data.mime_type, data.byte_length, data.sha256, data.rights_note, `${principal.workspaceId}/${brandId}/${id}.bin`, new Date(this.now() + (video?4*60:15) * 60 * 1000)])).rows[0];
      const result = dto(row, this.now());
      await client.query('INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)', [principal.workspaceId, principal.type, actorId(principal), 'upload.prepare', idempotencyKey, requestHash, JSON.stringify(result)]);
      await client.query('INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), principal.type, actorId(principal), principal.workspaceId, brandId, 'media.upload_prepared', id, JSON.stringify({ bytes: data.byte_length, sha256: data.sha256 })]);
      return result;
    });
  }
  async get(principal: Principal, id: string): Promise<UploadDTO> {
    return dto(await this.row(this.pool, principal, id), this.now());
  }
  async receiveBytes(principal: Principal, id: string, bytes: Buffer): Promise<UploadDTO> {
    const initial = await this.row(this.pool, principal, id);
    if(initial.mime_type==='video/mp4')throw invalid('Video dikirim dalam potongan.');
    this.live(initial);
    this.validateBytes(initial, bytes);
    await canonicalImage(bytes);
    return transaction(this.pool, async client => {
      const row = await this.row(client, principal, id, true);
      this.live(row);
      this.validateBytes(row, bytes);
      if (row.state === 'finalized') return dto(row, this.now());
      const path = this.path(row.storage_key);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try { await writeFile(path, bytes, { flag: 'wx', mode: 0o600 }); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new DomainError(503, 'storage_unavailable', 'Byte upload belum berhasil disimpan.');
        let existing: Buffer;
        try { existing = await readFile(path); } catch { throw new DomainError(503, 'storage_unavailable', 'Byte upload belum dapat dibaca.'); }
        this.validateBytes(row, existing);
      }
      const updated = (await client.query<UploadRow>("UPDATE asset_uploads SET state='received',received_at=COALESCE(received_at,now()) WHERE workspace_id=$1 AND id=$2 RETURNING *", [principal.workspaceId, id])).rows[0];
      return dto(updated, this.now());
    });
  }
  private async reserveVideo(client:PoolClient,principal:Principal) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${principal.workspaceId}:${actorId(principal)}:video.upload.quota`]);
    const scope=[principal.workspaceId,actorId(principal),new Date(this.now())];
    const expiredRows=await client.query<UploadRow>(`SELECT id,storage_key FROM asset_uploads
      WHERE workspace_id=$1 AND created_by=$2 AND mime_type='video/mp4' AND state IN ('prepared','received')
      AND expires_at<=$3 LIMIT 20 FOR UPDATE SKIP LOCKED`,scope);
    for(const row of expiredRows.rows) {
      try{await unlink(this.path(row.storage_key));}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')continue;}
      await client.query("UPDATE asset_uploads SET state='expired' WHERE id=$1",[row.id]);
    }
    const available=(await client.query(`SELECT count(*)::int<6 AS ready FROM asset_uploads
      WHERE workspace_id=$1 AND created_by=$2 AND mime_type='video/mp4' AND state IN ('prepared','received') AND expires_at>$3`,scope)).rows[0].ready;
    if(!available)throw new DomainError(429,'upload_sessions_full','Terlalu banyak sesi video yang aktif. Lanjutkan unggahan sebelumnya.');
  }
  async receiveVideoChunk(principal:Principal,id:string,offset:number,bytes:Buffer):Promise<UploadDTO>{
    if(principal.type!=='owner')throw new DomainError(403,'owner_required','Unggah video hanya untuk owner.');
    if(!Number.isSafeInteger(offset)||offset<0||offset%VIDEO_UPLOAD_SMALL_CHUNK_BYTES!==0||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>VIDEO_UPLOAD_CHUNK_BYTES){
      throw invalid('Posisi atau ukuran potongan MP4 tidak valid.');
    }
    return transaction(this.pool,async client=>{
      const row=await this.row(client,principal,id,true);
      this.live(row);
      const remaining=row.byte_length-offset;
      const smallChunk=bytes.length===Math.min(VIDEO_UPLOAD_SMALL_CHUNK_BYTES,remaining);
      const largeChunk=offset%VIDEO_UPLOAD_CHUNK_BYTES===0&&bytes.length===Math.min(VIDEO_UPLOAD_CHUNK_BYTES,remaining);
      if(row.mime_type!=='video/mp4'||remaining<=0||!smallChunk&&!largeChunk){
        throw invalid('Potongan MP4 tidak sesuai dengan ukuran file.');
      }
      const received=row.received_bytes??0,end=offset+bytes.length;
      if(row.state==='finalized')return dto(row,this.now());
      if(offset>received||offset<received&&end>received)throw new DomainError(409,'upload_offset_invalid','Posisi unggahan berbeda. Lanjutkan dari posisi yang dikonfirmasi.');
      const path=this.path(row.storage_key);
      try{
        await mkdir(dirname(path),{recursive:true,mode:0o700});
        let parent=this.stagingRoot;
        for(const part of ['',...row.storage_key.split('/').slice(0,-1)]){
          if(part)parent=resolve(parent,part);
          const info=await lstat(parent);
          if(!info.isDirectory()||info.isSymbolicLink())throw new Error('staging_path_invalid');
        }
        const handle=await open(path,constants.O_RDWR|constants.O_NOFOLLOW|(received===0?constants.O_CREAT:0),0o600);
        try{
          const info=await handle.stat();
          if(!info.isFile()||info.size<received)throw new Error('staging_progress_missing');
          if(offset<received){
            const old=Buffer.alloc(bytes.length);
            const read=await handle.read(old,0,old.length,offset);
            if(read.bytesRead!==old.length||!old.equals(bytes))throw new DomainError(409,'upload_chunk_changed','Potongan ini berbeda dari data yang sudah diterima.');
            return dto(row,this.now());
          }
          // The file can be ahead of the database after a crash before the transaction committed.
          if(info.size>received)await handle.truncate(received);
          for(let written=0;written<bytes.length;){
            const {bytesWritten}=await handle.write(bytes,written,bytes.length-written,offset+written);
            if(!bytesWritten)throw new Error('staging_write_incomplete');
            written+=bytesWritten;
          }
          await handle.sync();
        }finally{await handle.close();}
      }catch(error){
        if(error instanceof DomainError)throw error;
        throw new DomainError(503,'storage_unavailable','Potongan video belum berhasil disimpan.');
      }
      const updated=(await client.query<UploadRow>(`UPDATE asset_uploads SET received_bytes=$3,
        state=CASE WHEN $3=byte_length THEN 'received' ELSE 'prepared' END,
        received_at=CASE WHEN $3=byte_length THEN now() ELSE NULL END WHERE workspace_id=$1 AND id=$2 RETURNING *`,[principal.workspaceId,id,end])).rows[0];
      return dto(updated,this.now());
    });
  }
  async finalize(principal: Principal, id: string, idempotencyKey: string, facebookReel=false): Promise<AssetDTO> {
    key(idempotencyKey);
    const row = await this.row(this.pool, principal, id);
    this.live(row);
    if(facebookReel&&(principal.type!=='owner'||row.mime_type!=='video/mp4'))throw invalid('Pilih video MP4 milik brand untuk Reel Facebook.');
    // The replay path is still authorized and key-checked; no staging file is needed after success.
    if (row.state === 'finalized') {
      const result = await transaction(this.pool, async client => {
        const current = await this.row(client, principal, id, true);
        const asset = (await client.query('SELECT response FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation=$4 AND key=$5', [principal.workspaceId, principal.type, actorId(principal), 'media.upload', `upload-session-${id}`])).rows[0]?.response as AssetDTO | undefined;
        if (!asset || asset.id !== current.asset_id) throw new DomainError(503, 'storage_unavailable', 'Hasil upload belum dapat diverifikasi.');
        if(asset.video?.audio&&facebookReel!==(asset.video.audio_bitrate!==undefined)){
          throw new DomainError(409,'upload_profile_conflict','Sesi ini sudah memakai profil video lain. Pilih file dari composer kanal yang dituju.');
        }
        await this.complete(client, principal, current, asset, idempotencyKey,facebookReel);
        return asset;
      });
      await unlink(this.path(row.storage_key)).catch(() => undefined);
      return result;
    }
    if (row.state !== 'received') throw new DomainError(409, 'upload_incomplete', 'Lengkapi unggahan sebelum validasi.');
    let bytes: Buffer;
    try { bytes = await readFile(this.path(row.storage_key)); }
    catch {
      // Another finalizer may have committed and removed staging after our first read.
      // Re-enter the authorized result path rather than fail an otherwise safe replay.
      const current = await this.row(this.pool, principal, id);
      if (current.state === 'finalized') return this.finalize(principal, id, idempotencyKey,facebookReel);
      throw new DomainError(503, 'storage_unavailable', 'Byte upload belum tersedia.');
    }
    this.validateBytes(row, bytes);
    // MediaService locks grant/brand first. Completion locks the session in that same transaction,
    // so immutable asset creation + finalized state + actor idempotency commit atomically.
    const asset = await this.media.upload(principal, row.brand_id, { filename: row.filename, rights_note: row.rights_note, bytes, ...facebookReel?{facebookReel:true}:{} }, `upload-session-${id}`, async (client, result) => {
      const current = await this.row(client, principal, id, true);
      this.live(current);
      await this.complete(client, principal, current, result, idempotencyKey,facebookReel);
    });
    await unlink(this.path(row.storage_key)).catch(() => undefined);
    return asset;
  }
  private async complete(client: PoolClient, principal: Principal, row: UploadRow, asset: AssetDTO, idempotencyKey: string, facebookReel:boolean): Promise<void> {
    const requestHash = digest(JSON.stringify({ upload_id: row.id,...facebookReel?{profile:'facebook_reel'}:{} }));
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${principal.workspaceId}:${principal.type}:${actorId(principal)}:upload.finalize:${idempotencyKey}`]);
    const existing = (await client.query('SELECT request_hash FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation=$4 AND key=$5', [principal.workspaceId, principal.type, actorId(principal), 'upload.finalize', idempotencyKey])).rows[0];
    if (existing && existing.request_hash !== requestHash) throw new DomainError(409, 'idempotency_conflict', 'Kunci finalize sudah dipakai untuk sesi berbeda.');
    if (row.state !== 'finalized') {
      if (row.state !== 'received') throw new DomainError(409, 'upload_incomplete', 'Sesi upload belum lengkap.');
      await client.query("UPDATE asset_uploads SET state='finalized',asset_id=$3,finalized_at=now() WHERE workspace_id=$1 AND id=$2", [principal.workspaceId, row.id, asset.id]);
      await client.query('INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), principal.type, actorId(principal), principal.workspaceId, row.brand_id, 'media.upload_finalized', row.id, JSON.stringify({ asset_id: asset.id })]);
    } else if (row.asset_id !== asset.id) throw new DomainError(409, 'idempotency_conflict', 'Hasil upload berbeda.');
    if (!existing) await client.query('INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)', [principal.workspaceId, principal.type, actorId(principal), 'upload.finalize', idempotencyKey, requestHash, JSON.stringify(asset)]);
  }
}
