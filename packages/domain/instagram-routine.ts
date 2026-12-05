import {createHash,randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {transaction} from '../database/index.js';
import {assertOwner,assertOwnerBrand,requireResourceId,type QueryClient} from './access.js';
import {DomainError,type Principal} from './index.js';
import type {TokenVault} from '../security/token-vault.js';
import {INSTAGRAM_SCOPES,readInstagramCredential,type InstagramOAuthClient} from '../providers/instagram-oauth.js';
import type {InstagramPublishingClient} from '../providers/instagram-publishing.js';
import {revokeInstagramAuthority} from './instagram-authority.js';

const fail=()=>new DomainError(409,'instagram_operations_not_ready','Periksa identitas, layanan, versi izin dan publisher lain pada akun Instagram.');
interface Options {appId:string;vault:TokenVault;identity:InstagramOAuthClient;publishing:Pick<InstagramPublishingClient,'publishingLimit'>;now?:()=>Date;automaticScheduling?:boolean}
export class InstagramRoutineService {
 constructor(private readonly pool:Pool,private readonly o:Options){}
 private now(){return this.o.now?.()??new Date();}
 private async account(c:QueryClient,p:Principal,id:string,lock=false){
  await assertOwner(c,p,lock);requireResourceId(id);
  const a=(await c.query("SELECT * FROM social_accounts WHERE workspace_id=$1 AND id=$2 AND provider='instagram' AND NOT is_mock",[p.workspaceId,id])).rows[0];
  if(!a)throw fail();await assertOwnerBrand(c,p,a.brand_id,lock);
  // Serialize with scheduler/control/reconnect through the same account row.
  const current=(await c.query(`SELECT * FROM social_accounts WHERE workspace_id=$1 AND id=$2 ${lock?'FOR UPDATE':''}`,[p.workspaceId,id])).rows[0];
  if(!current||current.brand_id!==a.brand_id)throw fail();return current;
 }
 private async mfa(c:QueryClient,p:Principal){if(p.type!=='owner'||!(await c.query('SELECT 1 FROM owner_mfa WHERE workspace_id=$1 AND user_id=$2 FOR SHARE',[p.workspaceId,p.userId])).rowCount)throw fail();}
 /** Explicit owner check, or a bounded renewal under a still-active permit. No public effect. */
 async check(p:Principal,id:string,permitId?:string,scheduledApprovalId?:string){
  const a=await this.account(this.pool,p,id);if(p.type!=='owner')throw fail();await this.mfa(this.pool,p);
  const scheduledReady=async(c:QueryClient)=>this.o.automaticScheduling&&(await c.query(`SELECT 1 FROM deliveries d WHERE d.workspace_id=$1 AND d.account_id=$2 AND d.approval_id=$3 AND d.scheduled_by=$4 AND owner_scheduled_ready($1,d.brand_id,$2,$3,$5)`,[p.workspaceId,id,scheduledApprovalId,p.userId,this.now()])).rowCount;
  if(scheduledApprovalId&&!await scheduledReady(this.pool))throw fail();
  const before=(await this.pool.query("SELECT * FROM instagram_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND state='connected'",[p.workspaceId,a.brand_id,id])).rows[0];
  const started=this.now();let credential,quota;
  try{
   if(!before?.token_ciphertext||before.provider_account_id!==a.provider_account_id||before.token_expires_at<=started||INSTAGRAM_SCOPES.some(s=>!before.granted_scopes.includes(s)))throw fail();
   credential=readInstagramCredential(this.o.vault.open({workspaceId:p.workspaceId,brandId:a.brand_id,connectionId:before.id,purpose:'instagram_access_token'},before.token_ciphertext),this.o.appId,a.provider_account_id,started);
   if(!credential||credential.expiresAt<=started.getTime()+15000||INSTAGRAM_SCOPES.some(s=>!credential!.scopes.includes(s)))throw fail();
   const profile=await this.o.identity.profile(credential.accessToken);
   if(profile.id!==credential.subjectId||profile.user_id!==credential.userId||profile.username!==before.username||profile.account_type!==before.account_type)throw fail();
   quota=await this.o.publishing.publishingLimit({igUserId:credential.userId,accessToken:credential.accessToken});
  }catch{throw fail();}
  const proof=credential,q=quota;
  return transaction(this.pool,async c=>{
   const s=await this.account(c,p,id,true);await this.mfa(c,p);
   const now=this.now(),after=(await c.query('SELECT * FROM instagram_connections WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE',[p.workspaceId,id])).rows[0];
   if(scheduledApprovalId&&!await scheduledReady(c))throw fail();
   if(now<started||now.getTime()-started.getTime()>60000||s.binding_version!==a.binding_version||s.provider_account_id!==a.provider_account_id||!after||after.id!==before.id||after.version!==before.version||after.token_ciphertext!==before.token_ciphertext||after.state!=='connected'||after.token_expires_at<=now)throw fail();
   if(permitId&&!(await c.query(`SELECT 1 FROM instagram_operating_permits e JOIN instagram_account_clearances f ON f.account_id=e.account_id
    WHERE e.id=$1 AND e.workspace_id=$2 AND e.brand_id=$3 AND e.account_id=$4 AND e.enabled_by=$5 AND e.app_id=$6
    AND e.provider_account_id=$7 AND e.binding_version=$8 AND f.version=e.operation_version
    AND e.created_at<=$9 AND e.valid_until>$9 AND e.revoked_at IS NULL`,[permitId,p.workspaceId,s.brand_id,id,p.userId,this.o.appId,s.provider_account_id,s.binding_version,now])).rowCount)throw fail();
   const until=new Date(now.getTime()+15*60000),checkId=randomUUID();
   await c.query(`INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[checkId,p.workspaceId,s.brand_id,id,s.binding_version,s.provider_account_id,proof.subjectId,proof.userId,this.o.appId,createHash('sha256').update(JSON.stringify({subject:proof.subjectId,user:proof.userId,app:this.o.appId,connection:before.id,version:before.version,at:now.toISOString(),quota:q})).digest('hex'),p.userId,now,until]);
   await c.query('UPDATE instagram_connections SET quota_checked_at=$3,quota_usage=$4,quota_total=$5,quota_duration=$6 WHERE workspace_id=$1 AND account_id=$2',[p.workspaceId,id,now,q.quota_usage,q.quota_total,q.quota_duration]);
   await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,'instagram.identity_checked',$6,$7)",[randomUUID(),permitId?'system':'owner',permitId??p.userId,p.workspaceId,s.brand_id,id,JSON.stringify({check_id:checkId,binding_version:s.binding_version})]);
   return {checked_at:now.toISOString(),valid_until:until.toISOString()};
  });
 }
 async maintain(){
  const rows=(await this.pool.query(`SELECT e.id,e.workspace_id,e.account_id,e.enabled_by FROM instagram_operating_permits e
   JOIN users u ON u.id=e.enabled_by AND u.disabled_at IS NULL
   JOIN memberships m ON m.user_id=e.enabled_by AND m.workspace_id=e.workspace_id AND m.role='owner'
   WHERE e.app_id=$1 AND e.revoked_at IS NULL AND e.created_at<=clock_timestamp() AND e.valid_until>clock_timestamp()
   AND EXISTS(SELECT 1 FROM owner_mfa f WHERE f.workspace_id=e.workspace_id AND f.user_id=e.enabled_by)
   AND NOT EXISTS(SELECT 1 FROM instagram_publish_checks k WHERE k.workspace_id=e.workspace_id AND k.account_id=e.account_id
    AND k.provider_account_id=e.provider_account_id AND k.binding_version=e.binding_version AND k.app_id=e.app_id AND k.checked_by=e.enabled_by
    AND k.revoked_at IS NULL AND k.checked_at<=clock_timestamp() AND k.valid_until>clock_timestamp()+interval '5 minutes')
   ORDER BY e.created_at LIMIT 100`,[this.o.appId])).rows;
  let checked=0;for(const r of rows)try{await this.check({type:'owner',userId:r.enabled_by,workspaceId:r.workspace_id},r.account_id,r.id);checked++;}catch{/* Existing evidence expires; no self-grant, token or raw response output. */}
  if(this.o.automaticScheduling){
   const scheduled=(await this.pool.query(`SELECT DISTINCT ON(d.account_id,d.scheduled_by) d.workspace_id,d.brand_id,d.account_id,d.scheduled_by,d.approval_id FROM deliveries d
    WHERE d.provider='instagram' AND NOT d.is_mock AND d.scheduled_by_type='owner'
    AND d.scheduled_at BETWEEN $1::timestamptz-interval '15 minutes' AND $1::timestamptz+interval '20 minutes'
    AND owner_scheduled_ready(d.workspace_id,d.brand_id,d.account_id,d.approval_id,$1)
    AND NOT EXISTS(SELECT 1 FROM instagram_publish_checks k WHERE k.workspace_id=d.workspace_id AND k.brand_id=d.brand_id AND k.account_id=d.account_id
     AND k.provider_account_id=d.provider_account_id AND k.binding_version=d.binding_version AND k.checked_by=d.scheduled_by AND k.app_id=$2
     AND k.revoked_at IS NULL AND k.checked_at<=$1 AND k.valid_until>$1::timestamptz+interval '5 minutes')
    ORDER BY d.account_id,d.scheduled_by,d.scheduled_at LIMIT 100`,[this.now(),this.o.appId])).rows;
   for(const d of scheduled)try{await this.check({type:'owner',userId:d.scheduled_by,workspaceId:d.workspace_id},d.account_id,undefined,d.approval_id);checked++;}catch{/* Retry the read-only identity check on a later maintenance tick. */}
  }
  return {checked};
 }
 async permit(p:Principal,id:string,input:unknown,key:string){
  await assertOwner(this.pool,p);requireResourceId(key);
  if(!input||typeof input!=='object'||Array.isArray(input))throw fail();const d=input as Record<string,unknown>;
  if(d.reviewed_formats!==undefined&&d.reviewed_formats!==true)throw fail();
  if(Object.keys(d).some(k=>!['expected_binding_version','expected_operation_version','reviewed_account','no_other_publisher','duration_days','reviewed_formats'].includes(k))||d.reviewed_account!==true||d.no_other_publisher!==true||!Number.isSafeInteger(d.expected_binding_version)||!Number.isSafeInteger(d.expected_operation_version)||!Number.isSafeInteger(d.duration_days)||Number(d.duration_days)<1||Number(d.duration_days)>30)throw fail();
  return transaction(this.pool,async c=>{
   await assertOwner(c,p,true);if(p.type!=='owner')throw fail();
   await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${p.userId}:instagram.operating_permit:${key}`]);
   const s=await this.account(c,p,id,true);await this.mfa(c,p);
   const hash=createHash('sha256').update(JSON.stringify({account:id,binding:d.expected_binding_version,version:d.expected_operation_version,days:d.duration_days,reviewed:true,no_other:true,...d.reviewed_formats===true?{format_version:2}:{}})).digest('hex');
   const previous=(await c.query("SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation='instagram.operating_permit' AND key=$3",[p.workspaceId,p.userId,key])).rows[0];
   if(previous){if(previous.request_hash!==hash)throw fail();return {id:previous.response.id as string};}
   const now=this.now(),f=(await c.query('SELECT * FROM instagram_account_clearances WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE',[p.workspaceId,id])).rows[0];
   if(s.binding_version!==d.expected_binding_version||(f?.version??0)!==d.expected_operation_version)throw fail();
   if(!(await c.query(`SELECT 1 FROM instagram_connections g JOIN threads_operations_status o ON o.workspace_id=g.workspace_id
    WHERE g.workspace_id=$1 AND g.brand_id=$2 AND g.account_id=$3 AND g.provider_account_id=$4 AND g.state='connected'
    AND g.token_ciphertext IS NOT NULL AND g.token_expires_at>$5 AND g.granted_scopes @> $6::text[]
    AND instagram_operations_ready($1,$5) AND o.backup_at=o.offsite_backup_at AND o.backup_sha256=o.offsite_sha256
    AND EXISTS(SELECT 1 FROM instagram_publish_checks k WHERE k.workspace_id=$1 AND k.brand_id=$2 AND k.account_id=$3
     AND k.provider_account_id=$4 AND k.binding_version=$7 AND k.app_id=$8 AND k.checked_by=$9
     AND k.revoked_at IS NULL AND k.checked_at<=$5 AND k.valid_until>$5)`,[p.workspaceId,s.brand_id,id,s.provider_account_id,now,INSTAGRAM_SCOPES,s.binding_version,this.o.appId,p.userId])).rowCount)throw fail();
   // One explicit grant replaces prior authority; no extension of immutable history.
   await c.query('UPDATE instagram_operating_permits SET revoked_at=$3 WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL',[p.workspaceId,id,now]);
   const version=(f?.version??0)+1,permit=randomUUID();
   await c.query(`INSERT INTO instagram_account_clearances(workspace_id,brand_id,account_id,provider_account_id,binding_version,app_id,version,checked_by,checked_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(account_id) DO UPDATE SET provider_account_id=excluded.provider_account_id,binding_version=excluded.binding_version,app_id=excluded.app_id,version=excluded.version,checked_by=excluded.checked_by,checked_at=excluded.checked_at`,[p.workspaceId,s.brand_id,id,s.provider_account_id,s.binding_version,this.o.appId,version,p.userId,now]);
   await c.query(`INSERT INTO instagram_operating_permits(id,workspace_id,brand_id,account_id,provider_account_id,binding_version,app_id,operation_version,enabled_by,created_at,valid_until,format_version)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[permit,p.workspaceId,s.brand_id,id,s.provider_account_id,s.binding_version,this.o.appId,version,p.userId,now,new Date(now.getTime()+Number(d.duration_days)*86400000),d.reviewed_formats===true?2:1]);
   await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,'instagram.operating_permit',$3,$4,$5)",[p.workspaceId,p.userId,key,hash,JSON.stringify({id:permit})]);
   await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,'instagram.operating_permit_created',$5,$6)",[randomUUID(),p.userId,p.workspaceId,s.brand_id,id,JSON.stringify({permit_id:permit,operation_version:version,days:d.duration_days})]);return {id:permit};
  });
 }
 async revoke(p:Principal,id:string){
  await transaction(this.pool,async c=>{
   await assertOwner(c,p,true);if(p.type!=='owner')throw fail();await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);
   const s=await this.account(c,p,id,true),now=this.now();
   await revokeInstagramAuthority(c,p.workspaceId,s.brand_id,id,now);
   await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,'instagram.operating_permit_revoked',$5,'{}')",[randomUUID(),p.userId,p.workspaceId,s.brand_id,id]);
  });
 }
}
