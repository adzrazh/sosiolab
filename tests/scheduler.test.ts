import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { MockWorker } from '../apps/worker/runtime.js';
import { SchedulerService } from '../packages/domain/scheduler.js';
import { DomainError } from '../packages/domain/index.js';
import { MediaService } from '../packages/domain/media.js';
import { schedulerFixture } from './scheduler-fixture.js';

const code = (value: string) => (error: unknown) => error instanceof DomainError && error.code === value;
type Fixture = Awaited<ReturnType<typeof schedulerFixture>>;
async function fixture(action: (f: Fixture) => Promise<void>) { const f = await schedulerFixture(); try { await action(f); } finally { await f.close(); } }
const worker = (f: Fixture) => new MockWorker(f.pool, { scheduler: f.scheduler });
async function ready(f: Fixture) { const claim = await f.scheduler.claim(randomUUID()); assert.ok(claim); await f.scheduler.savePreparation(claim, 'ready', `mock-container:${randomUUID()}`); return claim; }
async function removeMediaFixture(storage: string) {
  const absolute = resolve(storage);
  if (!absolute.startsWith(resolve('.local') + sep) || !basename(absolute).startsWith('test-worker-media-')) throw new Error('Unexpected media test cleanup target.');
  await rm(absolute, { recursive: true, force: true });
}

test('mock defaults are paused, all three scopes are required and no effect starts early', () => fixture(async f => {
  const item = await f.delivery();
  assert.ok((await f.scheduler.getControls(f.principal)).every(c => c.paused && c.version === 0));
  await f.enable(); assert.equal(await f.scheduler.claim(randomUUID()), null);
  f.clock.value = f.at; await f.control('account', f.account.id, true);
  assert.equal(await f.scheduler.claim(randomUUID()), null);
  await f.control('account', f.account.id, false); await f.control('workspace', f.workspace, true, true);
  assert.equal(await f.scheduler.claim(randomUUID()), null);
  await assert.rejects(f.control('workspace', f.workspace, false, true), code('payload_invalid'));
  await f.control('workspace', f.workspace, true, false); await f.control('workspace', f.workspace, false);
  assert.equal(await worker(f).runOnce(), true);
  const result = await f.scheduler.get(f.principal, item.delivery.id);
  assert.equal(result.status, 'published'); assert.equal(result.attempts.length, 1); assert.match(result.remote_id!, /^mock:/);
  assert.equal(await worker(f).runOnce(), false);
}));

test('two claimers get one lease and stale claim tokens cannot alter a completed delivery', () => fixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const claims = await Promise.all([f.scheduler.claim(randomUUID()), f.scheduler.claim(randomUUID())]);
  assert.equal(claims.filter(Boolean).length, 1); const claim = claims.find(Boolean)!;
  await f.scheduler.savePreparation(claim, 'ready'); const attempt = await f.scheduler.beginSend(claim); assert.ok(attempt);
  const receipt = await f.scheduler.recordMockEffect(claim, attempt.id);
  assert.equal(await f.scheduler.complete(claim, attempt.id, { outcome: 'published', remote_id: receipt.remote_id }), true);
  assert.equal(await f.scheduler.complete(claim, attempt.id, { outcome: 'ambiguous', reason: 'result_unavailable' }), false);
  assert.equal(await f.scheduler.heartbeat(claim), false);
  assert.equal((await f.scheduler.get(f.principal, item.delivery.id)).status, 'published');
  await assert.rejects(f.pool.query("UPDATE deliveries SET status='scheduled',remote_id=NULL WHERE id=$1", [item.delivery.id]), /terminal delivery/);
  await assert.rejects(f.pool.query('UPDATE publish_attempts SET claim_token=$1 WHERE id=$2', [randomUUID(), attempt.id]), /immutable/);
  await assert.rejects(f.pool.query('DELETE FROM mock_receipts WHERE id=$1', [receipt.id]), /immutable/);
}));

test('expired preparation lease preserves container, rotates fencing token and rejects stale writes', () => fixture(async f => {
  await f.delivery(); await f.enable(); f.clock.value = f.at;
  const first = await f.scheduler.claim(randomUUID()); assert.ok(first);
  const container = `mock-container:${randomUUID()}`;
  await f.scheduler.savePreparation(first, 'processing', container);
  f.clock.value = new Date(f.at.getTime() + 121000);
  assert.equal(await f.scheduler.recoverExpired(), 1);
  const second = await f.scheduler.claim(randomUUID()); assert.ok(second); assert.notEqual(first.token, second.token);
  assert.equal(second.delivery.preparation_container_id, container);
  assert.equal(await f.scheduler.heartbeat(first), false); assert.equal(await f.scheduler.savePreparation(first, 'ready'), false); assert.equal(await f.scheduler.beginSend(first), null);
  await f.scheduler.savePreparation(second, 'ready', container); const attempt = await f.scheduler.beginSend(second); assert.ok(attempt);
  const receipt = await f.scheduler.recordMockEffect(second, attempt.id);
  await f.scheduler.complete(second, attempt.id, { outcome: 'published', remote_id: receipt.remote_id });
  assert.equal((await f.pool.query('SELECT id FROM publish_attempts')).rowCount, 1);
}));

test('outage beyond 15 minute grace marks backlog for review without catch-up effects', () => fixture(async f => {
  const first = await f.delivery('success', 0), second = await f.delivery('success', 1, f.secondAccount.id);
  await f.enable(); f.clock.value = new Date(f.at.getTime() + 17 * 60000);
  assert.equal(await worker(f).runOnce(), true); assert.equal(await worker(f).runOnce(), true);
  for (const item of [first, second]) assert.equal((await f.scheduler.get(f.principal, item.delivery.id)).status, 'needs_review');
  assert.equal((await f.pool.query('SELECT id FROM publish_attempts')).rowCount, 0); assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 0);
  const current = await f.scheduler.get(f.principal, first.delivery.id);
  await assert.rejects(f.scheduler.requeue(f.principal, current.id, { expected_version: current.version }, randomUUID()), code('state_conflict'));
}));

test('cancel during preparation prevents send; pause immediately before boundary holds work until resumed', () => fixture(async f => {
  const cancelled = await f.delivery('success', 0), paused = await f.delivery('success', 1);
  await f.enable(); f.clock.value = f.at;
  const cancellationWorker = new MockWorker(f.pool, { scheduler: f.scheduler, onStage: async (stage, claim) => {
    if (stage === 'prepared') { const current = await f.scheduler.get(f.principal, claim.delivery_id); await f.scheduler.cancel(f.principal, claim.delivery_id, { expected_version: current.version }, randomUUID()); }
  } });
  await cancellationWorker.runOnce(); assert.equal((await f.scheduler.get(f.principal, cancelled.delivery.id)).status, 'cancelled');
  f.clock.value = new Date(f.at.getTime() + 60000);
  const pauseWorker = new MockWorker(f.pool, { scheduler: f.scheduler, onStage: async stage => { if (stage === 'prepared') await f.control('account', f.account.id, true); } });
  await pauseWorker.runOnce(); const held = await f.scheduler.get(f.principal, paused.delivery.id);
  assert.equal(held.status, 'preparing'); assert.equal(held.reason, 'mock_account_paused'); assert.equal(held.attempts.length, 0);
  await f.control('account', f.account.id, false); f.clock.value = new Date(f.clock.value.getTime() + 6000);
  await worker(f).runOnce(); assert.equal((await f.scheduler.get(f.principal, paused.delivery.id)).status, 'published');
}));

test('cancel after send is only requested and cannot erase a successful mock effect', () => fixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const inFlight = new MockWorker(f.pool, { scheduler: f.scheduler, onStage: async (stage, claim) => {
    if (stage === 'send_started') { const current = await f.scheduler.get(f.principal, claim.delivery_id); const result = await f.scheduler.cancel(f.principal, current.id, { expected_version: current.version }, randomUUID()); assert.equal(result.status, 'publishing'); }
  } });
  await inFlight.runOnce(); const result = await f.scheduler.get(f.principal, item.delivery.id);
  assert.equal(result.status, 'published'); assert.ok(result.cancel_requested_at); assert.equal(result.attempts.length, 1);
}));

test('editing content or profile invalidates pending work immediately and fences a prepared worker', () => fixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const claim = await ready(f);
  await f.editorial.reviseContent(f.principal, item.content.id, { ...item.input, expected_version: 1, title: 'Revisi pengganti' }, randomUUID());
  const blocked = await f.scheduler.get(f.principal, item.delivery.id);
  assert.equal(blocked.status, 'blocked'); assert.equal(blocked.reason, 'approval_invalidated');
  assert.equal(await f.scheduler.beginSend(claim), null);
  await assert.rejects(f.scheduler.requeue(f.principal, blocked.id, { expected_version: blocked.version }, randomUUID()), code('approval_invalidated'));
  const next = await f.delivery('success', 2);
  await f.editorial.saveProfile(f.principal, f.brand, { expected_version: 1, data: { ...f.profile.data, voice: 'Profil berubah.' } }, randomUUID());
  assert.equal((await f.scheduler.get(f.principal, next.delivery.id)).status, 'blocked');
}));

test('five safe preparation failures stop permanently with backoff and no publish attempt', () => fixture(async f => {
  const item = await f.delivery('prepare_always_fail'); await f.enable(); f.clock.value = f.at;
  for (let count = 1; count <= 5; count++) {
    await worker(f).runOnce(); const result = await f.scheduler.get(f.principal, item.delivery.id);
    assert.equal(result.preparation_failures, count); assert.equal(result.attempts.length, 0);
    if (count < 5) { assert.equal(result.status, 'retry_wait'); assert.ok(Date.parse(result.next_attempt_at!) - f.clock.value.getTime() >= 5000 * 2 ** (count - 1)); f.clock.value = new Date(result.next_attempt_at!); }
    else { assert.equal(result.status, 'failed'); assert.equal(result.reason, 'preparation_retry_exhausted'); }
  }
  assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 0);
}));

test('retry once recovers safely; account Retry-After does not block a healthy account', () => fixture(async f => {
  const retry = await f.delivery('prepare_retry_once', 0), limited = await f.delivery('rate_limit_once', 1), healthy = await f.delivery('success', 1, f.secondAccount.id);
  await f.enable(); f.clock.value = f.at; await worker(f).runOnce();
  const waiting = await f.scheduler.get(f.principal, retry.delivery.id); f.clock.value = new Date(waiting.next_attempt_at!); await worker(f).runOnce();
  assert.equal((await f.scheduler.get(f.principal, retry.delivery.id)).status, 'published');
  f.clock.value = new Date(f.at.getTime() + 60000); await worker(f).runOnce(); await worker(f).runOnce();
  const limit = await f.scheduler.get(f.principal, limited.delivery.id);
  assert.equal(limit.status, 'retry_wait'); assert.ok(Date.parse(limit.next_attempt_at!) >= f.clock.value.getTime() + 60000);
  assert.equal((await f.scheduler.get(f.principal, healthy.delivery.id)).status, 'published');
  assert.equal(await worker(f).runOnce(), false);
  f.clock.value = new Date(limit.next_attempt_at!); await worker(f).runOnce(); assert.equal((await f.scheduler.get(f.principal, limited.delivery.id)).status, 'published');
}));

test('ambiguous effect is never retried or replaced; matching receipt reconciles exactly the stored result', () => fixture(async f => {
  const item = await f.delivery('publish_timeout'); await f.enable(); f.clock.value = f.at; await worker(f).runOnce();
  const review = await f.scheduler.get(f.principal, item.delivery.id);
  assert.equal(review.status, 'needs_review'); assert.equal(review.attempts[0].outcome, 'ambiguous');
  assert.equal(await worker(f).runOnce(), false); assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 1);
  await assert.rejects(f.scheduler.requeue(f.principal, review.id, { expected_version: review.version }, randomUUID()), code('state_conflict'));
  const newApproval = await f.editorial.approve(f.principal, item.content.id, { expected_version: 1, provider: 'threads', account_id: f.account.id, local_time: new Date(f.at.getTime() + 3600000).toISOString().slice(0, 16), timezone: 'UTC', reviewed_snapshot: true }, randomUUID());
  await assert.rejects(f.scheduler.schedule(f.principal, newApproval.id, { ...item.request, expected_approval_version: newApproval.approval_version, expected_snapshot_hash: newApproval.snapshot_hash }, randomUUID()), code('previous_delivery_unresolved'));
  const key = randomUUID(), input = { expected_version: review.version, decision: 'check_mock_receipt' };
  const reconciled = await f.scheduler.reconcile(f.principal, review.id, input, key);
  assert.equal(reconciled.status, 'published'); assert.equal((await f.scheduler.reconcile(f.principal, review.id, input, key)).remote_id, reconciled.remote_id);
  assert.equal((await f.pool.query('SELECT id FROM publish_attempts')).rowCount, 1);
}));

test('permalink failure preserves successful receipt and result database failure becomes needs_review', () => fixture(async f => {
  const first = await f.delivery('permalink_failure', 0), second = await f.delivery('success', 1); await f.enable(); f.clock.value = f.at; await worker(f).runOnce();
  const published = await f.scheduler.get(f.principal, first.delivery.id); assert.equal(published.status, 'published'); assert.equal(published.permalink_status, 'unavailable');
  await f.pool.query("CREATE FUNCTION fail_mock_result() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='published' THEN RAISE EXCEPTION 'fixture result unavailable'; END IF; RETURN NEW; END $$");
  await f.pool.query('CREATE TRIGGER fixture_result_failure BEFORE UPDATE ON deliveries FOR EACH ROW EXECUTE FUNCTION fail_mock_result()');
  f.clock.value = new Date(f.at.getTime() + 60000); await worker(f).runOnce();
  const review = await f.scheduler.get(f.principal, second.delivery.id); assert.equal(review.status, 'needs_review'); assert.equal(review.reason, 'result_unavailable');
  assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 2); assert.equal(await worker(f).runOnce(), false);
}));

test('expired send becomes review; proof of no effect waits for deadline and cannot authorize another send', () => fixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const short = new SchedulerService(f.pool, { now: () => f.clock.value, leaseSeconds: 1 });
  const claim = await short.claim(randomUUID()); assert.ok(claim); await short.savePreparation(claim, 'ready'); const attempt = await short.beginSend(claim); assert.ok(attempt);
  f.clock.value = new Date(f.at.getTime() + 2000); await short.recoverExpired();
  const review = await f.scheduler.get(f.principal, item.delivery.id); assert.equal(review.status, 'needs_review');
  await assert.rejects(f.scheduler.reconcile(f.principal, review.id, { expected_version: review.version, decision: 'confirm_not_published' }, randomUUID()), code('request_may_be_in_flight'));
  f.clock.value = new Date(f.at.getTime() + 16000);
  const absent = await f.scheduler.reconcile(f.principal, review.id, { expected_version: review.version, decision: 'confirm_not_published' }, randomUUID()); assert.equal(absent.status, 'failed');
  await assert.rejects(short.recordMockEffect(claim, attempt.id), code('lease_lost')); assert.equal(await short.complete(claim, attempt.id, { outcome: 'ambiguous', reason: 'worker_interrupted' }), false);
}));

test('scoped schedule rejects stale binding/hash, collisions, AI and forged controls; DB snapshot is immutable', () => fixture(async f => {
  const first = await f.delivery('success', 0), collision = await f.approve(0);
  await assert.rejects(f.scheduler.schedule(f.principal, collision.approval.id, collision.request, randomUUID()), code('schedule_conflict'));
  const second = await f.approve(1);
  await assert.rejects(f.scheduler.schedule(f.principal, second.approval.id, { ...second.request, expected_binding_version: 2 }, randomUUID()), code('snapshot_changed'));
  await assert.rejects(f.scheduler.schedule({ type: 'ai', principalId: randomUUID(), workspaceId: f.workspace }, second.approval.id, second.request, randomUUID()), code('delegation_denied'));
  await assert.rejects(f.pool.query('UPDATE deliveries SET account_id=$1 WHERE id=$2', [f.secondAccount.id, first.delivery.id]), /immutable/);
  await assert.rejects(f.pool.query('UPDATE deliveries SET is_mock=false WHERE id=$1', [first.delivery.id]));
  await f.scheduler.workerHeartbeat(randomUUID(), 'stopped'); const health = await f.scheduler.health(f.principal); assert.equal(health.workers[0].state, 'stopped');
}));

test('worker rechecks actual private media bytes immediately before the send boundary', () => fixture(async f => {
  const storage = await mkdtemp(resolve('.local', 'test-worker-media-'));
  try {
    const media = new MediaService(f.pool, storage);
    const bytes = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#7766dd' } }).png().toBuffer();
    const asset = await media.upload(f.principal, f.brand, { filename: 'fixture.png', rights_note: 'Gambar fixture milik sendiri.', bytes }, randomUUID());
    const account = await f.editorial.createMockAccount(f.principal, f.brand, { provider: 'instagram', display_name: 'Private image mock' }, randomUUID());
    const content = await f.editorial.createContent(f.principal, f.brand, { title: 'Checksum sebelum send', brief: 'Uji byte privat.', profile_revision_id: f.profile.id, sources: [{ url: 'https://example.invalid/', note: 'Fixture saja.', checked_at: new Date().toISOString().slice(0, 10) }], variants: [{ provider: 'instagram', format: 'image', text: 'Gambar fixture.', asset_ids: [asset.id], alt_text: 'Bidang ungu.' }] }, randomUUID());
    const approval = await f.editorial.approve(f.principal, content.id, { expected_version: 1, provider: 'instagram', account_id: account.id, local_time: f.at.toISOString().slice(0, 16), timezone: 'UTC', reviewed_snapshot: true }, randomUUID());
    const item = await f.scheduler.schedule(f.principal, approval.id, { expected_approval_version: approval.approval_version, expected_revision: 1, expected_snapshot_hash: approval.snapshot_hash, expected_binding_version: 1 }, randomUUID());
    await f.enable(); f.clock.value = f.at;
    const changed = new MockWorker(f.pool, { scheduler: f.scheduler, mediaRoot: storage, onStage: async stage => {
      if (stage === 'before_send') await writeFile(resolve(storage, f.workspace, f.brand, `${asset.id}.webp`), Buffer.from('corrupt-fixture'));
    } });
    await changed.runOnce(); const result = await f.scheduler.get(f.principal, item.id);
    assert.equal(result.status, 'failed'); assert.equal(result.reason, 'media_unavailable'); assert.equal(result.attempts.length, 0);
  } finally {
    await removeMediaFixture(storage);
  }
}));
