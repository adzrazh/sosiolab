// Runs only from a root-owned verified temporary copy. No provider or DB mutations.
import {databaseSnapshot} from './production-snapshot.mjs';
import {pathToFileURL,URL} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const root='/opt/sosiolab/releases/20261024-threads-operations';
let pool;
try{
 if(process.cwd()!==root||process.getuid?.()===0)throw Error('service_identity_required');
 const {createPool}=await import(pathToFileURL(root+'/packages/database/index.ts').href);
 const url=new URL(process.env.DATABASE_URL);url.searchParams.set('options','-c default_transaction_read_only=on -c statement_timeout=15000');pool=createPool(url.toString());
 const c=await pool.connect();
 try{
  await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const report=await databaseSnapshot(c,root,17);
  const counts=(await c.query("SELECT count(*) FILTER(WHERE NOT is_mock AND status IN('preparing','publishing','needs_review'))::int AS inflight_or_review,count(*) FILTER(WHERE NOT is_mock AND status IN('scheduled','retry_wait') AND scheduled_at < clock_timestamp()+interval '30 minutes')::int AS due_within_30_minutes FROM deliveries")).rows[0];
  const ig=(await c.query("SELECT count(*)::int AS active FROM instagram_operating_permits WHERE revoked_at IS NULL AND valid_until>clock_timestamp()")).rows[0];
  await c.query('COMMIT');console.log(JSON.stringify({...report,...counts,active_instagram_permits:ig.active,provider_requests:0,mutations:0}));
 }finally{c.release();}
}catch{console.error('Audit database produksi belum lulus. Nilai privat tidak dicetak.');process.exitCode=1;}
finally{await pool?.end();}
