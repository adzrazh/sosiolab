import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {test} from 'node:test';
import {readdir} from 'node:fs/promises';
import {createPool,migrate} from '../packages/database/index.js';import {installLegacyMigrations,seedLegacyEditorial} from './upgrade-fixture.js';
test('F3A to local Threads migration preserves histories, paused targets and AI provenance without creating a connection',async()=>{
 const connection=process.env.TEST_DATABASE_URL;if(!connection)throw new Error('TEST_DATABASE_URL wajib.');const admin=createPool(connection),schema=`test_f4upgrade_${randomUUID().replaceAll('-','')}`;await admin.query(`CREATE SCHEMA ${schema}`);const url=new URL(connection);url.searchParams.set('options',`-c search_path=${schema}`);const pool=createPool(url.toString());
 try{await installLegacyMigrations(pool,['001_foundation.sql','002_media.sql','003_editorial.sql','004_scheduler_mock.sql','005_mcp_assisted.sql','006_upload_sessions.sql']);const f=await seedLegacyEditorial(pool);await f.approval(0);
  const tables=['users','brands','assets','social_accounts','content_revisions','approvals','ai_principals','internal_access_grants','ai_credentials','asset_uploads','deliveries','jobs','audit_events'],before=new Map<string,unknown[]>();for(const table of tables)before.set(table,(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows);
  await migrate(pool);await migrate(pool);for(const table of tables){const rows=(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows;if(table==='assets')for(const row of rows){assert.equal(row.video,null);delete row.video;}assert.deepEqual(rows,before.get(table));}
  assert.equal((await pool.query('SELECT id FROM provider_connections')).rowCount,0);assert.equal((await pool.query('SELECT id FROM oauth_attempts')).rowCount,0);assert.equal((await pool.query('SELECT name FROM schema_migrations')).rowCount,(await readdir(new URL('../packages/database/migrations/',import.meta.url))).filter(n=>/^\d+_.*\.sql$/.test(n)).length);
 }finally{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});
