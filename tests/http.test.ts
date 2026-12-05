import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdir, writeFile, unlink, rmdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { InjectOptions } from 'fastify';
import { createPool, migrate } from '../packages/database/index.js';
import { buildServer } from '../apps/web/server/app.js';
import { digest, hashPassword, verifyPassword } from '../apps/web/server/auth.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) throw new Error('TEST_DATABASE_URL wajib untuk integration test HTTP nyata.');
const origin = 'http://127.0.0.1:4310';

test('password hashing uses salted scrypt, rejects wrong and malformed values', async () => {
  const password = `Test-${randomUUID()}`;
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.ok(first.startsWith('scrypt$131072$8$1$'));
  assert.notEqual(first, second);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword(`${password}x`, first), false);
  assert.equal(await verifyPassword(password, 'malformed'), false);
  await assert.rejects(hashPassword('short'));
});

test('F1 HTTP auth, CSRF, session lifecycle, IDOR and safe responses on real PostgreSQL', async (t) => {
  const admin = createPool(databaseUrl);
  const schema = `test_http_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const scopedUrl = new URL(databaseUrl);
  scopedUrl.searchParams.set('options', `-c search_path=${schema}`);
  const pool = createPool(scopedUrl.toString());
  await migrate(pool);
  const id = randomUUID();
  const workspaceId = randomUUID();
  const email = `http-${id}@example.invalid`;
  const password = `Test-${randomUUID()}`;
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [id, email, await hashPassword(password)]);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)', [workspaceId, 'HTTP isolated workspace']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)', [id, workspaceId]);
  const app = await buildServer({ pool, origin });
  const jar: Record<string, string> = {};
  let csrf = '';
  const remoteAddress = '127.9.8.7';

  async function request(options: InjectOptions) {
    const response = await app.inject({
      ...options, remoteAddress,
      headers: { cookie: Object.entries(jar).map(([key, value]) => `${key}=${value}`).join('; '), ...options.headers },
    });
    for (const item of response.cookies) {
      if (!item.value) delete jar[item.name];
      else jar[item.name] = item.value;
    }
    return response;
  }
  const mutation = () => ({ origin, 'x-csrf-token': csrf });
  async function login() {
    const pre = await request({ method: 'GET', url: '/api/v1/auth/csrf' });
    csrf = pre.json().csrfToken;
    const result = await request({ method: 'POST', url: '/api/v1/auth/login', headers: mutation(), payload: { email, password } });
    assert.equal(result.statusCode, 200);
    csrf = result.json().csrfToken;
    return result;
  }

  try {
    await t.test('AUTH-01 unauthenticated panel redirects, API denies and unknown API never serves HTML', async () => {
      const api = await request({ method: 'GET', url: '/api/v1/brands' });
      assert.equal(api.statusCode, 401);
      assert.equal(api.headers['cache-control'], 'no-store');
      const panel = await request({ method: 'GET', url: '/app/brands' });
      assert.equal(panel.statusCode, 302);
      assert.equal(panel.headers.location, '/login');
      const unknown = await request({ method: 'GET', url: '/api/v1/unknown' });
      assert.equal(unknown.statusCode, 404);
      assert.equal(unknown.json().error.code, 'not_found');
      assert.equal((await request({ method: 'POST', url: '/api/v1/auth/register', headers: { origin }, payload: {} })).statusCode, 404);
    });

    await t.test('AUTH-02 login rejects absent/mismatched CSRF and external Origin', async () => {
      const pre = await request({ method: 'GET', url: '/api/v1/auth/csrf' });
      csrf = pre.json().csrfToken;
      const body = { email, password };
      assert.equal((await request({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: body })).statusCode, 403);
      assert.equal((await request({ method: 'POST', url: '/api/v1/auth/login', headers: { ...mutation(), origin: 'https://other.invalid' }, payload: body })).statusCode, 403);
      assert.equal((await request({ method: 'POST', url: '/api/v1/auth/login', headers: { ...mutation(), 'x-csrf-token': '0'.repeat(64) }, payload: body })).statusCode, 403);
    });

    await t.test('login rotates hashed session and exposes only safe identity fields', async () => {
      const result = await login();
      const cookie = result.cookies.find((entry) => entry.name === 'sosiolab_session');
      assert.ok(cookie?.httpOnly);
      assert.equal(cookie?.sameSite, 'Lax');
      const first = jar.sosiolab_session!;
      assert.equal((await pool.query('SELECT token_hash FROM sessions WHERE user_id=$1', [id])).rows[0].token_hash, digest(first));
      const me = await request({ method: 'GET', url: '/api/v1/me' });
      assert.equal(me.statusCode, 200);
      assert.equal(me.json().user.email, email);
      assert.equal(me.json().workspace.id, workspaceId);
      assert.equal(me.json().publishingPaused, true);
      assert.equal(me.body.includes('password_hash'), false);
      assert.equal(me.body.includes(first), false);
      assert.equal(me.headers['x-robots-tag'], 'noindex, nofollow');
      assert.ok(me.headers['content-security-policy']);
      await login();
      assert.notEqual(jar.sosiolab_session, first);
      assert.equal((await pool.query('SELECT token_hash FROM sessions WHERE token_hash=$1', [digest(first)])).rowCount, 0);
    });

    await t.test('private HTML static responses remain no-store and noindex after sendFile', async () => {
      const staticRoot = resolve('.local',`static-test-${randomUUID()}`);
      await mkdir(staticRoot,{recursive:true});
      await writeFile(resolve(staticRoot,'index.html'),'<!doctype html><html><body>Private shell fixture</body></html>');
      const staticApp = await buildServer({pool,origin,staticRoot});
      try {
        for (const path of ['/app','/app/brands/new','/app/brands/'+randomUUID(),'/app/automation','/login']) {
          const html = await staticApp.inject({method:'GET',url:path,headers:{cookie:Object.entries(jar).map(([key,value])=>`${key}=${value}`).join('; ')}});
          assert.equal(html.statusCode,200);
          assert.equal(html.headers['cache-control'],'no-store');
          assert.equal(html.headers['x-robots-tag'],'noindex, nofollow');
          assert.match(String(html.headers['content-type']),/text\/html/);
        }
        const unknown = await staticApp.inject({method:'GET',url:'/api/v1/nonexistent'});
        assert.equal(unknown.statusCode,404);
        assert.match(String(unknown.headers['content-type']),/application\/json/);
      } finally { await staticApp.close(); await unlink(resolve(staticRoot,'index.html')); await rmdir(staticRoot); }
    });

    await t.test('HTTPS cookies are Secure, HttpOnly, SameSite and host-only', async () => {
      const secureOrigin = 'https://local.sosiolab.invalid';
      const secureApp = await buildServer({ pool, origin: secureOrigin });
      try {
        const pre = await secureApp.inject({ method: 'GET', url: '/api/v1/auth/csrf' });
        const csrfCookie = pre.cookies.find((entry) => entry.name === 'sosiolab_csrf');
        assert.ok(csrfCookie?.secure);
        assert.ok(csrfCookie?.httpOnly);
        const result = await secureApp.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: '127.9.8.8',
          headers: { origin: secureOrigin, 'x-csrf-token': pre.json().csrfToken, cookie: `sosiolab_csrf=${csrfCookie!.value}` },
          payload: { email, password } });
        assert.equal(result.statusCode, 200);
        const sessionCookie = result.cookies.find((entry) => entry.name === 'sosiolab_session');
        assert.ok(sessionCookie?.secure);
        assert.ok(sessionCookie?.httpOnly);
        assert.equal(sessionCookie?.sameSite, 'Lax');
        assert.equal(sessionCookie?.domain, undefined);
      } finally { await secureApp.close(); }
    });

    let brandId = '';
    let brandVersion = 0;
    await t.test('brand mutations enforce CSRF, idempotency, input and optimistic version', async () => {
      const input = { name: 'HTTP brand', slug: `http-${id}`, description: 'Isolated fixture', timezone: 'Asia/Jakarta', color: '#4F46E5' };
      const key = randomUUID();
      assert.equal((await request({ method: 'POST', url: '/api/v1/brands', headers: { origin, 'idempotency-key': key }, payload: input })).statusCode, 403);
      const create = await request({ method: 'POST', url: '/api/v1/brands', headers: { ...mutation(), 'idempotency-key': key }, payload: input });
      assert.equal(create.statusCode, 201);
      brandId = create.json().brand.id;
      brandVersion = create.json().brand.version;
      assert.equal(create.json().brand.publishing_paused, true);
      const replay = await request({ method: 'POST', url: '/api/v1/brands', headers: { ...mutation(), 'idempotency-key': key }, payload: input });
      assert.equal(replay.json().brand.id, brandId);
      assert.equal((await request({ method: 'POST', url: '/api/v1/brands', headers: { ...mutation(), 'idempotency-key': key }, payload: { ...input, name: 'Different' } })).statusCode, 409);
      assert.equal((await request({ method: 'PATCH', url: `/api/v1/brands/${brandId}`, headers: mutation(), payload: { expected_version: brandVersion, publishing_paused: false } })).statusCode, 422);
      const edit = await request({ method: 'PATCH', url: `/api/v1/brands/${brandId}`, headers: mutation(), payload: { expected_version: brandVersion, description: 'Updated' } });
      assert.equal(edit.statusCode, 200);
      assert.equal(edit.json().brand.version, brandVersion + 1);
      assert.equal((await request({ method: 'PATCH', url: `/api/v1/brands/${brandId}`, headers: mutation(), payload: { expected_version: brandVersion, description: 'Stale' } })).statusCode, 409);
      brandVersion += 1;
    });

    await t.test('foreign-workspace ID is hidden and client role/workspace cannot escalate', async () => {
      const outsider = randomUUID();
      const foreignBrand = randomUUID();
      await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)', [outsider, 'Foreign HTTP workspace']);
      await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)', [foreignBrand, outsider, 'Hidden brand', 'hidden']);
      assert.equal((await request({ method: 'GET', url: `/api/v1/brands/${foreignBrand}` })).statusCode, 404);
      assert.equal((await request({ method: 'PATCH', url: `/api/v1/brands/${foreignBrand}`, headers: mutation(), payload: { expected_version: 1, name: 'Hijacked' } })).statusCode, 404);
      const list = await request({ method: 'GET', url: `/api/v1/brands?workspace_id=${outsider}` });
      assert.equal(list.body.includes(foreignBrand), false);
      assert.equal((await request({ method: 'PATCH', url: `/api/v1/brands/${brandId}`, headers: mutation(), payload: { expected_version: brandVersion, workspace_id: outsider, role: 'owner' } })).statusCode, 422);
      assert.equal((await request({ method: 'POST', url: '/api/v1/ai-principals', headers: mutation(), payload: {} })).statusCode, 404);
    });

    await t.test('archive is reversible and included only by explicit query', async () => {
      const archive = await request({ method: 'PATCH', url: `/api/v1/brands/${brandId}`, headers: mutation(), payload: { expected_version: brandVersion, archived: true } });
      assert.equal(archive.statusCode, 200);
      brandVersion = archive.json().brand.version;
      assert.ok(archive.json().brand.archived_at);
      assert.equal((await request({ method: 'GET', url: '/api/v1/brands' })).json().brands.length, 0);
      assert.equal((await request({ method: 'GET', url: '/api/v1/brands?include_archived=true' })).json().brands.length, 1);
      const restore = await request({ method: 'PATCH', url: `/api/v1/brands/${brandId}`, headers: mutation(), payload: { expected_version: brandVersion, archived: false } });
      assert.equal(restore.statusCode, 200);
      assert.equal(restore.json().brand.archived_at, null);
    });

    await t.test('logout invalidates session server-side and expired/disabled accounts cannot access', async () => {
      const current = jar.sosiolab_session!;
      assert.equal((await request({ method: 'POST', url: '/api/v1/auth/logout', headers: mutation() })).statusCode, 200);
      assert.equal((await pool.query('SELECT token_hash FROM sessions WHERE token_hash=$1', [digest(current)])).rowCount, 0);
      assert.equal((await request({ method: 'GET', url: '/api/v1/me' })).statusCode, 401);
      await login();
      await pool.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [id]);
      assert.equal((await request({ method: 'GET', url: '/api/v1/me' })).statusCode, 401);
      await login();
      await pool.query('UPDATE users SET disabled_at=now() WHERE id=$1', [id]);
      assert.equal((await request({ method: 'GET', url: '/api/v1/me' })).statusCode, 401);
      await pool.query('UPDATE users SET disabled_at=NULL WHERE id=$1', [id]);
    });

    await t.test('login throttle persists across app instances without leaking account existence', async () => {
      const pre = await request({ method: 'GET', url: '/api/v1/auth/csrf' });
      csrf = pre.json().csrfToken;
      const unknown = `absent-${randomUUID()}@example.invalid`;
      let latest;
      for (let i = 0; i < 6; i += 1) {
        latest = await request({ method: 'POST', url: '/api/v1/auth/login', headers: mutation(), payload: { email: unknown, password } });
        assert.equal(latest.statusCode, i < 5 ? 401 : 429);
        assert.equal(latest.body.includes(unknown), false);
      }
      assert.equal(latest?.headers['retry-after'], '900');
      const secondApp = await buildServer({ pool, origin });
      try {
        const result = await secondApp.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress,
          headers: { ...mutation(), cookie: Object.entries(jar).map(([key, value]) => `${key}=${value}`).join('; ') }, payload: { email: unknown, password } });
        assert.equal(result.statusCode, 429);
      } finally { await secondApp.close(); }
    });
  } finally {
    await app.close();
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
