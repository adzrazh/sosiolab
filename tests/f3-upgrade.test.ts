import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { createPool, migrate } from '../packages/database/index.js';
import { installLegacyMigrations, seedLegacyEditorial } from './upgrade-fixture.js';

test('F2 upgrade preserves approval snapshots and never automatically schedules existing approvals', async () => {
  const connection = process.env.TEST_DATABASE_URL;
  if (!connection) throw new Error('TEST_DATABASE_URL wajib.');
  const admin = createPool(connection);
  const schema = `test_f3upgrade_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(connection);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = createPool(url.toString());
  try {
    const directory = new URL('../packages/database/migrations/', import.meta.url);
    const baseline = ['001_foundation.sql', '002_media.sql', '003_editorial.sql'];
    await installLegacyMigrations(pool,baseline);
    const legacy=await seedLegacyEditorial(pool);
    const approval=await legacy.approval();
    const before = (await pool.query('SELECT * FROM approvals WHERE id=$1', [approval.id])).rows[0];
    await migrate(pool);
    await migrate(pool);
    const after = (await pool.query('SELECT * FROM approvals WHERE id=$1', [approval.id])).rows[0];
    for (const [key, value] of Object.entries(before)) assert.deepEqual(after[key], value, `Existing approval field ${key} must not change`);
    assert.equal((await pool.query('SELECT id FROM deliveries')).rowCount, 0);
    assert.equal((await pool.query('SELECT id FROM jobs')).rowCount, 0);
    assert.equal((await pool.query('SELECT id FROM brands WHERE publishing_paused')).rowCount, 1);
    assert.equal((await pool.query('SELECT id FROM social_accounts WHERE is_mock AND publishing_paused')).rowCount, 1);
    const files = (await readdir(directory)).filter(name => /^\d+_[a-z0-9_]+\.sql$/.test(name));
    assert.equal((await pool.query('SELECT name FROM schema_migrations')).rowCount, files.length);
    await assert.rejects(pool.query('UPDATE social_accounts SET publishing_paused=false WHERE id=$1', [legacy.account]), (error:unknown)=>Boolean(error&&typeof error==='object'&&'code' in error&&error.code==='23514'));
    assert.equal((await pool.query('SELECT publishing_paused FROM social_accounts WHERE id=$1',[legacy.account])).rows[0].publishing_paused,true);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
