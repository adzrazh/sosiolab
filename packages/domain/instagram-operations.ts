import type {Pool} from 'pg';
import {transaction} from '../database/index.js';
import {assertOwnerBrand} from './access.js';
import type {Principal} from './index.js';
import {INSTAGRAM_SCOPES} from '../providers/instagram-oauth.js';

export type InstagramOperationCheck='maintenance'|'backup'|'offsite'|'notification'|'disk'|'worker';
export interface InstagramOperationsDTO {
 brand_id:string;checked_at:string;configured:boolean;runtime_enabled:boolean;automatic_scheduling?:boolean;
 infrastructure_ready:boolean;routine_permission_available:boolean;boot_status:'unverified';quota_status:'not_checked';
 checks:{code:InstagramOperationCheck;ok:boolean;checked_at:string|null}[];
 accounts:{id:string;display_name:string;binding_version:number;paused:boolean;
  connection_ready:boolean;connection_state:string;connection_checked_at:string|null;token_expires_at:string|null;missing_scopes:string[];
  identity_check:{checked_at:string;valid_until:string;current:boolean}|null;
  quota:{usage:number;total:number;duration_seconds:number;checked_at:string}|null;
  pilot_gate_ready:boolean;pilot_valid_until:string|null;needs_review:number;
  routine?:{operation_version:number;permit:{id:string;valid_until:string;format_version?:number}|null;gate_ready:boolean}}[];
}
const iso=(value:Date|null|undefined)=>value?.toISOString()??null;

/** Owner read model only. No vault, provider client, permit creation or pause mutation. */
export class InstagramOperationsService {
 constructor(private readonly pool:Pool,private readonly options:{configured:boolean;runtimeEnabled:boolean;appId?:string;automaticScheduling?:boolean}){}
 async read(p:Principal,brandId:string):Promise<InstagramOperationsDTO>{
  return transaction(this.pool,async c=>{
   await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
   await assertOwnerBrand(c,p,brandId);
   const now=(await c.query('SELECT clock_timestamp() AS value')).rows[0].value as Date;
   const o=(await c.query(`SELECT o.maintenance_at,o.backup_at,o.offsite_at,o.offsite_backup_at,
    o.backup_sha256 IS NOT NULL AND o.backup_sha256=o.offsite_sha256 AND o.backup_at=o.offsite_backup_at AS exact_snapshot,
    o.alert_tested_at,o.alert_healthy,o.disk_available_bytes,instagram_operations_ready($1,$2) AS ready
    FROM (SELECT $1::uuid AS id) w LEFT JOIN threads_operations_status o ON o.workspace_id=w.id`,[p.workspaceId,now])).rows[0];
   const worker=(await c.query(`SELECT last_heartbeat_at FROM worker_heartbeats WHERE workspace_id=$1
    AND provider='instagram' AND NOT is_mock AND state<>'stopped' AND last_heartbeat_at<=$2 ORDER BY last_heartbeat_at DESC LIMIT 1`,[p.workspaceId,now])).rows[0];
   const fresh=(value:Date|null|undefined,milliseconds:number)=>Boolean(value&&value<=now&&value.getTime()>=now.getTime()-milliseconds);
   const checks:InstagramOperationsDTO['checks']=[
    {code:'maintenance',ok:fresh(o.maintenance_at,15*60000),checked_at:iso(o.maintenance_at)},
    {code:'backup',ok:fresh(o.backup_at,26*3600000),checked_at:iso(o.backup_at)},
    {code:'offsite',ok:Boolean(o.exact_snapshot)&&fresh(o.offsite_backup_at,26*3600000)&&Boolean(o.offsite_at&&o.offsite_at>=o.offsite_backup_at&&o.offsite_at<=now),checked_at:iso(o.offsite_at)},
    {code:'notification',ok:o.alert_healthy===true&&fresh(o.alert_tested_at,30*86400000),checked_at:iso(o.alert_tested_at)},
    {code:'disk',ok:o.disk_available_bytes!==null&&Number(o.disk_available_bytes)>=1073741824,checked_at:iso(o.maintenance_at)},
    {code:'worker',ok:fresh(worker?.last_heartbeat_at,2*60000),checked_at:iso(worker?.last_heartbeat_at)}
   ];
   const rows=(await c.query(`SELECT a.id,a.display_name,a.binding_version,a.publishing_paused,a.provider_account_id,
    (EXISTS(SELECT 1 FROM live_workspace_controls x WHERE x.workspace_id=a.workspace_id AND (x.paused OR x.emergency_stop))
     OR EXISTS(SELECT 1 FROM live_brand_controls x WHERE x.workspace_id=a.workspace_id AND x.brand_id=a.brand_id AND x.paused)
     OR EXISTS(SELECT 1 FROM live_account_controls x WHERE x.workspace_id=a.workspace_id AND x.account_id=a.id AND x.paused)) AS explicitly_paused,
    COALESCE(f.version,0) AS operation_version,
    (SELECT json_build_object('id',e.id,'valid_until',e.valid_until,'format_version',COALESCE((to_jsonb(e)->>'format_version')::int,1)) FROM instagram_operating_permits e
     WHERE e.workspace_id=a.workspace_id AND e.brand_id=a.brand_id AND e.account_id=a.id AND e.provider_account_id=a.provider_account_id
     AND e.binding_version=a.binding_version AND e.app_id=$4 AND e.revoked_at IS NULL AND e.created_at<=$3 AND e.valid_until>$3
     ORDER BY e.created_at DESC LIMIT 1) AS routine_permit,
    instagram_routine_activation_ready(a.workspace_id,a.brand_id,a.id,NULL,$3) AS routine_gate_ready,
    g.state,g.provider_account_id AS connection_identity,g.checked_at AS connection_checked_at,g.token_expires_at,g.granted_scopes,
    g.token_ciphertext IS NOT NULL AS has_credential,g.quota_usage,g.quota_total,g.quota_duration,g.quota_checked_at,
    k.checked_at AS identity_checked_at,k.valid_until AS identity_valid_until,
    instagram_pilot_activation_ready(a.workspace_id,a.brand_id,a.id,NULL,$3) AS pilot_gate_ready,
    (SELECT max(e.valid_until) FROM live_activation_evidence e WHERE e.workspace_id=a.workspace_id AND e.brand_id=a.brand_id
     AND e.account_id=a.id AND e.provider_account_id=a.provider_account_id AND e.binding_version=a.binding_version AND e.revoked_at IS NULL) AS pilot_valid_until,
    (SELECT count(*)::integer FROM deliveries d WHERE d.workspace_id=a.workspace_id AND d.brand_id=a.brand_id AND d.account_id=a.id
     AND d.provider='instagram' AND NOT d.is_mock AND d.status='needs_review') AS needs_review
    FROM social_accounts a LEFT JOIN instagram_connections g ON g.workspace_id=a.workspace_id AND g.brand_id=a.brand_id AND g.account_id=a.id
    LEFT JOIN instagram_account_clearances f ON f.workspace_id=a.workspace_id AND f.brand_id=a.brand_id AND f.account_id=a.id
    LEFT JOIN LATERAL (SELECT k.checked_at,k.valid_until FROM instagram_publish_checks k
     JOIN users u ON u.id=k.checked_by AND u.disabled_at IS NULL
     JOIN memberships m ON m.workspace_id=k.workspace_id AND m.user_id=k.checked_by AND m.role='owner'
     WHERE EXISTS(SELECT 1 FROM owner_mfa f WHERE f.user_id=k.checked_by AND f.workspace_id=k.workspace_id)
     AND k.workspace_id=a.workspace_id AND k.brand_id=a.brand_id
     AND k.account_id=a.id AND k.binding_version=a.binding_version AND k.provider_account_id=a.provider_account_id AND k.app_id=$4
     AND k.revoked_at IS NULL AND k.checked_at<=$3 ORDER BY k.checked_at DESC LIMIT 1) k ON true
    WHERE a.workspace_id=$1 AND a.brand_id=$2 AND a.provider='instagram' AND NOT a.is_mock ORDER BY a.created_at,a.id`,[p.workspaceId,brandId,now,this.options.appId??null])).rows;
   return {
    brand_id:brandId,checked_at:now.toISOString(),automatic_scheduling:Boolean(this.options.automaticScheduling),configured:this.options.configured,runtime_enabled:this.options.runtimeEnabled,
    infrastructure_ready:o.ready===true&&checks.every(check=>check.ok),routine_permission_available:this.options.configured,boot_status:'unverified',quota_status:'not_checked',checks,
    accounts:rows.map(a=>{
     const missing=INSTAGRAM_SCOPES.filter(scope=>!a.granted_scopes?.includes(scope));
     return {id:a.id,display_name:a.display_name,binding_version:a.binding_version,paused:this.options.automaticScheduling?a.explicitly_paused:a.publishing_paused,
      connection_ready:a.state==='connected'&&a.connection_identity===a.provider_account_id&&a.has_credential&&Boolean(a.token_expires_at&&a.token_expires_at>now)&&missing.length===0,
      connection_state:a.state??'missing',connection_checked_at:iso(a.connection_checked_at),token_expires_at:iso(a.token_expires_at),missing_scopes:missing,
      identity_check:a.identity_checked_at?{checked_at:a.identity_checked_at.toISOString(),valid_until:a.identity_valid_until.toISOString(),current:a.identity_valid_until>now}:null,
      quota:a.quota_checked_at&&a.quota_checked_at<=now&&a.quota_usage!==null&&a.quota_total!==null&&a.quota_duration!==null?{usage:a.quota_usage,total:a.quota_total,duration_seconds:a.quota_duration,checked_at:a.quota_checked_at.toISOString()}:null,
      pilot_gate_ready:this.options.configured&&a.pilot_gate_ready===true&&Boolean(a.identity_valid_until&&a.identity_valid_until>now),pilot_valid_until:iso(a.pilot_valid_until),needs_review:a.needs_review,
      routine:{operation_version:a.operation_version,permit:a.routine_permit,gate_ready:this.options.configured&&Boolean(a.routine_permit)&&a.routine_gate_ready===true}};
    })
   };
  });
 }
}
