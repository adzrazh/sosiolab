// Installer read-only guard and explicit additive migration, no provider calls.
import {databaseSnapshot} from './production-snapshot.mjs';
import {pathToFileURL,URL} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const [mode,count]=process.argv.slice(2),root=process.cwd();
let pool;
try{
 if(!['snapshot','migrate','receipt','ready'].includes(mode)||![17,19].includes(Number(count)))throw Error('arguments');
 const db=await import(pathToFileURL(root+'/packages/database/index.ts').href);
 const url=new URL(process.env.DATABASE_URL);url.searchParams.set('options',mode==='migrate'?'-c lock_timeout=5000 -c statement_timeout=60000':'-c default_transaction_read_only=on -c statement_timeout=30000');pool=db.createPool(url.toString());
 if(mode==='migrate'){await db.migrate(pool);console.log(JSON.stringify({migrated:true}));}
 else if(mode==='ready'){
  const r=await pool.query("SELECT (SELECT count(DISTINCT provider) FROM worker_heartbeats WHERE NOT is_mock AND provider IN('threads','instagram') AND state='idle' AND last_heartbeat_at>=$1)=2 AND EXISTS(SELECT 1 FROM threads_operations_status WHERE threads_operations_ready(workspace_id)) AS ready",[process.argv[4]]);console.log(JSON.stringify({ready:r.rows[0].ready}));
 }else if(mode==='receipt'){
  const r=await pool.query('SELECT 1 FROM threads_operations_status WHERE backup_sha256=$1 AND offsite_sha256=$1 AND backup_at=$2 AND offsite_backup_at=$2 AND offsite_at>=backup_at',process.argv.slice(4));
  if(r.rowCount!==1)throw Error('offsite_receipt_required');console.log(JSON.stringify({receipt:true}));
 }else{
  const c=await pool.connect();try{
   await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
   const snapshot=await databaseSnapshot(c,root,Number(count));
   if(Number(count)===19&&(await c.query('SELECT 1 FROM threads_operating_permits WHERE media_enabled LIMIT 1')).rowCount)throw Error('new_media_permission_forbidden_during_rollout');
   const counts=(await c.query("SELECT count(*) FILTER(WHERE NOT is_mock AND status IN('preparing','publishing','needs_review'))::int AS inflight_or_review,count(*) FILTER(WHERE NOT is_mock AND status='needs_review')::int AS needs_review,count(*) FILTER(WHERE NOT is_mock AND status IN('scheduled','retry_wait') AND scheduled_at<clock_timestamp()+interval '60 minutes')::int AS due_within_60_minutes,min(scheduled_at) FILTER(WHERE NOT is_mock AND status IN('scheduled','retry_wait')) AS next_due_at FROM deliveries")).rows[0];
   const assets=(await c.query("SELECT to_jsonb(a)-'video' AS row FROM assets a ORDER BY id")).rows.map(r=>r.row);
   const {createHash}=await import('node:crypto');
   const runtime=await import(pathToFileURL(root+'/apps/web/server/runtime-config.ts').href),config=runtime.runtimeConfig();
   if(!config.production||config.storageRoot!=='/var/lib/sosiolab/media'||config.origin!=='https://sosial.botmoni.com')throw Error('runtime');
   const services=await runtime.runtimeServices(config);await runtime.productionAuthGate(pool,services.vault,true);
   await c.query('COMMIT');console.log(JSON.stringify({...snapshot,...counts,assets_sha256:createHash('sha256').update(JSON.stringify(assets)).digest('hex'),mfa:true,media_root_valid:true}));
  }finally{c.release();}
 }
}catch{console.error('Gate rilis belum lulus; detail privat tidak dicetak.');process.exitCode=1;}
finally{await pool?.end();}
