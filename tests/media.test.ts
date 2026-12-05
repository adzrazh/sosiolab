import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import type { Pool } from 'pg';
import sharp from 'sharp';
import { createPool, migrate } from '../packages/database/index.js';
import { DomainError, type Principal } from '../packages/domain/index.js';
import { MediaService, MAX_MEDIA_BYTES } from '../packages/domain/media.js';

const connection=process.env.TEST_DATABASE_URL;
if(!connection)throw new Error('TEST_DATABASE_URL wajib untuk media integration.');
const admin=createPool(connection);
const schema=`test_media_${randomUUID().replaceAll('-','')}`;
const userId=randomUUID();
const workspaceId=randomUUID();
const foreignWorkspace=randomUUID();
const brandId=randomUUID();
const otherBrand=randomUUID();
const foreignBrand=randomUUID();
const principal:Principal={type:'owner',userId,workspaceId};
let pool:Pool;
let storageRoot:string;
let service:MediaService;
let png:Buffer;
const domainCode=(code:string)=>(error:unknown)=>error instanceof DomainError&&error.code===code;

before(async()=>{
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection);url.searchParams.set('options',`-c search_path=${schema}`);
  pool=createPool(url.toString());await migrate(pool);
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)',[userId,'media@example.invalid','not-auth-fixture']);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2),($3,$4)',[workspaceId,'Media test',foreignWorkspace,'Foreign media']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2),($1,$3)',[userId,workspaceId,foreignWorkspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4),($5,$2,$6,$7),($8,$9,$10,$11)',[brandId,workspaceId,'Media Brand','media-brand',otherBrand,'Other Brand','other-brand',foreignBrand,foreignWorkspace,'Foreign Brand','foreign-brand']);
  storageRoot=await mkdtemp(resolve('.local','test-media-'));service=new MediaService(pool,storageRoot);
  png=await sharp({create:{width:20,height:30,channels:4,background:'#7766dd'}}).png().toBuffer();
});
after(async()=>{
  await pool?.end();await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end();
  if(storageRoot) {
    const absolute=resolve(storageRoot);
    if(!absolute.startsWith(resolve('.local')+sep)||!basename(absolute).startsWith('test-media-'))throw new Error('Unexpected media fixture cleanup target.');
    await rm(absolute,{recursive:true,force:true});
  }
});

test('media upload validates bytes, strips metadata and stores private immutable canonical WebP',async()=>{
  const asset=await service.upload(principal,brandId,{filename:'gambar.png',rights_note:'Karya uji sendiri, boleh dipakai.',bytes:png},randomUUID());
  assert.equal(asset.mime,'image/webp');assert.equal(asset.width,20);assert.equal(asset.height,30);assert.equal(asset.state,'ready');
  assert.equal('storage_key' in asset,false);assert.equal('workspace_id' in asset,false);
  const stored=await service.read(principal,asset.id);
  assert.equal(createHash('sha256').update(stored.bytes).digest('hex'),asset.checksum);
  const meta=await sharp(stored.bytes).metadata();assert.equal(meta.format,'webp');assert.equal(meta.exif,undefined);
  const row=(await pool.query('SELECT * FROM assets WHERE id=$1',[asset.id])).rows[0];
  assert.match(row.storage_key,new RegExp(`^${workspaceId}/${brandId}/[a-f0-9-]+\\.webp$`));
  assert.equal((await readFile(resolve(storageRoot,row.storage_key))).length,asset.bytes);
  await assert.rejects(pool.query('UPDATE assets SET rights_note=$1 WHERE id=$2',['changed',asset.id]),/immutable/);
  await assert.rejects(pool.query('DELETE FROM assets WHERE id=$1',[asset.id]),/immutable/);
});

test('all supported source image formats are decoded and extension/content must match',async()=>{
  for(const format of ['jpeg','webp'] as const) {
    const bytes=await sharp(png)[format]().toBuffer();
    const asset=await service.upload(principal,brandId,{filename:`fixture.${format}`,rights_note:'Fixture berhak pakai.',bytes},randomUUID());
    assert.equal(asset.mime,'image/webp');
  }
  await assert.rejects(service.upload(principal,brandId,{filename:'fake.jpg',rights_note:'Fixture.',bytes:png},randomUUID()),domainCode('media_invalid'));
});

test('upload replay is concurrent-idempotent; changing bytes, rights or brand conflicts',async()=>{
  const key=randomUUID();const input={filename:'idempotent.png',rights_note:'Hak uji.',bytes:png};
  const assets=await Promise.all(Array.from({length:4},()=>service.upload(principal,brandId,input,key)));
  assert.equal(new Set(assets.map(asset=>asset.id)).size,1);
  assert.equal((await pool.query('SELECT id FROM audit_events WHERE target_id=$1',[assets[0].id])).rowCount,1);
  await assert.rejects(service.upload(principal,brandId,{...input,rights_note:'Diubah.'},key),domainCode('idempotency_conflict'));
  await assert.rejects(service.upload(principal,otherBrand,input,key),domainCode('idempotency_conflict'));
});

test('HTML/fake MIME, oversized data, absent rights, traversal and malformed images are rejected',async()=>{
  const rejected=[
    {filename:'evil.png',rights_note:'Fixture.',bytes:Buffer.from('<html><script>alert(1)</script></html>')},
    {filename:'broken.png',rights_note:'Fixture.',bytes:png.subarray(0,16)},
    {filename:'../escape.png',rights_note:'Fixture.',bytes:png},
    {filename:'C:\\secret.png',rights_note:'Fixture.',bytes:png},
    {filename:'run.exe',rights_note:'Fixture.',bytes:png},
    {filename:'rights.png',rights_note:'',bytes:png},
  ];
  for(const input of rejected)await assert.rejects(service.upload(principal,brandId,input,randomUUID()),domainCode('media_invalid'));
  await assert.rejects(service.upload(principal,brandId,{filename:'large.png',rights_note:'Fixture.',bytes:Buffer.alloc(MAX_MEDIA_BYTES+1)},randomUUID()),domainCode('asset_too_large'));
  const pixels=await sharp({create:{width:8193,height:1,channels:3,background:'#fff'}}).png().toBuffer();
  await assert.rejects(service.upload(principal,brandId,{filename:'pixels.png',rights_note:'Fixture.',bytes:pixels},randomUUID()),domainCode('media_invalid'));
});

test('owner workspace/brand and AI access are checked for every metadata/file read',async()=>{
  const foreign:Principal={type:'owner',userId,workspaceId:foreignWorkspace};
  const asset=await service.upload(foreign,foreignBrand,{filename:'foreign.png',rights_note:'Fixture.',bytes:png},randomUUID());
  await assert.rejects(service.get(principal,asset.id),domainCode('not_found'));
  await assert.rejects(service.read(principal,asset.id),domainCode('not_found'));
  assert.equal((await service.list(principal)).some(item=>item.id===asset.id),false);
  await assert.rejects(service.list(principal,foreignBrand));
  await assert.rejects(service.upload(principal,foreignBrand,{filename:'foreign.png',rights_note:'Fixture.',bytes:png},randomUUID()));
  const ai:Principal={type:'ai',principalId:randomUUID(),workspaceId};
  await assert.rejects(service.list(ai),domainCode('delegation_denied'));
  await assert.rejects(service.upload(ai,brandId,{filename:'ai.png',rights_note:'Fixture.',bytes:png},randomUUID()),domainCode('delegation_denied'));
});

test('tampering bytes on disk fails integrity and disabling the owner blocks reads',async()=>{
  const asset=await service.upload(principal,brandId,{filename:'integrity.png',rights_note:'Fixture.',bytes:png},randomUUID());
  const row=(await pool.query('SELECT storage_key FROM assets WHERE id=$1',[asset.id])).rows[0];
  await writeFile(resolve(storageRoot,row.storage_key),Buffer.from('tampered-test-file'));
  await assert.rejects(service.read(principal,asset.id),domainCode('storage_unavailable'));
  await pool.query('UPDATE users SET disabled_at=now() WHERE id=$1',[userId]);
  try { await assert.rejects(service.get(principal,asset.id),domainCode('forbidden')); }
  finally { await pool.query('UPDATE users SET disabled_at=NULL WHERE id=$1',[userId]); }
});
