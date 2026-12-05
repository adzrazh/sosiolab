import {basename} from 'node:path';
import {createPool} from '../packages/database/index.js';
import {createLocalBackup,verifyLocalRestore} from './backup.js';
import {runtimeConfig,runtimeServices,productionAuthGate} from '../apps/web/server/runtime-config.js';
import {operationsTableCount} from './operations-schema.mjs';
const pool=createPool();
let backupPhase='runtime';
try{
 const runtime=runtimeConfig();if(!runtime.production)throw new Error('production_required');const {vault}=await runtimeServices(runtime);await productionAuthGate(pool,vault,true);
 backupPhase='snapshot';const manifest=await createLocalBackup(pool,process.env.DATABASE_URL!,process.env.PG_BIN,process.env.SOSIOLAB_BACKUP_ROOT,process.env.SOSIOLAB_MEDIA_ROOT);
 const target=new URL(process.env.DATABASE_URL!);target.pathname='/sosiolab_restore_check';
 backupPhase='restore';const checked=await verifyLocalRestore(target.toString(),process.env.PG_BIN,process.env.SOSIOLAB_BACKUP_ROOT,'/var/lib/sosiolab/restore-check/media');
 backupPhase='primary_auth';await productionAuthGate(pool,vault,true);
 backupPhase='summary';
 const counts=(await pool.query(`SELECT (SELECT count(*) FROM brands)::int AS brands,
  (SELECT count(*) FROM provider_connections WHERE NOT is_mock AND state='connected')::int AS connected_accounts,
  (SELECT count(*) FROM deliveries WHERE NOT is_mock AND status='published')::int AS published_deliveries,
  (SELECT count(*) FROM publish_attempts WHERE NOT is_mock)::int AS publish_attempts`)).rows[0];
 const migrations=(await pool.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map(row=>row.name as string);
 const expected=process.argv[2]==='--pre-migration'?35:operationsTableCount(migrations);
 if(checked.tables!==expected)throw new Error('backup_schema_mismatch');
 console.log(JSON.stringify({manifest:basename(manifest),restore_tables:checked.tables,restore_assets:checked.assets,schema:migrations.at(-1),main_mfa_after_restore:'valid',created_at:new Date().toISOString(),...counts}));
}catch(error){const message=error instanceof Error?error.message:'';const reason=message.startsWith('Perintah backup/restore PostgreSQL gagal')?(message.includes('(permission denied;')?'permission_denied':message.includes('(already exists;')?'already_exists':message.includes('(does not exist;')?'missing_object':'unconfirmed'):'unconfirmed';console.error(JSON.stringify({backup_phase:backupPhase,reason}));process.exitCode=1;}
finally{await pool.end();}
