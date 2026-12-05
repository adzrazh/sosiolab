import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {basename, resolve, sep} from 'node:path';
import {after, before, test} from 'node:test';
import type {Pool} from 'pg';
import sharp from 'sharp';
import {createPool, migrate} from '../packages/database/index.js';
import {DomainError, type Principal} from '../packages/domain/index.js';
import {MediaService, type AssetDTO} from '../packages/domain/media.js';
import {InstagramMediaPreparationService} from '../packages/domain/instagram-media.js';

const connection = process.env.TEST_DATABASE_URL;
if (!connection) throw new Error('TEST_DATABASE_URL wajib untuk Instagram media integration.');
const admin = createPool(connection);
const schema = `test_instagram_media_${randomUUID().replaceAll('-', '')}`;
const userId = randomUUID(), workspaceId = randomUUID(), otherWorkspace = randomUUID();
const brandId = randomUUID(), otherBrand = randomUUID(), foreignBrand = randomUUID(), aiId = randomUUID(), grantId = randomUUID();
const owner: Principal = {type: 'owner', userId, workspaceId};
const ai: Principal = {type: 'ai', principalId: aiId, workspaceId};
let pool: Pool, storage: string, media: MediaService, service: InstagramMediaPreparationService;
let source: AssetDTO, foreign: AssetDTO;
const domainCode = (expected: string) => (error: unknown) => error instanceof DomainError && error.code === expected;
const input = () => ({brand_id: brandId, asset_id: source.id, expected_checksum: source.checksum});

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(connection); url.searchParams.set('options', `-c search_path=${schema}`);
  pool = createPool(url.toString()); await migrate(pool);
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [userId, 'instagram-media@example.invalid', 'fixture-only']);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2),($3,$4)', [workspaceId, 'IG media fixture', otherWorkspace, 'Foreign fixture']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2),($1,$3)', [userId, workspaceId, otherWorkspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4),($5,$2,$6,$7),($8,$9,$10,$11)',
    [brandId, workspaceId, 'IG fixture', 'ig', otherBrand, 'Other', 'other', foreignBrand, otherWorkspace, 'Foreign', 'foreign']);
  await pool.query("INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name,state) VALUES($1,$2,$3,'Fixture AI','active')", [aiId, workspaceId, userId]);
  await pool.query("INSERT INTO internal_access_grants(id,workspace_id,principal_id,brand_id,capabilities,created_by,enabled_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,now(),now()+interval '1 day')", [grantId, workspaceId, aiId, brandId, ['media:read'], userId]);
  storage = await mkdtemp(resolve('.local', 'test-instagram-media-'));
  media = new MediaService(pool, storage); service = new InstagramMediaPreparationService(media);
  const bytes = await sharp({create: {width: 800, height: 1000, channels: 3, background: '#369'}}).png().toBuffer();
  source = await media.upload(owner, brandId, {filename: 'fixture.png', rights_note: 'Karya fixture lokal.', bytes}, randomUUID());
  foreign = await media.upload({...owner, workspaceId: otherWorkspace}, foreignBrand, {filename: 'foreign.png', rights_note: 'Fixture.', bytes}, randomUUID());
});
after(async () => {
  await pool?.end(); await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end();
  if (storage) {
    const target = resolve(storage);
    if (!target.startsWith(resolve('.local') + sep) || !basename(target).startsWith('test-instagram-media-')) throw new Error('Unexpected Instagram fixture cleanup target.');
    await rm(target, {recursive: true, force: true});
  }
});

test('scoped preparation returns a real derivative without changing DB state, source bytes or stored files', async () => {
  const beforeSource = await media.read(owner, source.id);
  const filesBefore = await readdir(storage, {recursive: true});
  const counts = async () => (await pool.query('SELECT (SELECT count(*) FROM assets) assets,(SELECT count(*) FROM audit_events) audits,(SELECT count(*) FROM approvals) approvals,(SELECT count(*) FROM deliveries) deliveries')).rows[0];
  const beforeCounts = await counts();
  const result = await service.prepare(owner, input());
  assert.equal(result.brand_id, brandId); assert.equal(result.source_asset_id, source.id);
  assert.equal(result.descriptor.source_checksum, source.checksum);
  assert.equal((await sharp(result.bytes).metadata()).format, 'jpeg');
  assert.deepEqual(await counts(), beforeCounts); assert.deepEqual(await readdir(storage, {recursive: true}), filesBefore);
  assert.deepEqual((await media.read(owner, source.id)).bytes, beforeSource.bytes);
});

test('wrong brand, foreign workspace, changed checksum and invalid intent are denied', async () => {
  await assert.rejects(service.prepare(owner, {...input(), brand_id: otherBrand}), domainCode('not_found'));
  await assert.rejects(service.prepare(owner, {brand_id: foreignBrand, asset_id: foreign.id, expected_checksum: foreign.checksum}), domainCode('not_found'));
  await assert.rejects(service.prepare(owner, {...input(), expected_checksum: '0'.repeat(64)}), domainCode('asset_changed'));
  await assert.rejects(service.prepare(owner, {...input(), expected_checksum: 'invalid'}), domainCode('payload_invalid'));
  await assert.rejects(service.prepare(owner, {...input(), options: null as never}), domainCode('instagram_options_invalid'));
  await pool.query('UPDATE brands SET archived_at=now() WHERE id=$1', [brandId]);
  try { await assert.rejects(service.prepare(owner, input()), domainCode('not_found')); }
  finally { await pool.query('UPDATE brands SET archived_at=NULL WHERE id=$1', [brandId]); }
});

test('AI uses the same read grant and revocation during preparation blocks release of the bytes', async () => {
  assert.equal((await service.prepare(ai, input())).source_asset_id, source.id);
  const unauthorized: Principal = {type: 'ai', principalId: randomUUID(), workspaceId};
  await assert.rejects(service.prepare(unauthorized, input()), domainCode('delegation_denied'));
  const revoked = new InstagramMediaPreparationService({
    read: media.read.bind(media),
    get: async (principal, id) => {
      await pool.query('UPDATE internal_access_grants SET revoked_at=now() WHERE id=$1', [grantId]);
      return media.get(principal, id);
    },
  });
  try { await assert.rejects(revoked.prepare(ai, input()), domainCode('delegation_denied')); }
  finally { await pool.query('UPDATE internal_access_grants SET revoked_at=NULL WHERE id=$1', [grantId]); }
});

test('disabled owner and changed asset after decoding cannot receive prepared bytes', async () => {
  const disabled = new InstagramMediaPreparationService({read: media.read.bind(media), get: async (principal, id) => {
    await pool.query('UPDATE users SET disabled_at=now() WHERE id=$1', [userId]); return media.get(principal, id);
  }});
  try { await assert.rejects(disabled.prepare(owner, input()), domainCode('forbidden')); }
  finally { await pool.query('UPDATE users SET disabled_at=NULL WHERE id=$1', [userId]); }
  const changed = new InstagramMediaPreparationService({read: media.read.bind(media), get: async (principal, id) => ({...await media.get(principal, id), checksum: '0'.repeat(64)})});
  await assert.rejects(changed.prepare(owner, input()), domainCode('asset_changed'));
});

test('disk tampering is rejected before conversion and decoder details are not returned', async () => {
  const png = await sharp({create: {width: 400, height: 500, channels: 3, background: '#fff'}}).png().toBuffer();
  const asset = await media.upload(owner, brandId, {filename: 'tamper.png', rights_note: 'Fixture.', bytes: png}, randomUUID());
  const row = (await pool.query('SELECT storage_key FROM assets WHERE id=$1', [asset.id])).rows[0];
  await writeFile(resolve(storage, row.storage_key), Buffer.from('PRIVATE CORRUPTION FIXTURE'));
  await assert.rejects(service.prepare(owner, {brand_id: brandId, asset_id: asset.id, expected_checksum: asset.checksum}), domainCode('storage_unavailable'));
});
