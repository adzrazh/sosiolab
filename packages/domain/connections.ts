import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {transaction} from '../database/index.js';
import {DomainError,type Principal} from './index.js';
import {assertOwner,assertOwnerBrand,requireResourceId} from './access.js';
import {TokenVault,type TokenContext} from '../security/token-vault.js';
import {simulateThreads} from '../providers/threads-simulation.js';
import type {ThreadsOAuthGateway} from '../providers/threads-oauth.js';
import {ThreadsOAuthFailure,oauthDiagnosticCode} from '../providers/threads-oauth-diagnostics.js';
import {THREADS_SCOPES,type ConnectionDTO,type ConnectionAttemptDTO,type ConnectionScenario,type ConnectionState,type ConnectionIdentityDTO} from './connections-types.js';
type Row=Record<string,unknown>;
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const iso=(v:unknown)=>v?(v as Date).toISOString():null;
const invalid=()=>new DomainError(422,'payload_invalid','Data koneksi tidak valid.');
const conflict=()=>new DomainError(409,'connection_changed','Koneksi atau sesi berubah. Muat data terbaru dan mulai lagi.');
function body(input:unknown,allowed:string[]):Row{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw invalid();return input as Row;}
function version(input:unknown):number{if(!Number.isSafeInteger(input)||Number(input)<1)throw invalid();return Number(input);}
function key(input:string){if(typeof input!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(input))throw invalid();}
function session(input:string){if(typeof input!=='string'||!/^[a-f0-9]{64}$/.test(input))throw invalid();}
const missing=()=>new DomainError(404,'not_found','Koneksi tidak ditemukan.');
export class ConnectionService {
 constructor(private pool:Pool,private vault?:TokenVault,private options:{now?:()=>Date;gateway?:typeof simulateThreads;mode?:'live';liveGateway?:ThreadsOAuthGateway}={}){
  if(options.mode==='live'&&!options.liveGateway)throw new Error('threads_gateway_required');
 }
 private isMock(){return this.options.mode!=='live';}
 private now(){return this.options.now?.()??new Date();}
 private context(row:Row):TokenContext{return {workspaceId:row.workspace_id as string,brandId:row.brand_id as string,connectionId:row.id as string,purpose:'threads_access_token'};}
 private ready():TokenVault{if(!this.vault)throw new DomainError(503,'credential_storage_unavailable','Penyimpanan credential lokal belum disiapkan.');return this.vault;}
 private async row(client:Pool|PoolClient,p:Principal,id:string,lock=false):Promise<Row>{
  requireResourceId(id);await assertOwner(client,p,lock);
  const initial=(await client.query('SELECT * FROM provider_connections WHERE workspace_id=$1 AND id=$2',[p.workspaceId,id])).rows[0];if(!initial)throw missing();
  if(initial.is_mock!==this.isMock())throw missing();
  if(!lock)return initial;
  await client.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);
  await client.query('SELECT id FROM brands WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[p.workspaceId,initial.brand_id]);
  return (await client.query('SELECT * FROM provider_connections WHERE id=$1 FOR UPDATE',[id])).rows[0] as Row;
 }
 private identity(row:Row,candidate=false):ConnectionIdentityDTO{
  const scopes=(candidate?row.candidate_scopes:row.granted_scopes) as string[];
  return {provider_account_id:(candidate?row.candidate_provider_id:row.provider_account_id) as string|null,display_name:(candidate?row.candidate_name:row.display_name) as string|null,username:(candidate?row.candidate_username:row.username) as string|null,granted_scopes:scopes,missing_scopes:THREADS_SCOPES.filter(s=>!scopes.includes(s)),token_expires_at:iso(candidate?row.candidate_expires_at:row.token_expires_at)};
 }
 private async dto(client:Pool|PoolClient,row:Row):Promise<ConnectionDTO>{
  let candidate:ConnectionIdentityDTO|null=null,state=row.state as ConnectionState;
  if(row.active_attempt_id){const attempt=(await client.query('SELECT * FROM oauth_attempts WHERE id=$1',[row.active_attempt_id])).rows[0];if(attempt?.status==='candidate'){
   candidate=this.identity(attempt,true);state=candidate.missing_scopes.length?'limited':'awaiting_confirmation';
   if((attempt.candidate_expires_at as Date).getTime()<=this.now().getTime())state='reconnect_required';
  }}
  if(state==='connected'&&(!row.token_expires_at||(row.token_expires_at as Date).getTime()<=this.now().getTime()))state='reconnect_required';
  const paused=this.isMock()||!row.account_id?true:Boolean((await client.query('SELECT a.publishing_paused OR b.publishing_paused OR w.publishing_paused AS paused FROM social_accounts a JOIN brands b ON b.workspace_id=a.workspace_id AND b.id=a.brand_id JOIN workspaces w ON w.id=a.workspace_id WHERE a.workspace_id=$1 AND a.brand_id=$2 AND a.id=$3',[row.workspace_id,row.brand_id,row.account_id])).rows[0]?.paused??true);
  return {id:row.id as string,brand_id:row.brand_id as string,provider:'threads',state,mode:row.is_mock?'simulation':'live',is_mock:Boolean(row.is_mock),publishing_paused:paused,account_id:row.account_id as string|null,version:Number(row.version),checked_at:iso(row.checked_at),created_at:iso(row.created_at)!,updated_at:iso(row.updated_at)!,active_attempt_id:row.active_attempt_id as string|null,candidate,reason:row.last_error as string|null,refresh:this.refreshStatus(row),...this.identity(row)};
 }
 private refreshStatus(row:Row):ConnectionDTO['refresh']{
  if(this.isMock()||row.state!=='connected'||!row.token_ciphertext)return null;
  let status:ConnectionDTO['refresh']={ready:false,available_at:null,reason:'reconnect_required'};
  try{status=this.options.liveGateway?.refreshStatus?.(row.provider_account_id as string,this.ready().open(this.context(row),row.token_ciphertext as string),this.now())??status;}catch{/* Never expose credential decoding failures. */}
  const retryAt=new Date((row.updated_at as Date).getTime()+900000);
  if(status.ready&&row.last_error==='refresh_retry_required'&&retryAt>this.now())return {ready:false,available_at:retryAt.toISOString(),reason:'retry_later'};
  return status;
 }
 private async audit(c:PoolClient,p:Principal,row:Row,action:string){await c.query('INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[randomUUID(),'owner',p.type==='owner'?p.userId:null,p.workspaceId,row.brand_id,action,row.id,JSON.stringify({is_mock:row.is_mock,version:row.version})]);}
 async list(p:Principal,brandId?:string):Promise<ConnectionDTO[]>{await assertOwner(this.pool,p);if(brandId){requireResourceId(brandId);const exists=await this.pool.query('SELECT id FROM brands WHERE workspace_id=$1 AND id=$2',[p.workspaceId,brandId]);if(!exists.rowCount)throw missing();}const rows=(await this.pool.query('SELECT * FROM provider_connections WHERE workspace_id=$1 AND is_mock=$2 AND ($3::uuid IS NULL OR brand_id=$3) ORDER BY created_at DESC LIMIT 200',[p.workspaceId,this.isMock(),brandId??null])).rows;return Promise.all(rows.map(r=>this.dto(this.pool,r)));}
 async get(p:Principal,id:string){return this.dto(this.pool,await this.row(this.pool,p,id));}
 async start(p:Principal,sessionHash:string,brandId:string,input:unknown,requestKey:string):Promise<{attempt:ConnectionAttemptDTO;state:string}>{
  await assertOwner(this.pool,p);session(sessionHash);key(requestKey);this.ready();const data=body(input,['connection_id']);if(data.connection_id!==undefined)requireResourceId(data.connection_id);
  const state=randomBytes(32).toString('base64url');
  return transaction(this.pool,async c=>{
   await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);await assertOwnerBrand(c,p,brandId,true);
   const actor=p.type==='owner'?p.userId:'';
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${actor}:connection.start:${requestKey}`]);
   if((await c.query("SELECT 1 FROM idempotency_records WHERE workspace_id=$1 AND actor_id=$2 AND actor_type='owner' AND operation='connection.start' AND key=$3",[p.workspaceId,actor,requestKey])).rowCount)throw new DomainError(409,'connection_attempt_exists','Sesi sudah dibuat. Gunakan sesi yang ada atau mulai sesi baru.');
   const pending=await c.query("SELECT id FROM oauth_attempts WHERE workspace_id=$1 AND owner_id=$2 AND status='pending' AND expires_at>$3",[p.workspaceId,actor,this.now()]);if(Number(pending.rowCount)>=10)throw new DomainError(429,'connection_attempt_limit','Selesaikan atau tunggu sesi simulasi sebelumnya.');
   let row:Row;
   if(data.connection_id){row=await this.row(c,p,data.connection_id as string,true);if(row.brand_id!==brandId)throw missing();}
   else row=(await c.query('INSERT INTO provider_connections(id,workspace_id,brand_id,created_by,is_mock) VALUES($1,$2,$3,$4,$5) RETURNING *',[randomUUID(),p.workspaceId,brandId,actor,this.isMock()])).rows[0];
   if(row.active_attempt_id)await c.query("UPDATE oauth_attempts SET status='superseded',candidate_token_ciphertext=NULL WHERE id=$1",[row.active_attempt_id]);
   const id=randomUUID(),expires=new Date(this.now().getTime()+600000);
   await c.query('INSERT INTO oauth_attempts(id,workspace_id,brand_id,connection_id,owner_id,session_hash,state_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,p.workspaceId,brandId,row.id,actor,sessionHash,hash(state),expires]);
   row=(await c.query("UPDATE provider_connections SET active_attempt_id=$2,state=CASE WHEN state='connected' THEN state ELSE 'authorization_pending' END,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,id])).rows[0];
   await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,'connection.start',$3,$4,$5)",[p.workspaceId,actor,requestKey,hash(JSON.stringify({brandId,connection_id:data.connection_id??null})),JSON.stringify({id:row.id,attempt_id:id})]);await this.audit(c,p,row,this.isMock()?'connection.simulation_started':'connection.oauth_started');
   return {attempt:{id,connection_id:row.id as string,brand_id:brandId,expires_at:expires.toISOString(),mode:this.isMock()?'simulation':'live'},state};
  });
 }
 async complete(p:Principal,sessionHash:string,attemptId:string,state:string,scenario:string):Promise<ConnectionDTO>{
  await assertOwner(this.pool,p);session(sessionHash);requireResourceId(attemptId);this.ready();if(this.isMock()?!['success','missing_scope','denied','exchange_timeout','other_identity'].includes(scenario):!/^([\x21-\x7e]{1,8192})$/.test(scenario))throw invalid();
  const initial=(await this.pool.query('SELECT connection_id FROM oauth_attempts WHERE workspace_id=$1 AND id=$2',[p.workspaceId,attemptId])).rows[0];if(!initial)throw missing();
  const conn=await transaction(this.pool,async c=>{
   const row=await this.row(c,p,initial.connection_id,true),a=(await c.query('SELECT * FROM oauth_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];
   if(a.owner_id!==(p.type==='owner'?p.userId:'')||a.session_hash!==sessionHash||typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state)||a.state_hash!==hash(state)||a.status!=='pending'||a.consumed_at||a.expires_at.getTime()<=this.now().getTime()||row.active_attempt_id!==attemptId)throw new DomainError(403,'oauth_state_invalid','Sesi simulasi tidak valid, kedaluwarsa atau sudah dipakai.');
   await c.query("UPDATE oauth_attempts SET consumed_at=$2,status='exchanging' WHERE id=$1",[attemptId,this.now()]);return row;
  });
  // Consumption commits before the provider boundary: a timeout cannot replay the same code/state.
  let result,exchangeReason='exchange_unconfirmed';try{result=this.isMock()?await (this.options.gateway??simulateThreads)(conn.id as string,scenario as ConnectionScenario,this.now()):scenario==='denied'?null:await this.options.liveGateway!.exchange(conn.id as string,scenario,this.now());}catch(error){result=null;if(!this.isMock()&&error instanceof ThreadsOAuthFailure)exchangeReason=oauthDiagnosticCode(error.reason)??'exchange_unconfirmed';}
  return transaction(this.pool,async c=>{
   let row=await this.row(c,p,conn.id as string,true);const a=(await c.query('SELECT * FROM oauth_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];
   if(row.active_attempt_id!==attemptId||a.status!=='exchanging')throw conflict();
   let reason:string|null=null;
   if(!result)reason=scenario==='denied'?'authorization_denied':exchangeReason;
   else if(row.account_id&&row.provider_account_id!==result.providerId)reason='provider_identity_changed';
   if(reason){await c.query("UPDATE oauth_attempts SET status='failed',candidate_token_ciphertext=NULL WHERE id=$1",[attemptId]);row=(await c.query("UPDATE provider_connections SET active_attempt_id=NULL,state=CASE WHEN state='connected' THEN state ELSE 'failed' END,last_error=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,reason])).rows[0];await this.audit(c,p,row,this.isMock()?'connection.simulation_failed':'connection.oauth_failed');return this.dto(c,row);}
   const candidate=result!;
   await c.query("UPDATE oauth_attempts SET status='candidate',candidate_provider_id=$2,candidate_name=$3,candidate_username=$4,candidate_scopes=$5,candidate_token_ciphertext=$6,candidate_expires_at=$7 WHERE id=$1",[attemptId,candidate.providerId,candidate.name,candidate.username,candidate.scopes,this.ready().seal(this.context(row),candidate.token),candidate.expiresAt]);
   row=(await c.query("UPDATE provider_connections SET state=CASE WHEN state='connected' THEN state ELSE 'awaiting_confirmation' END,checked_at=$2,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,this.now()])).rows[0];await this.audit(c,p,row,'connection.identity_checked');return this.dto(c,row);
  });
 }
 private async mutate(p:Principal,id:string,input:unknown,requestKey:string,operation:'confirm'|'refresh'|'disconnect'):Promise<ConnectionDTO>{
  await assertOwner(this.pool,p);key(requestKey);const data=body(input,operation==='confirm'?['expected_version','reviewed_identity']:['expected_version']),expected=version(data.expected_version);if(operation==='confirm'&&data.reviewed_identity!==true)throw invalid();
  return transaction(this.pool,async c=>{
   let row=await this.row(c,p,id,true);const actor=p.type==='owner'?p.userId:'',op=`connection.${operation}`;
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${actor}:${op}:${requestKey}`]);
   const old=(await c.query("SELECT request_hash,response FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation=$3 AND key=$4",[p.workspaceId,actor,op,requestKey])).rows[0];
   if(old){if(old.request_hash!==hash(JSON.stringify({id,data})))throw conflict();return this.dto(c,row);}
   if(row.version!==expected)throw conflict();
   if(operation==='confirm'){
    await assertOwnerBrand(c,p,row.brand_id as string);
    this.ready();if(!row.active_attempt_id)throw conflict();const a=(await c.query('SELECT * FROM oauth_attempts WHERE id=$1 FOR UPDATE',[row.active_attempt_id])).rows[0];
    if(a.status!=='candidate'||!a.candidate_token_ciphertext||a.candidate_expires_at.getTime()<=this.now().getTime()||THREADS_SCOPES.some(s=>!a.candidate_scopes.includes(s)))throw new DomainError(409,'connection_not_ready','Identitas atau izin simulasi belum lengkap.');
    if(row.account_id&&row.provider_account_id!==a.candidate_provider_id)throw conflict();
    this.ready().open(this.context(row),a.candidate_token_ciphertext);
    let accountId=row.account_id;if(!accountId){accountId=randomUUID();await c.query("INSERT INTO social_accounts(id,workspace_id,brand_id,provider,display_name,provider_account_id,created_by,is_mock) VALUES($1,$2,$3,'threads',$4,$5,$6,$7)",[accountId,p.workspaceId,row.brand_id,a.candidate_name,a.candidate_provider_id,actor,this.isMock()]);}
    row=(await c.query("UPDATE provider_connections SET account_id=$2,provider_account_id=$3,display_name=$4,username=$5,granted_scopes=$6,token_ciphertext=$7,token_expires_at=$8,state='connected',checked_at=$9,active_attempt_id=NULL,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id,accountId,a.candidate_provider_id,a.candidate_name,a.candidate_username,a.candidate_scopes,a.candidate_token_ciphertext,a.candidate_expires_at,this.now()])).rows[0];
    await c.query("UPDATE oauth_attempts SET status='confirmed',candidate_token_ciphertext=NULL WHERE id=$1",[a.id]);
   }else if(operation==='refresh'){
    if(row.state!=='connected'||!row.token_ciphertext)throw conflict();
    if(!this.isMock()){
     const status=this.refreshStatus(row);
     if(!status?.ready)throw new DomainError(409,'refresh_not_ready',status?.reason==='reconnect_required'?'Login ulang Threads satu kali untuk menyiapkan perpanjangan akses yang aman.':'Akses belum perlu diperbarui atau masih menunggu jeda. Muat ulang status koneksi.');
    }
    row=await this.refreshRow(c,row);
   }else{
    if(row.account_id)await c.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='connection_disconnected' WHERE workspace_id=$1 AND account_id=$2 AND invalidated_at IS NULL",[p.workspaceId,row.account_id]);
    await c.query("UPDATE oauth_attempts SET status='superseded',candidate_token_ciphertext=NULL WHERE connection_id=$1 AND status IN('pending','exchanging','candidate')",[id]);
    row=(await c.query("UPDATE provider_connections SET state='disconnected',token_ciphertext=NULL,active_attempt_id=NULL,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id])).rows[0];
   }
   await this.audit(c,p,row,`connection.${this.isMock()?'simulation':'live'}_${operation}`);
   await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,$3,$4,$5,$6)",[p.workspaceId,actor,op,requestKey,hash(JSON.stringify({id,data})),JSON.stringify({id})]);
   return this.dto(c,row);
  });
 }

 private async refreshRow(c:PoolClient,initial:Row):Promise<Row>{
  let row=initial;const id=row.id;
  this.ready().open(this.context(row),row.token_ciphertext as string);
    if((row.token_expires_at as Date).getTime()<=this.now().getTime())row=(await c.query("UPDATE provider_connections SET state='reconnect_required',token_ciphertext=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id])).rows[0];
    else {
     const plain=this.ready().open(this.context(row),row.token_ciphertext as string);
     let refreshed,definitive=false;
     try{refreshed=this.isMock()?{token:`fixture-threads-refreshed-${randomBytes(32).toString('base64url')}`,expiresAt:new Date(this.now().getTime()+60*86400000),providerId:row.provider_account_id,scopes:row.granted_scopes as string[]}:await this.options.liveGateway!.refresh(row.provider_account_id as string,plain,this.now());}catch(error){refreshed=null;definitive=error instanceof ThreadsOAuthFailure&&['oauth_refresh_authentication','oauth_refresh_permission','oauth_inspection_user_mismatch','oauth_inspection_app_mismatch','oauth_inspection_invalid'].includes(error.reason);}
     if(!refreshed&&!definitive)row=(await c.query("UPDATE provider_connections SET last_error='refresh_retry_required',version=version+1,updated_at=$2 WHERE id=$1 RETURNING *",[id,this.now()])).rows[0];
     else if(!refreshed||refreshed.providerId!==row.provider_account_id||THREADS_SCOPES.some(s=>!refreshed.scopes.includes(s))||refreshed.expiresAt<=this.now())row=(await c.query("UPDATE provider_connections SET state='reconnect_required',token_ciphertext=NULL,last_error='refresh_unconfirmed',version=version+1,updated_at=$2 WHERE id=$1 RETURNING *",[id,this.now()])).rows[0];
     else row=(await c.query('UPDATE provider_connections SET token_ciphertext=$2,token_expires_at=$3,checked_at=$4,granted_scopes=$5,last_error=NULL,version=version+1,updated_at=$4 WHERE id=$1 RETURNING *',[id,this.ready().seal(this.context(row),refreshed.token),refreshed.expiresAt,this.now(),refreshed.scopes])).rows[0];
    }
  return row;
 }
 /** Internal runner only; never exposed as an HTTP/MCP tool or owner impersonation. */
 async maintain():Promise<{refreshed:number;deferred:number;attention:number}>{
  if(this.isMock())throw new Error('live_maintenance_required');
  const result={refreshed:0,deferred:0,attention:0};
  const ids=(await this.pool.query("SELECT id,workspace_id,brand_id FROM provider_connections WHERE NOT is_mock AND state='connected' AND token_ciphertext IS NOT NULL ORDER BY checked_at NULLS FIRST LIMIT 100")).rows;
  for(const item of ids){
   try{await transaction(this.pool,async c=>{
    await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[item.workspace_id]);
    const brand=(await c.query('SELECT id FROM brands WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE',[item.workspace_id,item.brand_id])).rows[0];if(!brand){result.deferred++;return;}
    let row=(await c.query('SELECT * FROM provider_connections WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR UPDATE',[item.workspace_id,item.brand_id,item.id])).rows[0] as Row;
    if(!row||row.state!=='connected'||!row.token_ciphertext){result.deferred++;return;}
    const status=this.refreshStatus(row);
    if(status?.reason==='reconnect_required'){
     row=(await c.query("UPDATE provider_connections SET state='reconnect_required',last_error='refresh_unconfirmed',version=version+1,updated_at=$2 WHERE id=$1 RETURNING *",[row.id,this.now()])).rows[0];result.attention++;
    }else if(!status?.ready){result.deferred++;return;}
    else{row=await this.refreshRow(c,row);if(row.state==='connected'&&!row.last_error)result.refreshed++;else result.attention++;}
    await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'system',$2,$2,$3,'connection.live_maintenance',$4,$5)",[randomUUID(),row.workspace_id,row.brand_id,row.id,JSON.stringify({state:row.state,version:row.version})]);
   });}catch{result.attention++;}
  }
  return result;
 }
 async confirm(p:Principal,id:string,input:unknown,key:string){return this.mutate(p,id,input,key,'confirm');}
 async refresh(p:Principal,id:string,input:unknown,key:string){return this.mutate(p,id,input,key,'refresh');}
 async disconnect(p:Principal,id:string,input:unknown,key:string){return this.mutate(p,id,input,key,'disconnect');}
 async pendingAttempt(p:Principal,sessionHash:string,state:string):Promise<{id:string;connectionId:string}>{
  await assertOwner(this.pool,p);session(sessionHash);
  if(!/^[A-Za-z0-9_-]{43}$/.test(state))throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
  const a=(await this.pool.query("SELECT a.* FROM oauth_attempts a JOIN provider_connections c ON c.id=a.connection_id AND c.active_attempt_id=a.id WHERE a.workspace_id=$1 AND a.owner_id=$2 AND a.session_hash=$3 AND a.state_hash=$4 AND a.status='pending' AND a.expires_at>$5 AND c.is_mock=$6",[p.workspaceId,p.type==='owner'?p.userId:null,sessionHash,hash(state),this.now(),this.isMock()])).rows[0];
  if(!a)throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
  return {id:a.id,connectionId:a.connection_id};
 }
}
