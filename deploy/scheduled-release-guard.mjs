// Installer guard: hashes/counts only. Native pg, no vault/provider calls.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath,URL} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const migration='020_owner_scheduled_publishing.sql';
const tables=['workspaces','brands','memberships','brand_profile_revisions','content_items','content_revisions','content_revision_assets','assets','approvals','social_accounts','live_workspace_controls','live_brand_controls','threads_operating_permits','instagram_operating_permits','instagram_account_clearances'];
const stableFields=['id','workspace_id','brand_id','content_id','revision_id','approval_id','account_id','provider','provider_account_id','binding_version','approval_version','snapshot_hash','snapshot','local_time','timezone','scheduled_at','late_grace_seconds','is_mock','scheduled_by','scheduled_by_type','scheduled_by_principal_id','credential_id','access_grant_id','access_grant_version','created_at'];
export async function schemaState(pool,root){
 const rows=(await pool.query('SELECT name,checksum FROM schema_migrations ORDER BY name')).rows;
 if(![19,20].includes(rows.length)||rows[18].name!=='019_threads_media.sql'||rows.length===20&&rows[19].name!==migration)throw Error('schema_required');
 for(const r of rows)if(createHash('sha256').update(await readFile(root+'/packages/database/migrations/'+r.name)).digest('hex')!==r.checksum)throw Error('schema_checksum');
 return rows.length;
}
export async function snapshot(pool,root){
 if((await pool.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('readonly_required');
 const c=await pool.connect();
 try{
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const schema=await schemaState(c,root),hashes={};
  for(const table of tables)hashes[table]=digest((await c.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows.map(r=>r.row));
  hashes.live_account_controls=digest((await c.query("SELECT to_jsonb(t)-ARRAY['cooldown_until','updated_at'] AS row FROM live_account_controls t ORDER BY account_id")).rows.map(r=>r.row));
  hashes.jobs=digest((await c.query('SELECT id,workspace_id,brand_id,delivery_id,created_at FROM jobs ORDER BY id')).rows);
  const deliveries=(await c.query('SELECT to_jsonb(d) AS row FROM deliveries d ORDER BY id')).rows.map(r=>r.row);
  hashes.deliveries=digest(deliveries.map(d=>Object.fromEntries(stableFields.map(k=>[k,d[k]]))));
  const counts=(await c.query(`SELECT count(*) FILTER(WHERE NOT is_mock AND status IN('preparing','publishing'))::int AS inflight,
   count(*) FILTER(WHERE NOT is_mock AND status IN('scheduled','retry_wait') AND scheduled_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '60 minutes')::int AS due60,
   count(*) FILTER(WHERE NOT is_mock AND status IN('scheduled','preparing','retry_wait') AND scheduled_at<clock_timestamp()-interval '15 minutes')::int AS overdue,
   count(*) FILTER(WHERE NOT is_mock AND status='needs_review')::int AS needs_review,
   min(scheduled_at) FILTER(WHERE NOT is_mock AND status IN('scheduled','retry_wait') AND scheduled_at>clock_timestamp()) AS next_due_at FROM deliveries`)).rows[0];
  const states=(await c.query('SELECT provider,status,count(*)::int AS count FROM deliveries WHERE NOT is_mock GROUP BY provider,status ORDER BY provider,status')).rows;
  const attempts=Number((await c.query('SELECT count(*) AS n FROM publish_attempts WHERE NOT is_mock')).rows[0].n);
  await c.query('COMMIT');
  return {checked_at:new Date().toISOString(),read_only:true,schema,immutable_sha256:digest(hashes),hashes,...counts,states,attempts,deliveries:deliveries.length};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
export async function migrateScheduled(pool,root){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(19471203,1)');
  if(await schemaState(c,root)!==19)throw Error('schema019_required');
  const sql=await readFile(root+'/packages/database/migrations/'+migration,'utf8');
  await c.query(sql);await c.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[migration,digest(sql)]);
  if(await schemaState(c,root)!==20)throw Error('schema020_required');await c.query('COMMIT');return {schema:20,migrated:true};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
export async function receiptReady(pool,report){
 const data=Object.entries(report.encrypted_files).find(([n])=>n.startsWith('sosiolab-data-'));
 if(!data)throw Error('backup_required');
 const ready=(await pool.query(`SELECT count(*)::int AS n FROM workspaces w JOIN threads_operations_status o ON o.workspace_id=w.id
  WHERE o.backup_sha256=$1 AND o.offsite_sha256=$1 AND o.backup_at=$2 AND o.offsite_backup_at=$2 AND o.offsite_at>=o.backup_at`,[data[1],report.created_at])).rows[0].n;
 if(ready!==Number((await pool.query('SELECT count(*) AS n FROM workspaces')).rows[0].n))throw Error('offsite_receipt_required');
 return {receipt:true};
}
export async function freshWorkers(pool,since){
 const rows=(await pool.query(`SELECT provider,max(last_heartbeat_at) AS heartbeat FROM worker_heartbeats WHERE NOT is_mock AND provider IN('threads','instagram')
  AND state<>'stopped' AND last_heartbeat_at>=$1 AND last_heartbeat_at>clock_timestamp()-interval '2 minutes' GROUP BY provider`,[since])).rows;
 return {ready:rows.length===2,workers:rows};
}
export async function effectiveAccounts(pool,scope){
 return (await pool.query(`SELECT a.id,a.provider,a.publishing_paused AS legacy_paused,
  EXISTS(SELECT 1 FROM live_workspace_controls w WHERE w.workspace_id=a.workspace_id AND (w.paused OR w.emergency_stop))
   OR EXISTS(SELECT 1 FROM live_brand_controls b WHERE b.workspace_id=a.workspace_id AND b.brand_id=a.brand_id AND b.paused)
   OR EXISTS(SELECT 1 FROM live_account_controls c WHERE c.workspace_id=a.workspace_id AND c.account_id=a.id AND c.paused) AS manually_paused,
  owner_scheduled_ready(a.workspace_id,a.brand_id,a.id) AS owner_schedule_authorized
  FROM social_accounts a WHERE a.workspace_id=$1 AND a.brand_id=$2 AND NOT a.is_mock ORDER BY a.provider,a.id`,[scope.workspace_id,scope.brand_id])).rows;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
 let pool;
 try{
  const [mode,arg]=process.argv.slice(2),root=process.cwd(),url=new URL(process.env.DATABASE_URL);
  if(!['snapshot','migrate','receipt','ready','effective'].includes(mode)||process.env.NODE_ENV!=='production'||process.env.APP_ORIGIN!=='https://sosial.botmoni.com'||!root.startsWith('/opt/sosiolab/releases/')||!['127.0.0.1','[::1]'].includes(url.hostname)||url.pathname!=='/sosiolab'||decodeURIComponent(url.username)!=='sosiolab_app'||!url.password||url.search||url.hash)throw Error('runtime_required');
  url.searchParams.set('options',mode==='migrate'?'-c lock_timeout=5000 -c statement_timeout=60000':'-c default_transaction_read_only=on -c statement_timeout=30000');
  const pg=(await import(pathToFileURL(root+'/node_modules/pg/lib/index.js').href)).default;pool=new pg.Pool({connectionString:url.toString(),max:2,connectionTimeoutMillis:5000});
  const result=mode==='snapshot'?await snapshot(pool,root):mode==='migrate'?await migrateScheduled(pool,root):mode==='receipt'?await receiptReady(pool,JSON.parse(arg)):mode==='effective'?await effectiveAccounts(pool,JSON.parse(arg)):await freshWorkers(pool,arg);
  console.log(JSON.stringify(result));
 }catch(e){console.log(JSON.stringify({failed:true,code:['schema_required','schema_checksum','readonly_required','schema019_required','schema020_required','offsite_receipt_required','runtime_required'].includes(e?.message)?e.message:'unconfirmed',sqlstate:['42703','42P01','42883','42501','25006','28P01'].includes(e?.code)?e.code:null}));process.exitCode=1;}
 finally{await pool?.end();}
}
