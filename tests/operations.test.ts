import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createPool, migrate } from '../packages/database/index.js';
import { provisionOwner } from '../scripts/owner-service.js';
import { verifyPassword } from '../apps/web/server/auth.js';

test('private owner bootstrap and recovery revoke sessions, preserve brands and audit safely', async () => {
  const connection = process.env.TEST_DATABASE_URL;
  if(!connection) throw new Error('TEST_DATABASE_URL wajib.');
  const admin = createPool(connection);
  const schema = `test_recovery_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection); url.searchParams.set('options',`-c search_path=${schema}`);
  const pool=createPool(url.toString());
  try {
    await migrate(pool);
    const email='recovery@example.invalid';
    const first=`Initial-${randomUUID()}`;
    const next=`Recovered-${randomUUID()}`;
    await assert.rejects(provisionOwner(pool,email,'short'));
    await provisionOwner(pool,email,first);
    await assert.rejects(provisionOwner(pool,email,first));
    const owner=(await pool.query('SELECT u.id,m.workspace_id FROM users u JOIN memberships m ON m.user_id=u.id')).rows[0];
    await pool.query(`INSERT INTO sessions(token_hash,user_id,workspace_id,csrf_hash,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 hour')`, ['0'.repeat(64),owner.id,owner.workspace_id,'1'.repeat(64)]);
    await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)',[randomUUID(),owner.workspace_id,'Preserved','preserved']);
    await assert.rejects(provisionOwner(pool,'unknown@example.invalid',next,true));
    await provisionOwner(pool,email,next,true);
    const user=(await pool.query('SELECT password_hash FROM users WHERE id=$1',[owner.id])).rows[0];
    assert.equal(await verifyPassword(next,user.password_hash),true);
    assert.equal(await verifyPassword(first,user.password_hash),false);
    assert.equal((await pool.query('SELECT * FROM sessions')).rowCount,0);
    assert.equal((await pool.query('SELECT * FROM brands WHERE publishing_paused')).rowCount,1);
    const audit=await pool.query('SELECT action,metadata FROM audit_events ORDER BY created_at');
    assert.deepEqual(audit.rows.map(r=>r.action),['identity.bootstrapped','identity.recovered']);
    assert.equal(JSON.stringify(audit.rows).includes(next),false);
  } finally { await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});
