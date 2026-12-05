import { randomUUID } from 'node:crypto';
import type { SimulationScenario } from '../domain/scheduler-types.js';

/** This adapter has no network client and cannot address a social provider. */
export type MockBehavior = SimulationScenario;

export type MockPreparation =
  | { outcome: 'ready'; container_id: string }
  | { outcome: 'retry'; reason: 'mock_prepare_transient' | 'mock_rate_limited'; retry_after_seconds?: number }
  | { outcome: 'failed'; reason: 'mock_prepare_rejected' };

export type MockPublication =
  | { outcome: 'published'; remote_id: string }
  | { outcome: 'ambiguous'; reason: 'mock_publish_timeout' }
  | { outcome: 'rejected'; reason: 'mock_publish_rejected' };

export interface MockPrepareInput {
  behavior: MockBehavior;
  preparation_failures: number;
  container_id: string | null;
}

export async function prepareMock(input: MockPrepareInput): Promise<MockPreparation> {
  // Every preparation is private. Nothing here writes a publication receipt.
  if (input.behavior === 'prepare_rejected') return { outcome: 'failed', reason: 'mock_prepare_rejected' };
  if (input.behavior === 'prepare_always_fail' || (input.behavior === 'prepare_retry_once' && input.preparation_failures === 0)) {
    return { outcome: 'retry', reason: 'mock_prepare_transient' };
  }
  if (input.behavior === 'rate_limit_once' && input.preparation_failures === 0) {
    return { outcome: 'retry', reason: 'mock_rate_limited', retry_after_seconds: 60 };
  }
  return { outcome: 'ready', container_id: input.container_id ?? `mock-container:${randomUUID()}` };
}

export async function publishMock<Claim>(
  behavior: MockBehavior,
  claim: Claim,
  writeReceipt: (claim: Claim) => Promise<{ remote_id: string }>,
): Promise<MockPublication> {
  if (behavior === 'publish_rejected') return { outcome: 'rejected', reason: 'mock_publish_rejected' };
  // Deliberately commit the effect separately from the delivery result. Tests may
  // kill the process after this receipt and before a result can be persisted.
  const receipt = await writeReceipt(claim);
  if (behavior === 'publish_timeout') return { outcome: 'ambiguous', reason: 'mock_publish_timeout' };
  return { outcome: 'published', remote_id: receipt.remote_id };
}

export async function fetchMockPermalink(behavior: MockBehavior): Promise<{ outcome: 'not_applicable' | 'unavailable' }> {
  // A mock remote identifier is not a public URL. Failure here never re-sends.
  return { outcome: behavior === 'permalink_failure' ? 'unavailable' : 'not_applicable' };
}
