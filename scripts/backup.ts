import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Pool } from 'pg';
import { createPool } from '../packages/database/index.js';

interface AssetFile { id:string; storage_key:string; checksum:string; bytes:number }
interface BackupManifest {
  version:2; database_file:string; media_directory:string; created_at:string;
  assets:AssetFile[]; tables:Record<string,string>;
}
const tables=['users','workspaces','memberships','owner_mfa','schema_migrations','brands','ai_principals','internal_access_grants','internal_access_grant_accounts','ai_credentials','asset_uploads','provider_connections','oauth_attempts','instagram_connections','instagram_oauth_attempts','facebook_connections','facebook_oauth_attempts','facebook_page_candidates','instagram_images','instagram_media_fetches','instagram_preparations','instagram_carousel_items','instagram_publish_results','instagram_publish_checks','instagram_account_clearances','instagram_operating_permits','instagram_send_authorizations','idempotency_records','audit_events','assets','brand_profile_revisions','content_items','content_revisions','content_revision_assets','social_accounts','approvals','mock_workspace_controls','mock_brand_controls','mock_account_controls','live_workspace_controls','live_brand_controls','live_account_controls','live_activation_evidence','deliveries','jobs','publish_attempts','mock_receipts','delivery_events','worker_heartbeats','threads_operations_status','threads_account_clearances','threads_operating_permits','threads_operation_alerts','threads_media_fetches','threads_media_preparations'];
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
tables.push('installation_administrators','workspace_invitations');

function within(root:string,key:string) {
  const path=resolve(root,key);
  const rel=relative(resolve(root),path);
  if(!key || isAbsolute(key)||rel==='..'||rel.startsWith(`..${sep}`)||isAbsolute(rel)) throw new Error('Storage key di luar direktori backup.');
  return path;
}
function pgCommand(command:string,connection:string,pgBin:string|undefined,args:string[]) {
  const url=new URL(connection);
  const exe=pgBin?join(pgBin,command+(process.platform==='win32'?'.exe':'')):command;
  const result=spawnSync(exe,['-h',url.hostname,'-p',url.port||'5432','-U',decodeURIComponent(url.username),...args],{env:{...process.env,PGPASSWORD:decodeURIComponent(url.password)},encoding:'utf8',windowsHide:true});
  if(result.status!==0) {
    const reason=['permission denied','already exists','does not exist','cannot drop','violates','must be owner','syntax error'].find(code=>result.stderr?.includes(code))??'unconfirmed';
    const objects=result.stderr?.match(/(?:relation|schema|index|constraint|trigger|type) "[A-Za-z0-9_]+" already exists/g)??[];
    throw new Error(`Perintah backup/restore PostgreSQL gagal (${reason}; ${objects.slice(0,3).join(',')}).`);
  }
}
async function tableHash(pool:Pick<Pool,'query'>,table:string) {
  // Table names come exclusively from this server-owned allowlist.
  if(!tables.includes(table)) throw new Error('Tabel backup tidak didukung.');
  const exists=await pool.query('SELECT to_regclass($1) AS name',[table]);
  if(!exists.rows[0].name)return null;
  const result=await pool.query(`SELECT row_to_json(t) AS row FROM ${table} t`);
  const rows=result.rows.map((r:{row:unknown})=>JSON.stringify(r.row)).sort();
  return sha(JSON.stringify(rows));
}

export async function createLocalBackup(pool:Pool,connection:string,pgBin?:string,backupRoot=resolve(process.env.SOSIOLAB_BACKUP_ROOT??'.local/backups'),mediaRoot=resolve(process.env.SOSIOLAB_MEDIA_ROOT??'.local/media')) {
  await mkdir(backupRoot,{recursive:true});
  const name=`sosiolab-${new Date().toISOString().replace(/[:.Z]/g,'-')}`;
  const dump=join(backupRoot,`${name}.dump`);
  const media=join(backupRoot,`${name}.media`);
  const client=await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot=(await client.query('SELECT pg_export_snapshot() AS snapshot')).rows[0].snapshot as string;
    const hashes:Record<string,string>={};
    for(const table of tables){const hash=await tableHash(client,table);if(hash)hashes[table]=hash;}
    const hasAssets=Boolean(hashes.assets);
    const files=hasAssets?(await client.query<AssetFile>('SELECT id,storage_key,checksum,bytes FROM assets ORDER BY id')).rows:[];
    if(hashes.instagram_images)files.push(...(await client.query<AssetFile>('SELECT id,storage_key,checksum,bytes FROM instagram_images ORDER BY id')).rows);
    pgCommand('pg_dump',connection,pgBin,['-Fc','--no-owner','--no-privileges','--snapshot',snapshot,'-d',new URL(connection).pathname.slice(1),'-f',dump]);
    await mkdir(media,{recursive:true});
    for(const file of files){
      const source=within(mediaRoot,file.storage_key);
      const bytes=await readFile(source);
      if(bytes.length!==Number(file.bytes)||sha(bytes)!==file.checksum)throw new Error('Aset backup hilang atau checksum tidak cocok.');
      const target=within(media,file.storage_key);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes,{flag:'wx',mode:0o600});
    }
    const manifest:BackupManifest={version:2,database_file:basename(dump),media_directory:basename(media),created_at:new Date().toISOString(),assets:files,tables:hashes};
    const manifestPath=join(backupRoot,`${name}.manifest.json`);
    await writeFile(manifestPath,JSON.stringify(manifest,null,2),{mode:0o600});
    await client.query('COMMIT');
    return manifestPath;
  } catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
}

export async function verifyLocalRestore(connection:string,pgBin?:string,backupRoot=resolve('.local/backups'),restoreMediaRoot=resolve('.local/restore-check/media')) {
  const url=new URL(connection);
  if(url.hostname!=='127.0.0.1'||url.port!=='55439'||url.pathname!=='/sosiolab_restore_check')throw new Error('Restore hanya ke database pemeriksaan lokal.');
  const candidates=(await readdir(backupRoot)).filter(file=>/^sosiolab-[\dT-]+\.manifest\.json$/.test(file)).sort();
  if(!candidates.length)throw new Error('Backup manifest belum tersedia. Buat backup baru.');
  const manifest=JSON.parse(await readFile(join(backupRoot,candidates.at(-1)!),'utf8')) as BackupManifest;
  if(manifest.version!==2||!Array.isArray(manifest.assets)||typeof manifest.tables!=='object')throw new Error('Manifest backup tidak didukung.');
  const dump=within(backupRoot,manifest.database_file);
  const media=within(backupRoot,manifest.media_directory);
  pgCommand('pg_restore',connection,pgBin,['--clean','--if-exists','--no-owner','--no-privileges','-d','sosiolab_restore_check',dump]);
  const target=createPool(connection);
  try {
    for(const [table,expected] of Object.entries(manifest.tables))if(await tableHash(target,table)!==expected)throw new Error('Integritas tabel hasil restore tidak cocok.');
    for(const file of manifest.assets){
      const bytes=await readFile(within(media,file.storage_key));
      if(bytes.length!==Number(file.bytes)||sha(bytes)!==file.checksum)throw new Error('Integritas media backup tidak cocok.');
      const destination=within(restoreMediaRoot,file.storage_key);await mkdir(dirname(destination),{recursive:true});await writeFile(destination,bytes,{mode:0o600});
      if(sha(await readFile(destination))!==file.checksum)throw new Error('Integritas media restore tidak cocok.');
    }
    // Verify snapshot hashes first, then fence the restored target even if the source was live.
    if((await target.query("SELECT to_regclass('instagram_operating_permits') AS name")).rows[0].name)await target.query('UPDATE instagram_operating_permits SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL');
    if((await target.query("SELECT to_regclass('threads_operating_permits') AS name")).rows[0].name){
      await target.query('UPDATE threads_operating_permits SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL');
      await target.query('UPDATE threads_operations_status SET maintenance_at=NULL,alert_tested_at=NULL,offsite_at=NULL');
      await target.query('UPDATE threads_operation_alerts SET delivered_revision=revision');
    }
    await target.query('UPDATE workspaces SET publishing_paused=true');
    await target.query('UPDATE brands SET publishing_paused=true');
    if((await target.query("SELECT to_regclass('social_accounts') AS name")).rows[0].name)await target.query('UPDATE social_accounts SET publishing_paused=true');
    const unpaused=await target.query('SELECT id FROM brands WHERE NOT publishing_paused UNION ALL SELECT id FROM workspaces WHERE NOT publishing_paused');
    if(unpaused.rowCount)throw new Error('Publisher restore harus paused.');
    const accountTable=await target.query("SELECT to_regclass('social_accounts') AS name");
    if(accountTable.rows[0].name&&(await target.query('SELECT id FROM social_accounts WHERE NOT publishing_paused')).rowCount)throw new Error('Target restore bukan akun paused.');
    // Compare the restored snapshot first, then force simulation stopped on the restore target.
    // A restored database must never resume due jobs merely because its source controls were enabled.
    const controlsTable=await target.query("SELECT to_regclass('mock_workspace_controls') AS name");
    if(controlsTable.rows[0].name){
      await target.query(`INSERT INTO mock_workspace_controls(workspace_id,paused,emergency_stop)
        SELECT id,true,true FROM workspaces ON CONFLICT(workspace_id) DO UPDATE
        SET paused=true,emergency_stop=true,version=mock_workspace_controls.version+1,updated_at=now()`);
      await target.query('UPDATE mock_brand_controls SET paused=true,version=version+1,updated_at=now()');
      await target.query('UPDATE mock_account_controls SET paused=true,version=version+1,updated_at=now()');
      await target.query("UPDATE worker_heartbeats SET state='stopped',current_delivery_id=NULL");
      if((await target.query('SELECT workspace_id FROM mock_workspace_controls WHERE NOT paused OR NOT emergency_stop')).rowCount)throw new Error('Simulasi restore harus berhenti.');
    }
    if((await target.query("SELECT to_regclass('live_workspace_controls') AS name")).rows[0].name){
      await target.query(`INSERT INTO live_workspace_controls(workspace_id,paused,emergency_stop) SELECT id,true,true FROM workspaces
        ON CONFLICT(workspace_id) DO UPDATE SET paused=true,emergency_stop=true,version=live_workspace_controls.version+1,updated_at=now()`);
      await target.query('UPDATE live_brand_controls SET paused=true,version=version+1,updated_at=now()');
      await target.query('UPDATE live_account_controls SET paused=true,version=version+1,updated_at=now()');
      await target.query('UPDATE live_activation_evidence SET revoked_at=COALESCE(revoked_at,now())');
    }
    if((await target.query("SELECT to_regclass('instagram_publish_checks') AS name")).rows[0].name)await target.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL');
    if((await target.query("SELECT to_regclass('threads_media_fetches') AS name")).rows[0].name)await target.query('UPDATE threads_media_fetches SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL');
    if((await target.query("SELECT to_regclass('instagram_media_fetches') AS name")).rows[0].name)await target.query('UPDATE instagram_media_fetches SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL');
    await target.query('DELETE FROM sessions');
    if((await target.query("SELECT to_regclass('workspace_invitations') AS name")).rows[0].name)
      await target.query('UPDATE workspace_invitations SET revoked_at=COALESCE(revoked_at,clock_timestamp()),mfa_ciphertext=NULL,enrollment_expires_at=NULL WHERE accepted_at IS NULL');
    // A restored snapshot cannot silently re-enable an owner's second factor or its old counters.
    if((await target.query("SELECT to_regclass('owner_mfa') AS name")).rows[0].name)await target.query('DELETE FROM owner_mfa');
    if((await target.query("SELECT to_regclass('ai_credentials') AS name")).rows[0].name){
      await target.query("UPDATE ai_principals SET state='inactive',disabled_at=now(),version=version+1,updated_at=now()");
      await target.query('UPDATE internal_access_grants SET enabled_at=NULL,version=version+1,updated_at=now()');
      await target.query('UPDATE ai_credentials SET revoked_at=COALESCE(revoked_at,now()),version=version+1');
    }
    // Staged bytes are disposable and excluded from the media backup. Never restore a receivable session.
    if((await target.query("SELECT to_regclass('asset_uploads') AS name")).rows[0].name)await target.query("UPDATE asset_uploads SET state='expired' WHERE state IN('prepared','received')");
    if((await target.query("SELECT to_regclass('provider_connections') AS name")).rows[0].name){
      await target.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='restore_connection_disconnected' WHERE invalidated_at IS NULL AND account_id IN(SELECT account_id FROM provider_connections WHERE account_id IS NOT NULL)");
      await target.query("UPDATE provider_connections SET state='disconnected',token_ciphertext=NULL,active_attempt_id=NULL,version=version+1,updated_at=now()");
      await target.query("UPDATE oauth_attempts SET status='superseded',candidate_token_ciphertext=NULL");
    }
    if((await target.query("SELECT to_regclass('instagram_connections') AS name")).rows[0].name){
      await target.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='restore_connection_disconnected' WHERE invalidated_at IS NULL AND account_id IN(SELECT account_id FROM instagram_connections WHERE account_id IS NOT NULL)");
      await target.query("UPDATE instagram_connections SET state='disconnected',token_ciphertext=NULL,active_attempt_id=NULL,version=version+1,updated_at=now()");
      await target.query("UPDATE instagram_oauth_attempts SET status='superseded',candidate_token_ciphertext=NULL");
    }
    if((await target.query("SELECT to_regclass('facebook_connections') AS name")).rows[0].name){
      await target.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='restore_connection_disconnected' WHERE invalidated_at IS NULL AND account_id IN(SELECT account_id FROM facebook_connections WHERE account_id IS NOT NULL)");
      await target.query("UPDATE facebook_connections SET state='disconnected',token_ciphertext=NULL,active_attempt_id=NULL,version=version+1,updated_at=now()");
      await target.query("UPDATE facebook_oauth_attempts SET status='superseded'");
      await target.query('UPDATE facebook_page_candidates SET token_ciphertext=NULL');
    }
    return {tables:Object.keys(manifest.tables).length,assets:manifest.assets.length};
  } finally {await target.end();}
}
