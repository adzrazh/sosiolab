// Read-only database guard. Emits hashes/counts only; never content, credentials or schedules.
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {pathToFileURL,fileURLToPath,URL} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function stableDelivery(d){return Object.fromEntries(['id','workspace_id','brand_id','content_id','revision_id','approval_id','account_id','provider','provider_account_id','binding_version','approval_version','snapshot_hash','snapshot','local_time','timezone','scheduled_at','late_grace_seconds','is_mock','scheduled_by','scheduled_by_type','scheduled_by_principal_id','credential_id','access_grant_id','access_grant_version','created_at'].filter(k=>k in d).map(k=>[k,d[k]]));}
export async function databaseSnapshot(c,root,expected=17){
  if((await c.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw new Error('readonly_required');
  const migrations=(await c.query('SELECT name,checksum FROM schema_migrations ORDER BY name')).rows;
  const names=(await readdir(root+'/packages/database/migrations')).filter(n=>/^\d+_[a-z0-9_]+\.sql$/.test(n)).sort();
  if(![15,17,19].includes(expected)||names.length!==expected||migrations.length!==expected||names[14]!=='015_instagram_worker.sql'||expected>=17&&names[16]!=='017_facebook_connections.sql'||expected===19&&names[18]!=='019_threads_media.sql')throw new Error('schema_required');
  for(const [i,n] of names.entries())if(migrations[i].name!==n||migrations[i].checksum!==createHash('sha256').update(await readFile(root+'/packages/database/migrations/'+n)).digest('hex'))throw new Error('schema_mismatch');
  const tableHashes={};
  for(const table of ['workspaces','brands','brand_profile_revisions','content_items','content_revisions','content_revision_assets','approvals','social_accounts','live_workspace_controls','live_brand_controls','threads_operating_permits']){
   const rows=(await c.query(`SELECT to_jsonb(t)-'media_enabled' AS row FROM ${table} t ORDER BY (to_jsonb(t)-'media_enabled')::text`)).rows.map(r=>r.row);tableHashes[table]=digest(rows);
  }
  // Cooldown and attempt/status/lease fields may advance naturally while workers keep running.
  tableHashes.live_account_controls=digest((await c.query("SELECT to_jsonb(t)-ARRAY['cooldown_until','updated_at'] AS row FROM live_account_controls t ORDER BY account_id")).rows.map(r=>r.row));
  const deliveries=(await c.query('SELECT to_jsonb(d) AS row FROM deliveries d ORDER BY id')).rows.map(r=>r.row);
  tableHashes.deliveries=digest(deliveries.map(stableDelivery));
  tableHashes.jobs=digest((await c.query('SELECT id,workspace_id,brand_id,delivery_id,created_at FROM jobs ORDER BY id')).rows);
  const owner=(await c.query("SELECT m.user_id,m.workspace_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.role='owner' AND u.disabled_at IS NULL ORDER BY m.user_id LIMIT 1")).rows[0];
  if(!owner)throw new Error('owner_required');
  const threads=deliveries.filter(d=>d.provider==='threads'&&!d.is_mock);
  if(expected>=17){
   for(const table of ['instagram_account_clearances','instagram_operating_permits','instagram_send_authorizations'])if(Number((await c.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n)!==0)throw new Error('new_ig_authority_forbidden');
  }
  const output={checked_at:new Date().toISOString(),read_only:true,schema:names.at(-1),migrations:expected,content_schedule_sha256:digest(tableHashes),table_hashes:tableHashes,threads_deliveries:threads.length,threads_pending:threads.filter(d=>['scheduled','preparing','retry_wait','publishing'].includes(d.status)).length};
  return output;
}
export async function inspect(root,connectionString,expected=17){
 const {createPool}=await import(pathToFileURL(root+'/packages/database/index.ts').href);
 const url=new URL(connectionString);url.searchParams.set('options','-c default_transaction_read_only=on');const pool=createPool(url.toString()),c=await pool.connect();
 try{
  await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const output=await databaseSnapshot(c,root,expected);
  // This gate opens credentials internally and checks MFA without network requests or writes.
  const runtime=await import(pathToFileURL(root+'/apps/web/server/runtime-config.ts').href);
  const configuration=runtime.runtimeConfig();if(!configuration.production)throw new Error('production_required');
  const services=await runtime.runtimeServices(configuration);await runtime.productionAuthGate(pool,services.vault,true);
  await c.query('COMMIT');return {...output,main_mfa_valid:true,facebook_oauth_enabled:Boolean(configuration.facebook),facebook_app_id:configuration.facebook?.clientId??null};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();await pool.end();}
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const root=process.cwd();if(root!=='/opt/sosiolab/releases/20261024-threads-operations')throw new Error('release_required');
 const expected=Number(process.argv[2]);if(![15,17,19].includes(expected))throw new Error('expected_schema_required');
 console.log(JSON.stringify(await inspect(root,process.env.DATABASE_URL,expected)));
}catch{console.error('Pemeriksaan data baca-saja belum lulus. Detail privat tidak dicetak.');process.exitCode=1;}
