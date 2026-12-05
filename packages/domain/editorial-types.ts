export type Provider = 'threads' | 'instagram' | 'facebook';

export interface ProfileData {
  product_description: string;
  audience: string;
  objectives: string;
  voice: string;
  preferred_words: string;
  forbidden_words: string;
  visual_rules: string;
  cta: string;
  language: string;
  pillars: string[];
  claim_sources: string[];
  official_domains: string[];
}
export interface ProfileDTO {
  id: string;
  brand_id: string;
  version: number;
  data: ProfileData;
  created_at: string;
}
export interface SourceInput { url: string; note: string; checked_at: string }
export interface VariantInput {
  provider: Provider;
  format: 'text' | 'image' | 'video' | 'carousel';
  instagram?: {type:'post'|'reel'|'story';share_to_feed:boolean};
  text: string;
  asset_ids: string[];
  alt_text: string;
}
export interface SnapshotAsset {
  id: string;
  checksum: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  rights_note: string;
  video?: {duration:number;fps:number;codec:'h264';audio:'aac'|null;audio_bitrate?:number};
}
export interface VariantDTO extends VariantInput {
  payload_hash: string;
  assets: SnapshotAsset[];
}
export interface DraftPlanInput {
  provider: Provider;
  local_time: string;
  timezone: string;
  disambiguation?: 'reject' | 'earlier' | 'later';
  instagram?: {is_ai_generated: boolean; background?: string};
}
export interface DraftPlan extends DraftPlanInput {scheduled_at: string}
export interface ContentInput {
  editorial_mode?: 'guided' | 'direct';
  draft_plan?: DraftPlanInput | null;
  title: string;
  brief: string;
  sources: SourceInput[];
  variants: VariantInput[];
  profile_revision_id: string | null;
}
export interface RevisionDTO {
  editorial_mode?: 'guided' | 'direct';
  draft_plan?: DraftPlan | null;
  id: string;
  revision_no: number;
  title: string;
  brief: string;
  sources: SourceInput[];
  variants: VariantDTO[];
  profile_revision_id: string | null;
  created_at: string;
  created_by_type?: 'owner' | 'ai';
  created_by_principal_id?: string | null;
}
export interface MockAccountDTO {
  id: string;
  brand_id: string;
  provider: Provider;
  display_name: string;
  binding_version: number;
  is_mock: boolean;
  publishing_paused: boolean;
}
export interface ApprovalDTO {
  id: string;
  content_id: string;
  brand_id: string;
  revision_id: string;
  account_id: string;
  provider: Provider;
  local_time: string;
  timezone: string;
  scheduled_at: string;
  snapshot_hash: string;
  approval_version: number;
  snapshot: Record<string, unknown>;
  approval_mode: 'assisted';
  approved_by_type: 'operator';
  invalidated_at: string | null;
  invalidation_reason: string | null;
  created_at: string;
}
export interface ContentDTO {
  id: string;
  brand_id: string;
  version: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  revision: RevisionDTO;
  approvals: ApprovalDTO[];
}
export interface ApprovalInput {
  expected_version: number;
  provider: Provider;
  account_id: string;
  local_time: string;
  timezone: string;
  disambiguation?: 'reject' | 'earlier' | 'later';
  reviewed_snapshot: true;
  instagram_image_id?: string;
  instagram_image_ids?: string[];
  instagram_ai_generated?: boolean;
}

export interface ScheduleProposalInput {
  expected_version: number;
  provider: Provider;
  account_id: string;
  local_time: string;
  timezone: string;
  disambiguation?: 'reject' | 'earlier' | 'later';
}
export interface PreflightDTO {
  content_id: string;
  revision_id: string;
  version: number;
  account_id: string;
  provider: Provider;
  schedule: { local_time: string; timezone: string; scheduled_at: string; disambiguation: 'reject' | 'earlier' | 'later' };
  ready: boolean;
  issues: string[];
  approval_created: false;
  delivery_created: false;
}
