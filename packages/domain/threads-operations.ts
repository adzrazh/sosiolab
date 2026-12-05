import {randomUUID,createHash} from 'node:crypto';
import type {Pool} from 'pg';
import {transaction} from '../database/index.js';
import {assertOwner,assertOwnerBrand,requireResourceId} from './access.js';
import {DomainError,type Principal} from './index.js';

const unavailable=()=>new DomainError(409,'threads_operations_not_ready','Operasi Threads belum siap. Periksa backup, notifikasi, worker dan publisher akun.');
export class ThreadsOperations {
 constructor(private readonly pool:Pool,private readonly automaticScheduling=false){}
 async status(p:Principal,brandId:string){
  await assertOwnerBrand(this.pool,p,brandId);await assertOwner(this.pool,p);
  const o=(await this.pool.query(`SELECT o.maintenance_at,o.backup_at,o.offsite_at,o.alert_tested_at,o.disk_available_bytes,
   threads_operations_ready($1) AS ready FROM (SELECT $1::uuid AS id) w LEFT JOIN threads_operations_status o ON o.workspace_id=w.id`,[p.workspaceId])).rows[0];
  const accounts=(await this.pool.query(`SELECT s.id,s.display_name,s.provider_account_id,s.binding_version,
   CASE WHEN $3 THEN (EXISTS(SELECT 1 FROM live_workspace_controls x WHERE x.workspace_id=s.workspace_id AND (x.paused OR x.emergency_stop))
    OR EXISTS(SELECT 1 FROM live_brand_controls x WHERE x.workspace_id=s.workspace_id AND x.brand_id=s.brand_id AND x.paused)
    OR EXISTS(SELECT 1 FROM live_account_controls x WHERE x.workspace_id=s.workspace_id AND x.account_id=s.id AND x.paused)) ELSE s.publishing_paused END AS publishing_paused,
   f.disposition,f.checked_at AS clearance_checked_at,COALESCE(f.version,0) AS operation_version,
   (SELECT json_build_object('id',e.id,'valid_until',e.valid_until,'media_enabled',e.media_enabled) FROM threads_operating_permits e WHERE e.workspace_id=s.workspace_id
    AND e.account_id=s.id AND e.provider_account_id=s.provider_account_id AND e.binding_version=s.binding_version
    AND e.revoked_at IS NULL AND e.valid_until>clock_timestamp() ORDER BY e.created_at DESC LIMIT 1) AS permit,
   live_activation_ready(s.workspace_id,s.brand_id,s.id) AS ready
   FROM social_accounts s LEFT JOIN threads_account_clearances f ON f.account_id=s.id AND f.workspace_id=s.workspace_id
   WHERE s.workspace_id=$1 AND s.brand_id=$2 AND s.provider='threads' AND NOT s.is_mock ORDER BY s.created_at`,[p.workspaceId,brandId,this.automaticScheduling])).rows;
  const alerts=(await this.pool.query('SELECT code,resource_id,active,changed_at,delivered_revision=revision AS notified FROM threads_operation_alerts WHERE workspace_id=$1 AND active ORDER BY changed_at DESC',[p.workspaceId])).rows;
  return {checks:o,accounts,alerts,automatic_scheduling:this.automaticScheduling};
 }
 async permit(p:Principal,accountId:string,input:unknown,key:string){
  await assertOwner(this.pool,p);requireResourceId(accountId);requireResourceId(key);
  if(!input||typeof input!=='object'||Array.isArray(input))throw unavailable();
  const data=input as Record<string,unknown>;
  if(Object.keys(data).some(k=>!['expected_binding_version','expected_operation_version','reviewed_account','no_other_publisher','reviewed_media'].includes(k))||data.reviewed_account!==true||data.reviewed_media!==undefined&&typeof data.reviewed_media!=='boolean'||!Number.isSafeInteger(data.expected_binding_version)||!Number.isSafeInteger(data.expected_operation_version))throw unavailable();
  return transaction(this.pool,async c=>{
   await assertOwner(c,p,true);if(p.type!=='owner')throw unavailable();
   await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);
   const initial=(await c.query('SELECT brand_id FROM social_accounts WHERE workspace_id=$1 AND id=$2',[p.workspaceId,accountId])).rows[0];if(!initial)throw unavailable();
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${p.userId}:threads.operating_permit:${key}`]);
   await assertOwnerBrand(c,p,initial.brand_id,true);
   const s=(await c.query("SELECT * FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND NOT is_mock AND provider='threads' FOR UPDATE",[p.workspaceId,initial.brand_id,accountId])).rows[0];
   if(!s||s.binding_version!==data.expected_binding_version)throw unavailable();
   const requestHash=createHash('sha256').update(JSON.stringify({accountId,data})).digest('hex');
   const prior=(await c.query("SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation='threads.operating_permit' AND key=$3",[p.workspaceId,p.userId,key])).rows[0];
   if(prior){if(prior.request_hash!==requestHash)throw unavailable();return {id:prior.response.id as string};}
   const now=(await c.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
   if(!(await c.query('SELECT threads_operations_ready($1,$2) AS ready',[p.workspaceId,now])).rows[0].ready)throw unavailable();
   if(!(await c.query("SELECT 1 FROM provider_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND NOT is_mock AND state='connected' AND provider_account_id=$4 AND token_ciphertext IS NOT NULL AND token_expires_at>$5 AND granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[]",[p.workspaceId,s.brand_id,s.id,s.provider_account_id,now])).rowCount)throw unavailable();
   if(!(await c.query('SELECT 1 FROM owner_mfa WHERE user_id=$1 AND workspace_id=$2',[p.userId,p.workspaceId])).rowCount)throw unavailable();
   const clearance=(await c.query('SELECT * FROM threads_account_clearances WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE',[p.workspaceId,s.id])).rows[0];
   if((clearance?.version??0)!==data.expected_operation_version)throw unavailable();
   if(!clearance){
    if(data.no_other_publisher!==true)throw unavailable();
    // Existing pilot accounts can never self-declare away their legacy fence requirement.
    if((await c.query('SELECT 1 FROM live_activation_evidence WHERE workspace_id=$1 AND account_id=$2',[p.workspaceId,s.id])).rowCount)throw unavailable();
    await c.query(`INSERT INTO threads_account_clearances(workspace_id,brand_id,account_id,provider_account_id,binding_version,disposition,checked_at,checked_by,proof_sha256)
     VALUES($1,$2,$3,$4,$5,'none',$6,$7,$8)`,[p.workspaceId,s.brand_id,s.id,s.provider_account_id,s.binding_version,now,p.userId,createHash('sha256').update(JSON.stringify({account:s.id,binding:s.binding_version,owner:p.userId,declaration:'no_other_publisher'})).digest('hex')]);
   }else if(clearance.provider_account_id!==s.provider_account_id||clearance.binding_version!==s.binding_version||clearance.checked_at>now||clearance.disposition==='fenced'&&clearance.checked_at.getTime()<now.getTime()-900000)throw unavailable();
   else if(clearance.disposition==='none'){
    if(data.no_other_publisher!==true)throw unavailable();
    await c.query('UPDATE threads_account_clearances SET checked_at=$3,checked_by=$4 WHERE workspace_id=$1 AND account_id=$2',[p.workspaceId,s.id,now,p.userId]);
   }
   const existing=(await c.query('SELECT id,media_enabled FROM threads_operating_permits WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL AND valid_until>$3 ORDER BY created_at DESC LIMIT 1',[p.workspaceId,s.id,now])).rows[0];
   const active=existing&&(!data.reviewed_media||existing.media_enabled)?existing:undefined;
   const id=active?.id as string??randomUUID();
   if(clearance&&!active)await c.query('UPDATE threads_account_clearances SET version=version+1 WHERE workspace_id=$1 AND account_id=$2',[p.workspaceId,s.id]);
   if(!active)await c.query(`INSERT INTO threads_operating_permits(id,workspace_id,brand_id,account_id,provider_account_id,binding_version,enabled_by,valid_until,media_enabled)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,p.workspaceId,s.brand_id,s.id,s.provider_account_id,s.binding_version,p.userId,new Date(now.getTime()+30*86400000-1000),data.reviewed_media===true]);
   await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,'threads.operating_permit',$3,$4,$5)",[p.workspaceId,p.userId,key,requestHash,JSON.stringify({id})]);
   if(!active)await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,'threads.operating_permit_created',$5,$6)",[randomUUID(),p.userId,p.workspaceId,s.brand_id,s.id,JSON.stringify({permit_id:id,binding_version:s.binding_version,days:30,media_enabled:data.reviewed_media===true})]);
   return {id};
  });
 }
 async revoke(p:Principal,accountId:string){
  await assertOwner(this.pool,p);requireResourceId(accountId);
  await transaction(this.pool,async c=>{
   await assertOwner(c,p,true);if(p.type!=='owner')throw unavailable();
   await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);
   const s=(await c.query('SELECT brand_id FROM social_accounts WHERE workspace_id=$1 AND id=$2 AND NOT is_mock',[p.workspaceId,accountId])).rows[0];if(!s)throw unavailable();
   await assertOwnerBrand(c,p,s.brand_id,true);await c.query('SELECT id FROM social_accounts WHERE id=$1 FOR UPDATE',[accountId]);
   await c.query('UPDATE threads_operating_permits SET revoked_at=clock_timestamp() WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL',[p.workspaceId,accountId]);
   await c.query('UPDATE threads_account_clearances SET version=version+1 WHERE workspace_id=$1 AND account_id=$2',[p.workspaceId,accountId]);
   await c.query('UPDATE live_activation_evidence SET revoked_at=clock_timestamp() WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL',[p.workspaceId,accountId]);
   await c.query('UPDATE social_accounts SET publishing_paused=true WHERE id=$1',[accountId]);
   await c.query(`INSERT INTO live_account_controls(workspace_id,brand_id,account_id,paused) VALUES($1,$2,$3,true)
    ON CONFLICT(account_id) DO UPDATE SET paused=true,version=live_account_controls.version+1,updated_at=clock_timestamp()`,[p.workspaceId,s.brand_id,accountId]);
   await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,'threads.operating_permit_revoked',$5,'{}')",[randomUUID(),p.userId,p.workspaceId,s.brand_id,accountId]);
  });
 }
}
