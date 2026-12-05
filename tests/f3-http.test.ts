import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { InjectOptions } from 'fastify';
import { createPool, migrate } from '../packages/database/index.js';
import { EditorialService } from '../packages/domain/editorial.js';
import type { Principal } from '../packages/domain/index.js';
import { buildServer } from '../apps/web/server/app.js';
import { hashPassword } from '../apps/web/server/auth.js';

test('F3 HTTP reuses session/CSRF, consumes approved snapshots once, scopes reads and separates mock controls', async t => {
  const connection = process.env.TEST_DATABASE_URL;
  if (!connection) throw new Error('TEST_DATABASE_URL wajib.');
  const origin = 'http://127.0.0.1:4310';
  const admin = createPool(connection);
  const schema = `test_f3http_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(connection); url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = createPool(url.toString()); await migrate(pool);
  const owner = randomUUID(), workspace = randomUUID(), foreignWorkspace = randomUUID(), brand = randomUUID(), otherBrand = randomUUID(), foreignBrand = randomUUID();
  const email = `f3http-${randomUUID()}@example.invalid`, password = `Fixture-${randomUUID()}`;
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [owner, email, await hashPassword(password)]);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2),($3,$4)', [workspace, 'F3 HTTP', foreignWorkspace, 'Other workspace']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)', [owner, workspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4),($5,$2,$6,$7),($8,$9,$10,$11)', [brand, workspace, 'Brand A', 'a', otherBrand, 'Brand B', 'b', foreignBrand, foreignWorkspace, 'Foreign', 'foreign']);
  const principal: Principal = { type: 'owner', userId: owner, workspaceId: workspace };
  const editorial = new EditorialService(pool);
  const profile = await editorial.saveProfile(principal, brand, { expected_version: 0, data: { product_description: 'Produk fixture.', audience: 'Operator lokal.', voice: 'Jelas.' } }, randomUUID());
  const content = await editorial.createContent(principal, brand, { title: 'HTTP F3 · snapshot tetap', brief: 'Hanya simulasi lokal.', profile_revision_id: profile.id, sources: [{ url: 'https://example.invalid/', note: 'Sumber fiktif untuk pengujian.', checked_at: new Date().toISOString().slice(0, 10) }], variants: [{ provider: 'threads', format: 'text', text: 'Konten mock, tanpa pengiriman Meta.', asset_ids: [], alt_text: '' }] }, randomUUID());
  const account = await editorial.createMockAccount(principal, brand, { provider: 'threads', display_name: 'Mock A' }, randomUUID());
  const approval = await editorial.approve(principal, content.id, { expected_version: 1, provider: 'threads', account_id: account.id, local_time: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16), timezone: 'UTC', reviewed_snapshot: true }, randomUUID());
  const schedule = { expected_approval_version: approval.approval_version, expected_revision: 1, expected_snapshot_hash: approval.snapshot_hash, expected_binding_version: account.binding_version };
  const app = await buildServer({ pool, origin });
  const jar: Record<string, string> = {}; let csrf = ''; let deliveryId = ''; let deliveryVersion = 0;
  async function request(options: InjectOptions) {
    const result = await app.inject({ ...options, remoteAddress: '127.44.33.22', headers: { cookie: Object.entries(jar).map(([name, value]) => `${name}=${value}`).join('; '), ...options.headers } });
    for (const item of result.cookies) if (item.value) jar[item.name] = item.value; else delete jar[item.name];
    return result;
  }
  const headers = (key = randomUUID()) => ({ origin, 'x-csrf-token': csrf, 'idempotency-key': key });
  try {
    await t.test('all new reads and mutations require a session, origin and CSRF', async () => {
      for (const route of ['/api/v1/deliveries', `/api/v1/deliveries/${randomUUID()}`, '/api/v1/simulation/controls', '/api/v1/operations/health']) assert.equal((await request({ method: 'GET', url: route })).statusCode, 401);
      assert.equal((await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: { origin }, payload: schedule })).statusCode, 401);
      csrf = (await request({ method: 'GET', url: '/api/v1/auth/csrf' })).json().csrfToken;
      const login = await request({ method: 'POST', url: '/api/v1/auth/login', headers: headers(), payload: { email, password } });
      assert.equal(login.statusCode, 200); csrf = login.json().csrfToken;
      assert.equal((await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: { origin, 'idempotency-key': randomUUID() }, payload: schedule })).statusCode, 403);
      assert.equal((await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: { ...headers(), origin: 'https://foreign.invalid' }, payload: schedule })).statusCode, 403);
      assert.equal((await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: { origin, 'x-csrf-token': csrf }, payload: schedule })).statusCode, 400);
    });
    await t.test('concurrent scheduling and replay return one current delivery without changing target or time', async () => {
      const key = randomUUID();
      const results = await Promise.all([1, 2].map(() => request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: headers(key), payload: schedule })));
      for (const result of results) assert.equal(result.statusCode, 201);
      deliveryId = results[0].json().delivery.id; deliveryVersion = results[0].json().delivery.version;
      assert.equal(results[1].json().delivery.id, deliveryId);
      const delivery = results[0].json().delivery;
      assert.equal(delivery.account_id, account.id); assert.equal(delivery.scheduled_at, approval.scheduled_at); assert.equal(delivery.snapshot_hash, approval.snapshot_hash);
      assert.equal(delivery.is_mock, true); assert.equal(delivery.status, 'scheduled');
      assert.equal((await pool.query('SELECT id FROM deliveries')).rowCount, 1); assert.equal((await pool.query('SELECT id FROM jobs')).rowCount, 1);
      const replay = await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: headers(), payload: schedule });
      assert.equal(replay.statusCode, 201); assert.equal(replay.json().delivery.id, deliveryId);
      assert.equal((await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: headers(key), payload: { ...schedule, scenario: 'publish_timeout' } })).statusCode, 409);
      assert.equal((await request({ method: 'POST', url: `/api/v1/approvals/${approval.id}/schedule`, headers: headers(), payload: { ...schedule, account_id: randomUUID(), status: 'published' } })).statusCode, 422);
    });
    await t.test('scoped reads hide foreign resources and never expose lease tokens or internal snapshots', async () => {
      const list = await request({ method: 'GET', url: `/api/v1/deliveries?brand_id=${brand}` });
      assert.equal(list.statusCode, 200); assert.equal(list.json().deliveries.length, 1); assert.equal(list.headers['cache-control'], 'no-store');
      assert.equal((await request({ method: 'GET', url: `/api/v1/deliveries?brand_id=${otherBrand}` })).json().deliveries.length, 0);
      assert.equal((await request({ method: 'GET', url: `/api/v1/deliveries?brand_id=${foreignBrand}` })).statusCode, 404);
      assert.equal((await request({ method: 'GET', url: `/api/v1/deliveries?account_id=${randomUUID()}` })).statusCode, 404);
      assert.equal((await request({ method: 'GET', url: '/api/v1/deliveries?workspace_id=foreign' })).statusCode, 422);
      const detail = await request({ method: 'GET', url: `/api/v1/deliveries/${deliveryId}` });
      assert.equal(detail.statusCode, 200);
      for (const field of ['claim_token', 'worker_id', 'snapshot"', 'password', 'storage_key']) assert.equal(detail.body.includes(field), false);
      assert.equal((await request({ method: 'GET', url: `/api/v1/deliveries/${randomUUID()}` })).statusCode, 404);
    });
    await t.test('mock control writes are versioned and never enable live publishing', async () => {
      const controls = await request({ method: 'GET', url: '/api/v1/simulation/controls' });
      assert.equal(controls.statusCode, 200); assert.ok(controls.json().controls.every((control: { paused: boolean }) => control.paused));
      const workspaceControl = controls.json().controls.find((control: { scope: string }) => control.scope === 'workspace');
      const payload = { scope: 'workspace', resource_id: workspace, expected_version: workspaceControl.version, paused: false };
      assert.equal((await request({ method: 'POST', url: '/api/v1/simulation/controls', headers: { origin }, payload })).statusCode, 403);
      const result = await request({ method: 'POST', url: '/api/v1/simulation/controls', headers: headers(), payload });
      assert.equal(result.statusCode, 200); assert.equal(result.json().control.paused, false);
      assert.equal((await request({ method: 'POST', url: '/api/v1/simulation/controls', headers: headers(), payload })).statusCode, 409);
      assert.equal((await request({ method: 'POST', url: '/api/v1/simulation/controls', headers: headers(), payload: { ...payload, resource_id: foreignWorkspace } })).statusCode, 404);
      assert.equal((await request({ method: 'POST', url: '/api/v1/simulation/controls', headers: headers(), payload: { ...payload, publishing_paused: false } })).statusCode, 422);
      const health = await request({ method: 'GET', url: '/api/v1/operations/health' });
      assert.equal(health.statusCode, 200); assert.equal(health.json().health.is_mock, true); assert.equal(health.json().health.live_publishing_paused, true);
      assert.equal((await pool.query('SELECT id FROM workspaces WHERE NOT publishing_paused UNION ALL SELECT id FROM brands WHERE NOT publishing_paused UNION ALL SELECT id FROM social_accounts WHERE NOT publishing_paused')).rowCount, 0);
      assert.equal((await request({ method: 'POST', url: '/api/v1/operations/enable-publishing', headers: headers(), payload: {} })).statusCode, 404);
    });
    await t.test('cancel requires current version, is auditable and idempotent; terminal is not requeued', async () => {
      const route = `/api/v1/deliveries/${deliveryId}/cancel`;
      assert.equal((await request({ method: 'POST', url: route, headers: headers(), payload: { expected_version: deliveryVersion + 10 } })).statusCode, 409);
      const key = randomUUID(); const payload = { expected_version: deliveryVersion };
      const cancel = await request({ method: 'POST', url: route, headers: headers(key), payload });
      assert.equal(cancel.statusCode, 200); assert.equal(cancel.json().delivery.status, 'cancelled');
      deliveryVersion = cancel.json().delivery.version;
      const replay = await request({ method: 'POST', url: route, headers: headers(key), payload });
      assert.equal(replay.statusCode, 200); assert.equal(replay.json().delivery.status, 'cancelled');
      assert.equal((await request({ method: 'POST', url: `/api/v1/deliveries/${deliveryId}/requeue`, headers: headers(), payload: { expected_version: deliveryVersion } })).statusCode, 409);
      assert.equal((await request({ method: 'POST', url: `/api/v1/deliveries/${deliveryId}/reconcile`, headers: headers(), payload: { expected_version: deliveryVersion, decision: 'check_mock_receipt' } })).statusCode, 409);
      const audit = await pool.query("SELECT metadata FROM audit_events WHERE action LIKE 'mock.delivery%'");
      assert.ok(audit.rowCount && audit.rowCount >= 2);
      const text = JSON.stringify(audit.rows);
      assert.equal(text.includes(password), false); assert.equal(text.includes(content.revision.variants[0].text), false);
    });
  } finally {
    await app.close(); await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
  }
});
