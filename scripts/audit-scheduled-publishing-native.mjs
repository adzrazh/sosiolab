// Native Node/pg diagnostic. SELECTs only; no application, vault or provider imports.
import {pathToFileURL,fileURLToPath,URL} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
const workspaceId='3d9085c5-06ed-4855-b061-3c3ae44686ac';
const codes=new Set(['42703','42P01','42883','42501','25006','28P01','3D000','53300','57P03','ECONNREFUSED','ETIMEDOUT','EACCES','EPERM','ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND']);
const reasons=new Set(['readonly_required','exact_brand_required','owner_required','release_required','environment_required']);
export function auditFailure(error,phase){return {phase,code:codes.has(error?.code)?error.code:'unconfirmed',reason:reasons.has(error?.message)?error.message:'unconfirmed'};}

export async function auditScheduledPublishing(pool,root,configuration){
 if(!root)throw Error('release_required');
 if((await pool.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('readonly_required');
 const errors=[],workspace=configuration.workspaceId??workspaceId;
 const read=async(phase,sql,values=[])=>{try{return (await pool.query(sql,values)).rows;}catch(e){errors.push(auditFailure(e,phase));return [];}};
 const report={checked_at:new Date().toISOString(),completed:false,read_only:true,provider_requests:0,workspace_id:workspace,brand_id:null,
  schema:(await read('schema','SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1'))[0]?.name??null,
  errors,controls:{workspace:[],brand:[],account:[]},accounts:[],deliveries:[],recent:[],actions:[],operations:[],instagram:{accounts:[]},threads:{accounts:[]}};
 const brands=await read('brand',"SELECT id,workspace_id FROM brands WHERE workspace_id=$1 AND (lower(name)='botmoni' OR slug='botmoni') AND archived_at IS NULL",[workspace]);
 if(brands.length!==1){errors.push(auditFailure(Error('exact_brand_required'),'brand'));report.brand_candidates=await read('brand_candidates','SELECT id,name,slug FROM brands WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY id LIMIT 50',[workspace]);return report;}
 const brand=brands[0];report.brand_id=brand.id;
 const owners=await read('owner',`SELECT m.user_id,EXISTS(SELECT 1 FROM owner_mfa f WHERE f.workspace_id=m.workspace_id AND f.user_id=m.user_id) AS has_mfa
  FROM memberships m JOIN users u ON u.id=m.user_id AND u.disabled_at IS NULL WHERE m.workspace_id=$1 AND m.role='owner' ORDER BY m.user_id`,[workspace]);
 if(!owners.length){errors.push(auditFailure(Error('owner_required'),'owner'));return report;}
 report.owners=owners;
 for(const [scope,table] of [['workspace','live_workspace_controls'],['brand','live_brand_controls'],['account','live_account_controls']])report.controls[scope]=await read('controls_'+scope,
  `SELECT workspace_id,${scope==='workspace'?'NULL::uuid':scope==='brand'?'brand_id':'account_id'} AS resource_id,paused,version,updated_at${scope==='workspace'?',emergency_stop':''}
   FROM ${table} WHERE workspace_id=$1${scope==='workspace'?'':' AND brand_id=$2'}`,scope==='workspace'?[workspace]:[workspace,brand.id]);
 report.accounts=await read('accounts',`SELECT id,provider,display_name,publishing_paused,binding_version,provider_account_id FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND NOT is_mock ORDER BY provider,id`,[workspace,brand.id]);
 report.operations=await read('operations',`SELECT maintenance_at,backup_at,offsite_at,offsite_backup_at,alert_tested_at,alert_healthy,disk_available_bytes,
  backup_at=offsite_backup_at AND backup_sha256=offsite_sha256 AS exact_snapshot,threads_operations_ready(workspace_id) AS threads_ready,
  instagram_operations_ready(workspace_id) AS instagram_ready FROM threads_operations_status WHERE workspace_id=$1`,[workspace]);
 report.instagram={configured:Boolean(configuration.instagram),runtime_enabled:Boolean(configuration.instagramPublishingEnabled),accounts:await read('instagram',`SELECT a.id,a.display_name,a.publishing_paused,a.binding_version,a.provider_account_id,
  c.state AS connection_state,c.username,c.account_type,c.checked_at,c.token_expires_at,c.granted_scopes,c.token_ciphertext IS NOT NULL AS has_credential,c.quota_checked_at,c.quota_usage,c.quota_total,
  instagram_routine_activation_ready(a.workspace_id,a.brand_id,a.id) AS routine_ready,
  (SELECT json_build_object('id',e.id,'valid_until',e.valid_until,'revoked_at',e.revoked_at,'format_version',COALESCE((to_jsonb(e)->>'format_version')::int,1))
    FROM instagram_operating_permits e WHERE e.workspace_id=a.workspace_id AND e.account_id=a.id ORDER BY e.created_at DESC LIMIT 1) AS latest_permit,
  (SELECT json_build_object('checked_at',k.checked_at,'valid_until',k.valid_until,'revoked_at',k.revoked_at,'binding_version',k.binding_version)
    FROM instagram_publish_checks k WHERE k.workspace_id=a.workspace_id AND k.account_id=a.id AND k.app_id=$3 ORDER BY k.checked_at DESC LIMIT 1) AS identity_check
  FROM social_accounts a LEFT JOIN instagram_connections c ON c.workspace_id=a.workspace_id AND c.brand_id=a.brand_id AND c.account_id=a.id
  WHERE a.workspace_id=$1 AND a.brand_id=$2 AND a.provider='instagram' AND NOT a.is_mock ORDER BY a.id`,[workspace,brand.id,configuration.instagram?.clientId??null])};
 report.threads={accounts:await read('threads',`SELECT a.id,a.display_name,a.publishing_paused,a.binding_version,a.provider_account_id,c.state AS connection_state,c.username,c.token_expires_at,c.granted_scopes,
  c.token_ciphertext IS NOT NULL AS has_credential,threads_activation_ready(a.workspace_id,a.brand_id,a.id) AS ready,f.disposition,f.checked_at AS clearance_checked_at,
  (SELECT json_build_object('id',e.id,'valid_until',e.valid_until,'revoked_at',e.revoked_at,'media_enabled',e.media_enabled) FROM threads_operating_permits e
    WHERE e.workspace_id=a.workspace_id AND e.account_id=a.id ORDER BY e.created_at DESC LIMIT 1) AS latest_permit
  FROM social_accounts a LEFT JOIN provider_connections c ON c.workspace_id=a.workspace_id AND c.brand_id=a.brand_id AND c.account_id=a.id AND NOT c.is_mock
  LEFT JOIN threads_account_clearances f ON f.workspace_id=a.workspace_id AND f.account_id=a.id
  WHERE a.workspace_id=$1 AND a.brand_id=$2 AND a.provider='threads' AND NOT a.is_mock ORDER BY a.id`,[workspace,brand.id])};
 report.deliveries=await read('deliveries',`SELECT provider,account_id,status,reason,count(*)::int AS count,
  count(*) FILTER(WHERE scheduled_at<clock_timestamp()-interval '15 minutes')::int AS overdue,min(scheduled_at) AS first_at,max(scheduled_at) AS last_at
  FROM deliveries WHERE workspace_id=$1 AND brand_id=$2 AND NOT is_mock GROUP BY provider,account_id,status,reason ORDER BY provider,account_id,status,reason`,[workspace,brand.id]);
 report.recent=await read('recent',`SELECT provider,account_id,max(updated_at) AS last_published_at FROM deliveries WHERE workspace_id=$1 AND brand_id=$2 AND NOT is_mock AND status='published' GROUP BY provider,account_id`,[workspace,brand.id]);
 report.actions=await read('actions',`SELECT action,target_id,created_at,metadata->>'scope' AS scope,metadata->>'paused' AS paused FROM audit_events WHERE workspace_id=$1 AND (brand_id=$2 OR brand_id IS NULL)
  AND action IN('instagram.control_changed','threads.control_changed','instagram.operating_permit_created','instagram.operating_permit_revoked','threads.operating_permit_created','threads.operating_permit_revoked','instagram.confirm','instagram.disconnect')
  ORDER BY created_at DESC LIMIT 40`,[workspace,brand.id]);
 report.completed=errors.length===0;return report;
}

export async function runScheduledAudit(root,env,makePool){
 let pool,phase='environment',readonly=false;
 const checks={production_mode:env.NODE_ENV==='production',origin_matches:env.APP_ORIGIN==='https://sosial.botmoni.com',database_url_present:Boolean(env.DATABASE_URL),database_target_matches:false};
 try{
  if(!root.startsWith('/opt/sosiolab/releases/'))throw Error('release_required');
  const url=new URL(env.DATABASE_URL);
  checks.database_target_matches=['postgres:','postgresql:'].includes(url.protocol)&&['127.0.0.1','[::1]'].includes(url.hostname)&&url.pathname==='/sosiolab'&&decodeURIComponent(url.username)==='sosiolab_app'&&Boolean(url.password)&&!url.search&&!url.hash;
  if(!checks.production_mode||!checks.origin_matches||!checks.database_target_matches)throw Error('environment_required');
  url.searchParams.set('options','-c default_transaction_read_only=on -c statement_timeout=15000');phase='database_import';
  const pg=makePool?null:(await import(pathToFileURL(root+'/node_modules/pg/lib/index.js').href)).default;
  pool=makePool?makePool(url.toString()):new pg.Pool({connectionString:url.toString(),max:2,connectionTimeoutMillis:5000});phase='database_connect';
  if((await pool.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('readonly_required');readonly=true;
  phase='audit';return await auditScheduledPublishing(pool,root,{instagram:env.INSTAGRAM_APP_ID?{clientId:env.INSTAGRAM_APP_ID}:undefined,instagramPublishingEnabled:env.SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED==='true'});
 }catch(e){return {checked_at:new Date().toISOString(),completed:false,read_only:readonly,provider_requests:0,schema:null,startup_checks:checks,errors:[auditFailure(e,phase)]};}
 finally{await pool?.end().catch(()=>{});}
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))console.log(JSON.stringify(await runScheduledAudit(process.cwd(),process.env)));
