import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Pool } from 'pg';
import { createPool, migrate } from '../packages/database/index.js';
import { BrandService, DomainError, type Principal } from '../packages/domain/index.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL wajib untuk integration test PostgreSQL nyata.');
const admin = createPool(connectionString);
const schema = `test_domain_${randomUUID().replaceAll('-', '')}`;
let pool: Pool;
let service: BrandService;
const userId = randomUUID();
const workspaceId = randomUUID();
const foreignWorkspace = randomUUID();
const principal: Principal = { type: 'owner', userId, workspaceId };
const foreignPrincipal: Principal = { type: 'owner', userId, workspaceId: foreignWorkspace };
const createInput = (slug: string) => ({ name: 'Nama sama', slug, description: 'Data uji', timezone: 'Asia/Jakarta', color: '#4F46E5' });
const domainError = (code: string) => (error: unknown) => error instanceof DomainError && error.code === code;

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(connectionString);
  url.searchParams.set('options', `-c search_path=${schema}`);
  pool = createPool(url.toString());
  await migrate(pool);
  service = new BrandService(pool);
  await pool.query('INSERT INTO users (id,email,password_hash) VALUES ($1,$2,$3)', [userId, 'domain@example.invalid', 'not-an-auth-fixture']);
  await pool.query('INSERT INTO workspaces (id,name) VALUES ($1,$2),($3,$4)', [workspaceId, 'Domain test', foreignWorkspace, 'Other workspace']);
  await pool.query('INSERT INTO memberships (user_id,workspace_id) VALUES ($1,$2),($1,$3)', [userId, workspaceId, foreignWorkspace]);
});

after(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

test('brand ID membedakan nama sama, default paused, query workspace tidak bocor', async () => {
  const first = await service.create(principal, createInput('same-name-a'), randomUUID());
  const second = await service.create(principal, createInput('same-name-b'), randomUUID());
  const foreign = await service.create(foreignPrincipal, createInput('same-name-a'), randomUUID());
  assert.equal(first.name, second.name);
  assert.notEqual(first.id, second.id);
  assert.equal(first.publishing_paused, true);
  assert.equal(first.is_demo, false);
  assert.equal(first.timezone, 'Asia/Jakarta');
  assert.equal((await service.list(principal)).some((brand) => brand.id === foreign.id), false);
  await assert.rejects(service.get(principal, foreign.id), domainError('not_found'));
  await assert.rejects(service.update(principal, foreign.id, { expected_version: 1, name: 'Tidak berhak' }), domainError('not_found'));
});

test('idempotency serialize request paralel dan menolak body berubah', async () => {
  const key = randomUUID();
  const input = createInput('parallel-idempotency');
  const results = await Promise.all(Array.from({ length: 6 }, () => service.create(principal, input, key)));
  assert.equal(new Set(results.map((item) => item.id)).size, 1);
  const created = results[0];
  const events = await pool.query('SELECT id FROM audit_events WHERE target_id=$1', [created.id]);
  assert.equal(events.rowCount, 1);
  await assert.rejects(service.create(principal, { ...input, name: 'Berubah' }, key), domainError('idempotency_conflict'));
  await assert.rejects(service.create(principal, input, randomUUID()), domainError('slug_conflict'));
});

test('expected version mencegah lost update; arsip menjaga identitas dan audit', async () => {
  const brand = await service.create(principal, createInput('versioned'), randomUUID());
  const updates = await Promise.allSettled([
    service.update(principal, brand.id, { expected_version: 1, description: 'Satu' }),
    service.update(principal, brand.id, { expected_version: 1, description: 'Dua' }),
  ]);
  assert.equal(updates.filter((item) => item.status === 'fulfilled').length, 1);
  const rejected = updates.find((item) => item.status === 'rejected');
  assert.equal(rejected?.status === 'rejected' && rejected.reason.code, 'revision_changed');
  const archived = await service.update(principal, brand.id, { expected_version: 2, archived: true });
  assert.equal(archived.version, 3);
  assert.ok(archived.archived_at);
  assert.equal((await service.list(principal)).some((item) => item.id === brand.id), false);
  assert.equal((await service.list(principal, true)).some((item) => item.id === brand.id), true);
  const restored = await service.update(principal, brand.id, { expected_version: 3, archived: false });
  assert.equal(restored.archived_at, null);
  assert.equal(restored.id, brand.id);
  assert.equal(restored.publishing_paused, true);
  const events = await pool.query('SELECT action FROM audit_events WHERE target_id=$1 ORDER BY created_at', [brand.id]);
  assert.deepEqual(events.rows.map((row: { action: string }) => row.action), ['brand.created', 'brand.updated', 'brand.archived', 'brand.restored']);
});

test('validasi backend menolak timezone, slug, field privilege dan payload rusak', async () => {
  const attempts = [
    { ...createInput('valid'), name: '' },
    { ...createInput('valid'), slug: '../traversal' },
    { ...createInput('valid'), timezone: 'WIB' },
    { ...createInput('valid'), color: 'red' },
    { ...createInput('valid'), publishing_paused: false },
    { ...createInput('valid'), workspace_id: foreignWorkspace },
    { ...createInput('valid'), is_demo: true },
    null,
    [],
  ];
  for (const input of attempts) await assert.rejects(service.create(principal, input, randomUUID()), (error) => error instanceof DomainError && error.status === 422);
  await assert.rejects(service.create(principal, createInput('key-required'), ''), domainError('idempotency_key_required'));
  await assert.rejects(service.get(principal, '../../x'), domainError('not_found'));
  await assert.rejects(service.list({ type: 'owner', userId: randomUUID(), workspaceId }), domainError('forbidden'));
});

test('AI deny-by-default, capability dan allowlist dicek ulang, tidak self-grant/mutation', async () => {
  const brand = await service.create(principal, createInput('ai-readable'), randomUUID());
  const unrelated = await service.create(principal, createInput('ai-unrelated'), randomUUID());
  const principalId = randomUUID();
  const grantId = randomUUID();
  const ai: Principal = { type: 'ai', principalId, workspaceId };
  await pool.query('INSERT INTO ai_principals (id,workspace_id,owner_user_id,display_name) VALUES ($1,$2,$3,$4)', [principalId, workspaceId, userId, 'AI test']);
  await assert.rejects(service.list(ai), domainError('forbidden'));
  await pool.query("UPDATE ai_principals SET state='active' WHERE id=$1", [principalId]);
  await assert.rejects(service.list(ai), domainError('forbidden'));
  await pool.query(`INSERT INTO internal_access_grants (id,workspace_id,principal_id,brand_id,capabilities,created_by,enabled_at,expires_at)
    VALUES ($1,$2,$3,$4,ARRAY['brand:read'],$5,now(),now()+interval '1 hour')`, [grantId, workspaceId, principalId, brand.id, userId]);
  assert.deepEqual((await service.list(ai)).map((item) => item.id), [brand.id]);
  assert.equal((await service.get(ai, brand.id)).id, brand.id);
  await assert.rejects(service.get(ai, unrelated.id), domainError('not_found'));
  await assert.rejects(service.create(ai, createInput('ai-cannot-create'), randomUUID()), domainError('forbidden'));
  await assert.rejects(service.update(ai, brand.id, { expected_version: 1, name: 'Tidak boleh' }), domainError('forbidden'));
  await pool.query('UPDATE internal_access_grants SET revoked_at=now() WHERE id=$1', [grantId]);
  await assert.rejects(service.get(ai, brand.id), domainError('forbidden'));
  await pool.query("UPDATE internal_access_grants SET revoked_at=NULL,expires_at=now()-interval '1 minute' WHERE id=$1", [grantId]);
  await assert.rejects(service.list(ai), domainError('forbidden'));
  await pool.query("UPDATE internal_access_grants SET expires_at=now()+interval '1 hour',capabilities='{}' WHERE id=$1", [grantId]);
  await assert.rejects(service.list(ai), domainError('forbidden'));
  await pool.query("UPDATE internal_access_grants SET capabilities=ARRAY['brand:read'] WHERE id=$1", [grantId]);
  await pool.query('UPDATE ai_principals SET disabled_at=now() WHERE id=$1', [principalId]);
  await assert.rejects(service.list(ai), domainError('forbidden'));
});

test('owner disabled tidak dapat mengubah brand atau membaca daftar', async () => {
  await pool.query('UPDATE users SET disabled_at=now() WHERE id=$1', [userId]);
  try {
    await assert.rejects(service.list(principal), domainError('forbidden'));
    await assert.rejects(service.create(principal, createInput('disabled-owner'), randomUUID()), domainError('forbidden'));
  } finally {
    await pool.query('UPDATE users SET disabled_at=NULL WHERE id=$1', [userId]);
  }
});
