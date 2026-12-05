import type { Provider, SnapshotAsset } from './editorial-types.js';

export const simulationScenarios = ['success', 'prepare_retry_once', 'prepare_always_fail', 'prepare_rejected', 'rate_limit_once', 'publish_timeout', 'publish_rejected', 'permalink_failure'] as const;
export type SimulationScenario = typeof simulationScenarios[number];
export type DeliveryStatus = 'scheduled' | 'preparing' | 'retry_wait' | 'publishing' | 'published' | 'blocked' | 'needs_review' | 'failed' | 'cancelled';
export type PreparationStage = 'validation' | 'upload' | 'processing' | 'ready';
export interface ScheduleInput {
  expected_approval_version: number;
  expected_revision: number;
  expected_snapshot_hash: string;
  expected_binding_version: number;
  scenario?: SimulationScenario;
}
export interface AttemptDTO {
  id: string; attempt_no: number; send_started_at: string; request_deadline_at: string;
  completed_at: string | null; outcome: 'published' | 'rejected' | 'ambiguous' | null;
  reason: string | null; remote_id: string | null;
}
export interface DeliveryEventDTO { id: string; event: string; stage: PreparationStage | null; reason: string | null; created_at: string }
export interface DeliveryDTO {
  id: string; brand_id: string; content_id: string; revision_id: string; approval_id: string;
  account_id: string; provider: Provider; provider_account_id: string; binding_version: number;
  title: string; account_display_name: string; snapshot_hash: string; approval_version: number;
  scheduled_by_type: 'owner' | 'ai'; scheduled_by_principal_id: string | null;
  access_grant_id: string | null; access_grant_version: number | null;
  local_time: string; timezone: string; scheduled_at: string; late_grace_seconds: 900;
  is_mock: boolean; scenario: SimulationScenario; status: DeliveryStatus; stage: PreparationStage;
  preparation_container_id: string | null;
  reason: string | null; version: number; preparation_failures: number; next_attempt_at: string | null;
  cancel_requested_at: string | null; remote_id: string | null; permalink_status: 'not_supported' | 'unavailable' | null;
  publication?:{reported_remote_id:string;permalink:string|null;verified_at:string|null};
  created_at: string; updated_at: string; attempts: AttemptDTO[]; events: DeliveryEventDTO[];
}
export interface ControlDTO {
  scope: 'workspace' | 'brand' | 'account'; resource_id: string; brand_id: string | null;
  name: string; paused: boolean; emergency_stop: boolean; version: number; cooldown_until: string | null;
}
export interface ControlInput {
  scope: ControlDTO['scope']; resource_id: string; expected_version: number; paused: boolean; emergency_stop?: boolean;
}
export interface WorkerDTO { worker_id: string; last_heartbeat_at: string; state: 'idle' | 'working' | 'stopped'; current_delivery_id: string | null }
export interface SchedulerHealth {
  is_mock: boolean; live_publishing_paused: boolean; server_time: string;
  counts: Partial<Record<DeliveryStatus, number>>; oldest_due_at: string | null;
  workers: WorkerDTO[]; controls: ControlDTO[];
}
export interface WorkerClaim {
  job_id: string; delivery_id: string; token: string; worker_id: string; lease_until: string;
  delivery: DeliveryDTO; snapshot: Record<string, unknown>; assets: SnapshotAsset[];
  owner: { type: 'owner'; userId: string; workspaceId: string };
}
export interface MockReceiptDTO { id: string; remote_id: string; created_at: string; attempt_id: string }
export type PublishResult =
  | { outcome: 'published'; remote_id: string; permalink_status?: 'not_supported' | 'unavailable' }
  | { outcome: 'rejected' | 'ambiguous'; reason: 'mock_publish_rejected' | 'mock_publish_timeout' | 'worker_interrupted' | 'result_unavailable' | 'threads_publish_rejected' | 'threads_publish_uncertain' | 'instagram_publish_rejected' | 'instagram_publish_uncertain' | 'facebook_publish_rejected' | 'facebook_publish_uncertain' };
export interface PreparationFailure {
  kind: 'retryable' | 'rate_limit' | 'permanent';
  reason: 'mock_prepare_retry' | 'mock_prepare_rejected' | 'mock_rate_limit' | 'media_unavailable' | 'media_checksum_mismatch' | 'threads_prepare_retry' | 'threads_prepare_rejected' | 'threads_rate_limit' | 'threads_credential_unavailable' | 'instagram_prepare_retry' | 'instagram_prepare_rejected' | 'instagram_rate_limit' | 'instagram_credential_unavailable' | 'facebook_prepare_retry' | 'facebook_prepare_rejected' | 'facebook_rate_limit' | 'facebook_credential_unavailable';
  retry_after_seconds?: number;
}
