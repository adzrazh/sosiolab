import {threadsVariantIssue,type ThreadsMediaService} from './threads-media.js';
import {facebookReelIssue,facebookReelPlan,facebookVariantIssue,type FacebookPublicationService} from './facebook-publication.js';
import {instagramPostType,instagramVariantIssue} from './instagram-publication.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { transaction } from '../database/index.js';
import { DomainError, type Principal } from './index.js';
import { connectionIssue } from './connection-access.js';
import type {InstagramImageService} from './instagram-images.js';
import {instagramImageTextValid} from '../providers/instagram-publishing.js';
import { assertOwner, assertOwnerBrand, authorizeBrand, authorizeAccount, accessibleBrandIds, requireResourceId, type QueryClient } from './access.js';
import type { ApprovalDTO, ApprovalInput, ContentDTO, MockAccountDTO, ProfileDTO, ProfileData, Provider, RevisionDTO, SnapshotAsset, SourceInput, VariantDTO, PreflightDTO } from './editorial-types.js';

type Row = Record<string, unknown>;
export interface ContentManagementDTO {
 id:string;brand_id:string;version:number;title:string;archived:boolean;can_delete:boolean;
 deliveries:{id:string;provider:Provider;is_mock:boolean;status:string;version:number;local_time:string;timezone:string;can_cancel:boolean}[];
}
const providers: Provider[] = ['threads', 'instagram', 'facebook'];
const invalid = (message = 'Data editorial tidak valid.', code = 'payload_invalid') => new DomainError(422, code, message);
const missing = () => new DomainError(404, 'not_found', 'Resource editorial tidak ditemukan.');
const conflict = () => new DomainError(409, 'revision_changed', 'Revisi berubah. Muat versi terbaru sebelum menyimpan.');
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const iso = (date: unknown) => (date as Date).toISOString();

function object(input: unknown, keys: string[]): Row {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const value = input as Row;
  if (Object.keys(value).some(key => !keys.includes(key))) throw invalid('Field yang dikirim tidak didukung.');
  return value;
}
function text(input: unknown, field: string, max: number, required = false): string {
  // Control codepoints are explicitly forbidden in editable text.
  // eslint-disable-next-line no-control-regex
  if (typeof input !== 'string' || input.trim().length > max || (required && !input.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input)) throw invalid(`${field} tidak valid (maksimum ${max} karakter).`);
  return input.trim();
}
function array(input: unknown, max: number): unknown[] {
  if (!Array.isArray(input) || input.length > max) throw invalid(`Daftar maksimum ${max} item.`);
  return input;
}
function provider(input: unknown): Provider {
  if (!providers.includes(input as Provider)) throw invalid('Platform belum didukung.');
  return input as Provider;
}
function version(input: unknown, zero = false): number {
  if (!Number.isSafeInteger(input) || Number(input) < (zero ? 0 : 1)) throw invalid('expected_version diperlukan.', 'version_required');
  return Number(input);
}
function sourceUrl(input: unknown): string {
  const value = text(input, 'URL sumber', 2000, true);
  try {
    const parsed = new URL(value);
    const parameters = [...parsed.searchParams.keys(), ...new URLSearchParams(parsed.hash.slice(1)).keys()];
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parameters.some(key => /token|secret|password|authorization|signature|^sig$|^code$|^state$|^key$|api.?key/i.test(key))) throw new Error('invalid url');
    return parsed.toString();
  } catch { throw invalid('Gunakan URL http/https tanpa credential atau parameter rahasia.'); }
}
function dateOnly(input: unknown, field: string, allowEmpty = false): string {
  if (allowEmpty && input === '') return '';
  const value = text(input, field, 10, true);
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Temporal.PlainDate.from(value).toString() !== value) throw new Error('date');
  } catch { throw invalid(`${field} harus tanggal YYYY-MM-DD yang valid.`); }
  return value;
}
function normalizeProfile(input: unknown): ProfileData {
  const stringKeys = ['product_description', 'audience', 'objectives', 'voice', 'preferred_words', 'forbidden_words', 'visual_rules', 'cta', 'language'] as const;
  const arrayKeys = ['pillars', 'claim_sources', 'official_domains'] as const;
  const value = object(input, [...stringKeys, ...arrayKeys]);
  const result = {} as ProfileData;
  for (const key of stringKeys) result[key] = text(value[key] ?? '', key, key === 'visual_rules' ? 4000 : 2000);
  for (const key of arrayKeys) result[key] = array(value[key] ?? [], 30).map(item => text(item, key, 2000, true));
  result.official_domains = result.official_domains.map(item => {
    const url = sourceUrl(item.includes('://') ? item : `https://${item}`);
    const parsed = new URL(url);
    if (parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) throw invalid('Domain resmi tidak memakai path, query atau fragment.');
    return parsed.origin;
  });
  return result;
}

export function resolveLocalSchedule(localTime: unknown, timeZone: unknown, choice: unknown = 'reject'): { local_time: string; timezone: string; scheduled_at: string; disambiguation: 'reject' | 'earlier' | 'later' } {
  const local = text(localTime, 'Waktu lokal', 16, true);
  const zone = text(timeZone, 'Zona waktu', 100, true);
  if (!['reject', 'earlier', 'later'].includes(choice as string)) throw invalid('Pilihan waktu berulang tidak valid.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw invalid('Waktu lokal memakai YYYY-MM-DDTHH:mm.');
  try {
    if (!zone.includes('/') && zone !== 'UTC') throw new Error('zone');
    new Intl.DateTimeFormat('id', { timeZone: zone }).format();
  } catch { throw invalid('Gunakan zona waktu IANA yang valid.', 'invalid_timezone'); }
  const disambiguation = choice as 'reject' | 'earlier' | 'later';
  try {
    const plain = Temporal.PlainDateTime.from(local);
    const zoned = Temporal.ZonedDateTime.from({ timeZone: zone, year: plain.year, month: plain.month, day: plain.day, hour: plain.hour, minute: plain.minute }, { disambiguation });
    if (!zoned.toPlainDateTime().equals(plain)) throw new Error('nonexistent local time');
    return { local_time: local, timezone: zone, scheduled_at: new Date(zoned.epochMilliseconds).toISOString(), disambiguation };
  } catch { throw invalid('Waktu lokal tidak ada atau berulang karena DST. Pilih waktu lain; untuk waktu berulang pilih kemunculan pertama/kedua secara eksplisit.', 'local_time_invalid'); }
}

function profileDTO(row: Row): ProfileDTO { return { id: row.id as string, brand_id: row.brand_id as string, version: row.version as number, data: row.data as ProfileData, created_at: iso(row.created_at) }; }
function revisionDTO(row: Row): RevisionDTO {
  const payload = row.payload as Omit<RevisionDTO, 'id' | 'revision_no' | 'profile_revision_id' | 'created_at'>;
  return { id: row.id as string, revision_no: row.revision_no as number, ...payload, profile_revision_id: row.profile_revision_id as string | null, created_at: iso(row.created_at), created_by_type: (row.created_by_type ?? 'owner') as 'owner' | 'ai', created_by_principal_id: row.created_by_principal_id as string | null ?? null };
}
function approvalDTO(row: Row): ApprovalDTO {
  return { id: row.id as string, content_id: row.content_id as string, brand_id: row.brand_id as string, revision_id: row.revision_id as string, account_id: row.account_id as string, provider: row.provider as Provider, local_time: row.local_time as string, timezone: row.timezone as string, scheduled_at: iso(row.scheduled_at), snapshot_hash: row.snapshot_hash as string, approval_version: row.approval_version as number, snapshot: row.snapshot as Row, approval_mode: 'assisted', approved_by_type: 'operator', invalidated_at: row.invalidated_at ? iso(row.invalidated_at) : null, invalidation_reason: row.invalidation_reason as string | null, created_at: iso(row.created_at) };
}
function accountDTO(row: Row): MockAccountDTO { return { id: row.id as string, brand_id: row.brand_id as string, provider: row.provider as Provider, display_name: row.display_name as string, binding_version: row.binding_version as number, is_mock: Boolean(row.is_mock), publishing_paused: Boolean(row.publishing_paused) }; }

function readinessIssues(content: ContentDTO, profile: Row | undefined, brandZone: string, channel: Provider, scheduledAt: string, realFacebookReel=false): string[] {
  const issues: string[] = [];
  if(content.archived_at)issues.push('content_archived');
  if (Date.parse(scheduledAt) <= Date.now()) issues.push('schedule_in_past');
  const direct=content.revision.editorial_mode==='direct'&&content.revision.created_by_type==='owner';
  if (!direct&&(!profile || content.revision.profile_revision_id !== profile.id)) issues.push('profile_changed');
  const data = profile?.data as ProfileData | undefined;
  if (!direct&&(!data?.audience || !data.voice || !data.product_description)) issues.push('profile_incomplete');
  const today = Temporal.Now.plainDateISO(brandZone).toString();
  if (!direct&&(!content.revision.sources.length || content.revision.sources.some(source => !source.note || !source.checked_at || source.checked_at > today))) issues.push('sources_incomplete');
  const variant = content.revision.variants.find(v => v.provider === channel);
  if ((!variant?.text && !(variant&&(channel==='instagram'&&instagramPostType(variant)==='story'||channel==='threads'&&variant.assets.length>0||realFacebookReel&&variant.format==='video'))) || Array.from(variant?.text??'').length > (channel === 'threads' ? 500 : channel === 'instagram' ? 2200 : 5000)) issues.push('variant_incomplete');
  if (variant && ((channel === 'threads' && Boolean(threadsVariantIssue(variant))) || (channel === 'instagram' && Boolean(instagramVariantIssue(variant))) || (channel === 'facebook' && (variant.format === 'video' && !realFacebookReel || (variant.format === 'image' && variant.assets.length !== 1) || (variant.format === 'text' && variant.assets.length !== 0))))) issues.push('variant_incomplete');
  if (variant && (variant.format==='image'||variant.format==='carousel') && (!variant.alt_text || variant.assets.some(asset => !asset.rights_note))) issues.push('media_incomplete');
  return [...new Set(issues)];
}

async function audit(client: PoolClient, principal: Principal, brandId: string, target: string, action: string, metadata: Row = {}) {
  await client.query('INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), principal.type, principal.type === 'owner' ? principal.userId : principal.principalId, principal.workspaceId, brandId, action, target, JSON.stringify(metadata)]);
}

async function idempotent<T>(client: PoolClient, principal: Principal, operation: string, key: unknown, request: unknown, action: () => Promise<T>, replay?: (stored: T) => Promise<T>): Promise<T> {
  const actorId = principal.type === 'owner' ? principal.userId : principal.principalId;
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw invalid('Idempotency-Key 8–128 karakter diperlukan.', 'idempotency_key_required');
  const requestHash = hash(request);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${principal.workspaceId}:${principal.type}:${actorId}:${operation}:${key}`]);
  const existing = await client.query('SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type=$2 AND actor_id=$3 AND operation=$4 AND key=$5', [principal.workspaceId, principal.type, actorId, operation, key]);
  if (existing.rows[0]) {
    if (existing.rows[0].request_hash !== requestHash) throw new DomainError(409, 'idempotency_conflict', 'Kunci permintaan sudah dipakai untuk data berbeda.');
    return replay ? replay(existing.rows[0].response as T) : existing.rows[0].response as T;
  }
  const result = await action();
  await client.query('INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7)', [principal.workspaceId, principal.type, actorId, operation, key, requestHash, JSON.stringify(result)]);
  return result;
}

async function normalizeContent(client: QueryClient, principal: Principal, brandId: string, input: unknown): Promise<Omit<RevisionDTO, 'id' | 'revision_no' | 'created_at'>> {
  const value = object(input, ['title', 'brief', 'sources', 'variants', 'profile_revision_id','editorial_mode','draft_plan']);
  if(value.editorial_mode!==undefined&&!['guided','direct'].includes(value.editorial_mode as string))throw invalid('Mode editorial tidak valid.');
  if(principal.type!=='owner'&&(value.editorial_mode==='direct'||value.draft_plan!==undefined))throw new DomainError(403,'owner_required','Posting langsung dan rencana draf hanya dapat ditulis owner.');
  const direct=value.editorial_mode==='direct';
  const title = text(value.title??'', 'Judul', 200, !direct);
  const brief = text(value.brief ?? '', 'Brief', 6000);
  const profileId = value.profile_revision_id ?? null;
  if(direct&&profileId!==null)throw invalid('Posting langsung tidak memakai profil editorial.');
  if (profileId !== null) {
    requireResourceId(profileId);
    if (!(await client.query('SELECT id FROM brand_profile_revisions WHERE workspace_id=$1 AND brand_id=$2 AND id=$3', [principal.workspaceId, brandId, profileId])).rowCount) throw missing();
  }
  const sources: SourceInput[] = array(value.sources ?? [], 30).map(raw => {
    const source = object(raw, ['url', 'note', 'checked_at']);
    return { url: sourceUrl(source.url), note: text(source.note ?? '', 'Catatan sumber', 3000), checked_at: dateOnly(source.checked_at ?? '', 'Tanggal pemeriksaan', true) };
  });
  const variants: VariantDTO[] = [];
  for (const raw of array(value.variants ?? [], 3)) {
    const variant = object(raw, ['provider', 'format', 'text', 'asset_ids', 'alt_text','instagram']);
    const channel = provider(variant.provider);
    if (variants.some(v => v.provider === channel)) throw invalid('Hanya satu varian per platform pada F2.');
    if (!(channel!=='facebook'?['text','image','video','carousel']:['text','image','video']).includes(variant.format as string)) throw invalid('Format draf belum didukung.');
    const ids = array(variant.asset_ids ?? [], 10).map(id => { requireResourceId(id); return id; });
    if (new Set(ids).size !== ids.length) throw invalid('Aset yang sama tidak boleh berulang pada varian.');
    if (ids.length) await authorizeBrand(client, principal, brandId, 'media:read');
    const rows = ids.length ? await client.query('SELECT id,checksum,mime,bytes,width,height,rights_note,video FROM assets WHERE workspace_id=$1 AND brand_id=$2 AND state=$3 AND id=ANY($4::uuid[])', [principal.workspaceId, brandId, 'ready', ids]) : { rows: [] };
    if (rows.rows.length !== ids.length) throw missing();
    const assets = ids.map(id => {const row={...rows.rows.find(row=>row.id===id)};if(!row.video)delete row.video;return row as unknown as SnapshotAsset;});
    let instagram:import('./editorial-types.js').VariantInput['instagram'];
    if(variant.instagram!==undefined){const value=object(variant.instagram,['type','share_to_feed']);if(channel!=='instagram'||!['post','reel','story'].includes(String(value.type))||typeof value.share_to_feed!=='boolean'||value.type!=='reel'&&value.share_to_feed)throw invalid('Jenis posting Instagram tidak valid.');instagram={type:value.type as 'post'|'reel'|'story',share_to_feed:value.share_to_feed};}
    if (channel === 'facebook') {
      const videoDraft = variant.format === 'video';
      if (videoDraft ? assets.length !== 1 || assets[0].mime !== 'video/mp4' : assets.some(asset => asset.mime === 'video/mp4')) {
        throw invalid('Draf Reel Facebook memerlukan satu video MP4.');
      }
    }
    const canonical = { provider: channel, format: variant.format as import('./editorial-types.js').VariantInput['format'], text: text(variant.text ?? '', 'Teks varian', 10000), asset_ids: ids, alt_text: text(variant.alt_text ?? '', 'Alt text', 2000), assets,...instagram?{instagram}:{} };
    variants.push({ ...canonical, payload_hash: hash(canonical) });
  }
  if(direct&&variants.length!==1)throw invalid('Posting langsung memakai satu kanal.');
  let plan: import('./editorial-types.js').DraftPlan|null|undefined;
  if(value.draft_plan!==undefined){
    if(value.draft_plan===null)plan=null;
    else {
      const raw=object(value.draft_plan,['provider','local_time','timezone','disambiguation','instagram']);
      const channel=provider(raw.provider);if(!variants.some(v=>v.provider===channel))throw invalid('Kanal rencana draf tidak sesuai varian.');
      plan={provider:channel,...resolveLocalSchedule(raw.local_time,raw.timezone,raw.disambiguation??'reject')};
      if(raw.instagram!==undefined){
        if(channel!=='instagram')throw invalid('Kebijakan gambar hanya untuk Instagram.');
        const policy=object(raw.instagram,['is_ai_generated','background']);
        if(typeof policy.is_ai_generated!=='boolean'||policy.background!==undefined&&(typeof policy.background!=='string'||!/^#[0-9a-fA-F]{6}$/.test(policy.background)))throw invalid('Kebijakan gambar Instagram tidak valid.');
        plan.instagram={is_ai_generated:policy.is_ai_generated,...policy.background?{background:policy.background as string}:{}};
      }
    }
  }
  const derived=variants[0]?.text.trim().replace(/\s+/g,' ').slice(0,100)||`Draf ${variants[0]?.provider??'posting'}`;
  return { title: title||derived, brief, sources, variants, profile_revision_id: profileId,...value.editorial_mode!==undefined?{editorial_mode:value.editorial_mode as 'guided'|'direct'}:{},...plan!==undefined?{draft_plan:plan}:{} };
}

async function insertRevision(client: PoolClient, principal: Principal, itemId: string, brandId: string, revisionNo: number, data: Omit<RevisionDTO, 'id' | 'revision_no' | 'created_at'>) {
  const id = randomUUID();
  const { profile_revision_id, ...payload } = data;
  await client.query('INSERT INTO content_revisions(id,workspace_id,brand_id,content_item_id,revision_no,profile_revision_id,payload,created_by,created_by_type,created_by_principal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, principal.workspaceId, brandId, itemId, revisionNo, profile_revision_id, JSON.stringify(payload), principal.type === 'owner' ? principal.userId : null, principal.type, principal.type === 'ai' ? principal.principalId : null]);
  for (const variant of data.variants) for (let position = 0; position < variant.asset_ids.length; position++) await client.query('INSERT INTO content_revision_assets(workspace_id,brand_id,revision_id,provider,asset_id,position) VALUES($1,$2,$3,$4,$5,$6)', [principal.workspaceId, brandId, id, variant.provider, variant.asset_ids[position], position]);
  return id;
}

async function itemRow(client: QueryClient, principal: Principal, id: string, lock = false, capability: 'content:read' | 'content:write' = 'content:read'): Promise<Row> {
  requireResourceId(id);
  const found = await client.query('SELECT * FROM content_items WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, id]);
  const item = found.rows[0] as Row | undefined;
  if (!item) throw missing();
  await authorizeBrand(client, principal, item.brand_id as string, capability, lock);
  if (lock) {
    const current = await client.query('SELECT * FROM content_items WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [principal.workspaceId, id]);
    return current.rows[0] as Row;
  }
  return item;
}
async function permittedAccountRows(client: QueryClient, principal: Principal, rows: Row[], capability: 'account:read' | 'calendar:read'): Promise<Row[]> {
  if (principal.type === 'owner') return rows;
  const permitted: Row[] = [];
  for (const row of rows) {
    try {
      await authorizeAccount(client, principal, row.brand_id as string, (row.account_id ?? row.id) as string, capability);
      permitted.push(row);
    } catch (error) {
      if (!(error instanceof DomainError) || ![403, 404].includes(error.status)) throw error;
    }
  }
  return permitted;
}
async function details(client: QueryClient, principal: Principal, item: Row): Promise<ContentDTO> {
  const revision = await client.query('SELECT * FROM content_revisions WHERE workspace_id=$1 AND brand_id=$2 AND content_item_id=$3 AND revision_no=$4', [principal.workspaceId, item.brand_id, item.id, item.version]);
  if (!revision.rows[0]) throw missing();
  const approvals = await client.query('SELECT * FROM approvals WHERE workspace_id=$1 AND brand_id=$2 AND content_id=$3 ORDER BY created_at DESC,id', [principal.workspaceId, item.brand_id, item.id]);
  const visibleApprovals = await permittedAccountRows(client, principal, approvals.rows, 'account:read');
  return { id: item.id as string, brand_id: item.brand_id as string, version: item.version as number, archived_at: item.archived_at ? iso(item.archived_at) : null, created_at: iso(item.created_at), updated_at: iso(item.updated_at), revision: revisionDTO(revision.rows[0]), approvals: visibleApprovals.map(approvalDTO) };
}

export class EditorialService {
  constructor(private readonly pool: Pool,private readonly options:{liveThreads?:boolean;liveInstagram?:boolean;liveFacebook?:boolean;instagramImages?:InstagramImageService;threadsMedia?:ThreadsMediaService;facebookImages?:FacebookPublicationService;facebookReels?:boolean}={}) {}

  async getProfiles(principal: Principal, brandId: string): Promise<ProfileDTO[]> {
    return transaction(this.pool, async client => {
      await authorizeBrand(client, principal, brandId, 'brand:read');
      return (await client.query('SELECT * FROM brand_profile_revisions WHERE workspace_id=$1 AND brand_id=$2 ORDER BY version DESC', [principal.workspaceId, brandId])).rows.map(profileDTO);
    });
  }
  async saveProfile(principal: Principal, brandId: string, input: unknown, key: string): Promise<ProfileDTO> {
    const value = object(input, ['expected_version', 'data']);
    const expected = version(value.expected_version, true);
    const data = normalizeProfile(value.data);
    return transaction(this.pool, async client => {
      await assertOwnerBrand(client, principal, brandId, true);
      return idempotent(client, principal, `profile.save:${brandId}`, key, { expected_version: expected, data }, async () => {
        const latest = await client.query('SELECT version FROM brand_profile_revisions WHERE workspace_id=$1 AND brand_id=$2 ORDER BY version DESC LIMIT 1', [principal.workspaceId, brandId]);
        const current = latest.rows[0]?.version ?? 0;
        if (current !== expected) throw conflict();
        const id = randomUUID();
        const inserted = await client.query('INSERT INTO brand_profile_revisions(id,workspace_id,brand_id,version,data,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [id, principal.workspaceId, brandId, current + 1, JSON.stringify(data), principal.type === 'owner' ? principal.userId : null]);
        await client.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='profile_changed' WHERE workspace_id=$1 AND brand_id=$2 AND invalidated_at IS NULL AND COALESCE(snapshot->>'editorial_mode','guided')<>'direct'", [principal.workspaceId, brandId]);
        await audit(client, principal, brandId, id, 'brand.profile_revised', { version: current + 1 });
        return profileDTO(inserted.rows[0]);
      });
    });
  }
  async listContent(principal: Principal, brandId?: string, channel?:string): Promise<ContentDTO[]> {
    return transaction(this.pool, async client => {
      if(channel!==undefined)provider(channel);
      const ids = brandId ? [brandId] : await accessibleBrandIds(client, principal, 'content:read');
      if (brandId) await authorizeBrand(client, principal, brandId, 'content:read');
      const rows = await client.query(`SELECT c.* FROM content_items c JOIN brands b ON b.workspace_id=c.workspace_id AND b.id=c.brand_id WHERE c.workspace_id=$1 AND c.archived_at IS NULL AND b.archived_at IS NULL AND c.brand_id=ANY($2::uuid[]) AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM content_revisions cr,jsonb_array_elements(cr.payload->'variants') v WHERE cr.workspace_id=c.workspace_id AND cr.brand_id=c.brand_id AND cr.content_item_id=c.id AND cr.revision_no=c.version AND v->>'provider'=$3)) ORDER BY c.updated_at DESC,c.id LIMIT 500`, [principal.workspaceId, ids,channel??null]);
      const contents: ContentDTO[] = [];
      for (const row of rows.rows) contents.push(await details(client, principal, row));
      return contents;
    });
  }
  async getContent(principal: Principal, id: string): Promise<ContentDTO> {
    return transaction(this.pool, async client => details(client, principal, await itemRow(client, principal, id)));
  }
  private async management(client:PoolClient,principal:Principal,item:Row,lock=false):Promise<ContentManagementDTO>{
    const rows=(await client.query(`SELECT d.id,d.provider,d.is_mock,d.status,d.version,d.local_time,d.timezone,d.reason,
      EXISTS(SELECT 1 FROM publish_attempts p WHERE p.delivery_id=d.id) AS attempted
      FROM deliveries d WHERE d.workspace_id=$1 AND d.brand_id=$2 AND d.content_id=$3 ORDER BY d.scheduled_at,d.id ${lock?'FOR UPDATE OF d':''}`,[principal.workspaceId,item.brand_id,item.id])).rows;
    const active=['scheduled','preparing','retry_wait','blocked','publishing'];
    const unsafe=rows.some(d=>active.includes(d.status)||d.status==='needs_review'&&(d.reason!=='schedule_too_late'||d.attempted));
    const title=(await client.query('SELECT payload->>\'title\' AS title FROM content_revisions WHERE workspace_id=$1 AND content_item_id=$2 AND revision_no=$3',[principal.workspaceId,item.id,item.version])).rows[0]?.title??'Konten';
    return {id:String(item.id),brand_id:String(item.brand_id),version:Number(item.version),title,archived:Boolean(item.archived_at),can_delete:!item.archived_at&&!unsafe,
      deliveries:rows.map(d=>({id:d.id,provider:d.provider,is_mock:d.is_mock,status:d.status,version:d.version,local_time:d.local_time,timezone:d.timezone,can_cancel:active.includes(d.status)}))};
  }
  async contentManagement(principal:Principal,id:string):Promise<ContentManagementDTO>{
    return transaction(this.pool,async client=>{await assertOwner(client,principal);return this.management(client,principal,await itemRow(client,principal,id));});
  }
  async archiveContent(principal:Principal,id:string,input:unknown,key:string):Promise<{id:string;archived:true}>{
    const value=object(input,['expected_version']),expected=version(value.expected_version);
    return transaction(this.pool,async client=>{
      await assertOwner(client,principal,true);const item=await itemRow(client,principal,id,true,'content:write');
      return idempotent(client,principal,`content.archive:${id}`,key,{expected_version:expected},async()=>{
        if(item.version!==expected)throw conflict();
        if(item.archived_at)return {id,archived:true as const};
        const state=await this.management(client,principal,item,true);
        if(!state.can_delete)throw new DomainError(409,'content_has_active_delivery','Batalkan jadwal aktif atau periksa hasil pengiriman sebelum menghapus konten.');
        await client.query('UPDATE content_items SET archived_at=clock_timestamp(),updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2',[principal.workspaceId,id]);
        await client.query("UPDATE approvals SET invalidated_at=clock_timestamp(),invalidation_reason='content_archived' WHERE workspace_id=$1 AND content_id=$2 AND invalidated_at IS NULL",[principal.workspaceId,id]);
        await audit(client,principal,String(item.brand_id),id,'content.archived');return {id,archived:true as const};
      });
    });
  }
  async createContent(principal: Principal, brandId: string, input: unknown, key: string): Promise<ContentDTO> {
    return transaction(this.pool, async client => {
      await authorizeBrand(client, principal, brandId, 'content:write', true);
      const data = await normalizeContent(client, principal, brandId, input);
      return idempotent(client, principal, `content.create:${brandId}`, key, data, async () => {
        const id = randomUUID();
        const item = await client.query('INSERT INTO content_items(id,workspace_id,brand_id) VALUES($1,$2,$3) RETURNING *', [id, principal.workspaceId, brandId]);
        await insertRevision(client, principal, id, brandId, 1, data);
        await audit(client, principal, brandId, id, 'content.created', { revision: 1 });
        return details(client, principal, item.rows[0]);
      }, async stored => details(client, principal, await itemRow(client, principal, stored.id, false, 'content:write')));
    });
  }
  async reviseContent(principal: Principal, id: string, input: unknown, key: string): Promise<ContentDTO> {
    const value = object(input, ['expected_version', 'title', 'brief', 'sources', 'variants', 'profile_revision_id','editorial_mode','draft_plan']);
    const expected = version(value.expected_version);
    return transaction(this.pool, async client => {
      const current = await itemRow(client, principal, id, true, 'content:write');
      if(current.archived_at)throw new DomainError(409,'content_archived','Konten sudah dihapus dari ruang kerja.');
      const { expected_version: _version, ...contentInput } = value;
      const data = await normalizeContent(client, principal, current.brand_id as string, contentInput);
      return idempotent(client, principal, `content.revise:${id}`, key, { expected_version: expected, ...data }, async () => {
        if (current.version !== expected) throw conflict();
        const next = expected + 1;
        await insertRevision(client, principal, id, current.brand_id as string, next, data);
        const updated = await client.query('UPDATE content_items SET version=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING *', [principal.workspaceId, id, next]);
        await client.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='content_revised' WHERE workspace_id=$1 AND brand_id=$2 AND content_id=$3 AND invalidated_at IS NULL", [principal.workspaceId, current.brand_id, id]);
        await audit(client, principal, current.brand_id as string, id, 'content.revised', { revision: next });
        return details(client, principal, updated.rows[0]);
      }, async stored => details(client, principal, await itemRow(client, principal, stored.id, false, 'content:write')));
    });
  }
  async getRevisions(principal: Principal, id: string): Promise<RevisionDTO[]> {
    return transaction(this.pool, async client => {
      const item = await itemRow(client, principal, id);
      return (await client.query('SELECT * FROM content_revisions WHERE workspace_id=$1 AND brand_id=$2 AND content_item_id=$3 ORDER BY revision_no DESC', [principal.workspaceId, item.brand_id, id])).rows.map(revisionDTO);
    });
  }
  async listAccounts(principal: Principal, brandId: string): Promise<MockAccountDTO[]> {
    return transaction(this.pool, async client => {
      await authorizeBrand(client, principal, brandId, 'account:read');
      const rows = (await client.query("SELECT * FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND (is_mock OR ($3 AND provider='threads') OR ($4 AND provider='instagram') OR ($5 AND provider='facebook')) ORDER BY created_at,id", [principal.workspaceId, brandId,Boolean(this.options.liveThreads),Boolean(this.options.liveInstagram),Boolean(this.options.liveFacebook)])).rows;
      return (await permittedAccountRows(client, principal, rows, 'account:read')).map(accountDTO);
    });
  }
  async createMockAccount(principal: Principal, brandId: string, input: unknown, key: string): Promise<MockAccountDTO> {
    const value = object(input, ['provider', 'display_name']);
    const data = { provider: provider(value.provider), display_name: text(value.display_name, 'Nama akun simulasi', 100, true) };
    return transaction(this.pool, async client => {
      await assertOwnerBrand(client, principal, brandId, true);
      return idempotent(client, principal, `account.mock.create:${brandId}`, key, data, async () => {
        const id = randomUUID();
        const row = await client.query('INSERT INTO social_accounts(id,workspace_id,brand_id,provider,display_name,provider_account_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [id, principal.workspaceId, brandId, data.provider, data.display_name, `mock:${id}`, principal.type === 'owner' ? principal.userId : null]);
        await audit(client, principal, brandId, id, 'account.mock_created', { provider: data.provider });
        return accountDTO(row.rows[0]);
      });
    });
  }

  async preflight(principal: Principal, contentId: string, input: unknown): Promise<PreflightDTO> {
    const value = object(input, ['expected_version', 'provider', 'account_id', 'local_time', 'timezone', 'disambiguation','instagram_image_id','instagram_image_ids','instagram_ai_generated']);
    if(value.instagram_image_ids!==undefined){array(value.instagram_image_ids,10).forEach(requireResourceId);if(value.instagram_image_id!==undefined)throw invalid();}if(value.instagram_ai_generated!==undefined&&typeof value.instagram_ai_generated!=='boolean')throw invalid();
    const expected = version(value.expected_version);
    const channel = provider(value.provider);
    requireResourceId(value.account_id);
    const accountId = value.account_id;
    const schedule = resolveLocalSchedule(value.local_time, value.timezone, value.disambiguation ?? 'reject');
    return transaction(this.pool, async client => {
      const item = await itemRow(client, principal, contentId);
      if (item.version !== expected) throw conflict();
      await authorizeAccount(client, principal, item.brand_id as string, accountId, 'account:read');
      const account = await client.query('SELECT id,is_mock FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND provider=$4 AND ((is_mock AND publishing_paused) OR (NOT is_mock AND (($5 AND provider=\'threads\') OR ($6 AND provider=\'instagram\') OR ($7 AND provider=\'facebook\'))))', [principal.workspaceId, item.brand_id, accountId, channel,Boolean(this.options.liveThreads),Boolean(this.options.liveInstagram),Boolean(this.options.liveFacebook)]);
      if (!account.rowCount) throw missing();
      const connectionProblem=await connectionIssue(client,principal.workspaceId,item.brand_id as string,accountId);
      const content = await details(client, principal, item);
      const profile = (await client.query('SELECT * FROM brand_profile_revisions WHERE workspace_id=$1 AND brand_id=$2 ORDER BY version DESC LIMIT 1', [principal.workspaceId, item.brand_id])).rows[0];
      const zone = (await client.query('SELECT timezone FROM brands WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, item.brand_id])).rows[0].timezone as string;
      const realFacebookReel=channel==='facebook'&&!account.rows[0].is_mock&&this.options.facebookReels===true;
      const issues = readinessIssues(content, profile, zone, channel, schedule.scheduled_at,realFacebookReel);
      if(connectionProblem)issues.push(connectionProblem);
      if(channel==='facebook'&&!account.rows[0].is_mock){
        const variant=content.revision.variants.find(v=>v.provider===channel);
        if(realFacebookReel){const issue=variant?facebookReelIssue(variant):'facebook_reel_required';if(issue)issues.unshift(issue);}
        else if(!variant||facebookVariantIssue(variant)||!this.options.facebookImages)issues.push('facebook_photo_required');
        else await this.options.facebookImages.plan(client,principal,String(item.brand_id),variant);
      }
      if(channel==='instagram'&&!account.rows[0].is_mock){
        const variant=content.revision.variants.find(v=>v.provider===channel);
        if(!variant||!instagramImageTextValid(variant.text,variant.alt_text))issues.push('instagram_caption_invalid');
        if(variant?.instagram||variant?.format==='carousel'||variant?.format==='video'){
          if(!this.options.instagramImages||!Array.isArray(value.instagram_image_ids)||typeof value.instagram_ai_generated!=='boolean')issues.push('instagram_image_required');
          else await this.options.instagramImages.publicationForApproval(client,principal,String(item.brand_id),variant,value.instagram_image_ids as string[],value.instagram_ai_generated);
          if(variant&&instagramPostType(variant)==='story'&&!(await client.query("SELECT 1 FROM instagram_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND account_type='BUSINESS' AND state='connected'",[principal.workspaceId,item.brand_id,accountId])).rowCount)issues.push('instagram_story_business_required');
        }else if(!value.instagram_image_id||!this.options.instagramImages)issues.push('instagram_image_required');
        else {const image=await this.options.instagramImages.forApproval(client,principal,String(value.instagram_image_id),String(item.brand_id),variant!.assets[0]);if(image.descriptor.version==='instagram-story-jpeg-v1')issues.push('variant_incomplete');}
      }
      return { content_id: contentId, revision_id: content.revision.id, version: content.version, account_id: accountId, provider: channel, schedule, ready: issues.length === 0, issues, approval_created: false, delivery_created: false };
    });
  }

  async proposeSchedule(principal: Principal, contentId: string, input: unknown): Promise<PreflightDTO> {
    return this.preflight(principal, contentId, input);
  }

  async approve(principal: Principal, contentId: string, input: unknown, key: string): Promise<ApprovalDTO> {
    const value = object(input, ['expected_version', 'provider', 'account_id', 'local_time', 'timezone', 'disambiguation', 'reviewed_snapshot','instagram_image_id','instagram_image_ids','instagram_ai_generated']);
    if(value.instagram_image_ids!==undefined){array(value.instagram_image_ids,10).forEach(requireResourceId);if(value.instagram_image_id!==undefined)throw invalid();}if(value.instagram_ai_generated!==undefined&&typeof value.instagram_ai_generated!=='boolean')throw invalid();
    const expected = version(value.expected_version);
    const channel = provider(value.provider);
    if(value.instagram_image_id!==undefined){requireResourceId(value.instagram_image_id);if(channel!=='instagram'||!this.options.instagramImages)throw invalid('JPEG Instagram tidak tersedia untuk kanal ini.');}
    requireResourceId(value.account_id);
    if (value.reviewed_snapshot !== true) throw invalid('Konfirmasikan snapshot yang ditinjau.', 'review_required');
    const schedule = resolveLocalSchedule(value.local_time, value.timezone, value.disambiguation ?? 'reject');
    const normalized: ApprovalInput = { expected_version: expected, provider: channel, account_id: value.account_id, local_time: schedule.local_time, timezone: schedule.timezone, disambiguation: schedule.disambiguation, reviewed_snapshot: true,...(value.instagram_image_id?{instagram_image_id:value.instagram_image_id as string}:{}),...(value.instagram_image_ids!==undefined?{instagram_image_ids:value.instagram_image_ids as string[],instagram_ai_generated:value.instagram_ai_generated as boolean}:{}) };
    return transaction(this.pool, async client => {
      await assertOwner(client, principal, true);
      const item = await itemRow(client, principal, contentId, true);
      return idempotent(client, principal, `content.approve:${contentId}`, key, normalized, async () => {
        if (item.version !== expected) throw conflict();
        const content = await details(client, principal, item);
        const latest = await client.query('SELECT * FROM brand_profile_revisions WHERE workspace_id=$1 AND brand_id=$2 ORDER BY version DESC LIMIT 1', [principal.workspaceId, item.brand_id]);
        const profile = latest.rows[0];
        const brandTimeZone = (await client.query('SELECT timezone FROM brands WHERE workspace_id=$1 AND id=$2', [principal.workspaceId, item.brand_id])).rows[0].timezone as string;
        const realFacebookReel=channel==='facebook'&&this.options.facebookReels===true;
        const issue = readinessIssues(content, profile, brandTimeZone, channel, schedule.scheduled_at,realFacebookReel)[0];
        if (issue) {
          const messages: Record<string, string> = {
            schedule_in_past: 'Pilih waktu rencana yang masih mendatang.',
            profile_changed: 'Gunakan revisi profil brand terbaru sebelum review.',
            profile_incomplete: 'Lengkapi audiens, suara dan deskripsi produk pada profil brand sebelum approval.',
            sources_incomplete: 'Setiap approval memerlukan sumber, catatan dan tanggal pemeriksaan yang tidak di masa depan.',
            variant_incomplete: 'Isi teks, format dan jumlah aset sesuai batas simulasi platform sebelum approval.',
            media_incomplete: 'Lengkapi alt text dan hak pakai media sebelum approval.',
          };
          throw new DomainError(issue === 'profile_changed' ? 409 : 422, issue, messages[issue]);
        }
        const variant = content.revision.variants.find(v => v.provider === channel)!;
        if(normalized.instagram_image_id&&!instagramImageTextValid(variant.text,variant.alt_text))throw invalid('Caption JPEG maksimal 2.200 karakter/30 tanda #/20 tanda @ dan alt text maksimal 1.000 karakter.');
        const publication=channel==='instagram'&&(variant.instagram||variant.format==='carousel'||variant.format==='video')?await this.options.instagramImages?.publicationForApproval(client,principal,item.brand_id as string,variant,normalized.instagram_image_ids??[],normalized.instagram_ai_generated!):undefined;
        const instagramImage=normalized.instagram_image_id?await this.options.instagramImages!.forApproval(client,principal,normalized.instagram_image_id,item.brand_id as string,variant.assets[0]):undefined;
        const threadsPublication=channel==='threads'&&variant.assets.length?await this.options.threadsMedia?.plan(client,principal,item.brand_id as string,variant):undefined;
        const accountResult = await client.query('SELECT * FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND provider=$4 AND ((is_mock AND publishing_paused) OR (NOT is_mock AND (($5 AND provider=\'threads\') OR ($6 AND provider=\'instagram\') OR ($7 AND provider=\'facebook\'))))', [principal.workspaceId, item.brand_id, normalized.account_id, channel,Boolean(this.options.liveThreads),Boolean(this.options.liveInstagram),Boolean(this.options.liveFacebook)]);
        const account = accountResult.rows[0];
        if (!account) throw missing();
        if(realFacebookReel&&account.is_mock)throw missing();
        const facebookPublication=channel==='facebook'&&!account.is_mock
          ? realFacebookReel?facebookReelPlan(variant):await this.options.facebookImages?.plan(client,principal,item.brand_id as string,variant)
          : undefined;
        const connectionProblem=await connectionIssue(client,principal.workspaceId,item.brand_id as string,account.id);
        if(connectionProblem)throw new DomainError(409,connectionProblem,'Koneksi akun memerlukan pemeriksaan ulang.');
        const validSame = await client.query(`SELECT * FROM approvals WHERE workspace_id=$1 AND brand_id=$2 AND content_id=$3 AND provider=$4 AND revision_id=$5 AND account_id=$6 AND scheduled_at=$7
          AND local_time=$8 AND timezone=$9 AND snapshot #>> '{schedule,disambiguation}'=$10 AND COALESCE(snapshot #>> '{instagram_image,id}','')=$11 AND COALESCE(snapshot->'instagram_publication','null'::jsonb)=$12::jsonb AND COALESCE(snapshot->'threads_publication','null'::jsonb)=$13::jsonb AND COALESCE(snapshot->'facebook_publication','null'::jsonb)=$14::jsonb AND invalidated_at IS NULL`, [principal.workspaceId, item.brand_id, contentId, channel, content.revision.id, account.id, schedule.scheduled_at, schedule.local_time, schedule.timezone, schedule.disambiguation,normalized.instagram_image_id??'',JSON.stringify(publication??null),JSON.stringify(threadsPublication??null),JSON.stringify(facebookPublication??null)]);
        if(publication?.type==='story'&&!(await client.query("SELECT 1 FROM instagram_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND account_type='BUSINESS' AND state='connected'",[principal.workspaceId,item.brand_id,account.id])).rowCount)throw invalid('Story memerlukan akun Instagram Business.','instagram_story_business_required');
        if (validSame.rows[0]) return approvalDTO(validSame.rows[0]);
        const last = await client.query('SELECT COALESCE(max(approval_version),0)::int AS version FROM approvals WHERE workspace_id=$1 AND brand_id=$2 AND content_id=$3 AND provider=$4', [principal.workspaceId, item.brand_id, contentId, channel]);
        const approvalVersion = Number(last.rows[0].version) + 1;
        if(!account.is_mock&&channel==='instagram'&&!publication&&(!instagramImage||instagramImage.descriptor.version==='instagram-story-jpeg-v1'||variant.format!=='image'||variant.assets.length!==1||variant.instagram))throw invalid('Pilih JPEG final Instagram sebelum approval.','instagram_image_required');
        if(!account.is_mock&&channel==='threads'&&variant.assets.length&&!threadsPublication)throw invalid('Persiapan media Threads belum tersedia.','threads_media_unavailable');
        if(!account.is_mock&&channel==='facebook'&&!facebookPublication)throw invalid('Persiapan foto Facebook belum tersedia.','facebook_photo_required');
        const snapshot = { approval_version: approvalVersion, content_id: contentId, revision_id: content.revision.id, revision_no: content.version, title: content.revision.title, brief: content.revision.brief, sources: content.revision.sources, profile: content.revision.editorial_mode==='direct'?null:profileDTO(profile), ...(content.revision.editorial_mode==='direct'?{editorial_mode:'direct'}:{}), variant, account: accountDTO(account), binding_version: account.binding_version, schedule, approval_mode: 'assisted', approved_by_type: 'operator', approved_by: principal.type === 'owner' ? principal.userId : null, is_mock: Boolean(account.is_mock),...(instagramImage?{instagram_image:instagramImage}:{}),...(publication?{instagram_publication:publication}:{}),...(threadsPublication?{threads_publication:threadsPublication}:{}),...(facebookPublication?{facebook_publication:facebookPublication}:{}) };
        const snapshotHash = hash(snapshot);
        await client.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='target_or_time_changed' WHERE workspace_id=$1 AND brand_id=$2 AND content_id=$3 AND provider=$4 AND invalidated_at IS NULL", [principal.workspaceId, item.brand_id, contentId, channel]);
        const id = randomUUID();
        const inserted = await client.query(`INSERT INTO approvals(id,workspace_id,brand_id,content_id,revision_id,account_id,provider,binding_version,approval_version,local_time,timezone,scheduled_at,snapshot_hash,snapshot,approved_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`, [id, principal.workspaceId, item.brand_id, contentId, content.revision.id, account.id, channel, account.binding_version, approvalVersion, schedule.local_time, schedule.timezone, schedule.scheduled_at, snapshotHash, JSON.stringify(snapshot), principal.type === 'owner' ? principal.userId : null]);
        await audit(client, principal, item.brand_id as string, id, 'content.approved_unscheduled', { revision: content.version, snapshot_hash: snapshotHash, provider: channel, is_mock: Boolean(account.is_mock) });
        return approvalDTO(inserted.rows[0]);
      }, async stored => {
        const current = await client.query('SELECT * FROM approvals WHERE workspace_id=$1 AND brand_id=$2 AND id=$3', [principal.workspaceId, item.brand_id, stored.id]);
        if (!current.rows[0]) throw missing();
        return approvalDTO(current.rows[0]);
      });
    });
  }

  async getCalendar(principal: Principal, query: { brand_id?: string; from?: string; to?: string; timezone?: string } = {}): Promise<ApprovalDTO[]> {
    const calendarZone = text(query.timezone ?? 'Asia/Jakarta', 'Zona waktu kalender', 100, true);
    // Calendar from/to are dates in the displayed zone, not UTC date boundaries.
    let today: string;
    try {
      if (!calendarZone.includes('/') && calendarZone !== 'UTC') throw new Error('zone');
      today = Temporal.Now.plainDateISO(calendarZone).toString();
    } catch { throw invalid('Gunakan zona waktu IANA yang valid.', 'invalid_timezone'); }
    const from = dateOnly(query.from ?? today, 'Tanggal awal');
    const firstDay = Temporal.PlainDate.from(from);
    const to = dateOnly(query.to ?? firstDay.add({ days: 31 }).toString(), 'Tanggal akhir');
    const afterLastDay = Temporal.PlainDate.from(to).add({ days: 1 });
    const days = firstDay.until(afterLastDay).days;
    if (days <= 0 || days > 93) throw invalid('Rentang kalender maksimum 93 hari dan harus berurutan.');
    const start = resolveLocalSchedule(`${from}T00:00`, calendarZone).scheduled_at;
    const end = resolveLocalSchedule(`${afterLastDay.toString()}T00:00`, calendarZone).scheduled_at;
    return transaction(this.pool, async client => {
      const ids = query.brand_id ? [query.brand_id] : await accessibleBrandIds(client, principal, 'calendar:read');
      if (query.brand_id) await authorizeBrand(client, principal, query.brand_id, 'calendar:read');
      const result = await client.query(`SELECT a.* FROM approvals a JOIN brands b ON b.workspace_id=a.workspace_id AND b.id=a.brand_id WHERE a.workspace_id=$1 AND a.scheduled_at >= $2 AND a.scheduled_at < $3 AND b.archived_at IS NULL AND a.brand_id=ANY($4::uuid[]) ORDER BY a.scheduled_at,a.created_at,a.id LIMIT 1000`, [principal.workspaceId, start, end, ids]);
      return (await permittedAccountRows(client, principal, result.rows, 'calendar:read')).map(approvalDTO);
    });
  }
}
