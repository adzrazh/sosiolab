import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { hashPassword } from '../apps/web/server/auth.js';

export async function provisionOwner(pool: Pool, email: string, password: string, recover = false) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Email owner tidak valid.');
  const hash = await hashPassword(password);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('sosiolab-owner-bootstrap'))");
    const existing = await client.query<{id:string; email:string}>('SELECT id,email FROM users');
    if (recover) {
      const user = existing.rows.find(row => row.email === email.toLowerCase());
      if (!user) throw new Error('Owner tidak cocok; periksa identitas lokal.');
      await client.query('UPDATE users SET password_hash=$1,disabled_at=NULL WHERE id=$2', [hash,user.id]);
      await client.query('DELETE FROM sessions WHERE user_id=$1', [user.id]);
      // With multiple workspaces, never reset other operators' rate-limit buckets.
      if(existing.rowCount===1)await client.query('DELETE FROM login_attempts');
      await client.query(`INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id,metadata)
        SELECT $1,'owner',$2,workspace_id,'identity.recovered',$2,'{"channel":"local-cli"}'::jsonb
        FROM memberships WHERE user_id=$2 LIMIT 1`, [randomUUID(),user.id]);
      await client.query('COMMIT');
      return;
    }
    if (existing.rowCount) throw new Error('Owner sudah ada; gunakan owner:recover untuk rotasi terotorisasi lokal.');
    const userId = randomUUID();
    const workspaceId = randomUUID();
    await client.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [userId,email.toLowerCase(),hash]);
    await client.query('INSERT INTO workspaces(id,name,default_timezone) VALUES($1,$2,$3)', [workspaceId,'Ruang kerja pribadi','Asia/Jakarta']);
    await client.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,$3)', [userId,workspaceId,'owner']);
    if((await client.query("SELECT to_regclass('installation_administrators') AS name")).rows[0].name)
      await client.query('INSERT INTO installation_administrators(user_id,workspace_id) VALUES($1,$2)',[userId,workspaceId]);
    await client.query(`INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id,metadata)
      VALUES($1,'owner',$2,$3,'identity.bootstrapped',$2,'{"channel":"local-cli"}'::jsonb)`, [randomUUID(),userId,workspaceId]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
