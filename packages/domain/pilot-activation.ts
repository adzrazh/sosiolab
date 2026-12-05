import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Pool} from 'pg';
import {transaction} from '../database/index.js';
import {assertOwner,requireResourceId} from './access.js';
import {EditorialService} from './editorial.js';
import {SchedulerService} from './scheduler.js';
import type {Principal} from './index.js';

export interface PilotTarget {brand_id:string;content_id:string;provider_account_id:string;revision:number;scheduled_at:string;text_sha256:string}
export interface PilotPlan extends PilotTarget {workspace_id:string;owner_id:string;delivery_id:string;approval_id:string;account_id:string;binding_version:number;snapshot_hash:string;evidence_id:string}
export interface PilotProof {backup_sha256:string;fence_sha256:string;offsite_verified:boolean;legacy_fenced:boolean}
const fail=()=>new Error('pilot_gate_failed');
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const digest=(value:string)=>/^[a-f0-9]{64}$/.test(value);

/** Trusted local administrator only. No HTTP/MCP endpoint; root verifies external receipts. */
export class PilotActivation {
 constructor(private readonly pool:Pool){}
 async inspect(principal:Principal,target:PilotTarget):Promise<PilotPlan>{
  await assertOwner(this.pool,principal);requireResourceId(target.brand_id);requireResourceId(target.content_id);
  if(!digest(target.text_sha256)||!/^[1-9][0-9]{0,39}$/.test(target.provider_account_id)||!Number.isSafeInteger(target.revision)||target.revision<1)throw fail();
  const rows=(await this.pool.query(`SELECT d.*,r.invalidated_at,r.approved_by,r.snapshot AS approved_snapshot,r.snapshot_hash AS approved_hash,
   s.binding_version AS current_binding,s.provider_account_id AS current_provider,c.version AS content_version,c.archived_at,b.archived_at AS brand_archived
   FROM deliveries d JOIN approvals r ON r.workspace_id=d.workspace_id AND r.brand_id=d.brand_id AND r.id=d.approval_id
   JOIN social_accounts s ON s.workspace_id=d.workspace_id AND s.brand_id=d.brand_id AND s.id=d.account_id
   JOIN content_items c ON c.workspace_id=d.workspace_id AND c.brand_id=d.brand_id AND c.id=d.content_id
   JOIN brands b ON b.workspace_id=d.workspace_id AND b.id=d.brand_id
   WHERE d.workspace_id=$1 AND d.brand_id=$2 AND d.content_id=$3 AND NOT d.is_mock AND d.provider='threads'
    AND d.status='scheduled' AND d.scheduled_at=$4 AND d.provider_account_id=$5`,[principal.workspaceId,target.brand_id,target.content_id,target.scheduled_at,target.provider_account_id])).rows;
  if(rows.length!==1||principal.type!=='owner')throw fail();const d=rows[0];
  const now=(await this.pool.query('SELECT clock_timestamp() AS value')).rows[0].value as Date;
  if(d.scheduled_at.getTime()<=now.getTime()+60000||d.scheduled_at.getTime()>now.getTime()+23*3600000||d.invalidated_at||d.archived_at||d.brand_archived||d.cancel_requested_at||d.preparation_container_id||d.scheduled_by_type!=='owner'||d.scheduled_by!==principal.userId||d.approved_by!==principal.userId||d.content_version!==target.revision||d.snapshot.revision_no!==target.revision||d.binding_version!==d.current_binding||d.provider_account_id!==d.current_provider||d.snapshot_hash!==d.approved_hash||!isDeepStrictEqual(d.snapshot,d.approved_snapshot)||sha(d.snapshot.variant.text)!==target.text_sha256)throw fail();
  if((await this.pool.query('SELECT 1 FROM publish_attempts WHERE delivery_id=$1',[d.id])).rowCount)throw fail();
  if(!(await this.pool.query('SELECT 1 FROM owner_mfa WHERE user_id=$1 AND workspace_id=$2',[principal.userId,principal.workspaceId])).rowCount)throw fail();
  const preflight=await new EditorialService(this.pool,{liveThreads:true}).preflight(principal,target.content_id,{expected_version:target.revision,provider:'threads',account_id:d.account_id,local_time:d.local_time,timezone:d.timezone,disambiguation:d.snapshot.schedule.disambiguation});
  if(!preflight.ready||preflight.revision_id!==d.revision_id||preflight.schedule.scheduled_at!==d.scheduled_at.toISOString())throw fail();
  return {...target,scheduled_at:d.scheduled_at.toISOString(),workspace_id:principal.workspaceId,owner_id:principal.userId,delivery_id:d.id,approval_id:d.approval_id,account_id:d.account_id,binding_version:d.binding_version,snapshot_hash:d.snapshot_hash,evidence_id:randomUUID()};
 }
 async activate(principal:Principal,plan:PilotPlan,proof:PilotProof):Promise<void>{
  await assertOwner(this.pool,principal);requireResourceId(plan.evidence_id);
  if(principal.type!=='owner'||plan.owner_id!==principal.userId||plan.workspace_id!==principal.workspaceId||!proof.offsite_verified||!proof.legacy_fenced||!digest(proof.backup_sha256)||!digest(proof.fence_sha256))throw fail();
  const current=await this.inspect(principal,plan);
  for(const key of ['delivery_id','approval_id','account_id','binding_version','snapshot_hash','workspace_id','owner_id'] as const)if(current[key]!==plan[key])throw fail();
  await transaction(this.pool,async c=>{
   await assertOwner(c,principal,true);
   const old=(await c.query('SELECT * FROM live_activation_evidence WHERE id=$1 FOR UPDATE',[plan.evidence_id])).rows[0];
   if(old){if(old.revoked_at||old.approval_id!==plan.approval_id||old.snapshot_hash!==plan.snapshot_hash||old.backup_sha256!==proof.backup_sha256||old.fence_sha256!==proof.fence_sha256||old.checked_by!==principal.userId)throw fail();return;}
   await c.query(`INSERT INTO live_activation_evidence(id,workspace_id,brand_id,account_id,approval_id,provider_account_id,binding_version,snapshot_hash,backup_sha256,fence_sha256,checked_by,valid_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[plan.evidence_id,plan.workspace_id,plan.brand_id,plan.account_id,plan.approval_id,plan.provider_account_id,plan.binding_version,plan.snapshot_hash,proof.backup_sha256,proof.fence_sha256,principal.userId,new Date(Date.parse(plan.scheduled_at)+900000)]);
   await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,'threads.pilot_evidence_verified',$5,$6)",[randomUUID(),principal.userId,plan.workspace_id,plan.brand_id,plan.delivery_id,JSON.stringify({evidence_id:plan.evidence_id,snapshot_hash:plan.snapshot_hash,...proof})]);
  });
  const scheduler=new SchedulerService(this.pool,{mode:'live',enabled:true});
  try{
   for(const [scope,resource_id] of [['workspace',plan.workspace_id],['brand',plan.brand_id],['account',plan.account_id]] as const){
    const control=(await scheduler.getControls(principal)).find(c=>c.scope===scope&&c.resource_id===resource_id);
    if(!control||control.emergency_stop)throw fail();
    if(control.paused)await scheduler.setControl(principal,{scope,resource_id,expected_version:control.version,paused:false},randomUUID());
   }
   if(!(await this.pool.query('SELECT live_activation_ready($1,$2,$3,$4) AS ready',[plan.workspace_id,plan.brand_id,plan.account_id,plan.approval_id])).rows[0].ready)throw fail();
  }catch{await this.stop(principal,plan);throw fail();}
 }
 async stop(principal:Principal,plan:PilotPlan):Promise<void>{
  await assertOwner(this.pool,principal);
  if(principal.type!=='owner'||principal.workspaceId!==plan.workspace_id||principal.userId!==plan.owner_id)throw fail();
  const scheduler=new SchedulerService(this.pool,{mode:'live'});
  for(const [scope,resource_id] of [['workspace',plan.workspace_id],['brand',plan.brand_id],['account',plan.account_id]] as const){
   const control=(await scheduler.getControls(principal)).find(c=>c.scope===scope&&c.resource_id===resource_id);if(!control)throw fail();
   await scheduler.setControl(principal,{scope,resource_id,expected_version:control.version,paused:true,...(scope==='workspace'?{emergency_stop:true}:{})},randomUUID());
  }
  await this.pool.query('UPDATE live_activation_evidence SET revoked_at=clock_timestamp() WHERE id=$1 AND workspace_id=$2 AND checked_by=$3 AND revoked_at IS NULL',[plan.evidence_id,plan.workspace_id,principal.userId]);
 }
}
