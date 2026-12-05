import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { WorkerStage } from '../apps/worker/runtime.js';
import { schedulerFixture } from './scheduler-fixture.js';

type Fixture = Awaited<ReturnType<typeof schedulerFixture>>;
function start(f: Fixture, fault?: WorkerStage) {
  const child = fork(fileURLToPath(new URL('./helpers/f3-worker-child.ts', import.meta.url)), [], { execPath: process.execPath, execArgv: ['--import', 'tsx'], silent: true, windowsHide: true });
  const watchdog = setTimeout(() => { child.kill('SIGKILL'); }, 15000);
  let stopped = false;
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject); child.once('exit', value => { clearTimeout(watchdog); stopped = true; resolve(value); });
  });
  const stage = new Promise<void>((resolve, reject) => {
    child.on('message', (message: { kind: string }) => { if (message.kind === 'stage') resolve(); if (message.kind === 'failed') reject(new Error('Worker process fixture failed.')); });
    child.once('exit', () => { if (fault) reject(new Error('Worker exited before requested fault stage.')); });
  });
  // Avoid a rejected unused stage promise on a child without a fault.
  void stage.catch(() => undefined);
  child.send({ connection: f.connection, now: f.clock.value.toISOString(), fault });
  return { child, exit, stage, stop: async () => { if (!stopped) child.kill('SIGKILL'); await exit; } };
}
async function withFixture(action: (f: Fixture) => Promise<void>) { const f = await schedulerFixture(); try { await action(f); } finally { await f.close(); } }

test('two actual worker processes race over one durable job and produce one attempt/receipt', { timeout: 30000 }, () => withFixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const first = start(f), second = start(f);
  try {
    assert.deepEqual(await Promise.all([first.exit, second.exit]), [0, 0]);
    assert.equal((await f.scheduler.get(f.principal, item.delivery.id)).status, 'published');
    assert.equal((await f.pool.query('SELECT id FROM publish_attempts')).rowCount, 1);
    assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 1);
  } finally { await first.stop(); await second.stop(); }
}));

test('hard crash before send restarts from durable preparation without duplicate effects', { timeout: 30000 }, () => withFixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const crashed = start(f, 'prepared');
  try {
    await crashed.stage;
    const preparing = await f.scheduler.get(f.principal, item.delivery.id); assert.equal(preparing.status, 'preparing'); assert.ok(preparing.preparation_container_id);
    assert.equal(preparing.attempts.length, 0); await crashed.stop();
    f.clock.value = new Date(f.at.getTime() + 121000);
    const restarted = start(f); try { assert.equal(await restarted.exit, 0); } finally { await restarted.stop(); }
    const result = await f.scheduler.get(f.principal, item.delivery.id);
    assert.equal(result.status, 'published'); assert.equal(result.preparation_container_id, preparing.preparation_container_id);
    assert.equal(result.attempts.length, 1); assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 1);
    assert.equal(Number((await f.pool.query('SELECT claim_generation FROM jobs')).rows[0].claim_generation), 2);
  } finally { await crashed.stop(); }
}));

test('hard crash after durable mock effect leaves needs_review across restarts, then owner reconciles receipt', { timeout: 30000 }, () => withFixture(async f => {
  const item = await f.delivery(); await f.enable(); f.clock.value = f.at;
  const crashed = start(f, 'effect_committed');
  try {
    await crashed.stage; assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 1);
    const before = await f.scheduler.get(f.principal, item.delivery.id); assert.equal(before.status, 'publishing'); assert.equal(before.attempts[0].outcome, null);
    await crashed.stop(); f.clock.value = new Date(f.at.getTime() + 121000);
    for (let count = 0; count < 2; count++) { const restarted = start(f); try { assert.equal(await restarted.exit, 0); } finally { await restarted.stop(); } }
    const review = await f.scheduler.get(f.principal, item.delivery.id); assert.equal(review.status, 'needs_review'); assert.equal(review.attempts.length, 1);
    assert.equal((await f.pool.query('SELECT id FROM mock_receipts')).rowCount, 1);
    const result = await f.scheduler.reconcile(f.principal, review.id, { expected_version: review.version, decision: 'check_mock_receipt' }, randomUUID());
    assert.equal(result.status, 'published'); assert.equal((await f.pool.query('SELECT id FROM publish_attempts')).rowCount, 1);
  } finally { await crashed.stop(); }
}));

test('empty queue process stays idle, creates no content or jobs and records a stopped heartbeat', { timeout: 30000 }, () => withFixture(async f => {
  const child = start(f);
  try {
    assert.equal(await child.exit, 0);
    assert.equal((await f.pool.query('SELECT id FROM content_items')).rowCount, 0);
    assert.equal((await f.pool.query('SELECT id FROM jobs')).rowCount, 0);
    assert.equal((await f.scheduler.health(f.principal)).workers[0].state, 'stopped');
  } finally { await child.stop(); }
}));
