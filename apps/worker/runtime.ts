import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { DomainError } from '../../packages/domain/index.js';
import { MediaService } from '../../packages/domain/media.js';
import { SchedulerService } from '../../packages/domain/scheduler.js';
import type { PreparationFailure, WorkerClaim } from '../../packages/domain/scheduler-types.js';
import { fetchMockPermalink, prepareMock, publishMock } from '../../packages/providers/mock.js';

export type WorkerStage = 'claimed' | 'prepared' | 'before_send' | 'send_started' | 'effect_committed' | 'result_committed';
export interface WorkerEvent {
  event: 'started' | 'stopped' | 'idle' | 'processed' | 'cycle_failed' | 'lease_lost';
  worker_id: string;
  delivery_id?: string;
}
export interface MockWorkerOptions {
  workerId?: string;
  mediaRoot?: string;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  scheduler?: SchedulerService;
  onEvent?: (event: WorkerEvent) => void;
  /** Trusted in-process test seam, never populated from HTTP or CLI/environment. */
  onStage?: (stage: WorkerStage, claim: WorkerClaim) => Promise<void>;
}

function interval(value: number | undefined, fallback: number, minimum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > 60000) throw new Error('Interval worker tidak valid.');
  return value;
}

/** Orchestration only: every state transition and gate remains in SchedulerService. */
export class MockWorker {
  readonly workerId: string;
  private readonly scheduler: SchedulerService;
  private readonly media: MediaService;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private current: WorkerClaim | null = null;
  private leaseLost = false;
  private heartbeatBusy = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(pool: Pool, private readonly options: MockWorkerOptions = {}) {
    this.workerId = options.workerId ?? randomUUID();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(this.workerId)) throw new Error('Identitas worker tidak valid.');
    this.scheduler = options.scheduler ?? new SchedulerService(pool);
    this.media = new MediaService(pool, options.mediaRoot ?? resolve('.local/media'));
    this.pollIntervalMs = interval(options.pollIntervalMs, 1000, 10);
    this.heartbeatIntervalMs = interval(options.heartbeatIntervalMs, 5000, 25);
  }

  private emit(event: WorkerEvent['event'], deliveryId?: string): void {
    this.options.onEvent?.({ event, worker_id: this.workerId, ...(deliveryId ? { delivery_id: deliveryId } : {}) });
  }
  private async stage(stage: WorkerStage, claim: WorkerClaim): Promise<void> {
    await this.options.onStage?.(stage, claim);
  }
  private async renew(): Promise<void> {
    if (this.heartbeatBusy) return;
    this.heartbeatBusy = true;
    try {
      const claim = this.current;
      if (claim && !await this.scheduler.heartbeat(claim)) {
        this.leaseLost = true;
        this.emit('lease_lost', claim.delivery_id);
      }
      await this.scheduler.workerHeartbeat(this.workerId, claim ? 'working' : 'idle', claim?.delivery_id);
    } catch {
      // Loss of DB connectivity never licenses a send with an unverified lease.
      this.leaseLost = true;
      this.emit('cycle_failed', this.current?.delivery_id);
    } finally { this.heartbeatBusy = false; }
  }

  private async validateMedia(claim: WorkerClaim): Promise<PreparationFailure | null> {
    for (const expected of claim.assets) {
      try {
        const { asset, bytes } = await this.media.read(claim.owner, expected.id);
        if (asset.brand_id !== claim.delivery.brand_id || asset.checksum !== expected.checksum || bytes.length !== expected.bytes) {
          return { kind: 'permanent', reason: 'media_checksum_mismatch' };
        }
      } catch { return { kind: 'permanent', reason: 'media_unavailable' }; }
    }
    return null;
  }

  async runOnce(): Promise<boolean> {
    await this.scheduler.recoverExpired();
    const claim = await this.scheduler.claim(this.workerId);
    if (!claim) return false;
    this.current = claim;
    this.leaseLost = false;
    let attemptId: string | null = null;
    try {
      await this.scheduler.workerHeartbeat(this.workerId, 'working', claim.delivery_id);
      await this.stage('claimed', claim);
      if (this.leaseLost || !await this.scheduler.savePreparation(claim, 'validation')) return true;
      const mediaFailure = await this.validateMedia(claim);
      if (mediaFailure) {
        await this.scheduler.preparationFailed(claim, mediaFailure);
        return true;
      }
      const prepared = await prepareMock({ behavior: claim.delivery.scenario, preparation_failures: claim.delivery.preparation_failures, container_id: claim.delivery.preparation_container_id });
      if (prepared.outcome !== 'ready') {
        await this.scheduler.preparationFailed(claim, prepared.outcome === 'failed'
          ? { kind: 'permanent', reason: 'mock_prepare_rejected' }
          : prepared.reason === 'mock_rate_limited'
            ? { kind: 'rate_limit', reason: 'mock_rate_limit', retry_after_seconds: prepared.retry_after_seconds }
            : { kind: 'retryable', reason: 'mock_prepare_retry' });
        return true;
      }
      for (const next of ['upload', 'processing', 'ready'] as const) {
        if (this.leaseLost || !await this.scheduler.savePreparation(claim, next, prepared.container_id)) return true;
      }
      await this.stage('prepared', claim);
      await this.stage('before_send', claim);
      if (this.leaseLost) return true;
      const finalMediaFailure = await this.validateMedia(claim);
      if (finalMediaFailure) {
        await this.scheduler.preparationFailed(claim, finalMediaFailure);
        return true;
      }
      const attempt = await this.scheduler.beginSend(claim);
      if (!attempt) return true;
      attemptId = attempt.id;
      await this.stage('send_started', claim);
      const result = await publishMock(claim.delivery.scenario, claim, async active => {
        const receipt = await this.scheduler.recordMockEffect(active, attempt.id);
        await this.stage('effect_committed', active);
        return receipt;
      });
      if (result.outcome === 'published') {
        const permalink = await fetchMockPermalink(claim.delivery.scenario);
        await this.scheduler.complete(claim, attempt.id, { ...result, permalink_status: permalink.outcome === 'unavailable' ? 'unavailable' : 'not_supported' });
      } else await this.scheduler.complete(claim, attempt.id, result);
      await this.stage('result_committed', claim);
      this.emit('processed', claim.delivery_id);
      return true;
    } catch (error) {
      // A known send boundary may have an effect even when storing its result
      // failed. Best effort marks it ambiguous; a DB outage leaves it for lease
      // recovery, never a preparation retry or another send.
      if (attemptId) {
        try { await this.scheduler.complete(claim, attemptId, { outcome: 'ambiguous', reason: 'result_unavailable' }); }
        catch { /* Expired claim/database outage is recovered durably later. */ }
      }
      if (!(error instanceof DomainError && error.code === 'lease_lost')) this.emit('cycle_failed', claim.delivery_id);
      return true;
    } finally {
      this.current = null;
      try { await this.scheduler.workerHeartbeat(this.workerId, 'idle'); }
      catch { this.emit('cycle_failed'); }
    }
  }

  async run(signal: AbortSignal, once = false): Promise<void> {
    await this.scheduler.workerHeartbeat(this.workerId, 'idle');
    this.emit('started');
    this.timer = setInterval(() => { void this.renew(); }, this.heartbeatIntervalMs);
    this.timer.unref();
    try {
      do {
        if (signal.aborted) break;
        try {
          const processed = await this.runOnce();
          if (!processed) this.emit('idle');
        } catch { this.emit('cycle_failed'); }
        if (once || signal.aborted) break;
        await new Promise<void>(done => {
          const timeout = setTimeout(finish, this.pollIntervalMs);
          function finish() { clearTimeout(timeout); signal.removeEventListener('abort', finish); done(); }
          signal.addEventListener('abort', finish, { once: true });
          if (signal.aborted) finish();
        });
      } while (!signal.aborted);
    } finally {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      while (this.heartbeatBusy) await new Promise<void>(done => setTimeout(done, 10));
      await this.scheduler.workerHeartbeat(this.workerId, 'stopped');
      this.emit('stopped');
    }
  }
}
