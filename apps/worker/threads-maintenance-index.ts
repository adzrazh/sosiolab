import {config} from 'dotenv';
import {lstat,readFile,statfs,writeFile,rename,chmod} from 'node:fs/promises';
import {createPool} from '../../packages/database/index.js';
import {InstagramConnectionService} from '../../packages/domain/instagram-connections.js';
import {InstagramRoutineService} from '../../packages/domain/instagram-routine.js';
import {InstagramPublishingClient} from '../../packages/providers/instagram-publishing.js';
import {ConnectionService} from '../../packages/domain/connections.js';
import {runtimeConfig,runtimeServices,productionAuthGate,automaticSchedulingGate} from '../web/server/runtime-config.js';
import {telegramAlertSender} from '../../packages/providers/operation-notification.js';
import {ThreadsMaintenance,type AlertSender,type MaintenanceObservation} from './threads-maintenance.js';
config({quiet:true});
const pool=createPool();
try{
 const configuration=runtimeConfig();if(!configuration.production)throw new Error('production_required');
 const services=await runtimeServices(configuration);await automaticSchedulingGate(pool,configuration.automaticScheduling);await productionAuthGate(pool,services.vault,true);
 if(!services.vault||!services.threadsOAuth)throw new Error('maintenance_unavailable');
 let send:AlertSender=async()=>false;
 const path=process.env.SOSIOLAB_NOTIFICATION_FILE;
 if(path){try{const st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077)!==0||st.size>4096)throw new Error('notification_configuration_invalid');const value=JSON.parse(await readFile(path,'utf8'));if(value.kind!=='telegram')throw new Error('notification_configuration_invalid');send=telegramAlertSender(value);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
 const service=new ThreadsMaintenance(pool,new ConnectionService(pool,services.vault,{mode:'live',liveGateway:services.threadsOAuth.gateway}),send,undefined,services.instagramOAuth?{connections:new InstagramConnectionService(pool,services.vault,{gateway:services.instagramOAuth.gateway}),appId:services.instagramOAuth.clientId,publishingEnabled:Boolean(configuration.instagramPublishingEnabled),routine:new InstagramRoutineService(pool,{appId:services.instagramOAuth.clientId,vault:services.vault,identity:services.instagramOAuth.client,automaticScheduling:configuration.automaticScheduling,publishing:new InstagramPublishingClient(fetch,configuration.origin)})}:undefined);
 const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--test-notification'))throw new Error('flags_invalid');
 if(flags[0]){if(!path)throw new Error('notification_configuration_required');const rows=(await pool.query('SELECT workspace_id AS id FROM installation_administrators')).rows;if(rows.length!==1||!await service.test(rows[0].id))throw new Error('notification_test_failed');console.log('Notifikasi uji SosioLab terkirim.');}
 else{
  const disk=await statfs(configuration.storageRoot),observation:MaintenanceObservation={diskAvailable:Number(disk.bavail)*Number(disk.bsize)};
  const fencePath=process.env.SOSIOLAB_LEGACY_FENCE_REPORT;
  if(fencePath){try{const stat=await lstat(fencePath);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==0||(stat.mode&0o022)!==0||stat.size>4096)throw new Error('fence_report_invalid');const r=JSON.parse(await readFile(fencePath,'utf8'));if(r.verified===true&&typeof r.provider_id==='string'&&typeof r.sha256==='string'){observation.legacyFence={providerId:r.provider_id,sha256:r.sha256,checkedAt:new Date(r.checked_at),verified:true};}}catch{/* Missing/stale proof fails closed in the database. */}}
  const result=await service.tick(observation);
  if(!result.skipped){
   const connections=(await pool.query("SELECT account_id,provider_account_id,username,state,checked_at,token_expires_at,last_error FROM provider_connections WHERE NOT is_mock AND account_id IS NOT NULL ORDER BY created_at")).rows;
   const operations=(await pool.query('SELECT workspace_id,maintenance_at,backup_at,offsite_at,offsite_backup_at,alert_tested_at,alert_healthy,threads_operations_ready(workspace_id) AS ready FROM threads_operations_status')).rows;
   const file='/var/lib/sosiolab/operations/status/threads-status.json';
   await writeFile(file+'.tmp',JSON.stringify({checked_at:new Date().toISOString(),maintenance_completed:true,...result,connections,operations}),{mode:0o640});await chmod(file+'.tmp',0o640);await rename(file+'.tmp',file);
  }
  console.log(JSON.stringify({maintenance_completed:true,...result}));
 }
}catch{console.error('Maintenance Threads belum lulus. Detail credential/HTTP tidak dicetak.');process.exitCode=1;}
finally{await pool.end();}
