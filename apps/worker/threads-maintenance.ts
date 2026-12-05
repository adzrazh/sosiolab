import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import type {InstagramConnectionService} from '../../packages/domain/instagram-connections.js';
import {ConnectionService} from '../../packages/domain/connections.js';

export interface OperationAlert {code:string;resource_id:string;active:boolean;revision:number}
export type AlertSender=(alert:OperationAlert)=>Promise<boolean>;
export interface MaintenanceObservation {diskAvailable:number;legacyFence?:{providerId:string;sha256:string;checkedAt:Date;verified:boolean}}
/** Separate from publication worker: refresh/alert may run while every publisher is paused. */
export class ThreadsMaintenance {
 constructor(private readonly pool:Pool,private readonly connections:ConnectionService,private readonly send:AlertSender,private readonly now:()=>Date=()=>new Date(),private readonly instagram?:{connections:InstagramConnectionService;appId:string;publishingEnabled:boolean;routine?:{maintain():Promise<unknown>}}){}
 async tick(observation:MaintenanceObservation){
  const lock=await this.pool.connect();
  try{
   if(!(await lock.query("SELECT pg_try_advisory_lock(hashtextextended('sosiolab:threads-maintenance',0)) AS locked")).rows[0].locked)return {skipped:true};
   const refreshed=await this.connections.maintain(),instagram=this.instagram?await this.instagram.connections.maintain(this.instagram.appId):undefined;
   if(this.instagram?.publishingEnabled)await this.instagram.routine?.maintain();
   const now=this.now();
   const workspaces=(await this.pool.query('SELECT id FROM workspaces ORDER BY id')).rows;
   for(const w of workspaces){
    await this.pool.query(`INSERT INTO threads_operations_status(workspace_id,maintenance_at,disk_available_bytes) VALUES($1,$2,$3)
     ON CONFLICT(workspace_id) DO UPDATE SET maintenance_at=excluded.maintenance_at,disk_available_bytes=excluded.disk_available_bytes`,[w.id,now,Math.max(0,Math.floor(observation.diskAvailable))]);
    const f=observation.legacyFence;
    if(f?.verified&&/^[a-f0-9]{64}$/.test(f.sha256)&&f.checkedAt<=now&&f.checkedAt.getTime()>now.getTime()-900000){
     // A runner can refresh an installed clearance; it cannot create one or declare no other publisher.
     await this.pool.query("UPDATE threads_account_clearances SET checked_at=$3,proof_sha256=$4 WHERE workspace_id=$1 AND provider_account_id=$2 AND disposition='fenced'",[w.id,f.providerId,f.checkedAt,f.sha256]);
    }
    await this.observe(w.id,now,observation.diskAvailable);
    await this.deliver(w.id,now);
   }
   return {skipped:false,...refreshed,...(instagram?{instagram}: {})};
  }finally{try{await lock.query("SELECT pg_advisory_unlock(hashtextextended('sosiolab:threads-maintenance',0))");}finally{lock.release();}}
 }
 async test(workspaceId:string):Promise<boolean>{
  let ok=false;try{ok=await this.send({code:'notification_test',resource_id:workspaceId,active:true,revision:1});}catch{/* Safe failure only. */}
  if(ok)await this.pool.query(`INSERT INTO threads_operations_status(workspace_id,alert_tested_at,alert_healthy) VALUES($1,$2,true)
   ON CONFLICT(workspace_id) DO UPDATE SET alert_tested_at=excluded.alert_tested_at,alert_healthy=true`,[workspaceId,this.now()]);
  if(ok)await this.pool.query('UPDATE threads_operation_alerts SET attempts=0,last_attempt_at=NULL WHERE workspace_id=$1 AND revision>delivered_revision',[workspaceId]);
  return ok;
 }
 private async observe(workspaceId:string,now:Date,disk:number){
  const found=new Map<string,{code:string;id:string}>(),add=(code:string,id=workspaceId)=>found.set(`${code}:${id}`,{code,id});
  const o=(await this.pool.query('SELECT * FROM threads_operations_status WHERE workspace_id=$1',[workspaceId])).rows[0];
  if(!o?.backup_at||o.backup_at.getTime()<now.getTime()-26*3600000)add('backup_stale');
  if(!o?.offsite_at||!o?.offsite_backup_at||o.offsite_backup_at.getTime()<now.getTime()-26*3600000)add('offsite_pending');
  if(disk<1073741824)add('disk_low');
  const heartbeat=(await this.pool.query("SELECT 1 FROM worker_heartbeats WHERE workspace_id=$1 AND NOT is_mock AND provider='threads' AND state<>'stopped' AND last_heartbeat_at BETWEEN $2::timestamptz-interval '2 minutes' AND $2",[workspaceId,now])).rowCount;
  if(!heartbeat)add('worker_stale');
  for(const c of (await this.pool.query("SELECT account_id,state,token_expires_at,last_error FROM provider_connections WHERE workspace_id=$1 AND NOT is_mock AND account_id IS NOT NULL",[workspaceId])).rows){
   if(c.state!=='connected'||!c.token_expires_at||c.token_expires_at<=now)add('connection_attention',c.account_id);
   else if(c.token_expires_at.getTime()<now.getTime()+7*86400000||c.last_error==='refresh_retry_required')add('token_attention',c.account_id);
  }
  if(this.instagram){
   if(this.instagram.publishingEnabled&&!(await this.pool.query("SELECT 1 FROM worker_heartbeats WHERE workspace_id=$1 AND NOT is_mock AND provider='instagram' AND state<>'stopped' AND last_heartbeat_at BETWEEN $2::timestamptz-interval '2 minutes' AND $2",[workspaceId,now])).rowCount)add('instagram_worker_stale');
   for(const c of (await this.pool.query('SELECT account_id,state,token_expires_at,last_error FROM instagram_connections WHERE workspace_id=$1 AND account_id IS NOT NULL',[workspaceId])).rows){
    if(c.state!=='connected'||!c.token_expires_at||c.token_expires_at<=now)add('instagram_connection_attention',c.account_id);
    else if(c.token_expires_at.getTime()<now.getTime()+7*86400000||c.last_error==='refresh_retry_required')add('instagram_token_attention',c.account_id);
   }
   for(const e of (await this.pool.query(`SELECT e.account_id FROM instagram_operating_permits e WHERE e.workspace_id=$1 AND e.revoked_at IS NULL
    AND e.created_at<=$2 AND e.valid_until>$2 AND NOT EXISTS(SELECT 1 FROM instagram_publish_checks k
     WHERE k.workspace_id=e.workspace_id AND k.brand_id=e.brand_id AND k.account_id=e.account_id AND k.provider_account_id=e.provider_account_id
     AND k.binding_version=e.binding_version AND k.app_id=e.app_id AND k.checked_by=e.enabled_by AND k.revoked_at IS NULL AND k.checked_at<=$2 AND k.valid_until>$2)`,[workspaceId,now])).rows)add('instagram_identity_attention',e.account_id);
  }
  for(const d of (await this.pool.query("SELECT id,status,scheduled_at FROM deliveries WHERE workspace_id=$1 AND NOT is_mock AND (status IN ('needs_review','blocked','failed') OR status IN ('scheduled','preparing','retry_wait') AND scheduled_at<$2::timestamptz-interval '15 minutes')",[workspaceId,now])).rows)add(['needs_review','blocked','failed'].includes(d.status)?'delivery_'+d.status:'delivery_overdue',d.id);
  for(const c of (await this.pool.query("SELECT account_id FROM threads_account_clearances WHERE workspace_id=$1 AND disposition='fenced' AND checked_at<$2::timestamptz-interval '15 minutes'",[workspaceId,now])).rows)add('legacy_fence_stale',c.account_id);
  for(const {code,id} of found.values())await this.pool.query(`INSERT INTO threads_operation_alerts(workspace_id,code,resource_id,active,changed_at) VALUES($1,$2,$3,true,$4)
   ON CONFLICT(workspace_id,code,resource_id) DO UPDATE SET active=true,revision=threads_operation_alerts.revision+1,attempts=0,changed_at=excluded.changed_at
   WHERE NOT threads_operation_alerts.active`,[workspaceId,code,id,now]);
  const current=(await this.pool.query('SELECT code,resource_id FROM threads_operation_alerts WHERE workspace_id=$1 AND active',[workspaceId])).rows;
  for(const a of current)if(!found.has(`${a.code}:${a.resource_id}`))await this.pool.query('UPDATE threads_operation_alerts SET active=false,revision=revision+1,attempts=0,changed_at=$4 WHERE workspace_id=$1 AND code=$2 AND resource_id=$3',[workspaceId,a.code,a.resource_id,now]);
 }
 private async deliver(workspaceId:string,now:Date){
  const pending=(await this.pool.query(`SELECT * FROM threads_operation_alerts WHERE workspace_id=$1 AND revision>delivered_revision AND attempts<5
   AND (last_attempt_at IS NULL OR last_attempt_at<$2::timestamptz-interval '15 minutes' OR attempts=0) ORDER BY changed_at LIMIT 20`,[workspaceId,now])).rows;
  for(const a of pending){
   let ok=false;try{ok=await this.send({code:a.code,resource_id:a.resource_id,active:a.active,revision:a.revision});}catch{/* Never log transport details. */}
   await this.pool.query(`UPDATE threads_operation_alerts SET attempts=attempts+1,last_attempt_at=$5,delivered_revision=CASE WHEN $6 THEN $4 ELSE delivered_revision END
    WHERE workspace_id=$1 AND code=$2 AND resource_id=$3 AND revision=$4`,[workspaceId,a.code,a.resource_id,a.revision,now,ok]);
   await this.pool.query('UPDATE threads_operations_status SET alert_healthy=$2 WHERE workspace_id=$1',[workspaceId,ok]);
   await this.pool.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id,metadata) VALUES($1,'system',$2,$2,'threads.notification_attempt',$3,$4)",[randomUUID(),workspaceId,a.resource_id,JSON.stringify({code:a.code,active:a.active,delivered:ok})]);
  }
  if((await this.pool.query('SELECT 1 FROM threads_operation_alerts WHERE workspace_id=$1 AND revision>delivered_revision',[workspaceId])).rowCount)await this.pool.query('UPDATE threads_operations_status SET alert_healthy=false WHERE workspace_id=$1',[workspaceId]);
 }
}
