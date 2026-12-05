import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DomainError } from '../packages/domain/index.js';
import { MockWorker } from '../apps/worker/runtime.js';
import { mcpFixture } from './mcp-fixture.js';

const denied = (error: unknown) => error instanceof DomainError && [403, 404].includes(error.status);
const code = (value: string) => (error: unknown) => error instanceof DomainError && error.code === value;
type Fixture = Awaited<ReturnType<typeof mcpFixture>>;
async function fixture(action: (f: Fixture) => Promise<void>) { const f = await mcpFixture(); try { await action(f); } finally { await f.close(); } }

test('AI schedule records its actor/grant while preserving owner approval; UI and MCP consume one snapshot', () => fixture(async f => {
  const item = await f.approve();
  const result = await Promise.all([f.scheduler.schedule(f.ai, item.approval.id, item.request, randomUUID()), f.scheduler.schedule(f.principal, item.approval.id, item.request, randomUUID())]);
  assert.equal(result[0].id, result[1].id);
  assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM deliveries')).rows[0].count, 1);
  assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM jobs')).rows[0].count, 1);
  // Whichever caller wins owns the scheduling attribution; a replay cannot replace it.
  const row = (await f.pool.query('SELECT * FROM deliveries WHERE id=$1', [result[0].id])).rows[0];
  if (row.scheduled_by_type === 'ai') {
    assert.equal(row.scheduled_by, null); assert.equal(row.scheduled_by_principal_id, f.identity.id);
    assert.equal(row.access_grant_id, f.grant.id); assert.equal(row.access_grant_version, f.grant.version); assert.equal(row.credential_id, f.credential.id);
  }
  assert.equal((await f.pool.query('SELECT approved_by FROM approvals WHERE id=$1', [item.approval.id])).rows[0].approved_by, f.owner);
  const another = await f.approve(); const key = randomUUID();
  const scheduled = await f.scheduler.schedule(f.ai, another.approval.id, another.request, key);
  assert.equal(scheduled.scheduled_by_type, 'ai');
  assert.equal((await f.scheduler.schedule(f.ai, another.approval.id, another.request, key)).id, scheduled.id);
  await assert.rejects(f.scheduler.schedule(f.ai, another.approval.id, { ...another.request, scenario: 'publish_timeout' }, key), code('idempotency_conflict'));
  assert.equal((await f.pool.query("SELECT actor_type,actor_id FROM audit_events WHERE target_id=$1 AND action='mock.delivery_scheduled'", [scheduled.id])).rows[0].actor_id, f.identity.id);
  assert.ok((await f.scheduler.getControls(f.principal)).every(c => c.paused));
}));

test('AI delivery reads, cancellation and scheduling respect exact account/brand scope and cannot control publishers', () => fixture(async f => {
  const first = await f.approve(); const allowed = await f.scheduler.schedule(f.ai, first.approval.id, first.request, randomUUID());
  const forbidden = await f.delivery('success', 5, f.secondAccount.id);
  await assert.rejects(f.scheduler.schedule(f.ai, forbidden.approval.id, forbidden.request, randomUUID()), denied);
  assert.deepEqual((await f.scheduler.list(f.ai)).map(d => d.id), [allowed.id]);
  await assert.rejects(f.scheduler.get(f.ai, forbidden.delivery.id), denied);
  await assert.rejects(f.scheduler.cancel(f.ai, forbidden.delivery.id, { expected_version: 1 }, randomUUID()), denied);
  assert.equal((await f.scheduler.cancel(f.ai, allowed.id, { expected_version: allowed.version }, randomUUID())).status, 'cancelled');
  await assert.rejects(f.scheduler.setControl(f.ai, { scope: 'workspace', resource_id: f.workspace, expected_version: 0, paused: false }, randomUUID()), denied);
  await assert.rejects(f.scheduler.requeue(f.ai, allowed.id, { expected_version: 1 }, randomUUID()), denied);
  await assert.rejects(f.scheduler.reconcile(f.ai, allowed.id, { expected_version: 1, decision: 'confirm_not_published' }, randomUUID()), denied);
}));

test('grant revocation after preparation fences the AI job before send without touching owner jobs', () => fixture(async f => {
  const item = await f.approve(); const delivery = await f.scheduler.schedule(f.ai, item.approval.id, item.request, randomUUID());
  await f.enable(); f.clock.value = f.at;
  const claim = await f.scheduler.claim(randomUUID()); assert.ok(claim); assert.equal(claim.owner.userId, f.owner);
  assert.equal(await f.scheduler.savePreparation(claim, 'ready'), true);
  await f.delegation.revokeGrant(f.principal, f.grant.id, { expected_version: f.grant.version });
  assert.equal(await f.scheduler.beginSend(claim), null);
  const result = await f.scheduler.get(f.principal, delivery.id); assert.equal(result.status, 'blocked'); assert.equal(result.attempts.length, 0);
  assert.equal((await f.pool.query('SELECT done,claim_token FROM jobs WHERE delivery_id=$1', [delivery.id])).rows[0].done, true);
  const ownerJob = await f.delivery('success', 1); f.clock.value = new Date(f.at.getTime() + 60000);
  assert.equal(await new MockWorker(f.pool, { scheduler: f.scheduler }).runOnce(), true);
  assert.equal((await f.scheduler.get(f.principal, ownerJob.delivery.id)).status, 'published');
}));

test('credential natural expiry is revalidated at worker boundary without a mutation trigger', () => fixture(async f => {
  const item = await f.approve();
  const expires = new Date(Date.now() + 3000).toISOString();
  const credential = await f.delegation.issueCredential(f.principal, f.identity.id, { expires_at: expires });
  const ai = { ...f.ai, credentialId: credential.id };
  const delivery = await f.scheduler.schedule(ai, item.approval.id, item.request, randomUUID());
  await f.enable(); f.clock.value = f.at;
  const claim = await f.scheduler.claim(randomUUID()); assert.ok(claim); await f.scheduler.savePreparation(claim, 'ready');
  await delay(Math.max(0, Date.parse(expires) - Date.now()) + 25);
  assert.equal((await f.scheduler.get(f.principal, delivery.id)).status, 'preparing');
  assert.equal(await f.scheduler.beginSend(claim), null);
  const result = await f.scheduler.get(f.principal, delivery.id); assert.equal(result.status, 'blocked'); assert.equal(result.reason, 'ai_delegation_unavailable'); assert.equal(result.attempts.length, 0);
}));

test('worker checks the recorded grant and cannot substitute another valid grant after natural expiry', () => fixture(async f => {
  const item = await f.approve();
  const disabled = await f.delegation.setGrantEnabled(f.principal, f.grant.id, { expected_version: f.grant.version, enabled: false });
  const expires = new Date(Date.now() + 3000).toISOString();
  const pending = await f.delegation.createGrant(f.principal, { principal_id: f.identity.id, brand_id: f.brand, capabilities: ['schedule:approved'], account_ids: [f.account.id], expires_at: expires });
  const short = await f.delegation.setGrantEnabled(f.principal, pending.id, { expected_version: pending.version, enabled: true });
  const delivery = await f.scheduler.schedule(f.ai, item.approval.id, item.request, randomUUID()); assert.equal(delivery.access_grant_id, short.id);
  await f.delegation.setGrantEnabled(f.principal, f.grant.id, { expected_version: disabled.version, enabled: true });
  await f.enable(); f.clock.value = f.at;
  const claim = await f.scheduler.claim(randomUUID()); assert.ok(claim); await f.scheduler.savePreparation(claim, 'ready');
  await delay(Math.max(0, Date.parse(expires) - Date.now()) + 25);
  assert.equal((await f.scheduler.get(f.principal, delivery.id)).status, 'preparing');
  assert.equal(await f.scheduler.beginSend(claim), null);
  const result = await f.scheduler.get(f.principal, delivery.id); assert.equal(result.status, 'blocked'); assert.equal(result.reason, 'ai_delegation_unavailable'); assert.equal(result.attempts.length, 0);
}));

test('revoking AI access after send preserves ambiguity and never permits a replacement delivery', () => fixture(async f => {
  const item = await f.approve(); const delivery = await f.scheduler.schedule(f.ai, item.approval.id, item.request, randomUUID());
  await f.enable(); f.clock.value = f.at;
  const claim = await f.scheduler.claim(randomUUID()); assert.ok(claim); await f.scheduler.savePreparation(claim, 'ready');
  const attempt = await f.scheduler.beginSend(claim); assert.ok(attempt);
  await f.delegation.revokeGrant(f.principal, f.grant.id, { expected_version: f.grant.version });
  assert.equal((await f.scheduler.get(f.principal, delivery.id)).status, 'publishing');
  await f.scheduler.complete(claim, attempt.id, { outcome: 'ambiguous', reason: 'mock_publish_timeout' });
  assert.equal((await f.scheduler.get(f.principal, delivery.id)).status, 'needs_review');
  const approval = await f.editorial.approve(f.principal, item.content.id, { expected_version: 1, provider: 'threads', account_id: f.account.id, local_time: new Date(f.at.getTime() + 60000).toISOString().slice(0, 16), timezone: 'UTC', reviewed_snapshot: true }, randomUUID());
  await assert.rejects(f.scheduler.schedule(f.principal, approval.id, { ...item.request, expected_approval_version: approval.approval_version, expected_snapshot_hash: approval.snapshot_hash }, randomUUID()), code('previous_delivery_unresolved'));
}));
