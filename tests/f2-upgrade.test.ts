import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createPool, migrate } from '../packages/database/index.js';

test('F1 to current additive upgrade preserves owner/brands, keeps paused and migration replay safe',async()=>{
  const connection=process.env.TEST_DATABASE_URL;
  if(!connection)throw new Error('TEST_DATABASE_URL wajib.');
  const admin=createPool(connection);
  const schema=`test_upgrade_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection);url.searchParams.set('options',`-c search_path=${schema}`);
  const pool=createPool(url.toString());
  try {
    const first=await readFile(new URL('../packages/database/migrations/001_foundation.sql',import.meta.url),'utf8');
    await pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    await pool.query(first);
    await pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',['001_foundation.sql',createHash('sha256').update(first).digest('hex')]);
    const user=randomUUID(),workspace=randomUUID(),brand=randomUUID();
    await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)',[user,'upgrade@example.invalid','fixture-not-for-auth']);
    await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)',[workspace,'Preserved F1 workspace']);
    await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[user,workspace]);
    await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)',[brand,workspace,'Preserved F1 brand','preserved-f1']);
    await migrate(pool);await migrate(pool);
    const row=(await pool.query('SELECT name,version,publishing_paused FROM brands WHERE id=$1',[brand])).rows[0];
    assert.deepEqual(row,{name:'Preserved F1 brand',version:1,publishing_paused:true});
    assert.equal((await pool.query('SELECT id FROM users WHERE id=$1',[user])).rowCount,1);
    const migrations=(await readdir(new URL('../packages/database/migrations/',import.meta.url))).filter(file=>/^\d+_[a-z0-9_]+\.sql$/.test(file));
    assert.equal((await pool.query('SELECT name FROM schema_migrations')).rowCount,migrations.length);
    for(const table of ['assets','brand_profile_revisions','content_items','content_revisions','content_revision_assets','social_accounts','approvals']){
      assert.ok((await pool.query('SELECT to_regclass($1) AS name',[table])).rows[0].name);
    }
    assert.equal((await pool.query('SELECT id FROM social_accounts')).rowCount,0);
    assert.equal((await pool.query('SELECT id FROM approvals')).rowCount,0);
  } finally{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});
