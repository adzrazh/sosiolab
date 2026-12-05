import {Temporal} from '@js-temporal/polyfill';
import type {Pool} from 'pg';
import {DomainError, type Principal} from './index.js';
import {assertOwnerBrand} from './access.js';
import type {Provider} from './editorial-types.js';
import type {DeliveryStatus} from './scheduler-types.js';

export interface CalendarEntry {
  id: string; brand_id: string; content_id: string; account_id: string; account_name: string;
  provider: Provider; is_mock: boolean; title: string; text: string; asset_id: string | null;asset_mime?:string;instagram_type?:string;
  scheduled_at: string; local_time: string; timezone: string;
  delivery_id: string | null; status: DeliveryStatus | 'approved' | 'invalidated' | 'draft'; reason: string | null;
  invalidated: boolean; paused: boolean; remote_id: string | null;
}
export interface PublishingCalendar {entries: CalendarEntry[]; truncated: boolean; timezone: string; from: string; to: string}

/** Owner read model only: snapshots and results in one bounded range. No provider/worker or credential access. */
export class PublishingCalendarService {
  constructor(private pool: Pool,private options:{automaticScheduling?:boolean}={}) {}
  async read(principal: Principal, query: {brand_id: string; from: string; to: string; timezone?: string;provider?:string}): Promise<PublishingCalendar> {
    await assertOwnerBrand(this.pool, principal, query.brand_id);
    if(query.provider!==undefined&&!['threads','instagram','facebook'].includes(query.provider))throw new DomainError(422,'provider_invalid','Kanal tidak valid.');
    const timezone = query.timezone ?? 'Asia/Jakarta';
    let start: string, end: string;
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(query.from) || !/^\d{4}-\d{2}-\d{2}$/.test(query.to)) throw new Error();
      const from = Temporal.PlainDate.from(query.from), to = Temporal.PlainDate.from(query.to);
      const days = from.until(to).days;
      if (days < 0 || days > 92 || timezone.length > 100 || (!timezone.includes('/') && timezone !== 'UTC')) throw new Error();
      start = from.toZonedDateTime(timezone).toInstant().toString();
      end = to.add({days: 1}).toZonedDateTime(timezone).toInstant().toString();
    } catch {throw new DomainError(422, 'calendar_range_invalid', 'Pilih rentang tanggal berurutan maksimal93hari dan zona waktu IANA yang valid.');}
    const rows = (await this.pool.query(`SELECT a.id,a.brand_id,a.content_id,a.account_id,a.provider,a.local_time,a.timezone,a.scheduled_at,
      COALESCE(a.snapshot->>'title','Snapshot konten') AS title,
      COALESCE(a.snapshot->'variant'->>'text','') AS text,
      a.snapshot->'variant'->'assets'->0->>'id' AS asset_id,
      a.snapshot#>>'{variant,assets,0,mime}' AS asset_mime,a.snapshot#>>'{variant,instagram,type}' AS instagram_type,
      COALESCE(a.snapshot->'account'->>'display_name',s.display_name) AS account_name,
      s.is_mock,a.invalidated_at,d.id AS delivery_id,d.status,d.reason,d.remote_id,
      CASE WHEN s.is_mock THEN (COALESCE(mw.paused,true) OR COALESCE(mw.emergency_stop,false) OR COALESCE(mb.paused,true) OR COALESCE(mc.paused,true))
      ELSE (COALESCE(w.paused,NOT ($6 AND COALESCE(d.scheduled_by_type='owner',false))) OR COALESCE(w.emergency_stop,false)
        OR COALESCE(b.paused,NOT ($6 AND COALESCE(d.scheduled_by_type='owner',false)))
        OR COALESCE(c.paused,NOT ($6 AND COALESCE(d.scheduled_by_type='owner',false)))) END AS paused
      FROM approvals a
      JOIN content_items ci ON ci.workspace_id=a.workspace_id AND ci.brand_id=a.brand_id AND ci.id=a.content_id AND ci.archived_at IS NULL
      JOIN social_accounts s ON s.workspace_id=a.workspace_id AND s.brand_id=a.brand_id AND s.id=a.account_id
      JOIN brands brand ON brand.workspace_id=a.workspace_id AND brand.id=a.brand_id AND brand.archived_at IS NULL
      LEFT JOIN deliveries d ON d.workspace_id=a.workspace_id AND d.brand_id=a.brand_id AND d.approval_id=a.id
      LEFT JOIN live_workspace_controls w ON w.workspace_id=a.workspace_id
      LEFT JOIN live_brand_controls b ON b.workspace_id=a.workspace_id AND b.brand_id=a.brand_id
      LEFT JOIN live_account_controls c ON c.workspace_id=a.workspace_id AND c.brand_id=a.brand_id AND c.account_id=a.account_id
      LEFT JOIN mock_workspace_controls mw ON mw.workspace_id=a.workspace_id
      LEFT JOIN mock_brand_controls mb ON mb.workspace_id=a.workspace_id AND mb.brand_id=a.brand_id
      LEFT JOIN mock_account_controls mc ON mc.workspace_id=a.workspace_id AND mc.brand_id=a.brand_id AND mc.account_id=a.account_id
      WHERE a.workspace_id=$1 AND a.brand_id=$2 AND a.scheduled_at >= $3 AND a.scheduled_at < $4 AND ($5::text IS NULL OR a.provider=$5)
      ORDER BY a.scheduled_at,a.id LIMIT 1001`, [principal.workspaceId, query.brand_id, start, end,query.provider??null,Boolean(this.options.automaticScheduling)])).rows;
    // Draft plans belong to the latest revision and never create approval/delivery rows.
    const drafts=(await this.pool.query(`SELECT r.id,c.brand_id,c.id AS content_id,
      p.value->>'provider' AS provider,p.value->>'local_time' AS local_time,p.value->>'timezone' AS timezone,p.value->>'scheduled_at' AS scheduled_at,
      r.payload->>'title' AS title,v.value->>'text' AS text,v.value->'asset_ids'->>0 AS asset_id,v.value#>>'{assets,0,mime}' AS asset_mime,v.value#>>'{instagram,type}' AS instagram_type
      FROM content_items c
      JOIN brands b ON b.workspace_id=c.workspace_id AND b.id=c.brand_id AND b.archived_at IS NULL
      JOIN content_revisions r ON r.workspace_id=c.workspace_id AND r.brand_id=c.brand_id AND r.content_item_id=c.id AND r.revision_no=c.version
      CROSS JOIN LATERAL (SELECT r.payload->'draft_plan' AS value) p
      JOIN LATERAL jsonb_array_elements(r.payload->'variants') v(value) ON v.value->>'provider'=p.value->>'provider'
      WHERE c.workspace_id=$1 AND c.brand_id=$2 AND c.archived_at IS NULL
      AND p.value->>'provider' IN ('threads','instagram','facebook') AND ($5::text IS NULL OR p.value->>'provider'=$5)
      AND p.value->>'scheduled_at'>=$3::text AND p.value->>'scheduled_at'<$4::text
      AND NOT EXISTS(SELECT 1 FROM approvals a WHERE a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.content_id=c.id AND a.revision_id=r.id AND a.invalidated_at IS NULL)
      ORDER BY p.value->>'scheduled_at',r.id LIMIT 1001`,[principal.workspaceId,query.brand_id,new Date(start).toISOString(),new Date(end).toISOString(),query.provider??null])).rows
      .filter(row=>Number.isFinite(Date.parse(row.scheduled_at))).map(row=>({...row,account_id:'',account_name:'Draf · akun belum ditetapkan',is_mock:false,invalidated_at:null,delivery_id:null,status:'draft',reason:null,remote_id:null,paused:true}));
    const combined=[...rows,...drafts].sort((a,b)=>Date.parse(a.scheduled_at)-Date.parse(b.scheduled_at)||String(a.id).localeCompare(String(b.id)));
    return {timezone, from: query.from, to: query.to, truncated: combined.length > 1000, entries: combined.slice(0,1000).map(row => ({
      id: row.id, brand_id: row.brand_id, content_id: row.content_id, account_id: row.account_id, account_name: row.account_name,
      provider: row.provider, is_mock: row.is_mock, title: row.title, text: row.text, asset_id: row.asset_id ?? null,...row.asset_mime?{asset_mime:row.asset_mime}:{},...row.instagram_type?{instagram_type:row.instagram_type}:{},
      scheduled_at: new Date(row.scheduled_at).toISOString(), local_time: row.local_time, timezone: row.timezone,
      delivery_id: row.delivery_id ?? null, status: row.status ?? (row.invalidated_at ? 'invalidated' : 'approved'),
      invalidated: Boolean(row.invalidated_at), reason: row.reason ?? null, paused: row.paused, remote_id: row.remote_id ?? null,
    }))};
  }
}
