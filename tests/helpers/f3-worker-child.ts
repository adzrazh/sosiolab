import { createPool } from '../../packages/database/index.js';
import { SchedulerService } from '../../packages/domain/scheduler.js';
import { MockWorker, type WorkerStage } from '../../apps/worker/runtime.js';

// This entry point belongs only to process tests. The shipped worker CLI has no
// clock overrides or fault flags. The helper refuses any non-test database/schema.
interface Run { connection: string; now: string; fault?: WorkerStage }
process.once('message', (input: Run) => { void run(input); });
async function run(input: Run) {
  let pool: ReturnType<typeof createPool> | undefined;
  try {
    const url = new URL(input.connection);
    if (!process.send || url.hostname !== '127.0.0.1' || url.port !== '55439' || url.pathname !== '/sosiolab_test' || !/^-c search_path=test_scheduler_[a-f0-9]{32}$/.test(url.searchParams.get('options') ?? '') || !Number.isFinite(Date.parse(input.now))) throw new Error('Invalid test context.');
    pool = createPool(input.connection);
    const scheduler = new SchedulerService(pool, { now: () => new Date(input.now) });
    const worker = new MockWorker(pool, { scheduler, heartbeatIntervalMs: 50, onStage: async (stage, claim) => {
      if (input.fault === stage) {
        process.send?.({ kind: 'stage', stage, delivery_id: claim.delivery_id });
        await new Promise<void>(() => { /* Parent terminates this actual process. */ });
      }
    } });
    await worker.run(new AbortController().signal, true);
    process.send({ kind: 'done' });
  } catch {
    process.send?.({ kind: 'failed' }); process.exitCode = 1;
  } finally {
    await pool?.end(); if (process.connected) process.disconnect();
  }
}
