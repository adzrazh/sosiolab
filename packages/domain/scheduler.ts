import {threadsMediaProofMatches,threadsVariantIssue,type ThreadsMediaService,type ThreadsPublication} from './threads-media.js';
import {instagramVariantIssue,type InstagramPublicationPlan} from './instagram-publication.js';
import {facebookReelIssue,facebookReelPlan} from './facebook-publication.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../database/index.js';
import { DomainError, type Principal } from './index.js';
import { connectionIssue } from './connection-access.js';
import type {InstagramImageService} from './instagram-images.js';
import {instagramImageTextValid,type InstagramPublication} from '../providers/instagram-publishing.js';
import { accessibleBrandIds, assertOwner, assertOwnerBrand, authorizeAccount, authorizeAI, authorizeBrand, requireResourceId } from './access.js';
import type { SnapshotAsset } from './editorial-types.js';
import { simulationScenarios, type AttemptDTO, type ControlDTO, type DeliveryDTO, type DeliveryStatus, type MockReceiptDTO, type PreparationFailure, type PreparationStage, type PublishResult, type SchedulerHealth, type WorkerClaim } from './scheduler-types.js';

type Row = Record<string, unknown>;
type Context = { delivery: Row; job: Row; brand: Row; account: Row; content: Row; approval: Row; now: Date };
export interface SchedulerOptions { now?: () => Date; leaseSeconds?: number; random?: () => number; mode?:'live'; enabled?:boolean; provider?:'threads'|'instagram'|'facebook'; instagramImages?:InstagramImageService;threadsMedia?:ThreadsMediaService;automaticScheduling?:boolean;instagramAppId?:string }
const missing = () => new DomainError(404, 'not_found', 'Resource simulasi tidak ditemukan.');
const invalid = (message = 'Data simulasi tidak valid.', code = 'payload_invalid') => new DomainError(422, code, message);
const conflict = (code = 'state_conflict', message = 'Status berubah. Muat ulang sebelum melanjutkan.') => new DomainError(409, code, message);
const terminal = ['published', 'failed', 'cancelled'];
const statuses: DeliveryStatus[] = ['scheduled', 'preparing', 'retry_wait', 'publishing', 'published', 'blocked', 'needs_review', 'failed', 'cancelled'];
const iso = (value: unknown): string => (value instanceof Date ? value : new Date(value as string)).toISOString();
const nullableIso = (value: unknown): string | null => value ? iso(value) : null;
function object(input: unknown, keys: string[]): Row {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) throw invalid('Field simulasi tidak didukung.');
  return input as Row;
}
function positive(value: unknown, zero = false): number {
  if (!Number.isSafeInteger(value) || Number(value) < (zero ? 0 : 1)) throw invalid('Versi diperlukan.', 'version_required');
  return Number(value);
}
function ownerId(principal: Principal): string {
  if (principal.type !== 'owner') throw new DomainError(403, 'forbidden', 'Akses simulasi memerlukan owner.');
  return principal.userId;
}
const actor = (principal: Principal) => ({ type: principal.type, id: principal.type === 'owner' ? principal.userId : principal.principalId });
function expected(row: Row, version: unknown) { if (row.version !== positive(version)) throw conflict('revision_changed'); }

export class SchedulerService {
  get isLive(){return this.options.mode==='live';}
  get liveProvider(){return this.options.provider??'threads';}
  private get connectionTable(){return this.liveProvider==='instagram'?'instagram_connections':'provider_connections';}
  private get activationFunction(){return this.liveProvider==='instagram'?'instagram_activation_ready':this.liveProvider==='facebook'?'facebook_scheduled_ready':'threads_activation_ready';}
  private controlSql(sql:string){return this.isLive?sql.replaceAll('mock_','live_'):sql;}
  private readonly leaseSeconds: number;
  private readonly random: () => number;
  constructor(private readonly pool: Pool, private readonly options: SchedulerOptions = {}) {
    if(options.provider!==undefined&&(!['threads','instagram','facebook'].includes(options.provider)||options.mode!=='live'))throw new Error('scheduler_provider_invalid');
    this.leaseSeconds = options.leaseSeconds ?? 120;
    if (!(this.leaseSeconds > 0 && this.leaseSeconds <= 120)) throw new Error('Invalid internal lease duration.');
    this.random = options.random ?? Math.random;
  }
  private async now(client: PoolClient): Promise<Date> {
    const result = this.options.now ? this.options.now() : (await client.query('SELECT clock_timestamp() AS value')).rows[0].value as Date;
    if (!Number.isFinite(result.getTime())) throw new Error('Invalid internal clock.');
    return result;
  }
  private async audit(client: PoolClient, d: Row, action: string, actor: { type: 'owner' | 'ai' | 'system'; id: string }, metadata: Row = {}) {
    await client.query('INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), actor.type, actor.id, d.workspace_id, d.brand_id ?? null, this.isLive?action.replace(/^mock\./,this.liveProvider+'.'):action, d.id, JSON.stringify({ is_mock: !this.isLive, ...metadata })]);
  }
  private async event(client: PoolClient, d: Row, event: string, reason: string | null = null, stage: unknown = d.stage) {
    await client.query('INSERT INTO delivery_events(id,workspace_id,brand_id,delivery_id,event,stage,reason) VALUES($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), d.workspace_id, d.brand_id, d.id, event, stage ?? null, reason]);
  }
  private async idempotent(client: PoolClient, principal: Principal, operation: string, key: unknown, input: unknown, action: () => Promise<string>): Promise<string> {
    if(this.isLive)operation=operation.replace(/^mock\./,this.liveProvider+'.');
    const identity = actor(principal);
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw invalid('Idempotency-Key 8–128 karakter diperlukan.', 'idempotency_key_required');
    const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${principal.workspaceId}:${identity.type}:${identity.id}:${operation}:${key}`]);
    const old = (await client.query('SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation=$4 AND key=$5', [principal.workspaceId, identity.type, identity.id, operation, key])).rows[0];
    if (old) {
      if (old.request_hash !== requestHash) throw conflict('idempotency_conflict', 'Kunci permintaan sudah dipakai untuk data berbeda.');
      return (old.response as { id: string }).id;
    }
    const id = await action();
    await client.query('INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)', [principal.workspaceId, identity.type, identity.id, operation, key, requestHash, JSON.stringify({ id })]);
    return id;
  }
  private async details(client: PoolClient, id: string, workspaceId?: string): Promise<DeliveryDTO> {
    const d = (await client.query(`SELECT d.*, a.display_name AS account_display_name FROM deliveries d JOIN social_accounts a ON a.workspace_id=d.workspace_id AND a.brand_id=d.brand_id AND a.id=d.account_id WHERE d.id=$1 ${workspaceId ? 'AND d.workspace_id=$2' : ''}`, workspaceId ? [id, workspaceId] : [id])).rows[0] as Row | undefined;
    if (!d||d.is_mock===this.isLive||this.isLive&&d.provider!==this.liveProvider) throw missing();
    const publication=d.provider==='instagram'&&!d.is_mock?(await client.query('SELECT remote_id AS reported_remote_id,proof,verified_at FROM instagram_publish_results WHERE delivery_id=$1',[id])).rows[0]:null;
    const attempts = (await client.query('SELECT * FROM publish_attempts WHERE workspace_id=$1 AND brand_id=$2 AND delivery_id=$3 ORDER BY attempt_no', [d.workspace_id, d.brand_id, id])).rows.map(this.attemptDTO);
    const events = (await client.query('SELECT * FROM delivery_events WHERE workspace_id=$1 AND brand_id=$2 AND delivery_id=$3 ORDER BY created_at,id', [d.workspace_id, d.brand_id, id])).rows.map(row => ({ id: row.id as string, event: row.event as string, stage: row.stage as PreparationStage | null, reason: row.reason as string | null, created_at: iso(row.created_at) }));
    return { id: d.id, brand_id: d.brand_id, content_id: d.content_id, revision_id: d.revision_id, approval_id: d.approval_id, account_id: d.account_id, provider: d.provider, provider_account_id: d.provider_account_id, binding_version: d.binding_version, title: (d.snapshot as Row).title, account_display_name: d.account_display_name, snapshot_hash: d.snapshot_hash, approval_version: d.approval_version, scheduled_by_type: d.scheduled_by_type, scheduled_by_principal_id: d.scheduled_by_principal_id, access_grant_id: d.access_grant_id, access_grant_version: d.access_grant_version, local_time: d.local_time, timezone: d.timezone, scheduled_at: iso(d.scheduled_at), late_grace_seconds: 900, is_mock: !this.isLive, scenario: d.scenario, status: d.status, stage: d.stage, preparation_container_id: d.preparation_container_id, reason: d.reason, version: d.version, preparation_failures: d.preparation_failures, next_attempt_at: nullableIso(d.next_attempt_at), cancel_requested_at: nullableIso(d.cancel_requested_at), remote_id: d.remote_id, permalink_status: d.permalink_status, created_at: iso(d.created_at), updated_at: iso(d.updated_at),...(publication?{publication:{reported_remote_id:publication.reported_remote_id,permalink:publication.proof?.permalink??null,verified_at:nullableIso(publication.verified_at)}}:{}), attempts, events } as DeliveryDTO;
  }
  private attemptDTO(row: Row): AttemptDTO {
    return { id: row.id as string, attempt_no: row.attempt_no as number, send_started_at: iso(row.send_started_at), request_deadline_at: iso(row.request_deadline_at), completed_at: nullableIso(row.completed_at), outcome: row.outcome as AttemptDTO['outcome'], reason: row.reason as string | null, remote_id: row.remote_id as string | null };
  }
  /** Every control/mutation and publish boundary uses workspace→brand→content→approval→account→delivery→job locks. */
  private async context(client: PoolClient, id: string, workspaceId?: string): Promise<Context> {
    requireResourceId(id);
    const initial = (await client.query(`SELECT * FROM deliveries WHERE id=$1 ${workspaceId ? 'AND workspace_id=$2' : ''}`, workspaceId ? [id, workspaceId] : [id])).rows[0] as Row | undefined;
    if (!initial||initial.is_mock===this.isLive||this.isLive&&initial.provider!==this.liveProvider) throw missing();
    await client.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE', [initial.workspace_id]);
    const brand = (await client.query('SELECT * FROM brands WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [initial.workspace_id, initial.brand_id])).rows[0];
    const content = (await client.query('SELECT * FROM content_items WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR UPDATE', [initial.workspace_id, initial.brand_id, initial.content_id])).rows[0];
    const approval = (await client.query('SELECT * FROM approvals WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR SHARE', [initial.workspace_id, initial.brand_id, initial.approval_id])).rows[0];
    const account = (await client.query('SELECT * FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR UPDATE', [initial.workspace_id, initial.brand_id, initial.account_id])).rows[0];
    const delivery = (await client.query('SELECT * FROM deliveries WHERE id=$1 FOR UPDATE', [id])).rows[0];
    const job = (await client.query('SELECT * FROM jobs WHERE delivery_id=$1 FOR UPDATE', [id])).rows[0];
    return { delivery, job, brand, account, content, approval, now: await this.now(client) };
  }
  private async validateSnapshot(client: PoolClient, c: Omit<Context, 'job' | 'now'>): Promise<string | null> {
    const { delivery: d, account: a, content, approval, brand } = c;
    if (brand.archived_at || content.archived_at) return 'brand_or_content_archived';
    if (approval.invalidated_at) return 'approval_invalidated';
    const connectionProblem=await connectionIssue(client,d.workspace_id as string,d.brand_id as string,a.id as string,this.isLive);
    if(connectionProblem)return connectionProblem;
    if (content.version !== (approval.snapshot as Row).revision_no || approval.revision_id !== d.revision_id) return 'revision_changed';
    if (a.id !== d.account_id || a.binding_version !== d.binding_version || a.provider_account_id !== d.provider_account_id || a.provider !== d.provider || a.is_mock===this.isLive || !this.isLive&&!a.publishing_paused) return 'account_binding_changed';
    if (approval.snapshot_hash !== d.snapshot_hash || approval.approval_version !== d.approval_version || !isDeepStrictEqual(approval.snapshot, d.snapshot)) return 'snapshot_changed';
    const s = approval.snapshot as Row;
    const schedule = s.schedule as Row;
    const target = s.account as Row;
    if (s.is_mock!==!this.isLive || target.is_mock!==!this.isLive || s.content_id !== d.content_id || s.revision_id !== d.revision_id || s.binding_version !== a.binding_version || target.id !== a.id || target.brand_id !== d.brand_id || target.provider !== a.provider || target.binding_version !== a.binding_version || schedule.local_time !== d.local_time || schedule.timezone !== d.timezone || iso(schedule.scheduled_at) !== iso(d.scheduled_at)) return 'snapshot_changed';
    const live = (await client.query('SELECT publishing_paused FROM workspaces WHERE id=$1', [d.workspace_id])).rows[0];
    if (!this.isLive&&(!live.publishing_paused || !brand.publishing_paused)) return 'live_publishing_not_paused';
    if(this.isLive){
      if(a.provider!==this.liveProvider)return 'live_format_unsupported';
      const variant=s.variant as import('./editorial-types.js').VariantDTO;
      if(this.liveProvider==='threads'){
        if(threadsVariantIssue(variant as unknown as import('./editorial-types.js').VariantDTO))return 'live_format_unsupported';
        if(variant.assets.length){if(!this.options.threadsMedia||!s.threads_publication)return 'live_format_unsupported';try{const actual=await this.options.threadsMedia.plan(client,{type:'owner',workspaceId:d.workspace_id as string,userId:approval.approved_by as string},d.brand_id as string,variant as unknown as import('./editorial-types.js').VariantDTO);if(!isDeepStrictEqual(actual,s.threads_publication))return 'media_changed';}catch{return 'media_changed';}}
        else if(s.threads_publication)return 'media_changed';
      }
      else if(this.liveProvider==='facebook'){
        if(d.scheduled_by_type!=='owner'||d.scheduled_by!==approval.approved_by||facebookReelIssue(variant))return 'live_format_unsupported';
        if(!isDeepStrictEqual(s.facebook_publication,facebookReelPlan(variant)))return 'media_changed';
        const matched=await client.query(`SELECT 1 FROM facebook_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3
          AND provider_account_id=$4 AND state='connected' AND token_ciphertext IS NOT NULL AND access_valid_until>clock_timestamp()
          AND granted_scopes @> ARRAY['pages_show_list','pages_read_engagement','pages_manage_posts']::text[]
          AND tasks @> ARRAY['CREATE_CONTENT']::text[] FOR SHARE`,[d.workspace_id,d.brand_id,d.account_id,d.provider_account_id]);
        if(!matched.rowCount)return 'connection_not_ready';
      }
      else {
        if(!instagramImageTextValid(variant.text,variant.alt_text)||!this.options.instagramImages||instagramVariantIssue(variant))return 'live_format_unsupported';
        const actor={type:'owner' as const,workspaceId:d.workspace_id as string,userId:approval.approved_by as string},plan=s.instagram_publication as InstagramPublicationPlan|undefined;
        try{
          if(plan){
            const actual=await this.options.instagramImages.publicationForApproval(client,actor,d.brand_id as string,variant,plan.items.filter(i=>i.kind==='image').map(i=>i.image.id),plan.is_ai_generated);
            if(!isDeepStrictEqual(actual,plan))return 'media_changed';
            if(plan.type==='story'&&!(await client.query("SELECT 1 FROM instagram_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND state='connected' AND account_type='BUSINESS'",[d.workspace_id,d.brand_id,a.id])).rowCount)return 'live_format_unsupported';
          }else{
            if(variant.instagram||variant.format!=='image'||!s.instagram_image)return 'live_format_unsupported';
            const image=await this.options.instagramImages.forApproval(client,actor,(s.instagram_image as Row).id as string,d.brand_id as string,variant.assets[0]);if(image.descriptor.version==='instagram-story-jpeg-v1'||!isDeepStrictEqual(image,s.instagram_image))return 'media_changed';
          }
        }catch(error){if(error instanceof DomainError)return 'media_changed';throw error;}
      }
    }
    const ownerIds = [...new Set([d.scheduled_by, approval.approved_by].filter((id): id is string => typeof id === 'string'))];
    const owners = await client.query(`SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.workspace_id=$1 AND m.role='owner' AND u.disabled_at IS NULL AND u.id=ANY($2::uuid[]) FOR SHARE OF u,m`, [d.workspace_id, ownerIds]);
    if (owners.rowCount !== ownerIds.length) return 'owner_unavailable';
    // Assisted approval belongs to the owner; scheduling remains an independently revocable AI action.
    if (d.scheduled_by_type === 'ai') {
      if (!d.scheduled_by_principal_id || !d.access_grant_id || !d.access_grant_version) return 'ai_delegation_unavailable';
      try {
        await authorizeAI(client, { type: 'ai', principalId: d.scheduled_by_principal_id as string, workspaceId: d.workspace_id as string, ...(d.credential_id ? { credentialId: d.credential_id as string } : {}) }, d.brand_id as string, 'schedule:approved', { accountId: d.account_id as string, grantId: d.access_grant_id as string, grantVersion: d.access_grant_version as number, lock: true });
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        return 'ai_delegation_unavailable';
      }
    }
    const revision = (await client.query('SELECT * FROM content_revisions WHERE workspace_id=$1 AND brand_id=$2 AND id=$3', [d.workspace_id, d.brand_id, d.revision_id])).rows[0];
    if(!revision)return 'snapshot_changed';
    const direct=s.editorial_mode==='direct';
    if(direct){
      if((revision.payload as Row).editorial_mode!=='direct'||revision.created_by_type!=='owner'||revision.profile_revision_id!==null||s.profile!==null)return 'snapshot_changed';
    }else{
      if((revision.payload as Row).editorial_mode==='direct')return 'snapshot_changed';
      const profile = (await client.query('SELECT * FROM brand_profile_revisions WHERE workspace_id=$1 AND brand_id=$2 ORDER BY version DESC LIMIT 1', [d.workspace_id, d.brand_id])).rows[0];
      if(!profile||!s.profile||profile.id!==(s.profile as Row).id||revision.profile_revision_id!==profile.id)return 'profile_changed';
      if(!isDeepStrictEqual(profile.data,(s.profile as Row).data))return 'snapshot_changed';
    }
    const variant = ((revision.payload as Row).variants as Row[]).find(v => v.provider === d.provider);
    if (!variant || !isDeepStrictEqual(variant, s.variant) || !isDeepStrictEqual((revision.payload as Row).sources, s.sources)) return 'snapshot_changed';
    for (const asset of ((s.variant as Row).assets as SnapshotAsset[])) {
      const row = (await client.query('SELECT id,checksum,mime,bytes,width,height,rights_note,video FROM assets WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND state=$4', [d.workspace_id, d.brand_id, asset.id, 'ready'])).rows[0];
      if(row&&!row.video)delete row.video;
      if (!row || !isDeepStrictEqual(row, asset)) return 'media_changed';
    }
    return null;
  }
  private async pauseReason(client: PoolClient, c: Context): Promise<string | null> {
    const d = c.delivery;
    let scheduledOwner=false;
    if(this.isLive){
      if(!this.options.enabled)return 'live_runtime_disabled';
      const ownerGate=this.liveProvider==='facebook'?'facebook_scheduled_ready':'owner_scheduled_ready';
      scheduledOwner=Boolean(this.options.automaticScheduling&&d.scheduled_by_type==='owner'&&(await client.query(`SELECT ${ownerGate}($1,$2,$3,$4,$5) AS ready`,[d.workspace_id,d.brand_id,d.account_id,d.approval_id,c.now])).rows[0].ready);
      if(this.liveProvider==='facebook'&&!scheduledOwner)return 'live_activation_required';
      if(this.liveProvider==='threads'&&!scheduledOwner&&(d.snapshot as Row).threads_publication&&!(await client.query(`SELECT 1 FROM threads_operating_permits e JOIN users u ON u.id=e.enabled_by AND u.disabled_at IS NULL WHERE e.workspace_id=$1 AND e.brand_id=$2 AND e.account_id=$3 AND e.provider_account_id=$4 AND e.binding_version=$5 AND e.revoked_at IS NULL AND e.created_at<=$6 AND e.valid_until>$6 AND e.media_enabled FOR SHARE OF e`,[d.workspace_id,d.brand_id,d.account_id,d.provider_account_id,d.binding_version,c.now])).rowCount)return 'threads_media_permit_required';
      const workspace=(await client.query('SELECT publishing_paused FROM workspaces WHERE id=$1',[d.workspace_id])).rows[0];
      if(!scheduledOwner&&(workspace.publishing_paused||c.brand.publishing_paused||c.account.publishing_paused))return 'live_publishing_paused';
      await client.query('SELECT id FROM live_activation_evidence WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND approval_id=$4 FOR SHARE',[d.workspace_id,d.brand_id,d.account_id,d.approval_id]);
      if(!scheduledOwner&&!(await client.query(`SELECT ${this.activationFunction}($1,$2,$3,$4,$5) AS ready`,[d.workspace_id,d.brand_id,d.account_id,d.approval_id,c.now])).rows[0].ready)return 'live_activation_required';
      if(scheduledOwner&&this.liveProvider==='instagram'&&!(await client.query(`SELECT 1 FROM instagram_publish_checks k WHERE k.workspace_id=$1 AND k.brand_id=$2 AND k.account_id=$3 AND k.provider_account_id=$4 AND k.binding_version=$5 AND k.checked_by=$6 AND k.app_id=$7 AND k.checked_at<=$8 AND k.valid_until>$8 AND k.revoked_at IS NULL`,[d.workspace_id,d.brand_id,d.account_id,d.provider_account_id,d.binding_version,d.scheduled_by,this.options.instagramAppId??null,c.now])).rowCount)return 'instagram_identity_pending';
    }
    const w = (await client.query(this.controlSql('SELECT * FROM mock_workspace_controls WHERE workspace_id=$1'), [d.workspace_id])).rows[0];
    if (w?.emergency_stop) return 'mock_emergency_stop';
    if (w?.paused !== false && !(scheduledOwner&&!w)) return 'mock_workspace_paused';
    const b = (await client.query(this.controlSql('SELECT * FROM mock_brand_controls WHERE workspace_id=$1 AND brand_id=$2'), [d.workspace_id, d.brand_id])).rows[0];
    if (b?.paused !== false && !(scheduledOwner&&!b)) return 'mock_brand_paused';
    const a = (await client.query(this.controlSql('SELECT * FROM mock_account_controls WHERE workspace_id=$1 AND account_id=$2'), [d.workspace_id, d.account_id])).rows[0];
    if (a?.paused !== false && !(scheduledOwner&&!a)) return 'mock_account_paused';
    if (a?.cooldown_until && new Date(a.cooldown_until).getTime() > c.now.getTime()) return 'mock_account_cooldown';
    return null;
  }
  private owns(c: Context, claim: WorkerClaim): boolean {
    return !c.job.done && c.job.claim_token === claim.token && c.job.worker_id === claim.worker_id && c.job.id === claim.job_id && !!c.job.lease_until && new Date(c.job.lease_until as Date).getTime() > c.now.getTime();
  }
  private async release(client: PoolClient, c: Context, done: boolean, availableAt?: Date) {
    await client.query('UPDATE jobs SET done=$2,lease_until=NULL,claim_token=NULL,worker_id=NULL,heartbeat_at=NULL,available_at=COALESCE($3,available_at) WHERE id=$1', [c.job.id, done, availableAt ?? null]);
  }
  private async setState(client: PoolClient, c: Context, status: DeliveryStatus, reason: string | null, extra: { next?: Date | null; remote?: string; permalink?: string } = {}) {
    const updated = await client.query('UPDATE deliveries SET status=$2,reason=$3,next_attempt_at=$4,remote_id=$5,permalink_status=$6,version=version+1,updated_at=$7 WHERE id=$1 RETURNING *', [c.delivery.id, status, reason, extra.next ?? null, extra.remote ?? null, extra.permalink ?? null, c.now]);
    c.delivery = updated.rows[0];
    await this.event(client, c.delivery, `delivery.${status}`, reason);
  }
  private async gate(client: PoolClient, c: Context): Promise<boolean> {
    if (c.delivery.cancel_requested_at) {
      await this.setState(client, c, 'cancelled', 'cancelled_before_send'); await this.release(client, c, true); return false;
    }
    const reason = await this.validateSnapshot(client, c);
    if (reason) { await this.setState(client, c, 'blocked', reason); await this.release(client, c, true); return false; }
    if (c.now.getTime() < new Date(c.delivery.scheduled_at as Date).getTime()) {
      await this.setState(client, c, 'scheduled', 'not_due'); await this.release(client, c, false, new Date(c.delivery.scheduled_at as Date)); return false;
    }
    if (c.now.getTime() > new Date(c.delivery.scheduled_at as Date).getTime() + 900000) {
      await this.setState(client, c, 'needs_review', 'schedule_too_late'); await this.release(client, c, true); return false;
    }
    const paused = await this.pauseReason(client, c);
    if (paused) {const blocked=['live_activation_required','live_runtime_disabled'].includes(paused);await this.setState(client, c, blocked?'blocked':c.delivery.status as DeliveryStatus, this.isLive?paused.replace(/^mock_/,'live_'):paused); await this.release(client, c, blocked, new Date(c.now.getTime() + 5000)); return false; }
    return true;
  }

  async schedule(principal: Principal, approvalId: string, input: unknown, key: string): Promise<DeliveryDTO> {
    requireResourceId(approvalId);
    const v = object(input, ['expected_approval_version', 'expected_revision', 'expected_snapshot_hash', 'expected_binding_version', 'scenario']);
    positive(v.expected_approval_version); positive(v.expected_revision); positive(v.expected_binding_version);
    if(this.isLive&&v.scenario!==undefined)throw invalid('Skenario simulasi tidak berlaku untuk akun asli.');
    if (typeof v.expected_snapshot_hash !== 'string' || !/^[0-9a-f]{64}$/.test(v.expected_snapshot_hash) || !simulationScenarios.includes((v.scenario ?? 'success') as typeof simulationScenarios[number])) throw invalid();
    return transaction(this.pool, async client => {
      if (principal.type === 'owner') await assertOwner(client, principal, true);
      const initial = (await client.query('SELECT * FROM approvals WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, approvalId])).rows[0] as Row | undefined;
      if (!initial) throw missing();
      await client.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE', [principal.workspaceId]);
      const access = await authorizeAccount(client, principal, initial.brand_id as string, initial.account_id as string, 'schedule:approved', true);
      const content = (await client.query('SELECT * FROM content_items WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR UPDATE', [principal.workspaceId, initial.brand_id, initial.content_id])).rows[0];
      const approval = (await client.query('SELECT * FROM approvals WHERE workspace_id=$1 AND id=$2 FOR SHARE', [principal.workspaceId, approvalId])).rows[0];
      const account = (await client.query('SELECT * FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR UPDATE', [principal.workspaceId, approval.brand_id, approval.account_id])).rows[0];
      const id = await this.idempotent(client, principal, `mock.schedule:${approvalId}`, key, { ...v, scenario: v.scenario ?? 'success' }, async () => {
        if (approval.approval_version !== v.expected_approval_version || (approval.snapshot as Row).revision_no !== v.expected_revision || approval.snapshot_hash !== v.expected_snapshot_hash || approval.binding_version !== v.expected_binding_version) throw conflict('snapshot_changed', 'Snapshot approval berubah. Review ulang sebelum menjadwalkan.');
        const already = (await client.query('SELECT id,scenario FROM deliveries WHERE workspace_id=$1 AND approval_id=$2', [principal.workspaceId, approvalId])).rows[0];
        if (already) {
          if (already.scenario !== (v.scenario ?? 'success')) throw conflict('approval_consumed', 'Approval sudah dipakai dengan skenario simulasi berbeda.');
          return already.id as string;
        }
        const brand = (await client.query('SELECT * FROM brands WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, approval.brand_id])).rows[0];
        const d: Row = { ...approval, is_mock:!this.isLive,id: randomUUID(), scheduled_by: principal.type === 'owner' ? principal.userId : null, scheduled_by_type: principal.type, scheduled_by_principal_id: principal.type === 'ai' ? principal.principalId : null, access_grant_id: access.grantId, access_grant_version: access.grantVersion, credential_id: access.credentialId, provider_account_id: account.provider_account_id };
        const reason = await this.validateSnapshot(client, { delivery: d, brand, account, content, approval });
        if (reason) throw conflict(reason, 'Approval tidak lagi sah. Review ulang konten, profil dan target.');
        const uncertain = await client.query("SELECT id FROM deliveries WHERE workspace_id=$1 AND brand_id=$2 AND content_id=$3 AND provider=$4 AND status IN ('publishing','needs_review') LIMIT 1", [principal.workspaceId, approval.brand_id, approval.content_id, account.provider]);
        if (uncertain.rowCount) throw conflict('previous_delivery_unresolved', 'Hasil delivery sebelumnya belum pasti. Rekonsiliasi dahulu sebelum menjadwalkan pengganti.');
        const now = await this.now(client);
        if (new Date(approval.scheduled_at as Date).getTime() <= now.getTime()) throw invalid('Approval harus memuat waktu mendatang.', 'schedule_in_past');
        const collision = await client.query("SELECT id FROM deliveries WHERE workspace_id=$1 AND account_id=$2 AND scheduled_at=$3 AND status IN ('scheduled','preparing','retry_wait','publishing','blocked','needs_review','published')", [principal.workspaceId, account.id, approval.scheduled_at]);
        if (collision.rowCount) throw conflict('schedule_conflict', 'Akun sudah mempunyai delivery pada waktu ini.');
        await client.query(`INSERT INTO deliveries(id,workspace_id,brand_id,content_id,revision_id,approval_id,account_id,provider,provider_account_id,binding_version,approval_version,snapshot_hash,snapshot,local_time,timezone,scheduled_at,scenario,scheduled_by,scheduled_by_type,scheduled_by_principal_id,access_grant_id,access_grant_version,credential_id,is_mock) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`, [d.id, principal.workspaceId, approval.brand_id, approval.content_id, approval.revision_id, approvalId, account.id, account.provider, account.provider_account_id, account.binding_version, approval.approval_version, approval.snapshot_hash, JSON.stringify(approval.snapshot), approval.local_time, approval.timezone, approval.scheduled_at, v.scenario ?? 'success', d.scheduled_by, principal.type, d.scheduled_by_principal_id, access.grantId, access.grantVersion, access.credentialId,!this.isLive]);
        await client.query('INSERT INTO jobs(id,workspace_id,brand_id,delivery_id,available_at) VALUES($1,$2,$3,$4,$5)', [randomUUID(), principal.workspaceId, approval.brand_id, d.id, approval.scheduled_at]);
        await this.event(client, d, 'delivery.scheduled', null, 'validation');
        await this.audit(client, d, 'mock.delivery_scheduled', actor(principal), { approval_id: approvalId, snapshot_hash: approval.snapshot_hash, access_grant_id: access.grantId, access_grant_version: access.grantVersion });
        return d.id as string;
      });
      return this.details(client, id, principal.workspaceId);
    });
  }
  async list(principal: Principal, query: { brand_id?: string; account_id?: string; status?: string; content_id?: string } = {}): Promise<DeliveryDTO[]> {
    return transaction(this.pool, async client => {
      if (principal.type === 'owner') await assertOwner(client, principal, true);
      const params: unknown[] = [principal.workspaceId]; const where: string[] = ['workspace_id=$1', 'is_mock='+String(!this.isLive)];
      if(this.isLive){params.push(this.liveProvider);where.push('provider=$2');}
      if (principal.type === 'ai') { params.push(await accessibleBrandIds(client, principal, 'delivery:read')); where.push(`brand_id=ANY($${params.length}::uuid[])`); }
      if (query.brand_id) { await authorizeBrand(client, principal, query.brand_id, 'delivery:read'); params.push(query.brand_id); where.push(`brand_id=$${params.length}`); }
      for (const key of ['account_id', 'content_id'] as const) if (query[key]) {
        requireResourceId(query[key]);
        const table = key === 'account_id' ? 'social_accounts' : 'content_items';
        const resource = (await client.query(`SELECT id,brand_id FROM ${table} WHERE workspace_id=$1 AND id=$2`, [principal.workspaceId, query[key]])).rows[0];
        if (!resource) throw missing();
        if (key === 'account_id') await authorizeAccount(client, principal, resource.brand_id as string, resource.id as string, 'delivery:read');
        else await authorizeBrand(client, principal, resource.brand_id as string, 'delivery:read');
        params.push(query[key]); where.push(`${key}=$${params.length}`);
      }
      if (query.status) { if (!statuses.includes(query.status as DeliveryStatus)) throw invalid(); params.push(query.status); where.push(`status=$${params.length}`); }
      const ids = (await client.query(`SELECT id,brand_id,account_id FROM deliveries WHERE ${where.join(' AND ')} ORDER BY scheduled_at DESC,id LIMIT 500`, params)).rows;
      const result: DeliveryDTO[] = [];
      for (const row of ids) {
        if (principal.type === 'ai') {
          try { await authorizeAccount(client, principal, row.brand_id as string, row.account_id as string, 'delivery:read'); }
          catch (error) { if (error instanceof DomainError && [403, 404].includes(error.status)) continue; throw error; }
        }
        result.push(await this.details(client, row.id as string, principal.workspaceId));
      }
      return result;
    });
  }
  async get(principal: Principal, id: string): Promise<DeliveryDTO> {
    requireResourceId(id); return transaction(this.pool, async client => {
      const target = (await client.query('SELECT brand_id,account_id FROM deliveries WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, id])).rows[0];
      if (!target) throw missing();
      await authorizeAccount(client, principal, target.brand_id as string, target.account_id as string, 'delivery:read');
      return this.details(client, id, principal.workspaceId);
    });
  }
  private async controls(client: PoolClient, workspaceId: string): Promise<ControlDTO[]> {
    const workspace = (await client.query(this.controlSql('SELECT w.id,w.name,c.paused,c.emergency_stop,c.version FROM workspaces w LEFT JOIN mock_workspace_controls c ON c.workspace_id=w.id WHERE w.id=$1'), [workspaceId])).rows[0];
    const rows: ControlDTO[] = [{ scope: 'workspace', resource_id: workspace.id, brand_id: null, name: workspace.name, paused: workspace.paused ?? !(this.isLive&&this.options.automaticScheduling), emergency_stop: workspace.emergency_stop ?? false, version: workspace.version ?? 0, cooldown_until: null }];
    const brands = (await client.query(this.controlSql('SELECT b.id,b.name,c.paused,c.version FROM brands b LEFT JOIN mock_brand_controls c ON c.workspace_id=b.workspace_id AND c.brand_id=b.id WHERE b.workspace_id=$1 AND b.archived_at IS NULL ORDER BY b.name,b.id'), [workspaceId])).rows;
    rows.push(...brands.map(b => ({ scope: 'brand' as const, resource_id: b.id as string, brand_id: b.id as string, name: b.name as string, paused: b.paused ?? !(this.isLive&&this.options.automaticScheduling), emergency_stop: false, version: b.version ?? 0, cooldown_until: null })));
    const accounts = (await client.query(this.controlSql('SELECT a.id,a.brand_id,a.display_name,c.paused,c.version,c.cooldown_until FROM social_accounts a JOIN brands b ON b.workspace_id=a.workspace_id AND b.id=a.brand_id LEFT JOIN mock_account_controls c ON c.workspace_id=a.workspace_id AND c.account_id=a.id WHERE a.workspace_id=$1 AND a.is_mock=$2 AND ($3::text IS NULL OR a.provider=$3) AND b.archived_at IS NULL ORDER BY a.display_name,a.id'), [workspaceId,!this.isLive,this.isLive?this.liveProvider:null])).rows;
    rows.push(...accounts.map(a => ({ scope: 'account' as const, resource_id: a.id as string, brand_id: a.brand_id as string, name: a.display_name as string, paused: a.paused ?? !(this.isLive&&this.options.automaticScheduling), emergency_stop: false, version: a.version ?? 0, cooldown_until: nullableIso(a.cooldown_until) })));
    return rows;
  }
  async getControls(principal: Principal): Promise<ControlDTO[]> { return transaction(this.pool, async client => { await assertOwner(client, principal, true); return this.controls(client, principal.workspaceId); }); }
  async schedulingAccounts<T extends {id:string;brand_id:string;publishing_paused:boolean}>(principal:Principal,accounts:T[]):Promise<T[]>{
    if(!this.isLive||!this.options.automaticScheduling)return accounts;
    const controls=await this.getControls(principal);
    return accounts.map(a=>({...a,publishing_paused:controls.some(c=>(c.scope==='workspace'||c.scope==='brand'&&c.resource_id===a.brand_id||c.scope==='account'&&c.resource_id===a.id)&&(c.paused||c.emergency_stop))}));
  }
  async setControl(principal: Principal, input: unknown, key: string): Promise<ControlDTO> {
    const v = object(input, ['scope', 'resource_id', 'expected_version', 'paused', 'emergency_stop']);
    if (!['workspace', 'brand', 'account'].includes(v.scope as string) || typeof v.paused !== 'boolean' || (v.emergency_stop !== undefined && (v.scope !== 'workspace' || typeof v.emergency_stop !== 'boolean'))) throw invalid();
    requireResourceId(v.resource_id); positive(v.expected_version, true);
    return transaction(this.pool, async client => {
      await assertOwner(client, principal, true);
      if(this.isLive&&v.paused===false&&!this.options.enabled)throw conflict('live_runtime_disabled','Penerbitan nyata belum diaktifkan pada runtime.');
      // Serialize workspace controls with every send boundary, including absent default rows.
      await client.query(`SELECT id FROM workspaces WHERE id=$1 ${v.scope === 'workspace' ? 'FOR UPDATE' : 'FOR SHARE'}`, [principal.workspaceId]);
      let brandId: string | null = null;
      if (v.scope === 'workspace') { if (v.resource_id !== principal.workspaceId) throw missing(); }
      if (v.scope === 'brand') { await assertOwnerBrand(client, principal, v.resource_id as string, true); brandId = v.resource_id as string; }
      if (v.scope === 'account') {
        const account = (await client.query('SELECT * FROM social_accounts WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, v.resource_id])).rows[0];
        if (!account||this.isLive&&account.provider!==this.liveProvider) throw missing(); brandId = account.brand_id as string;
        await assertOwnerBrand(client, principal, brandId, true);
        await client.query('SELECT id FROM social_accounts WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [principal.workspaceId, v.resource_id]);
      }
      const id = await this.idempotent(client, principal, `mock.control:${v.scope}:${v.resource_id}`, key, v, async () => {
        const current = (await this.controls(client, principal.workspaceId)).find(c => c.scope === v.scope && c.resource_id === v.resource_id);
        if (!current) throw missing(); if (current.version !== v.expected_version) throw conflict('revision_changed');
        if(this.isLive&&v.paused===false&&!(await client.query(`SELECT ${this.activationFunction}($1,$2,$3)${this.options.automaticScheduling?' OR owner_scheduled_ready($1,$2,$3)':''} AS ready`,[principal.workspaceId,v.scope==='workspace'?null:brandId,v.scope==='account'?v.resource_id:null])).rows[0].ready)throw conflict('live_activation_required','Belum ada jadwal yang disetujui dengan koneksi akun yang valid. Periksa koneksi dan jadwal akun.');
        const emergency = v.scope === 'workspace' ? (v.emergency_stop ?? current.emergency_stop) : false;
        if (emergency && v.paused === false) throw invalid('Emergency stop harus tetap dijeda.');
        if (v.scope === 'workspace') await client.query(this.controlSql('INSERT INTO mock_workspace_controls(workspace_id,paused,emergency_stop) VALUES($1,$2,$3) ON CONFLICT(workspace_id) DO UPDATE SET paused=excluded.paused,emergency_stop=excluded.emergency_stop,version=mock_workspace_controls.version+1,updated_at=now()'), [principal.workspaceId, v.paused, emergency]);
        if (v.scope === 'brand') await client.query(this.controlSql('INSERT INTO mock_brand_controls(workspace_id,brand_id,paused) VALUES($1,$2,$3) ON CONFLICT(workspace_id,brand_id) DO UPDATE SET paused=excluded.paused,version=mock_brand_controls.version+1,updated_at=now()'), [principal.workspaceId, brandId, v.paused]);
        if (v.scope === 'account') await client.query(this.controlSql('INSERT INTO mock_account_controls(workspace_id,brand_id,account_id,paused) VALUES($1,$2,$3,$4) ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused,version=mock_account_controls.version+1,updated_at=now()'), [principal.workspaceId, brandId, v.resource_id, v.paused]);
        if(this.isLive){
          if(v.scope==='workspace')await client.query('UPDATE workspaces SET publishing_paused=$2 WHERE id=$1',[principal.workspaceId,v.paused]);
          if(v.scope==='brand')await client.query('UPDATE brands SET publishing_paused=$3 WHERE workspace_id=$1 AND id=$2',[principal.workspaceId,brandId,v.paused]);
          if(v.scope==='account')await client.query('UPDATE social_accounts SET publishing_paused=$3 WHERE workspace_id=$1 AND id=$2',[principal.workspaceId,v.resource_id,v.paused]);
        }
        await this.audit(client, { id: v.resource_id, workspace_id: principal.workspaceId, brand_id: brandId }, 'mock.control_changed', { type: 'owner', id: ownerId(principal) }, { scope: v.scope, paused: v.paused, emergency_stop: emergency }); return v.resource_id as string;
      });
      return (await this.controls(client, principal.workspaceId)).find(c => c.scope === v.scope && c.resource_id === id)!;
    });
  }
  async cancel(principal: Principal, id: string, input: unknown, key: string): Promise<DeliveryDTO> {
    const v = object(input, ['expected_version']); positive(v.expected_version);
    return transaction(this.pool, async client => {
      if (principal.type === 'owner') await assertOwner(client, principal, true);
      const target = (await client.query('SELECT brand_id,account_id FROM deliveries WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, id])).rows[0];
      if (!target) throw missing();
      await authorizeAccount(client, principal, target.brand_id as string, target.account_id as string, 'delivery:cancel', true);
      const c = await this.context(client, id, principal.workspaceId);
      const result = await this.idempotent(client, principal, `mock.cancel:${id}`, key, v, async () => {
        expected(c.delivery, v.expected_version);
        if (terminal.includes(c.delivery.status as string) || c.delivery.status === 'needs_review') throw conflict();
        if (principal.type === 'ai' && c.delivery.status === 'publishing') throw conflict('request_may_be_in_flight');
        await client.query('UPDATE deliveries SET cancel_requested_at=$2,version=version+1,updated_at=$2 WHERE id=$1', [id, c.now]);
        if (c.delivery.status === 'publishing') await this.event(client, c.delivery, 'delivery.cancel_requested', 'request_may_be_in_flight');
        else { await this.setState(client, c, 'cancelled', 'cancelled_before_send'); await this.release(client, c, true); }
        await this.audit(client, c.delivery, 'mock.delivery_cancel_requested', actor(principal)); return id;
      }); return this.details(client, result, principal.workspaceId);
    });
  }
  async requeue(principal: Principal, id: string, input: unknown, key: string): Promise<DeliveryDTO> {
    const v = object(input, ['expected_version']); positive(v.expected_version);
    return transaction(this.pool, async client => {
      await assertOwner(client, principal, true); const c = await this.context(client, id, principal.workspaceId);
      const result = await this.idempotent(client, principal, `mock.requeue:${id}`, key, v, async () => {
        expected(c.delivery, v.expected_version);
        if (c.delivery.status !== 'blocked' || c.delivery.cancel_requested_at) throw conflict();
        const reason = await this.validateSnapshot(client, c); if (reason) throw conflict(reason, 'Snapshot tidak lagi sah. Buat approval baru.');
        if (c.now.getTime() > new Date(c.delivery.scheduled_at as Date).getTime() + 900000) throw conflict('schedule_too_late', 'Jadwal lewat grace. Buat approval dengan waktu baru.');
        if ((await client.query('SELECT 1 FROM publish_attempts WHERE delivery_id=$1', [id])).rowCount) throw conflict('send_already_started');
        await this.setState(client, c, 'scheduled', null); await this.release(client, c, false, new Date(c.delivery.scheduled_at as Date));
        await this.audit(client, c.delivery, 'mock.delivery_requeued', { type: 'owner', id: ownerId(principal) }); return id;
      }); return this.details(client, result, principal.workspaceId);
    });
  }
  async reconcile(principal: Principal, id: string, input: unknown, key: string): Promise<DeliveryDTO> {
    const v = object(input, ['expected_version', 'decision']); positive(v.expected_version);
    if(this.isLive)throw conflict('live_reconciliation_required','Gunakan pemeriksaan bukti Threads, bukan receipt simulasi.');
    if (!['check_mock_receipt', 'confirm_not_published'].includes(v.decision as string)) throw invalid();
    return transaction(this.pool, async client => {
      await assertOwner(client, principal, true); const c = await this.context(client, id, principal.workspaceId);
      const result = await this.idempotent(client, principal, `mock.reconcile:${id}`, key, v, async () => {
        expected(c.delivery, v.expected_version); if (c.delivery.status !== 'needs_review') throw conflict();
        const receipts = (await client.query('SELECT * FROM mock_receipts WHERE workspace_id=$1 AND brand_id=$2 AND delivery_id=$3 AND account_id=$4 AND provider_account_id=$5 AND binding_version=$6 AND snapshot_hash=$7 ORDER BY created_at', [principal.workspaceId, c.delivery.brand_id, id, c.delivery.account_id, c.delivery.provider_account_id, c.delivery.binding_version, c.delivery.snapshot_hash])).rows;
        if (v.decision === 'check_mock_receipt') {
          if (receipts.length !== 1) throw conflict('mock_receipt_not_unique', 'Bukti simulasi belum ada atau tidak tunggal. Tetap perlu review.');
          await this.setState(client, c, 'published', 'reconciled_mock_receipt', { remote: receipts[0].remote_id as string, permalink: 'not_supported' });
        } else {
          if (receipts.length) throw conflict('mock_receipt_exists', 'Efek simulasi ditemukan; jangan membuat pengiriman pengganti.');
          const attempt = (await client.query('SELECT request_deadline_at FROM publish_attempts WHERE delivery_id=$1', [id])).rows[0];
          if ((c.job.lease_until && new Date(c.job.lease_until as Date).getTime() > c.now.getTime()) || (attempt && new Date(attempt.request_deadline_at as Date).getTime() >= c.now.getTime())) throw conflict('request_may_be_in_flight', 'Request/lease lama belum selesai. Tunggu dan periksa kembali.');
          await this.setState(client, c, 'failed', 'confirmed_not_published');
        }
        await this.release(client, c, true); await this.audit(client, c.delivery, 'mock.delivery_reconciled', { type: 'owner', id: ownerId(principal) }, { decision: v.decision }); return id;
      }); return this.details(client, result, principal.workspaceId);
    });
  }
  async health(principal: Principal): Promise<SchedulerHealth> {
    return transaction(this.pool, async client => {
      await assertOwner(client, principal, true);
      const now = await this.now(client);
      const counts: Partial<Record<DeliveryStatus, number>> = {};
      for (const row of (await client.query('SELECT status,count(*)::int AS count FROM deliveries WHERE workspace_id=$1 AND is_mock=$2 AND ($3::text IS NULL OR provider=$3) GROUP BY status', [principal.workspaceId,!this.isLive,this.isLive?this.liveProvider:null])).rows) counts[row.status as DeliveryStatus] = row.count as number;
      const due = (await client.query("SELECT min(scheduled_at) AS oldest FROM deliveries WHERE workspace_id=$1 AND is_mock=$3 AND ($4::text IS NULL OR provider=$4) AND status IN ('scheduled','preparing','retry_wait') AND scheduled_at<=$2", [principal.workspaceId, now,!this.isLive,this.isLive?this.liveProvider:null])).rows[0];
      const workers = (await client.query('SELECT * FROM worker_heartbeats WHERE workspace_id=$1 AND is_mock=$2 AND ($3::text IS NULL OR provider=$3) ORDER BY last_heartbeat_at DESC LIMIT 30', [principal.workspaceId,!this.isLive,this.isLive?this.liveProvider:null])).rows.map(r => ({ worker_id: r.worker_id as string, last_heartbeat_at: iso(r.last_heartbeat_at), state: r.state as 'idle' | 'working' | 'stopped', current_delivery_id: r.current_delivery_id as string | null }));
      const controls=await this.controls(client,principal.workspaceId);
      return { is_mock: !this.isLive, live_publishing_paused: !this.isLive||!this.options.enabled||controls[0].paused||controls[0].emergency_stop, server_time: now.toISOString(), counts, oldest_due_at: nullableIso(due.oldest), workers, controls };
    });
  }

  async claim(workerId: string): Promise<WorkerClaim | null> {
    requireResourceId(workerId);if(this.isLive&&!this.options.enabled)return null; await this.recoverExpired();
    return transaction(this.pool, async client => {
      const now = await this.now(client);
      const row = (await client.query(this.controlSql(`SELECT j.* FROM jobs j JOIN deliveries d ON d.id=j.delivery_id
        LEFT JOIN mock_workspace_controls w ON w.workspace_id=j.workspace_id
        LEFT JOIN mock_brand_controls b ON b.workspace_id=j.workspace_id AND b.brand_id=j.brand_id
        LEFT JOIN mock_account_controls a ON a.workspace_id=j.workspace_id AND a.account_id=d.account_id
        WHERE d.is_mock=$2 AND ($3::text IS NULL OR d.provider=$3) AND NOT j.done AND j.lease_until IS NULL AND j.available_at<=$1 AND d.scheduled_at<=$1
          AND d.status IN ('scheduled','preparing','retry_wait')
          AND (w.paused=false OR w.workspace_id IS NULL AND $4 AND d.scheduled_by_type='owner') AND NOT COALESCE(w.emergency_stop,false)
          AND (b.paused=false OR b.brand_id IS NULL AND $4 AND d.scheduled_by_type='owner')
          AND (a.paused=false OR a.account_id IS NULL AND $4 AND d.scheduled_by_type='owner')
          AND (a.cooldown_until IS NULL OR a.cooldown_until<=$1)
        ORDER BY j.available_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`), [now,!this.isLive,this.isLive?this.liveProvider:null,Boolean(this.isLive&&this.options.automaticScheduling)])).rows[0];
      if (!row) return null;
      const token = randomUUID(); const lease = new Date(now.getTime() + this.leaseSeconds * 1000);
      await client.query('UPDATE jobs SET lease_until=$2,claim_token=$3,worker_id=$4,claim_generation=claim_generation+1,heartbeat_at=$5 WHERE id=$1', [row.id, lease, token, workerId, now]);
      const d = (await client.query('SELECT * FROM deliveries WHERE id=$1', [row.delivery_id])).rows[0];
      const snapshot = d.snapshot as Row;
      const approval = (await client.query('SELECT approved_by FROM approvals WHERE workspace_id=$1 AND brand_id=$2 AND id=$3', [d.workspace_id, d.brand_id, d.approval_id])).rows[0];
      return { job_id: row.id as string, delivery_id: row.delivery_id as string, token, worker_id: workerId, lease_until: lease.toISOString(), delivery: await this.details(client, row.delivery_id as string), snapshot, assets: (snapshot.variant as Row).assets as SnapshotAsset[], owner: { type: 'owner', userId: approval.approved_by as string, workspaceId: d.workspace_id as string } };
    });
  }
  async heartbeat(claim: WorkerClaim): Promise<boolean> {
    return transaction(this.pool, async client => {
      const now = await this.now(client);
      return !!(await client.query('UPDATE jobs SET heartbeat_at=$5,lease_until=$6 WHERE id=$1 AND delivery_id=$2 AND claim_token=$3 AND worker_id=$4 AND lease_until>$5 AND NOT done AND EXISTS(SELECT 1 FROM deliveries d WHERE d.id=delivery_id AND d.is_mock=$7 AND ($8::text IS NULL OR d.provider=$8))', [claim.job_id, claim.delivery_id, claim.token, claim.worker_id, now, new Date(now.getTime() + this.leaseSeconds * 1000),!this.isLive,this.isLive?this.liveProvider:null])).rowCount;
    });
  }
  /** Internal, read-only preparation boundary shared with provider media fetch.
   * Never exposed over HTTP/MCP. The callback may access only local resources, not HTTP.
   * Locks and fresh post-IO checks keep capability reads under the normal scheduler gates.
   */
  async withPreparationResource<T>(claim:WorkerClaim,action:(context:{client:PoolClient;snapshot:Row;snapshotHash:string;owner:Principal;now:Date})=>Promise<T>):Promise<T|null>{
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id,claim.owner.workspaceId);
      const allowed=async()=>this.owns(c,claim)&&(['instagram','threads'].includes(c.delivery.provider as string))&&c.delivery.status==='preparing'
        &&!c.delivery.cancel_requested_at&&c.now.getTime()>=new Date(c.delivery.scheduled_at as Date).getTime()
        &&c.now.getTime()<=new Date(c.delivery.scheduled_at as Date).getTime()+900000
        &&!(await client.query('SELECT 1 FROM publish_attempts WHERE delivery_id=$1',[c.delivery.id])).rowCount
        &&!await this.validateSnapshot(client,c)&&!await this.pauseReason(client,c);
      if(!await allowed())return null;
      const owner:Principal={type:'owner',userId:c.approval.approved_by as string,workspaceId:c.delivery.workspace_id as string};
      const result=await action({client,snapshot:c.approval.snapshot as Row,snapshotHash:c.approval.snapshot_hash as string,owner,now:c.now});
      c.now=await this.now(client);
      if(!await allowed())throw new DomainError(404,'not_found','Resource tidak tersedia.');
      return result;
    });
  }
  async savePreparation(claim: WorkerClaim, stage: PreparationStage, containerId?: string): Promise<boolean> {
    if (!['validation', 'upload', 'processing', 'ready'].includes(stage) || (containerId !== undefined && !(this.isLive?/^[1-9][0-9]{0,39}$/:/^mock-container:[0-9a-f-]{36}$/).test(containerId))) throw invalid();
    return transaction(this.pool, async client => {
      const c = await this.context(client, claim.delivery_id);
      if (!this.owns(c, claim) || !['scheduled', 'preparing', 'retry_wait'].includes(c.delivery.status as string)) return false;
      if (!await this.gate(client, c)) return false;
      if (containerId && c.delivery.preparation_container_id && c.delivery.preparation_container_id !== containerId) throw conflict('container_changed');
      await client.query("UPDATE deliveries SET status='preparing',stage=$2,preparation_container_id=COALESCE(preparation_container_id,$3),reason=NULL,next_attempt_at=NULL,version=version+1,updated_at=$4 WHERE id=$1", [claim.delivery_id, stage, containerId ?? null, c.now]);
      await this.event(client, c.delivery, 'preparation.progress', null, stage); return true;
    });
  }
  async beginSend(claim: WorkerClaim): Promise<AttemptDTO | null> {
    return transaction(this.pool, async client => {
      const c = await this.context(client, claim.delivery_id);
      if (!this.owns(c, claim) || c.delivery.status !== 'preparing' || c.delivery.stage !== 'ready') return null;
      if (!await this.gate(client, c)) return null;
      if(this.isLive&&this.liveProvider!=='facebook'){
        const quota=(await client.query(`SELECT quota_checked_at,quota_usage,quota_total,quota_duration FROM ${this.connectionTable} WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 ${this.liveProvider==='threads'?'AND NOT is_mock':''}`,[c.delivery.workspace_id,c.delivery.brand_id,c.delivery.account_id])).rows[0];
        const reserved=quota?.quota_duration?(await client.query('SELECT count(*)::int AS count FROM publish_attempts p JOIN deliveries d ON d.id=p.delivery_id WHERE NOT d.is_mock AND d.workspace_id=$1 AND d.account_id=$2 AND p.send_started_at>=$3',[c.delivery.workspace_id,c.delivery.account_id,new Date(c.now.getTime()-quota.quota_duration*1000)])).rows[0].count:0;
        if(!quota?.quota_checked_at||quota.quota_checked_at.getTime()<c.now.getTime()-60000||quota.quota_usage+reserved>=quota.quota_total){
          const next=new Date(c.now.getTime()+60000);await this.setState(client,c,'retry_wait',this.liveProvider+'_quota_unavailable',{next});await this.release(client,c,false,next);return null;
        }
      }
      if ((await client.query('SELECT 1 FROM publish_attempts WHERE delivery_id=$1', [claim.delivery_id])).rowCount) return null;
      const attempt = (await client.query('INSERT INTO publish_attempts(id,workspace_id,brand_id,delivery_id,claim_token,send_started_at,request_deadline_at,is_mock) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *', [randomUUID(), c.delivery.workspace_id, c.delivery.brand_id, c.delivery.id, claim.token, c.now, new Date(c.now.getTime() + 15000),!this.isLive])).rows[0];
      if(this.isLive&&this.liveProvider==='instagram')await client.query(`INSERT INTO instagram_send_authorizations(attempt_id,workspace_id,brand_id,delivery_id,permit_id,check_id,approval_id,snapshot_hash)
       SELECT $1,$2,$3,$4,e.id,k.id,$5,$6 FROM instagram_operating_permits e JOIN instagram_publish_checks k
       ON k.workspace_id=e.workspace_id AND k.brand_id=e.brand_id AND k.account_id=e.account_id
       AND k.provider_account_id=e.provider_account_id AND k.binding_version=e.binding_version AND k.app_id=e.app_id AND k.checked_by=e.enabled_by
       WHERE e.id=instagram_routine_permit($2,$3,$7,$8) AND k.revoked_at IS NULL AND k.checked_at<=$8 AND k.valid_until>$8
       ORDER BY k.checked_at DESC LIMIT 1`,[attempt.id,c.delivery.workspace_id,c.delivery.brand_id,c.delivery.id,c.delivery.approval_id,c.delivery.snapshot_hash,c.delivery.account_id,c.now]);
      if(this.isLive&&this.liveProvider==='instagram'&&this.options.automaticScheduling&&c.delivery.scheduled_by_type==='owner'){
        await client.query(`INSERT INTO instagram_send_authorizations(attempt_id,workspace_id,brand_id,delivery_id,permit_id,check_id,approval_id,snapshot_hash)
         SELECT $1,$2,$3,$4,NULL,k.id,$5,$6 FROM instagram_publish_checks k
         WHERE k.workspace_id=$2 AND k.brand_id=$3 AND k.account_id=$7 AND k.checked_by=$8 AND k.app_id=$9
         AND k.provider_account_id=$10 AND k.binding_version=$11 AND k.revoked_at IS NULL AND k.checked_at<=$12 AND k.valid_until>$12
         ORDER BY k.checked_at DESC LIMIT 1 ON CONFLICT(attempt_id) DO NOTHING`,[attempt.id,c.delivery.workspace_id,c.delivery.brand_id,c.delivery.id,c.delivery.approval_id,c.delivery.snapshot_hash,c.delivery.account_id,c.delivery.scheduled_by,this.options.instagramAppId??null,c.delivery.provider_account_id,c.delivery.binding_version,c.now]);
        if(!(await client.query('SELECT 1 FROM instagram_send_authorizations WHERE attempt_id=$1',[attempt.id])).rowCount)throw conflict('instagram_identity_pending');
      }
      await this.setState(client, c, 'publishing', null);
      await this.audit(client, c.delivery, 'mock.send_started', { type: 'system', id: claim.worker_id }, { attempt_id: attempt.id }); return this.attemptDTO(attempt);
    });
  }
  async sendPermission(claim:WorkerClaim,attemptId:string):Promise<boolean>{
    if(!this.isLive)throw invalid();requireResourceId(attemptId);
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);
      if(!this.owns(c,claim)||c.delivery.status!=='publishing'||c.delivery.cancel_requested_at||await this.validateSnapshot(client,c)||await this.pauseReason(client,c))return false;
      return !!(await client.query('SELECT id FROM publish_attempts WHERE id=$1 AND delivery_id=$2 AND claim_token=$3 AND completed_at IS NULL AND request_deadline_at>=$4',[attemptId,claim.delivery_id,claim.token,c.now])).rowCount;
    });
  }
  async recordQuota(claim:WorkerClaim,value:{quota_usage:number;quota_total:number;quota_duration:number},observedAt:Date):Promise<boolean>{
    if(!this.isLive||![value.quota_usage,value.quota_total,value.quota_duration].every(Number.isSafeInteger)||value.quota_usage<0||value.quota_total<1||value.quota_total>1000000||value.quota_duration<1||value.quota_duration>31536000||!Number.isFinite(observedAt.getTime()))throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);
      if(!this.owns(c,claim)||!['scheduled','preparing','retry_wait'].includes(c.delivery.status as string)||!await this.gate(client,c))return false;
      if(observedAt>c.now||observedAt.getTime()<c.now.getTime()-15000)return false;
      return !!(await client.query(`UPDATE ${this.connectionTable} SET quota_checked_at=$4,quota_usage=$5,quota_total=$6,quota_duration=$7 WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 ${this.liveProvider==='threads'?'AND NOT is_mock':''} AND (quota_checked_at IS NULL OR quota_checked_at<=$4)`,[c.delivery.workspace_id,c.delivery.brand_id,c.delivery.account_id,observedAt,value.quota_usage,value.quota_total,value.quota_duration])).rowCount;
    });
  }
  async deferProcessing(claim:WorkerClaim):Promise<boolean>{
    if(!this.isLive||this.liveProvider!=='threads')throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);
      const mediaChild=(c.delivery.snapshot as Row).threads_publication&&(await client.query('SELECT 1 FROM threads_media_preparations WHERE delivery_id=$1 AND container_id IS NOT NULL LIMIT 1',[claim.delivery_id])).rowCount;
      if(!this.owns(c,claim)||c.delivery.status!=='preparing'||!c.delivery.preparation_container_id&&!mediaChild||!await this.gate(client,c))return false;
      await this.event(client,c.delivery,'preparation.processing');await this.release(client,c,false,new Date(c.now.getTime()+5000));return true;
    });
  }
  async preparationUncertain(claim:WorkerClaim):Promise<boolean>{
    if(!this.isLive)throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);if(!this.owns(c,claim)||!['preparing','retry_wait'].includes(c.delivery.status as string))return false;
      await this.setState(client,c,'needs_review',this.liveProvider+'_container_uncertain');await this.release(client,c,true);return true;
    });
  }
  /** Explicit owner review plus provider proof, never a text-search auto match. HTTP runs outside DB locks. */
  async reconcileThreads(principal:Principal,id:string,input:unknown,key:string,lookup:(remoteId:string)=>Promise<{owner_id:string;text:string;timestamp:string;media_type?:string;children?:{media_type:string}[]}|null>):Promise<DeliveryDTO>{
    if(!this.isLive||this.liveProvider!=='threads')throw invalid();await assertOwner(this.pool,principal);
    const value=object(input,['expected_version','decision','remote_id','reviewed_provider']);positive(value.expected_version);
    if(value.reviewed_provider!==true||!['confirm_published','confirm_not_published'].includes(value.decision as string))throw invalid('Periksa hasil di Threads dan konfirmasikan review.');
    const replay=async()=>{
      const old=(await this.pool.query("SELECT request_hash FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation=$3 AND key=$4",[principal.workspaceId,ownerId(principal),`threads.reconcile:${id}`,key])).rows[0];
      if(!old)return null;if(old.request_hash!==createHash('sha256').update(JSON.stringify(value)).digest('hex'))throw conflict('idempotency_conflict');return this.get(principal,id);
    };
    const previous=await replay();if(previous)return previous;
    const before=await this.get(principal,id);if(before.version!==value.expected_version||before.status!=='needs_review'){const after=await replay();if(after)return after;throw conflict();}
    let proof:{owner_id:string;text:string;timestamp:string;media_type?:string;children?:{media_type:string}[]}|null=null;
    if(value.decision==='confirm_published'){
      if(typeof value.remote_id!=='string'||!/^[1-9][0-9]{0,39}$/.test(value.remote_id))throw invalid();
      try{proof=await lookup(value.remote_id);}catch{throw conflict('provider_proof_unavailable','Bukti Threads belum dapat diverifikasi. Hasil tetap perlu review.');}
      if(!proof)throw conflict('provider_proof_unavailable');
    }else if(value.remote_id!==undefined)throw invalid();
    return transaction(this.pool,async client=>{
      await assertOwner(client,principal,true);const c=await this.context(client,id,principal.workspaceId);
      const result=await this.idempotent(client,principal,`threads.reconcile:${id}`,key,value,async()=>{
        expected(c.delivery,value.expected_version);if(c.delivery.status!=='needs_review')throw conflict();
        const attempt=(await client.query('SELECT * FROM publish_attempts WHERE delivery_id=$1',[id])).rows[0];
        if(c.job.lease_until&&c.job.lease_until>c.now||attempt&&attempt.request_deadline_at>=c.now)throw conflict('request_may_be_in_flight');
        if(value.decision==='confirm_published'){
          const timestamp=Date.parse(proof!.timestamp),earliest=(attempt?.send_started_at??c.delivery.created_at) as Date;
          if(!threadsMediaProofMatches((c.delivery.snapshot as Row).threads_publication as ThreadsPublication|undefined,proof!)||proof!.owner_id!==c.delivery.provider_account_id||proof!.text!==((c.delivery.snapshot as Row).variant as Row).text||!Number.isFinite(timestamp)||timestamp<earliest.getTime()-1000||timestamp>c.now.getTime()+1000)throw conflict('provider_proof_mismatch');
          await this.setState(client,c,'published','owner_verified_threads_publication',{remote:value.remote_id as string,permalink:'not_supported'});
        }else await this.setState(client,c,'failed','confirmed_not_published');
        await this.release(client,c,true);await this.audit(client,c.delivery,'threads.delivery_reconciled',{type:'owner',id:ownerId(principal)},{decision:value.decision,reviewed_provider:true});return id;
      });return this.details(client,result,principal.workspaceId);
    });
  }
  /** Durable create boundary: a lost response can never lead to a second container create. */
  async threadsMediaPreparation(claim:WorkerClaim,position:number,containerId?:string):Promise<{create:boolean;container_id:string|null}|null>{
    if(!this.isLive||this.liveProvider!=='threads'||!Number.isInteger(position)||position< -1||position>9||containerId!==undefined&&!/^[1-9][0-9]{0,39}$/.test(containerId))throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id),plan=(c.delivery.snapshot as Row).threads_publication as ThreadsPublication|undefined;
      if(!plan||!this.owns(c,claim)||c.delivery.status!=='preparing'||position>=plan.items.length||!await this.gate(client,c))return null;
      const old=(await client.query('SELECT * FROM threads_media_preparations WHERE delivery_id=$1 AND position=$2 FOR UPDATE',[claim.delivery_id,position])).rows[0];
      if(containerId){if(!old||old.claim_token!==claim.token||old.container_id&&old.container_id!==containerId)return null;await client.query('UPDATE threads_media_preparations SET container_id=$3 WHERE delivery_id=$1 AND position=$2',[claim.delivery_id,position,containerId]);return {create:false,container_id:containerId};}
      if(old){if(!old.container_id){await this.setState(client,c,'needs_review','threads_container_uncertain');await this.release(client,c,true);return null;}return {create:false,container_id:old.container_id as string};}
      await client.query('INSERT INTO threads_media_preparations(delivery_id,position,workspace_id,brand_id,claim_token,created_at) VALUES($1,$2,$3,$4,$5,$6)',[claim.delivery_id,position,c.delivery.workspace_id,c.delivery.brand_id,claim.token,c.now]);return {create:true,container_id:null};
    });
  }
  async instagramPreparation(claim:WorkerClaim):Promise<{create:boolean;container_id:string|null}|null>{
    if(!this.isLive||this.liveProvider!=='instagram')throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);
      if(!this.owns(c,claim)||c.delivery.status!=='preparing'||!await this.gate(client,c))return null;
      const old=(await client.query('SELECT * FROM instagram_preparations WHERE delivery_id=$1',[claim.delivery_id])).rows[0];
      if(old)return {create:false,container_id:old.container_id};
      await client.query('INSERT INTO instagram_preparations(delivery_id,workspace_id,brand_id,claim_token,created_at) VALUES($1,$2,$3,$4,$5)',[claim.delivery_id,c.delivery.workspace_id,c.delivery.brand_id,claim.token,c.now]);
      await this.event(client,c.delivery,'instagram.create_started');return {create:true,container_id:null};
    });
  }
  async instagramCarouselItem(claim:WorkerClaim,position:number,containerId?:string):Promise<{create:boolean;container_id:string|null}|null>{
    if(!this.isLive||this.liveProvider!=='instagram'||!Number.isInteger(position)||position<0||position>9||containerId!==undefined&&!/^[1-9][0-9]{0,31}$/.test(containerId))throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id),plan=(c.delivery.snapshot as Row).instagram_publication as InstagramPublicationPlan|undefined;
      if(!this.owns(c,claim)||c.delivery.status!=='preparing'||!plan||plan.type!=='post'||plan.items.length<2||position>=plan.items.length||!await this.gate(client,c))return null;
      const row=(await client.query('SELECT * FROM instagram_carousel_items WHERE delivery_id=$1 AND position=$2 FOR UPDATE',[claim.delivery_id,position])).rows[0];
      if(containerId){if(!row||row.claim_token!==claim.token||row.container_id&&row.container_id!==containerId)return null;await client.query('UPDATE instagram_carousel_items SET container_id=$3 WHERE delivery_id=$1 AND position=$2',[claim.delivery_id,position,containerId]);return {create:false,container_id:containerId};}
      if(row)return {create:false,container_id:row.container_id};
      await client.query('INSERT INTO instagram_carousel_items(delivery_id,workspace_id,brand_id,position,claim_token,created_at) VALUES($1,$2,$3,$4,$5,$6)',[claim.delivery_id,c.delivery.workspace_id,c.delivery.brand_id,position,claim.token,c.now]);return {create:true,container_id:null};
    });
  }
  async instagramContainer(claim:WorkerClaim,containerId:string):Promise<boolean>{
    if(!this.isLive||this.liveProvider!=='instagram'||!/^[1-9][0-9]{0,31}$/.test(containerId))throw invalid();
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);
      if(!this.owns(c,claim)||c.delivery.status!=='preparing')return false;
      const row=(await client.query('SELECT * FROM instagram_preparations WHERE delivery_id=$1 FOR UPDATE',[claim.delivery_id])).rows[0];
      if(!row||row.claim_token!==claim.token||row.container_id&&row.container_id!==containerId)return false;
      await client.query('UPDATE instagram_preparations SET container_id=$2 WHERE delivery_id=$1',[claim.delivery_id,containerId]);
      // Persist the response even if a stop was requested during the HTTP call. The next gate stops send.
      await client.query("UPDATE deliveries SET preparation_container_id=$2,stage='processing',version=version+1,updated_at=$3 WHERE id=$1",[claim.delivery_id,containerId,c.now]);
      return true;
    });
  }
  async instagramReported(claim:WorkerClaim,attemptId:string,remoteId:string):Promise<boolean>{
    if(!this.isLive||this.liveProvider!=='instagram'||!/^[1-9][0-9]{0,31}$/.test(remoteId))throw invalid();requireResourceId(attemptId);
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);
      if(!this.owns(c,claim)||c.delivery.status!=='publishing')return false;
      if(!(await client.query('SELECT 1 FROM publish_attempts WHERE id=$1 AND delivery_id=$2 AND claim_token=$3 AND completed_at IS NULL',[attemptId,claim.delivery_id,claim.token])).rowCount)return false;
      await client.query('INSERT INTO instagram_publish_results(attempt_id,workspace_id,brand_id,delivery_id,remote_id,reported_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(attempt_id) DO NOTHING',[attemptId,c.delivery.workspace_id,c.delivery.brand_id,claim.delivery_id,remoteId,c.now]);
      return (await client.query('SELECT remote_id FROM instagram_publish_results WHERE attempt_id=$1',[attemptId])).rows[0].remote_id===remoteId;
    });
  }
  private async instagramProof(client:PoolClient,c:Context,attempt:Row,proof:InstagramPublication,remoteId:string):Promise<boolean>{
    const timestamp=Date.parse(proof.timestamp),earliest=attempt.send_started_at as Date,deadline=attempt.request_deadline_at as Date;
    const plan=(c.delivery.snapshot as Row).instagram_publication as InstagramPublicationPlan|undefined;
    const expectedType=plan?.type==='reel'||plan?.items[0]?.kind==='video'?'VIDEO':plan&&plan.items.length>1?'CAROUSEL_ALBUM':'IMAGE';
    const matches=proof.id===remoteId&&proof.media_type===expectedType
      &&(!plan||proof.media_product_type===(plan.type==='reel'?'REELS':plan.type==='story'?'STORY':'FEED'))
      &&(!plan||plan.items.length<2||proof.children?.length===plan.items.length&&proof.children.every(child=>child.media_type==='IMAGE')&&new Set(proof.children.map(child=>child.id)).size===plan.items.length)
      &&proof.caption===((c.delivery.snapshot as Row).variant as Row).text&&Number.isFinite(timestamp)
      &&timestamp>=earliest.getTime()-1000&&timestamp<=Math.min(c.now.getTime()+1000,deadline.getTime()+1000)
      &&typeof proof.permalink==='string'&&(plan?.type==='story'?/^https:\/\/(?:www\.)?instagram\.com\/stories\/[A-Za-z0-9_.]+\/[0-9]+\/?$/:/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel)\/[A-Za-z0-9_-]+\/$/).test(proof.permalink);
    if(!matches||c.account.provider_account_id!==c.delivery.provider_account_id||c.account.binding_version!==c.delivery.binding_version)return false;
    const routine=(await client.query(`SELECT 1 FROM instagram_send_authorizations h
      JOIN instagram_publish_checks k ON k.id=h.check_id LEFT JOIN instagram_operating_permits e ON e.id=h.permit_id
      WHERE h.attempt_id=$1 AND h.workspace_id=$2 AND h.brand_id=$3 AND h.delivery_id=$4 AND h.approval_id=$5 AND h.snapshot_hash=$6
      AND k.workspace_id=h.workspace_id AND k.brand_id=h.brand_id AND k.account_id=$7 AND k.provider_account_id=$8 AND k.binding_version=$9
      AND $10::text IN(k.subject_id,k.provider_account_id)
      AND k.checked_at<=$11 AND k.valid_until>$11 AND (k.revoked_at IS NULL OR k.revoked_at>$11)
      AND ((e.workspace_id=k.workspace_id AND e.brand_id=k.brand_id AND e.account_id=k.account_id AND e.provider_account_id=k.provider_account_id
       AND e.binding_version=k.binding_version AND e.app_id=k.app_id AND e.enabled_by=k.checked_by
       AND e.created_at<=$11 AND e.valid_until>$11 AND (e.revoked_at IS NULL OR e.revoked_at>$11))
       OR (h.permit_id IS NULL AND k.checked_by=$12 AND $13='owner'))`,
      [attempt.id,c.delivery.workspace_id,c.delivery.brand_id,c.delivery.id,c.delivery.approval_id,c.delivery.snapshot_hash,c.delivery.account_id,c.delivery.provider_account_id,c.delivery.binding_version,proof.owner_id,earliest,c.delivery.scheduled_by,c.delivery.scheduled_by_type])).rowCount;
    if(routine)return true;
    // Media owner may be the app-scoped subject rather than the publishing-path user ID.
    // Both identities must come from the immutable, scoped check valid at the actual send.
    // Later pause/expiry/revocation does not erase evidence of a completed public effect.
    return !!(await client.query(`SELECT 1 FROM instagram_publish_checks k JOIN live_activation_evidence e
      ON e.workspace_id=k.workspace_id AND e.brand_id=k.brand_id AND e.account_id=k.account_id
      AND e.provider_account_id=k.provider_account_id AND e.binding_version=k.binding_version AND e.checked_by=k.checked_by
      WHERE k.workspace_id=$1 AND k.brand_id=$2 AND k.account_id=$3 AND k.provider_account_id=$4 AND k.binding_version=$5
      AND e.approval_id=$6 AND e.snapshot_hash=$7 AND $8::text IN(k.subject_id,k.provider_account_id)
      AND k.checked_at<=$9 AND k.valid_until>$9 AND (k.revoked_at IS NULL OR k.revoked_at>$9)
      AND e.created_at<=$9 AND e.valid_until>$9 AND (e.revoked_at IS NULL OR e.revoked_at>$9) LIMIT 1`,
      [c.delivery.workspace_id,c.delivery.brand_id,c.delivery.account_id,c.delivery.provider_account_id,c.delivery.binding_version,c.delivery.approval_id,c.delivery.snapshot_hash,proof.owner_id,earliest])).rowCount;
  }
  async instagramVerified(claim:WorkerClaim,attemptId:string,proof:InstagramPublication):Promise<boolean>{
    if(!this.isLive||this.liveProvider!=='instagram')throw invalid();requireResourceId(attemptId);
    return transaction(this.pool,async client=>{
      const c=await this.context(client,claim.delivery_id);if(!this.owns(c,claim)||c.delivery.status!=='publishing')return false;
      const attempt=(await client.query('SELECT * FROM publish_attempts WHERE id=$1 AND delivery_id=$2 AND claim_token=$3 AND completed_at IS NULL',[attemptId,claim.delivery_id,claim.token])).rows[0];
      const reported=(await client.query('SELECT * FROM instagram_publish_results WHERE attempt_id=$1 FOR UPDATE',[attemptId])).rows[0];
      if(!attempt||!reported||!await this.instagramProof(client,c,attempt,proof,reported.remote_id))return false;
      await client.query('UPDATE instagram_publish_results SET proof=$2,verified_at=$3 WHERE attempt_id=$1 AND proof IS NULL',[attemptId,JSON.stringify(proof),c.now]);return true;
    });
  }
  /** Owner explicitly selects the remote ID; lookup is outside transactions and never republishes. */
  async reconcileInstagram(principal:Principal,id:string,input:unknown,key:string,lookup:(remoteId:string)=>Promise<InstagramPublication>):Promise<DeliveryDTO>{
    if(!this.isLive||this.liveProvider!=='instagram')throw invalid();await assertOwner(this.pool,principal);
    const value=object(input,['expected_version','decision','remote_id','reviewed_provider']);positive(value.expected_version);
    if(value.reviewed_provider!==true||!['confirm_published','confirm_not_published'].includes(String(value.decision)))throw invalid('Periksa hasil Instagram dan konfirmasikan review.');
    const previous=(await this.pool.query("SELECT request_hash FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation=$3 AND key=$4",[principal.workspaceId,ownerId(principal),`instagram.reconcile:${id}`,key])).rows[0];
    if(previous){if(previous.request_hash!==createHash('sha256').update(JSON.stringify(value)).digest('hex'))throw conflict('idempotency_conflict');return this.get(principal,id);}
    const before=await this.get(principal,id);if(before.version!==value.expected_version||before.status!=='needs_review')throw conflict();
    let proof:InstagramPublication|null=null;
    if(value.decision==='confirm_published'){
      if(typeof value.remote_id!=='string'||!/^[1-9][0-9]{0,31}$/.test(value.remote_id))throw invalid();
      try{proof=await lookup(value.remote_id);}catch{throw conflict('provider_proof_unavailable','Bukti Instagram belum dapat diperiksa. Hasil tetap perlu review.');}
    }else if(value.remote_id!==undefined)throw invalid();
    return transaction(this.pool,async client=>{
      await assertOwner(client,principal,true);const c=await this.context(client,id,principal.workspaceId);
      const result=await this.idempotent(client,principal,`instagram.reconcile:${id}`,key,value,async()=>{
        expected(c.delivery,value.expected_version);if(c.delivery.status!=='needs_review')throw conflict();
        const attempt=(await client.query('SELECT * FROM publish_attempts WHERE delivery_id=$1',[id])).rows[0];
        if(c.job.lease_until&&c.job.lease_until>c.now||attempt&&attempt.request_deadline_at>=c.now)throw conflict('request_may_be_in_flight');
        const reported=(await client.query('SELECT * FROM instagram_publish_results WHERE delivery_id=$1 FOR UPDATE',[id])).rows[0];
        if(proof){
          if(!attempt||reported&&reported.remote_id!==value.remote_id||!await this.instagramProof(client,c,attempt,proof,String(value.remote_id)))throw conflict('provider_proof_mismatch');
          if(!reported)await client.query('INSERT INTO instagram_publish_results(attempt_id,workspace_id,brand_id,delivery_id,remote_id,reported_at,proof,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7,$6)',[attempt.id,c.delivery.workspace_id,c.delivery.brand_id,id,value.remote_id,c.now,JSON.stringify(proof)]);
          else if(!reported.proof)await client.query('UPDATE instagram_publish_results SET proof=$2,verified_at=$3 WHERE attempt_id=$1',[attempt.id,JSON.stringify(proof),c.now]);
          await this.setState(client,c,'published','owner_verified_instagram_publication',{remote:String(value.remote_id)});
        }else{
          if(reported)throw conflict('provider_result_already_reported','Instagram sudah mengembalikan ID posting. Verifikasi ID itu dahulu.');
          await this.setState(client,c,'failed','confirmed_not_published');
        }
        await this.release(client,c,true);await this.audit(client,c.delivery,'instagram.delivery_reconciled',{type:'owner',id:ownerId(principal)},{decision:value.decision,reviewed_provider:true});return id;
      });return this.details(client,result,principal.workspaceId);
    });
  }
  async recordMockEffect(claim: WorkerClaim, attemptId: string): Promise<MockReceiptDTO> {
    if(this.isLive)throw invalid();
    requireResourceId(attemptId);
    return transaction(this.pool, async client => {
      const c = await this.context(client, claim.delivery_id);
      if (!this.owns(c, claim) || c.delivery.status !== 'publishing') throw conflict('lease_lost');
      const attempt = (await client.query('SELECT id FROM publish_attempts WHERE id=$1 AND delivery_id=$2 AND claim_token=$3 AND completed_at IS NULL AND request_deadline_at>=$4', [attemptId, claim.delivery_id, claim.token, c.now])).rows[0];
      if (!attempt) throw conflict('lease_lost');
      const receipt = (await client.query('INSERT INTO mock_receipts(id,workspace_id,brand_id,delivery_id,attempt_id,account_id,provider_account_id,binding_version,snapshot_hash,remote_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *', [randomUUID(), c.delivery.workspace_id, c.delivery.brand_id, claim.delivery_id, attemptId, c.delivery.account_id, c.delivery.provider_account_id, c.delivery.binding_version, c.delivery.snapshot_hash, `mock:${randomUUID()}`, c.now])).rows[0];
      await this.event(client, c.delivery, 'mock.effect_recorded');
      return { id: receipt.id as string, remote_id: receipt.remote_id as string, created_at: iso(receipt.created_at), attempt_id: receipt.attempt_id as string };
    });
  }
  async complete(claim: WorkerClaim, attemptId: string, result: PublishResult): Promise<boolean> {
    requireResourceId(attemptId);
    return transaction(this.pool, async client => {
      const c = await this.context(client, claim.delivery_id);
      if (!this.owns(c, claim) || c.delivery.status !== 'publishing') return false;
      const attempt = (await client.query('SELECT * FROM publish_attempts WHERE id=$1 AND delivery_id=$2 AND claim_token=$3 AND completed_at IS NULL FOR UPDATE', [attemptId, claim.delivery_id, claim.token])).rows[0];
      if (!attempt) return false;
      if (!['published', 'rejected', 'ambiguous'].includes(result.outcome)) throw invalid();
      let remote: string | null = null; let reason: string | null = null;
      if (result.outcome === 'published') {
        if(this.isLive){if(!/^[1-9][0-9]{0,39}$/.test(result.remote_id))throw invalid();}
        else if (!/^mock:[0-9a-f-]{36}$/.test(result.remote_id) || !(await client.query('SELECT 1 FROM mock_receipts WHERE delivery_id=$1 AND attempt_id=$2 AND remote_id=$3 AND snapshot_hash=$4', [claim.delivery_id, attemptId, result.remote_id, c.delivery.snapshot_hash])).rowCount) throw invalid('Bukti efek simulasi diperlukan.');
        if(this.isLive&&this.liveProvider==='instagram'&&!(await client.query('SELECT 1 FROM instagram_publish_results WHERE attempt_id=$1 AND delivery_id=$2 AND remote_id=$3 AND verified_at IS NOT NULL',[attemptId,claim.delivery_id,result.remote_id])).rowCount)throw invalid('Bukti hasil Instagram diperlukan.');
        if(this.isLive&&this.liveProvider==='facebook'&&result.remote_id!==c.delivery.preparation_container_id)throw invalid('ID hasil Reel Facebook harus cocok dengan sesi unggah.');
        remote = result.remote_id;
      } else {
        if (!(this.isLive?[`${this.liveProvider}_publish_rejected`,`${this.liveProvider}_publish_uncertain`,'worker_interrupted','result_unavailable']:['mock_publish_rejected', 'mock_publish_timeout', 'worker_interrupted', 'result_unavailable']).includes(result.reason)) throw invalid(); reason = result.reason;
        if (result.outcome === 'rejected' && (await client.query('SELECT id FROM mock_receipts WHERE delivery_id=$1', [claim.delivery_id])).rowCount) throw invalid('Receipt sudah ada; hasil tidak boleh dinyatakan ditolak tanpa efek.');
      }
      await client.query('UPDATE publish_attempts SET completed_at=$2,outcome=$3,reason=$4,remote_id=$5 WHERE id=$1', [attemptId, c.now, result.outcome, reason, remote]);
      if (result.outcome === 'published') await this.setState(client, c, 'published', null, { remote: remote!,...(this.isLive&&this.liveProvider==='instagram'?{}:{permalink:result.permalink_status??'not_supported'}) });
      else await this.setState(client, c, result.outcome === 'rejected' ? 'failed' : 'needs_review', reason);
      await this.release(client, c, true); await this.audit(client, c.delivery, 'mock.send_completed', { type: 'system', id: claim.worker_id }, { outcome: result.outcome, reason }); return true;
    });
  }
  async preparationFailed(claim: WorkerClaim, failure: PreparationFailure): Promise<boolean> {
    if (!['retryable', 'rate_limit', 'permanent'].includes(failure.kind) || !(this.isLive?[`${this.liveProvider}_prepare_retry`,`${this.liveProvider}_prepare_rejected`,`${this.liveProvider}_rate_limit`,`${this.liveProvider}_credential_unavailable`]:['mock_prepare_retry', 'mock_prepare_rejected', 'mock_rate_limit', 'media_unavailable', 'media_checksum_mismatch']).includes(failure.reason)) throw invalid();
    return transaction(this.pool, async client => {
      const c = await this.context(client, claim.delivery_id);
      if (!this.owns(c, claim) || !['scheduled', 'preparing', 'retry_wait'].includes(c.delivery.status as string)) return false;
      if (!await this.gate(client, c)) return false;
      const failures = Number(c.delivery.preparation_failures) + 1;
      await client.query('UPDATE deliveries SET preparation_failures=$2 WHERE id=$1', [claim.delivery_id, failures]);
      if (failure.kind === 'permanent' || failures >= 5) {
        await this.setState(client, c, 'failed', failure.kind === 'permanent' ? failure.reason : 'preparation_retry_exhausted'); await this.release(client, c, true);
      } else {
        const random = Math.min(1, Math.max(0, this.random()));
        const backoff = Math.min(3600, 5 * 2 ** (failures - 1) * (1 + random));
        const retryAfter = failure.retry_after_seconds === undefined ? 0 : Number(failure.retry_after_seconds);
        if (!Number.isFinite(retryAfter) || retryAfter < 0 || retryAfter > 86400) throw invalid();
        const next = new Date(c.now.getTime() + Math.max(backoff, retryAfter) * 1000);
        if (failure.kind === 'rate_limit') await client.query(this.controlSql('UPDATE mock_account_controls SET cooldown_until=GREATEST(COALESCE(cooldown_until,$2),$2),updated_at=$3 WHERE account_id=$1'), [c.delivery.account_id, next, c.now]);
        await this.setState(client, c, 'retry_wait', failure.reason, { next }); await this.release(client, c, false, next);
      }
      await this.audit(client, c.delivery, 'mock.preparation_failed', { type: 'system', id: claim.worker_id }, { reason: failure.reason, failures }); return true;
    });
  }
  async recoverExpired(): Promise<number> {
    const ids = await transaction(this.pool, async client => {
      const now = await this.now(client);
      return (await client.query('SELECT j.delivery_id FROM jobs j JOIN deliveries d ON d.id=j.delivery_id WHERE d.is_mock=$2 AND ($3::text IS NULL OR d.provider=$3) AND NOT j.done AND j.lease_until<=$1 ORDER BY j.lease_until LIMIT 100', [now,!this.isLive,this.isLive?this.liveProvider:null])).rows.map(r => r.delivery_id as string);
    });
    let count = 0;
    for (const id of ids) await transaction(this.pool, async client => {
      const c = await this.context(client, id);
      if (c.job.done || !c.job.lease_until || new Date(c.job.lease_until as Date).getTime() > c.now.getTime()) return;
      const attempt = (await client.query('SELECT * FROM publish_attempts WHERE delivery_id=$1', [id])).rows[0];
      if (attempt || c.delivery.status === 'publishing') {
        if (attempt && !attempt.completed_at) await client.query("UPDATE publish_attempts SET completed_at=$2,outcome='ambiguous',reason='worker_interrupted' WHERE id=$1", [attempt.id, c.now]);
        if (!terminal.includes(c.delivery.status as string)) await this.setState(client, c, 'needs_review', 'worker_interrupted_after_send');
        await this.release(client, c, true);
      } else if (terminal.includes(c.delivery.status as string) || ['blocked', 'needs_review'].includes(c.delivery.status as string)) await this.release(client, c, true);
      else {
        await this.release(client, c, false, c.now); await this.event(client, c.delivery, 'lease.recovered_before_send');
      }
      count++;
    });
    return count;
  }
  async workerHeartbeat(workerId: string, state: 'idle' | 'working' | 'stopped', currentDeliveryId?: string): Promise<void> {
    requireResourceId(workerId); if (currentDeliveryId) requireResourceId(currentDeliveryId);
    if (!['idle', 'working', 'stopped'].includes(state)) throw invalid();
    await transaction(this.pool, async client => {
      const now = await this.now(client);
      await client.query(`INSERT INTO worker_heartbeats(workspace_id,worker_id,last_heartbeat_at,state,current_delivery_id,is_mock,provider)
        SELECT w.id,$1,$2,CASE WHEN $3='stopped' THEN 'stopped' WHEN d.workspace_id=w.id THEN $3 ELSE 'idle' END,CASE WHEN d.workspace_id=w.id THEN d.id ELSE NULL END,$5,$6 FROM workspaces w LEFT JOIN deliveries d ON d.id=$4 AND d.is_mock=$5 AND ($5 OR d.provider=$6)
        ON CONFLICT(workspace_id,worker_id,is_mock) DO UPDATE SET last_heartbeat_at=excluded.last_heartbeat_at,state=excluded.state,current_delivery_id=excluded.current_delivery_id`, [workerId, now, state, currentDeliveryId ?? null,!this.isLive,this.liveProvider]);
    });
  }
}
