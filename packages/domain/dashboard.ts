import type {Pool} from 'pg';
import {DomainError,type Principal} from './index.js';
import {assertOwner,assertOwnerBrand} from './access.js';
import {transaction} from '../database/index.js';
export interface WorkspaceDashboard {
 checked_at:string;brand_id:string|null;period_days:number;timezone:string;from:string;to:string;
 totals:{connected:number;published:number;queued:number;attention:number};
 platforms:{provider:'threads'|'instagram';connected:number;published:number;queued:number;attention:number}[];
 accounts:{id:string;brand_id:string;provider:'threads'|'instagram';display_name:string;paused:boolean;connected:boolean}[];
 activity:{day:string;scheduled:number;published:number;attention:number}[];
 priorities:{id:string;title:string;account_name:string;provider:'threads'|'instagram';status:string;scheduled_at:string;reason:string|null}[];
 upcoming:WorkspaceDashboard['priorities'];
}
export interface DashboardSummary {
 checked_at:string;
 connected_accounts:number;
 published_deliveries:number;
 queued_deliveries:number;
 attention_deliveries:number;
}
/** Read-only owner metadata. No provider calls, controls, credentials or content. */
export class DashboardService {
 constructor(private pool:Pool){}
 async overview(principal:Principal,brandId?:string,days=30):Promise<WorkspaceDashboard>{
  if(![7,30,90].includes(days))throw new DomainError(422,'dashboard_period_invalid','Pilih periode7,30atau90hari.');
  return transaction(this.pool,async c=>{
   await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
   if(brandId!==undefined)await assertOwnerBrand(c,principal,brandId);else await assertOwner(c,principal);
   const meta=(await c.query(`SELECT clock_timestamp() AS now,COALESCE(b.timezone,w.default_timezone) AS timezone
    FROM workspaces w LEFT JOIN brands b ON b.workspace_id=w.id AND b.id=$2 WHERE w.id=$1`,[principal.workspaceId,brandId??null])).rows[0];
   const period=(await c.query(`SELECT (timezone($1,$2::timestamptz)::date-($3::int-1))::text AS start,
    timezone($1,$2::timestamptz)::date::text AS finish`,[meta.timezone,meta.now,days])).rows[0];
   const args=[principal.workspaceId,brandId??null,period.start,period.finish,meta.timezone];
   const accounts=(await c.query(`SELECT a.id,a.brand_id,a.provider,a.display_name,a.publishing_paused AS paused,
    CASE WHEN a.provider='threads' THEN COALESCE(t.state='connected' AND NOT t.is_mock AND t.provider_account_id=a.provider_account_id
     AND t.token_ciphertext IS NOT NULL AND t.token_expires_at>$3 AND t.granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[],false)
    ELSE COALESCE(g.state='connected' AND g.provider_account_id=a.provider_account_id AND g.token_ciphertext IS NOT NULL
     AND g.token_expires_at>$3 AND g.granted_scopes @> ARRAY['instagram_business_basic','instagram_business_content_publish']::text[],false) END AS connected
    FROM social_accounts a JOIN brands b ON b.workspace_id=a.workspace_id AND b.id=a.brand_id AND b.archived_at IS NULL
    LEFT JOIN provider_connections t ON t.workspace_id=a.workspace_id AND t.brand_id=a.brand_id AND t.account_id=a.id AND a.provider='threads'
    LEFT JOIN instagram_connections g ON g.workspace_id=a.workspace_id AND g.brand_id=a.brand_id AND g.account_id=a.id AND a.provider='instagram'
    WHERE a.workspace_id=$1 AND ($2::uuid IS NULL OR a.brand_id=$2) AND NOT a.is_mock AND a.provider IN('threads','instagram')
    ORDER BY a.provider,a.created_at,a.id`,[principal.workspaceId,brandId??null,meta.now])).rows;
   const counts=(await c.query(`SELECT d.provider,
    count(*) FILTER(WHERE d.status='published' AND d.scheduled_at>=($3::date::timestamp AT TIME ZONE $5) AND d.scheduled_at<(($4::date+1)::timestamp AT TIME ZONE $5))::int AS published,
    count(*) FILTER(WHERE d.status IN('scheduled','preparing','retry_wait','publishing'))::int AS queued,
    count(*) FILTER(WHERE d.status IN('needs_review','blocked','failed'))::int AS attention
    FROM deliveries d WHERE d.workspace_id=$1 AND ($2::uuid IS NULL OR d.brand_id=$2) AND NOT d.is_mock
    AND d.provider IN('threads','instagram') GROUP BY d.provider`,args)).rows;
   const platforms=(['threads','instagram'] as const).map(provider=>({provider,connected:accounts.filter(a=>a.provider===provider&&a.connected).length,
    published:counts.find(r=>r.provider===provider)?.published??0,queued:counts.find(r=>r.provider===provider)?.queued??0,attention:counts.find(r=>r.provider===provider)?.attention??0}));
   const activity=(await c.query(`SELECT to_char(day,'YYYY-MM-DD') AS day,
    count(d.id)::int AS scheduled,count(d.id) FILTER(WHERE d.status='published')::int AS published,
    count(d.id) FILTER(WHERE d.status IN('needs_review','blocked','failed'))::int AS attention
    FROM generate_series($3::date,$4::date,interval '1 day') day LEFT JOIN deliveries d
    ON d.workspace_id=$1 AND ($2::uuid IS NULL OR d.brand_id=$2) AND NOT d.is_mock AND d.provider IN('threads','instagram')
    AND (d.scheduled_at AT TIME ZONE $5)::date=day::date GROUP BY day ORDER BY day`,args)).rows;
   async function deliveries(priorities:boolean){return (await c.query(`SELECT d.id,COALESCE(d.snapshot->>'title','Posting') AS title,
    COALESCE(d.snapshot#>>'{account,display_name}',a.display_name) AS account_name,d.provider,d.status,d.scheduled_at,d.reason
    FROM deliveries d JOIN social_accounts a ON a.workspace_id=d.workspace_id AND a.brand_id=d.brand_id AND a.id=d.account_id
    WHERE d.workspace_id=$1 AND ($2::uuid IS NULL OR d.brand_id=$2) AND NOT d.is_mock AND d.provider IN('threads','instagram')
    AND d.status IN(${priorities?"'needs_review','blocked','failed'":"'scheduled','preparing','retry_wait','publishing'"})
    ORDER BY d.scheduled_at ${priorities?'DESC':'ASC'},d.id LIMIT 6`,[principal.workspaceId,brandId??null])).rows.map(r=>({...r,scheduled_at:r.scheduled_at.toISOString()}));}
   return {checked_at:meta.now.toISOString(),brand_id:brandId??null,period_days:days,timezone:meta.timezone,from:period.start,to:period.finish,
    totals:platforms.reduce((v,r)=>({connected:v.connected+r.connected,published:v.published+r.published,queued:v.queued+r.queued,attention:v.attention+r.attention}),{connected:0,published:0,queued:0,attention:0}),
    platforms,accounts,activity,priorities:await deliveries(true),upcoming:await deliveries(false)};
  });
 }
 async summary(principal:Principal,brandId?:string):Promise<DashboardSummary>{
  if(brandId!==undefined){if(!brandId)throw new DomainError(404,'not_found','Brand aktif tidak ditemukan.');await assertOwnerBrand(this.pool,principal,brandId);}
  else await assertOwner(this.pool,principal);
  const row=(await this.pool.query([
   "SELECT clock_timestamp() AS checked_at,",
   "(SELECT count(DISTINCT c.account_id)::int FROM provider_connections c",
   "JOIN social_accounts a ON a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.id=c.account_id AND a.provider_account_id=c.provider_account_id",
   "WHERE c.workspace_id=$1 AND ($2::uuid IS NULL OR c.brand_id=$2)",
   "AND c.provider='threads' AND NOT c.is_mock AND NOT a.is_mock AND c.state='connected' AND c.token_expires_at>clock_timestamp()) AS connected_accounts,",
   "count(*) FILTER(WHERE d.status='published')::int AS published_deliveries,",
   "count(*) FILTER(WHERE d.status IN('scheduled','preparing','retry_wait','publishing'))::int AS queued_deliveries,",
   "count(*) FILTER(WHERE d.status IN('needs_review','blocked','failed'))::int AS attention_deliveries",
   "FROM deliveries d WHERE d.workspace_id=$1 AND ($2::uuid IS NULL OR d.brand_id=$2) AND d.provider='threads' AND NOT d.is_mock"
  ].join(' '),[principal.workspaceId,brandId??null])).rows[0];
  return {...row,checked_at:new Date(row.checked_at).toISOString()};
 }
}
