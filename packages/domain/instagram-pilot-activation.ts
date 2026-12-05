import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Pool} from 'pg';
import {transaction} from '../database/index.js';
import {assertOwner,requireResourceId} from './access.js';
import {EditorialService} from './editorial.js';
import {InstagramImageService} from './instagram-images.js';
import {SchedulerService} from './scheduler.js';
import type {Principal} from './index.js';
import {Temporal} from '@js-temporal/polyfill';

export interface InstagramPilotTarget {
 brand_id:string;content_id:string;account_id:string;provider_account_id:string;binding_version:number;
 revision:number;scheduled_at:string;text_sha256:string;image_id:string;image_sha256:string;transform_hash:string;
 subject_id:string;app_id:string;
}
export interface InstagramPilotPlan extends InstagramPilotTarget {
 workspace_id:string;owner_id:string;delivery_id:string;approval_id:string;snapshot_hash:string;evidence_id:string;check_id:string;
}
export interface InstagramPilotProof {
 backup_sha256:string;backup_created_at:string;offsite_verified:boolean;source_verified:boolean;edge_verified:boolean;edge_sha256:string;
 account_id:string;provider_account_id:string;binding_version:number;subject_id:string;path_user_id:string;app_id:string;checked_at:string;proof_sha256:string;
}
const fail=()=>new Error('instagram_pilot_gate_failed');
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const numeric=(v:unknown)=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v);

/** Trusted owner-admin entrypoint only. No HTTP/MCP endpoint and no provider POST. */
export class InstagramPilotActivation {
 constructor(private readonly pool:Pool,private readonly images:InstagramImageService){}
 async verifyContent(principal:Principal,target:Omit<InstagramPilotTarget,'scheduled_at'> & {delay_minutes:5|15}){
  await assertOwner(this.pool,principal);if(principal.type!=='owner'||![5,15].includes(target.delay_minutes))throw fail();
  for(const key of ['brand_id','content_id','account_id','image_id'] as const)requireResourceId(target[key]);
  if(![target.text_sha256,target.image_sha256,target.transform_hash].every(digest)||![target.provider_account_id,target.subject_id,target.app_id].every(numeric))throw fail();
  const editorial=new EditorialService(this.pool,{liveInstagram:true,instagramImages:this.images}),content=await editorial.getContent(principal,target.content_id),image=await this.images.read(principal,target.image_id);
  if(content.brand_id!==target.brand_id||content.version!==target.revision||content.archived_at||sha(content.revision.variants.find(v=>v.provider==='instagram')?.text??'')!==target.text_sha256||image.image.brand_id!==target.brand_id||image.image.descriptor.checksum!==target.image_sha256||image.image.transform_hash!==target.transform_hash||!image.image.is_ai_generated)throw fail();
  const account=(await this.pool.query("SELECT * FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 AND provider='instagram' AND NOT is_mock",[principal.workspaceId,target.brand_id,target.account_id])).rows[0];
  if(!account||account.provider_account_id!==target.provider_account_id||account.binding_version!==target.binding_version)throw fail();
 }
 /** Invoked only by the owner TTY package after explicit approval of a relative time policy. */
 async prepare(principal:Principal,target:Omit<InstagramPilotTarget,'scheduled_at'> & {delay_minutes:5|15},key:string):Promise<InstagramPilotPlan>{
  await this.verifyContent(principal,target);
  const pending=(await this.pool.query("SELECT 1 FROM deliveries WHERE workspace_id=$1 AND NOT is_mock AND status IN('scheduled','preparing','retry_wait','publishing','needs_review')",[principal.workspaceId])).rowCount;
  if(pending)throw fail();
  const clock=(await this.pool.query('SELECT clock_timestamp() AS value')).rows[0].value as Date;
  // Round up to a whole minute, then store the owner's WIB timezone explicitly.
  const scheduled=new Date(Math.ceil((clock.getTime()+target.delay_minutes*60000)/60000)*60000);
  const local=Temporal.Instant.fromEpochMilliseconds(scheduled.getTime()).toZonedDateTimeISO('Asia/Jakarta').toPlainDateTime().toString({smallestUnit:'minute'});
  const editorial=new EditorialService(this.pool,{liveInstagram:true,instagramImages:this.images});
  const approval=await editorial.approve(principal,target.content_id,{expected_version:target.revision,provider:'instagram',account_id:target.account_id,local_time:local,timezone:'Asia/Jakarta',reviewed_snapshot:true,instagram_image_id:target.image_id},key+'-approve');
  const scheduler=new SchedulerService(this.pool,{mode:'live',provider:'instagram',instagramImages:this.images});
  await scheduler.schedule(principal,approval.id,{expected_approval_version:approval.approval_version,expected_revision:target.revision,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:target.binding_version},key+'-schedule');
  return this.inspect(principal,{...target,scheduled_at:scheduled.toISOString()});
 }
 async inspect(principal:Principal,target:InstagramPilotTarget):Promise<InstagramPilotPlan>{
  await assertOwner(this.pool,principal);
  for(const key of ['brand_id','content_id','account_id','image_id'] as const)requireResourceId(target[key]);
  if(principal.type!=='owner'||![target.text_sha256,target.image_sha256,target.transform_hash].every(digest)||![target.provider_account_id,target.subject_id,target.app_id].every(numeric)||!Number.isSafeInteger(target.binding_version)||target.binding_version<1||!Number.isSafeInteger(target.revision)||target.revision<1)throw fail();
  const rows=(await this.pool.query(`SELECT d.*,r.invalidated_at,r.approved_by,r.snapshot AS approved_snapshot,r.snapshot_hash AS approved_hash,
   s.binding_version AS current_binding,s.provider_account_id AS current_provider,c.version AS content_version,c.archived_at,b.archived_at AS brand_archived,
   g.state AS connection_state,g.token_expires_at,g.granted_scopes,g.token_ciphertext IS NOT NULL AS has_credential
   FROM deliveries d JOIN approvals r ON r.workspace_id=d.workspace_id AND r.brand_id=d.brand_id AND r.id=d.approval_id
   JOIN social_accounts s ON s.workspace_id=d.workspace_id AND s.brand_id=d.brand_id AND s.id=d.account_id
   JOIN instagram_connections g ON g.workspace_id=s.workspace_id AND g.brand_id=s.brand_id AND g.account_id=s.id
   JOIN content_items c ON c.workspace_id=d.workspace_id AND c.brand_id=d.brand_id AND c.id=d.content_id
   JOIN brands b ON b.workspace_id=d.workspace_id AND b.id=d.brand_id
   WHERE d.workspace_id=$1 AND d.brand_id=$2 AND d.content_id=$3 AND d.account_id=$4 AND NOT d.is_mock AND d.provider='instagram'
   AND d.status='scheduled' AND d.scheduled_at=$5 AND d.provider_account_id=$6`,[principal.workspaceId,target.brand_id,target.content_id,target.account_id,target.scheduled_at,target.provider_account_id])).rows;
  if(rows.length!==1)throw fail();const d=rows[0],now=(await this.pool.query('SELECT clock_timestamp() AS value')).rows[0].value as Date;
  if(d.scheduled_at.getTime()<=now.getTime()+60000||d.scheduled_at.getTime()>now.getTime()+23*3600000||d.invalidated_at||d.archived_at||d.brand_archived||d.cancel_requested_at||d.preparation_container_id||d.scheduled_by_type!=='owner'||d.scheduled_by!==principal.userId||d.approved_by!==principal.userId||d.content_version!==target.revision||d.snapshot.revision_no!==target.revision||d.binding_version!==target.binding_version||d.current_binding!==target.binding_version||d.current_provider!==target.provider_account_id||d.snapshot_hash!==d.approved_hash||!isDeepStrictEqual(d.snapshot,d.approved_snapshot)||sha(d.snapshot.variant.text)!==target.text_sha256||d.connection_state!=='connected'||!d.has_credential||d.token_expires_at<=now||!['instagram_business_basic','instagram_business_content_publish'].every(s=>d.granted_scopes.includes(s)))throw fail();
  const image=d.snapshot.instagram_image;
  if(!image||image.id!==target.image_id||image.descriptor?.checksum!==target.image_sha256||image.transform_hash!==target.transform_hash||image.is_ai_generated!==true)throw fail();
  const actual=await this.images.read(principal,target.image_id);if(!isDeepStrictEqual(actual.image,image))throw fail();
  if((await this.pool.query('SELECT 1 FROM publish_attempts WHERE delivery_id=$1',[d.id])).rowCount)throw fail();
  if(!(await this.pool.query('SELECT 1 FROM owner_mfa WHERE user_id=$1 AND workspace_id=$2',[principal.userId,principal.workspaceId])).rowCount)throw fail();
  // Another pending delivery must never ride the pilot's workspace/brand controls.
  if((await this.pool.query("SELECT 1 FROM deliveries WHERE workspace_id=$1 AND NOT is_mock AND id<>$2 AND status IN('scheduled','preparing','retry_wait','publishing','needs_review')",[principal.workspaceId,d.id])).rowCount)throw fail();
  if((await this.pool.query('SELECT 1 FROM social_accounts WHERE workspace_id=$1 AND NOT is_mock AND id<>$2 AND NOT publishing_paused',[principal.workspaceId,target.account_id])).rowCount)throw fail();
  const preflight=await new EditorialService(this.pool,{liveInstagram:true,instagramImages:this.images}).preflight(principal,target.content_id,{expected_version:target.revision,provider:'instagram',account_id:target.account_id,local_time:d.local_time,timezone:d.timezone,disambiguation:d.snapshot.schedule.disambiguation,instagram_image_id:target.image_id});
  if(!preflight.ready||preflight.revision_id!==d.revision_id||preflight.schedule.scheduled_at!==d.scheduled_at.toISOString())throw fail();
  return {...target,scheduled_at:d.scheduled_at.toISOString(),workspace_id:principal.workspaceId,owner_id:principal.userId,delivery_id:d.id,approval_id:d.approval_id,snapshot_hash:d.snapshot_hash,evidence_id:randomUUID(),check_id:randomUUID()};
 }
 async activate(principal:Principal,plan:InstagramPilotPlan,proof:InstagramPilotProof){
  await assertOwner(this.pool,principal);requireResourceId(plan.evidence_id);requireResourceId(plan.check_id);
  if(principal.type!=='owner'||plan.owner_id!==principal.userId||plan.workspace_id!==principal.workspaceId||!proof.offsite_verified||!proof.source_verified||!proof.edge_verified||![proof.backup_sha256,proof.edge_sha256,proof.proof_sha256].every(digest)||proof.account_id!==plan.account_id||proof.provider_account_id!==plan.provider_account_id||proof.binding_version!==plan.binding_version||proof.path_user_id!==plan.provider_account_id||proof.subject_id!==plan.subject_id||proof.app_id!==plan.app_id||![proof.subject_id,proof.path_user_id,proof.app_id].every(numeric))throw fail();
  const current=await this.inspect(principal,plan);
  for(const key of ['delivery_id','approval_id','account_id','binding_version','snapshot_hash','workspace_id','owner_id'] as const)if(current[key]!==plan[key])throw fail();
  await transaction(this.pool,async c=>{
   await assertOwner(c,principal,true);
   const now=(await c.query('SELECT clock_timestamp() AS value')).rows[0].value as Date,checked=new Date(proof.checked_at),backup=new Date(proof.backup_created_at);
   if(!Number.isFinite(checked.getTime())||checked>now||checked.getTime()<now.getTime()-300000||!Number.isFinite(backup.getTime())||backup>now)throw fail();
   const delivery=(await c.query('SELECT created_at FROM deliveries WHERE id=$1 AND workspace_id=$2 FOR UPDATE',[plan.delivery_id,plan.workspace_id])).rows[0];
   if(!delivery||backup<delivery.created_at)throw fail();
   const ops=(await c.query('SELECT backup_at,backup_sha256,offsite_backup_at,offsite_sha256,instagram_operations_ready(workspace_id) AS ready FROM threads_operations_status WHERE workspace_id=$1',[plan.workspace_id])).rows[0];
   if(!ops?.ready||ops.backup_at.toISOString()!==backup.toISOString()||ops.offsite_backup_at?.toISOString()!==backup.toISOString()||ops.backup_sha256!==proof.backup_sha256||ops.offsite_sha256!==proof.backup_sha256)throw fail();
   const old=(await c.query('SELECT * FROM live_activation_evidence WHERE id=$1 FOR UPDATE',[plan.evidence_id])).rows[0];
   if(old){const check=(await c.query('SELECT * FROM instagram_publish_checks WHERE id=$1',[plan.check_id])).rows[0];if(old.revoked_at||old.approval_id!==plan.approval_id||old.snapshot_hash!==plan.snapshot_hash||old.backup_sha256!==proof.backup_sha256||old.fence_sha256!==proof.edge_sha256||old.checked_by!==principal.userId||!check||check.revoked_at||check.proof_sha256!==proof.proof_sha256)throw fail();return;}
   const until=new Date(Date.parse(plan.scheduled_at)+900000);
   await c.query(`INSERT INTO instagram_publish_checks(id,workspace_id,brand_id,account_id,binding_version,provider_account_id,subject_id,path_user_id,app_id,proof_sha256,checked_by,checked_at,valid_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[plan.check_id,plan.workspace_id,plan.brand_id,plan.account_id,plan.binding_version,plan.provider_account_id,proof.subject_id,proof.path_user_id,proof.app_id,proof.proof_sha256,principal.userId,checked,until]);
   await c.query(`INSERT INTO live_activation_evidence(id,workspace_id,brand_id,account_id,approval_id,provider_account_id,binding_version,snapshot_hash,backup_sha256,fence_sha256,checked_by,valid_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[plan.evidence_id,plan.workspace_id,plan.brand_id,plan.account_id,plan.approval_id,plan.provider_account_id,plan.binding_version,plan.snapshot_hash,proof.backup_sha256,proof.edge_sha256,principal.userId,until]);
   await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,'instagram.pilot_evidence_verified',$5,$6)",[randomUUID(),principal.userId,plan.workspace_id,plan.brand_id,plan.delivery_id,JSON.stringify({evidence_id:plan.evidence_id,check_id:plan.check_id,snapshot_hash:plan.snapshot_hash,backup_sha256:proof.backup_sha256,edge_sha256:proof.edge_sha256})]);
  });
  const scheduler=new SchedulerService(this.pool,{mode:'live',provider:'instagram',enabled:true,instagramImages:this.images});
  try{
   for(const [scope,resource_id] of [['workspace',plan.workspace_id],['brand',plan.brand_id],['account',plan.account_id]] as const){
    const control=(await scheduler.getControls(principal)).find(c=>c.scope===scope&&c.resource_id===resource_id);
    if(!control||control.emergency_stop)throw fail();
    if(control.paused)await scheduler.setControl(principal,{scope,resource_id,expected_version:control.version,paused:false},randomUUID());
   }
   if(!(await this.pool.query('SELECT instagram_activation_ready($1,$2,$3,$4) AS ready',[plan.workspace_id,plan.brand_id,plan.account_id,plan.approval_id])).rows[0].ready)throw fail();
  }catch{await this.stop(principal,plan);throw fail();}
 }
 async stop(principal:Principal,plan:InstagramPilotPlan){
  await assertOwner(this.pool,principal);if(principal.type!=='owner'||plan.workspace_id!==principal.workspaceId||plan.owner_id!==principal.userId)throw fail();
  const scheduler=new SchedulerService(this.pool,{mode:'live',provider:'instagram'});
  for(const [scope,resource_id] of [['account',plan.account_id],['brand',plan.brand_id],['workspace',plan.workspace_id]] as const){
   const control=(await scheduler.getControls(principal)).find(c=>c.scope===scope&&c.resource_id===resource_id);if(!control)throw fail();
   if(!control.paused)await scheduler.setControl(principal,{scope,resource_id,expected_version:control.version,paused:true},randomUUID());
  }
  await transaction(this.pool,async c=>{
   await c.query('UPDATE live_activation_evidence SET revoked_at=clock_timestamp() WHERE id=$1 AND workspace_id=$2 AND account_id=$3 AND checked_by=$4 AND revoked_at IS NULL',[plan.evidence_id,plan.workspace_id,plan.account_id,principal.userId]);
   await c.query('UPDATE instagram_publish_checks SET revoked_at=clock_timestamp() WHERE id=$1 AND workspace_id=$2 AND account_id=$3 AND checked_by=$4 AND revoked_at IS NULL',[plan.check_id,plan.workspace_id,plan.account_id,principal.userId]);
  });
 }
}
