import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { TokenVault } from '../../../packages/security/token-vault.js';
import { matchTotp } from '../../../packages/security/totp.js';

export const SESSION_COOKIE = 'sosiolab_session';
export const CSRF_COOKIE = 'sosiolab_csrf';
const SESSION_SECONDS = 12 * 60 * 60;

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(): string {
  return randomBytes(32).toString('hex');
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12 || password.length > 128) {
    throw new Error('Password harus berisi 12–128 karakter.');
  }
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$131072$8$1$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts.slice(0, 4).join('$') !== 'scrypt$131072$8$1'
    || !/^[0-9a-f]{32}$/.test(parts[4] ?? '') || !/^[0-9a-f]{128}$/.test(parts[5] ?? '')
    || password.length > 128) return false;
  const key = await derive(password, Buffer.from(parts[4]!, 'hex'));
  return timingSafeEqual(key, Buffer.from(parts[5]!, 'hex'));
}

export function sameToken(first: unknown, second: unknown): boolean {
  if (typeof first !== 'string' || typeof second !== 'string'
    || !/^[0-9a-f]{64}$/.test(first) || !/^[0-9a-f]{64}$/.test(second)) return false;
  return timingSafeEqual(Buffer.from(first, 'hex'), Buffer.from(second, 'hex'));
}

export interface OwnerSession {
  tokenHash: string;
  csrfHash: string;
  userId: string;
  email: string;
  workspaceId: string;
  workspaceName: string;
  timezone: string;
}

export class AuthService {
  private readonly dummyHash = hashPassword(randomToken());

  constructor(private readonly pool: Pool, private readonly secureCookies: boolean, private readonly mfa: {vault?:TokenVault;required?:boolean;now?:()=>Date} = {}) {}

  async session(request: FastifyRequest): Promise<OwnerSession | null> {
    const token = request.cookies[SESSION_COOKIE];
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const result = await this.pool.query<{
      token_hash: string; csrf_hash: string; user_id: string; email: string;
      workspace_id: string; workspace_name: string; default_timezone: string;
    }>(`SELECT s.token_hash, s.csrf_hash, s.user_id, u.email, s.workspace_id,
               w.name AS workspace_name, w.default_timezone
        FROM sessions s
        JOIN users u ON u.id = s.user_id AND u.disabled_at IS NULL
        JOIN memberships m ON m.user_id = s.user_id AND m.workspace_id = s.workspace_id AND m.role = 'owner'
        JOIN workspaces w ON w.id = s.workspace_id
        LEFT JOIN owner_mfa f ON f.user_id=s.user_id AND f.workspace_id=s.workspace_id
        WHERE s.token_hash = $1 AND s.expires_at > now()
        AND ((f.user_id IS NULL AND NOT $2::boolean) OR (f.version=s.mfa_version AND s.mfa_authenticated_at IS NOT NULL))`, [digest(token),Boolean(this.mfa.required)]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      tokenHash: row.token_hash, csrfHash: row.csrf_hash,
      userId: row.user_id, email: row.email, workspaceId: row.workspace_id,
      workspaceName: row.workspace_name, timezone: row.default_timezone,
    };
  }

  setCsrf(reply: FastifyReply, value: string): void {
    reply.setCookie(CSRF_COOKIE, value, {
      path: '/', httpOnly: true, secure: this.secureCookies, sameSite: 'lax', maxAge: SESSION_SECONDS,
    });
  }

  async csrf(request: FastifyRequest, reply: FastifyReply, session: OwnerSession | null): Promise<string> {
    const existing = request.cookies[CSRF_COOKIE];
    if (session && existing && sameToken(digest(existing), session.csrfHash)) return existing;
    const token = randomToken();
    this.setCsrf(reply, token);
    if (session) {
      await this.pool.query('UPDATE sessions SET csrf_hash = $1 WHERE token_hash = $2', [digest(token), session.tokenHash]);
    }
    return token;
  }

  validCsrf(request: FastifyRequest, session: OwnerSession | null): boolean {
    const header = request.headers['x-csrf-token'];
    const cookie = request.cookies[CSRF_COOKIE];
    if (!sameToken(header, cookie)) return false;
    return !session || sameToken(digest(header as string), session.csrfHash);
  }

  private async consumeBucket(key: string, limit: number): Promise<boolean> {
    const result = await this.pool.query<{ attempts: number }>(`
      INSERT INTO login_attempts (bucket_hash, window_started_at, attempts)
      VALUES ($1, now(), 1)
      ON CONFLICT (bucket_hash) DO UPDATE SET
        attempts = CASE WHEN login_attempts.window_started_at < now() - interval '15 minutes'
                        THEN 1 ELSE login_attempts.attempts + 1 END,
        window_started_at = CASE WHEN login_attempts.window_started_at < now() - interval '15 minutes'
                                 THEN now() ELSE login_attempts.window_started_at END
      RETURNING attempts`, [digest(key)]);
    return (result.rows[0]?.attempts ?? limit + 1) <= limit;
  }

  async login(request: FastifyRequest, reply: FastifyReply, email: string, password: string, totp?:string): Promise<'invalid' | 'limited' | string> {
    const identityBucket = `identity:${request.ip}:${email}`;
    const ipAllowed = await this.consumeBucket(`ip:${request.ip}`, 30);
    const identityAllowed = await this.consumeBucket(identityBucket, 5);
    if (!ipAllowed || !identityAllowed) return 'limited';
    const result = await this.pool.query<{
      id: string; password_hash: string; workspace_id: string; disabled_at: Date | null;
    }>(`SELECT u.id, u.password_hash, u.disabled_at, m.workspace_id FROM users u
        JOIN memberships m ON m.user_id = u.id AND m.role = 'owner'
        WHERE u.email = $1 ORDER BY m.workspace_id LIMIT 1`, [email]);
    const user = result.rows[0];
    const correct = await verifyPassword(password, user?.password_hash ?? await this.dummyHash);
    if (!user || user.disabled_at || !correct) return 'invalid';
    const token = randomToken();
    const csrf = randomToken();
    const oldToken = request.cookies[SESSION_COOKIE];
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current=(await client.query('SELECT password_hash,disabled_at FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
      if(!current||current.disabled_at||current.password_hash!==user.password_hash){await client.query('ROLLBACK');return 'invalid';}
      const factor=(await client.query('SELECT * FROM owner_mfa WHERE user_id=$1 AND workspace_id=$2 FOR UPDATE',[user.id,user.workspace_id])).rows[0];
      let mfaVersion:number|null=null;
      if(factor){
        if(!this.mfa.vault){await client.query('ROLLBACK');return 'invalid';}
        let step:number|null=null;
        try{step=matchTotp(this.mfa.vault.open({workspaceId:user.workspace_id,userId:user.id,purpose:'owner_totp'},factor.secret_ciphertext),totp,this.mfa.now?.()??new Date(),Number(factor.last_step));}catch{/* Fail closed, without logging the seed, code or ciphertext. */}
        if(step===null){await client.query('ROLLBACK');return 'invalid';}
        await client.query('UPDATE owner_mfa SET last_step=$2 WHERE user_id=$1',[user.id,step]);
        mfaVersion=Number(factor.version);
      }else if(this.mfa.required){await client.query('ROLLBACK');return 'invalid';}
      if (oldToken) await client.query('DELETE FROM sessions WHERE token_hash = $1', [digest(oldToken)]);
      await client.query(`INSERT INTO sessions (token_hash, user_id, workspace_id, csrf_hash, expires_at,mfa_version,mfa_authenticated_at)
                          VALUES ($1, $2, $3, $4, now() + interval '12 hours',$5,CASE WHEN $5::integer IS NOT NULL THEN now() ELSE NULL END)`,
      [digest(token), user.id, user.workspace_id, digest(csrf),mfaVersion]);
      await client.query('DELETE FROM login_attempts WHERE bucket_hash = $1', [digest(identityBucket)]);
      await client.query(`INSERT INTO audit_events (id, actor_type, actor_id, workspace_id, action, target_id)
                          VALUES ($1, 'owner', $2, $3, 'identity.login', $2)`,
      [randomUUID(), user.id, user.workspace_id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/', httpOnly: true, secure: this.secureCookies, sameSite: 'lax', maxAge: SESSION_SECONDS,
    });
    this.setCsrf(reply, csrf);
    return csrf;
  }

  async logout(reply: FastifyReply, session: OwnerSession): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM sessions WHERE token_hash = $1', [session.tokenHash]);
      await client.query(`INSERT INTO audit_events (id, actor_type, actor_id, workspace_id, action, target_id)
                          VALUES ($1, 'owner', $2, $3, 'identity.logout', $2)`,
      [randomUUID(), session.userId, session.workspaceId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/', secure: this.secureCookies, sameSite: 'lax', httpOnly: true });
    reply.clearCookie(CSRF_COOKIE, { path: '/', secure: this.secureCookies, sameSite: 'lax', httpOnly: true });
  }
}
