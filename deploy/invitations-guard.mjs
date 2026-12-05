// Root installer helper: private DB rows never leave this process; output is hashes/counts.
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const excluded=new Set(['schema_migrations','installation_administrators','workspace_invitations','sessions','login_attempts','worker_heartbeats','threads_operations_status','threads_operation_alerts']);
export async function schemaState(pool,root){
 const rows=(await pool.query('SELECT name,checksum FROM schema_migrations ORDER BY name')).rows;
 const names=(await readdir(resolve(root,'packages/database/migrations'))).filter(n=>/^\d+_[a-z0-9_]+\.sql$/.test(n)).sort();
 if(![22,23].includes(rows.length)||rows.some((r,i)=>r.name!==names[i]))throw Error('invitation_schema_baseline_required');
 for(const r of rows)if(createHash('sha256').update(await readFile(resolve(root,'packages/database/migrations',r.name))).digest('hex')!==r.checksum)throw Error('invitation_migration_checksum');
 return rows.length;
}
export async function snapshot(pool){
 const c=await pool.connect();try{
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const tables=(await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE' ORDER BY table_name")).rows;
  const hashes={};
  for(const {table_name:name} of tables){
   if(excluded.has(name))continue;if(!/^[a-z_]+$/.test(name))throw Error('table_name_invalid');
   hashes[name]=digest((await c.query(`SELECT to_jsonb(t) AS row FROM ${name} t ORDER BY to_jsonb(t)::text`)).rows.map(r=>r.row));
  }
  await c.query('COMMIT');return {immutable_sha256:digest(hashes),tables:Object.keys(hashes).length};
 }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
}
export async function quiet(pool){
 const row=(await pool.query(`SELECT
  (SELECT count(*)::int FROM deliveries WHERE NOT is_mock AND status IN('preparing','publishing')) AS inflight,
  (SELECT count(*)::int FROM jobs WHERE NOT done AND lease_until>clock_timestamp()) AS leased,
  (SELECT count(*)::int FROM deliveries WHERE NOT is_mock AND status IN('scheduled','retry_wait')
    AND scheduled_at BETWEEN clock_timestamp()-interval '15 minutes' AND clock_timestamp()+interval '10 minutes') AS due10`)).rows[0];
 return {...row,ready:row.inflight===0&&row.leased===0&&row.due10===0};
}
async function main(){
 const [mode,root]=process.argv.slice(2);if(!['inspect','snapshot','migrate','ready'].includes(mode)||!root)throw Error('arguments_invalid');
 const {createPool,migrate}=await import(pathToFileURL(resolve(root,'packages/database/index.ts')).href);
 const pool=createPool();try{
  const schema=await schemaState(pool,root);
  if(mode==='inspect'){
   const {runtimeConfig}=await import(pathToFileURL(resolve(root,'apps/web/server/runtime-config.ts')).href);
   return {schema,origin:runtimeConfig().origin,...await quiet(pool)};
  }
  if(mode==='snapshot')return {schema,...await snapshot(pool)};
  if(mode==='migrate'){if(schema!==22)throw Error('invitation_migration_not_replayable');await migrate(pool);return {schema:await schemaState(pool,root)};}
  const {runtimeConfig,runtimeServices,productionAuthGate}=await import(pathToFileURL(resolve(root,'apps/web/server/runtime-config.ts')).href);
  const config=runtimeConfig(),{vault}=await runtimeServices(config);await productionAuthGate(pool,vault,true);
  if(schema!==23)throw Error('invitation_schema023_required');return {schema,auth_ready:true};
 }finally{await pool.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{console.log(JSON.stringify(await main()));}catch{console.error('Pemeriksaan undangan belum lulus. Nilai privat tidak dicetak.');process.exitCode=1;}
}
