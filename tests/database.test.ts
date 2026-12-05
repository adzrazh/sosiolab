import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Pool } from 'pg';
import { readdir } from 'node:fs/promises';
import { createPool, migrate } from '../packages/database/index.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL wajib untuk integration test PostgreSQL nyata.');
const admin = createPool(connectionString);
const schema = `test_database_${randomUUID().replaceAll('-', '')}`;
let pool: Pool;

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(connectionString);
  url.searchParams.set('options', `-c search_path=${schema}`);
  pool = createPool(url.toString());
});
after(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

test('migration fresh, replay dan concurrent invocation menghasilkan schema sama', async () => {
  await Promise.all([migrate(pool), migrate(pool)]);
  await migrate(pool);
  const migrations = (await readdir(new URL('../packages/database/migrations/',import.meta.url))).filter(file=>/^\d+_[a-z0-9_]+\.sql$/.test(file));
  assert.equal((await pool.query('SELECT name FROM schema_migrations')).rowCount, migrations.length);
  const tables = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema()");
  for (const name of ['users', 'workspaces', 'memberships', 'sessions', 'brands', 'ai_principals', 'internal_access_grants', 'audit_events']) {
    assert.ok(tables.rows.some((row: { table_name: string }) => row.table_name === name));
  }
});

test('checksum menolak migration history diubah', async () => {
  const result = await pool.query('SELECT name,checksum FROM schema_migrations');
  const row = result.rows[0] as { name: string; checksum: string };
  await pool.query('UPDATE schema_migrations SET checksum=$1 WHERE name=$2', ['tampered', row.name]);
  try {
    await assert.rejects(migrate(pool), /Migration berubah/);
  } finally {
    await pool.query('UPDATE schema_migrations SET checksum=$1 WHERE name=$2', [row.checksum, row.name]);
  }
});

test('constraint lintas workspace, pause dan append-only audit benar di PostgreSQL', async () => {
  const userId = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const brandId = randomUUID();
  const principalId = randomUUID();
  await pool.query('INSERT INTO users (id,email,password_hash) VALUES ($1,$2,$3)', [userId, 'db@example.invalid', 'not-auth-fixture']);
  await pool.query('INSERT INTO workspaces (id,name) VALUES ($1,$2),($3,$4)', [first, 'First', second, 'Second']);
  await pool.query('INSERT INTO memberships (user_id,workspace_id) VALUES ($1,$2),($1,$3)', [userId, first, second]);
  await pool.query('INSERT INTO brands (id,workspace_id,name,slug) VALUES ($1,$2,$3,$4)', [brandId, first, 'Brand', 'brand']);
  await pool.query('INSERT INTO ai_principals (id,workspace_id,owner_user_id,display_name) VALUES ($1,$2,$3,$4)', [principalId, second, userId, 'Other AI']);
  await assert.rejects(pool.query(`INSERT INTO internal_access_grants (id,workspace_id,principal_id,brand_id,created_by,expires_at)
    VALUES ($1,$2,$3,$4,$5,now()+interval '1 hour')`, [randomUUID(), second, principalId, brandId, userId]), (error: unknown) => (error as { code: string }).code === '23503');
  await assert.rejects(pool.query('UPDATE brands SET publishing_paused=false WHERE id=$1', [brandId]), (error: unknown) => (error as { code: string }).code === '23514');
  await assert.rejects(pool.query('UPDATE workspaces SET publishing_paused=false WHERE id=$1', [first]), (error: unknown) => (error as { code: string }).code === '23514');
  const auditId = randomUUID();
  await pool.query(`INSERT INTO audit_events (id,actor_type,actor_id,workspace_id,brand_id,action,target_id)
    VALUES ($1,'owner',$2,$3,$4,'test',$4)`, [auditId, userId, first, brandId]);
  await assert.rejects(pool.query('UPDATE audit_events SET action=$1 WHERE id=$2', ['tampered', auditId]), /append-only/);
  await assert.rejects(pool.query('DELETE FROM audit_events WHERE id=$1', [auditId]), /append-only/);
  await assert.rejects(pool.query('DELETE FROM brands WHERE id=$1', [brandId]), (error: unknown) => (error as { code: string }).code === '23503');
});
