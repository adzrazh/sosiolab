import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {transaction} from '../database/index.js';
import {DomainError,type Principal} from './index.js';
import {assertOwner,assertOwnerBrand,requireResourceId} from './access.js';
import {revokeInstagramAuthority} from './instagram-authority.js';
import type {TokenVault,TokenContext} from '../security/token-vault.js';
import {INSTAGRAM_SCOPES,InstagramOAuthError,readInstagramCredential,type InstagramGateway,type InstagramIdentity} from '../providers/instagram-oauth.js';
export interface InstagramConnectionIdentity {provider_account_id:string|null;username:string|null;account_type:string|null;granted_scopes:string[];missing_scopes:string[];token_expires_at:string|null}
export interface InstagramConnectionDTO extends InstagramConnectionIdentity {id:string;brand_id:string;provider:'instagram';state:string;account_id:string|null;version:number;publishing_paused:boolean;checked_at:string|null;reason:string|null;candidate:InstagramConnectionIdentity|null}
type Row=Record<string,unknown>;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const iso=(value:unknown)=>value?(value as Date).toISOString():null;
const missing=()=>new DomainError(404,'not_found','Koneksi Instagram tidak ditemukan.');
const conflict=()=>new DomainError(409,'connection_changed','Koneksi berubah. Muat data terbaru sebelum melanjutkan.');
function session(value:string){if(!/^[a-f0-9]{64}$/.test(value))throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');}
function body(value:unknown,allowed:string[]):Row{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!allowed.includes(key)))throw new DomainError(422,'payload_invalid','Data koneksi tidak valid.');return value as Row;}
function key(value:string){if(typeof value!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(value))throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');}
export class InstagramConnectionService {
  constructor(private readonly pool:Pool,private readonly vault?:TokenVault,private readonly options:{gateway?:InstagramGateway;now?:()=>Date;automaticScheduling?:boolean}={}){}
  private now(){return this.options.now?.()??new Date();}
  private gateway(){if(!this.options.gateway||!this.vault)throw new DomainError(503,'instagram_not_configured','Koneksi Instagram belum disiapkan oleh pengelola.');return this.options.gateway;}
  private context(row:Row):TokenContext{return {workspaceId:row.workspace_id as string,brandId:row.brand_id as string,connectionId:row.id as string,purpose:'instagram_access_token'};}
  private async row(c:Pool|PoolClient,p:Principal,id:string,lock=false):Promise<Row>{
    requireResourceId(id);await assertOwner(c,p,lock);
    const initial=(await c.query('SELECT * FROM instagram_connections WHERE workspace_id=$1 AND id=$2',[p.workspaceId,id])).rows[0];if(!initial)throw missing();
    if(!lock)return initial;
    await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);
    await c.query('SELECT id FROM brands WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[p.workspaceId,initial.brand_id]);
    return (await c.query('SELECT * FROM instagram_connections WHERE id=$1 FOR UPDATE',[id])).rows[0];
  }
  private identity(row:Row):InstagramConnectionIdentity{const scopes=row.granted_scopes as string[];return {provider_account_id:row.provider_account_id as string|null,username:row.username as string|null,account_type:row.account_type as string|null,granted_scopes:scopes,missing_scopes:INSTAGRAM_SCOPES.filter(s=>!scopes.includes(s)),token_expires_at:iso(row.token_expires_at)};}
  private async dto(c:Pool|PoolClient,row:Row):Promise<InstagramConnectionDTO>{
    let candidate:InstagramConnectionIdentity|null=null,state=row.state as string;
    if(row.active_attempt_id){const a=(await c.query('SELECT * FROM instagram_oauth_attempts WHERE id=$1',[row.active_attempt_id])).rows[0];if(a?.status==='candidate'){candidate=a.candidate_identity as InstagramConnectionIdentity;state=a.candidate_expires_at<=this.now()?'reconnect_required':candidate.missing_scopes.length?'limited':'awaiting_confirmation';}}
    if(state==='connected'&&(!row.token_expires_at||(row.token_expires_at as Date)<=this.now()))state='reconnect_required';
    const account=row.account_id?(await c.query('SELECT publishing_paused FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3',[row.workspace_id,row.brand_id,row.account_id])).rows[0]:null;
    if(account&&this.options.automaticScheduling)account.publishing_paused=(await c.query(`SELECT
      EXISTS(SELECT 1 FROM live_workspace_controls WHERE workspace_id=$1 AND (paused OR emergency_stop))
      OR EXISTS(SELECT 1 FROM live_brand_controls WHERE workspace_id=$1 AND brand_id=$2 AND paused)
      OR EXISTS(SELECT 1 FROM live_account_controls WHERE workspace_id=$1 AND account_id=$3 AND paused) AS paused`,[row.workspace_id,row.brand_id,row.account_id])).rows[0].paused;
    return {id:row.id as string,brand_id:row.brand_id as string,provider:'instagram',state,account_id:row.account_id as string|null,version:Number(row.version),publishing_paused:account?.publishing_paused??true,checked_at:iso(row.checked_at),reason:row.last_error as string|null,candidate,...this.identity(row)};
  }
  private async audit(c:PoolClient,p:Principal,row:Row,action:string){await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,$5,$6,$7)",[randomUUID(),p.type==='owner'?p.userId:null,p.workspaceId,row.brand_id,action,row.id,JSON.stringify({version:row.version,provider:'instagram'})]);}
  async list(p:Principal,brandId?:string):Promise<InstagramConnectionDTO[]>{await assertOwner(this.pool,p);if(brandId){requireResourceId(brandId);await assertOwnerBrand(this.pool,p,brandId);}const rows=(await this.pool.query('SELECT * FROM instagram_connections WHERE workspace_id=$1 AND ($2::uuid IS NULL OR brand_id=$2) ORDER BY created_at DESC LIMIT 200',[p.workspaceId,brandId??null])).rows;return Promise.all(rows.map(r=>this.dto(this.pool,r)));}
  async get(p:Principal,id:string){return this.dto(this.pool,await this.row(this.pool,p,id));}
  async start(p:Principal,sessionHash:string,brandId:string,input:unknown,requestKey:string){
    await assertOwner(this.pool,p);session(sessionHash);key(requestKey);this.gateway();const data=body(input,['connection_id']);if(data.connection_id!==undefined)requireResourceId(data.connection_id);const state=randomBytes(32).toString('base64url');
    return transaction(this.pool,async c=>{
      await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);await assertOwnerBrand(c,p,brandId,true);
      const actor=p.type==='owner'?p.userId:'';
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${actor}:instagram.start:${requestKey}`]);
      if((await c.query("SELECT 1 FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation='instagram.start' AND key=$3",[p.workspaceId,actor,requestKey])).rowCount)throw conflict();
      if(Number((await c.query("SELECT 1 FROM instagram_oauth_attempts WHERE workspace_id=$1 AND owner_id=$2 AND status='pending' AND expires_at>$3",[p.workspaceId,actor,this.now()])).rowCount)>=10)throw new DomainError(429,'connection_attempt_limit','Selesaikan sesi koneksi sebelumnya.');
      let row:Row;
      if(data.connection_id){row=await this.row(c,p,data.connection_id as string,true);if(row.brand_id!==brandId)throw missing();}
      else row=(await c.query('INSERT INTO instagram_connections(id,workspace_id,brand_id,created_by) VALUES($1,$2,$3,$4) RETURNING *',[randomUUID(),p.workspaceId,brandId,actor])).rows[0];
      if(row.active_attempt_id)await c.query("UPDATE instagram_oauth_attempts SET status='superseded',candidate_token_ciphertext=NULL WHERE id=$1",[row.active_attempt_id]);
      const attemptId=randomUUID(),expires=new Date(this.now().getTime()+600000);
      await c.query('INSERT INTO instagram_oauth_attempts(id,workspace_id,brand_id,connection_id,owner_id,session_hash,state_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[attemptId,p.workspaceId,brandId,row.id,actor,sessionHash,hash(state),expires]);
      row=(await c.query("UPDATE instagram_connections SET active_attempt_id=$2,state=CASE WHEN state='connected' THEN state ELSE 'authorization_pending' END,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,attemptId])).rows[0];
      await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,'instagram.start',$3,$4,$5)",[p.workspaceId,actor,requestKey,hash(JSON.stringify({brandId,data})),JSON.stringify({id:row.id})]);await this.audit(c,p,row,'instagram.connection_started');
      return {attempt:{id:attemptId,connection_id:row.id as string,brand_id:brandId,expires_at:expires.toISOString()},state};
    });
  }
  async pending(p:Principal,sessionHash:string,state:string){
    await assertOwner(this.pool,p);session(sessionHash);if(typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state))throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
    const a=(await this.pool.query("SELECT a.id,a.connection_id FROM instagram_oauth_attempts a JOIN instagram_connections c ON c.id=a.connection_id AND c.active_attempt_id=a.id WHERE a.workspace_id=$1 AND a.owner_id=$2 AND a.session_hash=$3 AND a.state_hash=$4 AND a.status='pending' AND a.expires_at>$5",[p.workspaceId,p.type==='owner'?p.userId:null,sessionHash,hash(state),this.now()])).rows[0];
    if(!a)throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');return {id:a.id as string,connectionId:a.connection_id as string};
  }
  async complete(p:Principal,sessionHash:string,attemptId:string,state:string,code:string|null){
    const gateway=this.gateway(),pending=await this.pending(p,sessionHash,state);if(pending.id!==attemptId)throw missing();
    const initial=await transaction(this.pool,async c=>{
      const row=await this.row(c,p,pending.connectionId,true),a=(await c.query('SELECT * FROM instagram_oauth_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];
      if(row.active_attempt_id!==attemptId||a.status!=='pending'||a.consumed_at||a.expires_at<=this.now())throw conflict();
      await c.query("UPDATE instagram_oauth_attempts SET status='exchanging',consumed_at=$2 WHERE id=$1",[attemptId,this.now()]);return row;
    });
    let result:InstagramIdentity|undefined,exchangeReason='exchange_failed';
    try{if(code!==null)result=await gateway.exchange(code,this.now());}catch(error){if(error instanceof InstagramOAuthError&&error.kind==='account_type')exchangeReason='professional_required';}
    return transaction(this.pool,async c=>{
      let row=await this.row(c,p,initial.id as string,true);const a=(await c.query('SELECT * FROM instagram_oauth_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];
      if(row.active_attempt_id!==attemptId||a.status!=='exchanging')throw conflict();
      const reason=!result?(code===null?'authorization_denied':exchangeReason):row.account_id&&row.provider_account_id!==result.providerId?'identity_mismatch':null;
      if(reason){await c.query("UPDATE instagram_oauth_attempts SET status='failed',candidate_token_ciphertext=NULL WHERE id=$1",[attemptId]);row=(await c.query("UPDATE instagram_connections SET active_attempt_id=NULL,state=CASE WHEN state='connected' THEN state ELSE 'failed' END,last_error=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,reason])).rows[0];}
      else{
        const identity:InstagramConnectionIdentity={provider_account_id:result!.providerId,username:result!.username,account_type:result!.accountType,granted_scopes:result!.scopes,missing_scopes:INSTAGRAM_SCOPES.filter(s=>!result!.scopes.includes(s)),token_expires_at:result!.expiresAt.toISOString()};
        await c.query("UPDATE instagram_oauth_attempts SET status='candidate',candidate_identity=$2,candidate_token_ciphertext=$3,candidate_expires_at=$4 WHERE id=$1",[attemptId,JSON.stringify(identity),this.vault!.seal(this.context(row),result!.credential),result!.expiresAt]);
        row=(await c.query("UPDATE instagram_connections SET state=CASE WHEN state='connected' THEN state ELSE 'awaiting_confirmation' END,checked_at=$2,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,this.now()])).rows[0];
      }
      await this.audit(c,p,row,'instagram.identity_checked');return this.dto(c,row);
    });
  }
  async mutate(p:Principal,id:string,input:unknown,requestKey:string,operation:'confirm'|'refresh'|'disconnect'){
    await assertOwner(this.pool,p);key(requestKey);const data=body(input,operation==='confirm'?['expected_version','reviewed_identity']:['expected_version']);
    if(!Number.isSafeInteger(data.expected_version)||Number(data.expected_version)<1||operation==='confirm'&&data.reviewed_identity!==true)throw new DomainError(422,'payload_invalid','Tinjauan identitas dan versi koneksi diperlukan.');
    return transaction(this.pool,async c=>{
      let row=await this.row(c,p,id,true);const actor=p.type==='owner'?p.userId:'',op=`instagram.${operation}`,requestHash=hash(JSON.stringify({id,data}));
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${actor}:${op}:${requestKey}`]);
      const replay=(await c.query("SELECT request_hash FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation=$3 AND key=$4",[p.workspaceId,actor,op,requestKey])).rows[0];
      if(replay){if(replay.request_hash!==requestHash)throw conflict();return this.dto(c,row);}
      if(row.version!==data.expected_version)throw conflict();
      if(operation==='confirm'){
        this.gateway();await assertOwnerBrand(c,p,row.brand_id as string);if(!row.active_attempt_id)throw conflict();
        const a=(await c.query('SELECT * FROM instagram_oauth_attempts WHERE id=$1 FOR UPDATE',[row.active_attempt_id])).rows[0],identity=a?.candidate_identity as InstagramConnectionIdentity|null;
        if(a?.status!=='candidate'||!identity||!a.candidate_token_ciphertext||a.candidate_expires_at<=this.now()||identity.missing_scopes.length||!['BUSINESS','MEDIA_CREATOR'].includes(identity.account_type??''))throw new DomainError(409,'connection_not_ready','Identitas atau izin Instagram belum lengkap.');
        if(row.account_id&&row.provider_account_id!==identity.provider_account_id)throw conflict();this.vault!.open(this.context(row),a.candidate_token_ciphertext);
        if(row.account_id)await revokeInstagramAuthority(c,p.workspaceId,row.brand_id as string,row.account_id as string,this.now());
        let accountId=row.account_id;
        if(!accountId){
          await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:instagram.identity:${identity.provider_account_id}`]);
          if((await c.query("SELECT 1 FROM social_accounts WHERE workspace_id=$1 AND provider='instagram' AND provider_account_id=$2",[p.workspaceId,identity.provider_account_id])).rowCount)throw new DomainError(409,'instagram_already_connected','Akun Instagram sudah dipasangkan. Gunakan koneksi yang sudah tersimpan untuk login ulang.');
          accountId=randomUUID();await c.query("INSERT INTO social_accounts(id,workspace_id,brand_id,provider,display_name,provider_account_id,is_mock,publishing_paused,created_by) VALUES($1,$2,$3,'instagram',$4,$5,false,true,$6)",[accountId,p.workspaceId,row.brand_id,`@${identity.username}`,identity.provider_account_id,actor]);
        }
        row=(await c.query("UPDATE instagram_connections SET account_id=$2,provider_account_id=$3,username=$4,account_type=$5,granted_scopes=$6,token_ciphertext=$7,token_expires_at=$8,state='connected',active_attempt_id=NULL,last_error=NULL,retry_at=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id,accountId,identity.provider_account_id,identity.username,identity.account_type,identity.granted_scopes,a.candidate_token_ciphertext,a.candidate_expires_at])).rows[0];
        await c.query("UPDATE instagram_oauth_attempts SET status='confirmed',candidate_token_ciphertext=NULL WHERE id=$1",[a.id]);
      }else if(operation==='disconnect'){
        if(row.account_id)await revokeInstagramAuthority(c,p.workspaceId,row.brand_id as string,row.account_id as string,this.now());
        if(row.account_id)await c.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='connection_disconnected' WHERE workspace_id=$1 AND account_id=$2 AND invalidated_at IS NULL",[p.workspaceId,row.account_id]);
        await c.query("UPDATE instagram_oauth_attempts SET status='superseded',candidate_token_ciphertext=NULL WHERE connection_id=$1 AND status IN('pending','exchanging','candidate')",[id]);
        row=(await c.query("UPDATE instagram_connections SET state='disconnected',token_ciphertext=NULL,active_attempt_id=NULL,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id])).rows[0];
      }else{
        const gateway=this.gateway();if(row.state!=='connected'||!row.token_ciphertext||row.active_attempt_id||row.retry_at&&(row.retry_at as Date)>this.now())throw conflict();
        let result:InstagramIdentity|undefined,definitive=false;
        try{result=await gateway.refresh(row.provider_account_id as string,this.vault!.open(this.context(row),row.token_ciphertext as string),this.now());}catch(error){
          if(error instanceof InstagramOAuthError&&error.kind==='invalid_input')throw new DomainError(409,'refresh_not_ready','Akses belum waktunya diperbarui atau perlu login ulang.');
          definitive=error instanceof InstagramOAuthError&&['authentication','permission','identity_mismatch','account_type'].includes(error.kind);
        }
        if(result&&result.providerId!==row.provider_account_id){result=undefined;definitive=true;}
        if(definitive&&row.account_id)await revokeInstagramAuthority(c,p.workspaceId,row.brand_id as string,row.account_id as string,this.now());
        if(result)row=(await c.query('UPDATE instagram_connections SET username=$2,account_type=$3,token_ciphertext=$4,token_expires_at=$5,checked_at=$6,last_error=NULL,retry_at=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *',[id,result.username,result.accountType,this.vault!.seal(this.context(row),result.credential),result.expiresAt,this.now()])).rows[0];
        else row=(await c.query("UPDATE instagram_connections SET state=CASE WHEN $2 THEN 'reconnect_required' ELSE state END,token_ciphertext=CASE WHEN $2 THEN NULL ELSE token_ciphertext END,last_error=$3,retry_at=$4,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id,definitive,definitive?'reconnect_required':'refresh_retry_required',new Date(this.now().getTime()+900000)])).rows[0];
      }
      await this.audit(c,p,row,op);await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,$3,$4,$5,$6)",[p.workspaceId,actor,op,requestKey,requestHash,JSON.stringify({id})]);return this.dto(c,row);
    });
  }
  /** Background refresh while publishers are paused; HTTP is outside DB transactions. */
  async maintain(appId:string):Promise<{refreshed:number;deferred:number;attention:number}>{
    const gateway=this.gateway(),summary={refreshed:0,deferred:0,attention:0};
    const rows=(await this.pool.query("SELECT c.* FROM instagram_connections c JOIN brands b ON b.workspace_id=c.workspace_id AND b.id=c.brand_id WHERE c.state='connected' AND c.token_ciphertext IS NOT NULL AND b.archived_at IS NULL ORDER BY c.checked_at NULLS FIRST LIMIT 100")).rows;
    for(const initial of rows){
      const lock=await this.pool.connect();let acquired=false;
      try{
        acquired=Boolean((await lock.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',[`sosiolab:instagram-refresh:${initial.id}`])).rows[0].locked);
        if(!acquired){summary.deferred++;continue;}
        const row=(await this.pool.query('SELECT * FROM instagram_connections WHERE id=$1',[initial.id])).rows[0],now=this.now();
        if(!row||row.state!=='connected'||!row.token_ciphertext||row.active_attempt_id||row.retry_at&&row.retry_at>now){summary.deferred++;continue;}
        let opened:string|undefined,c:ReturnType<typeof readInstagramCredential>=null;
        try{opened=this.vault!.open(this.context(row),row.token_ciphertext);c=readInstagramCredential(opened,appId,row.provider_account_id,now);}catch{/* Closed credential failure. */}
        if(c&&c.expiresAt>now.getTime()&&now.getTime()<c.refreshedAt+86400000){summary.deferred++;continue;}
        let result:InstagramIdentity|undefined,definitive=!c||c.expiresAt<=now.getTime();
        if(!definitive)try{result=await gateway.refresh(row.provider_account_id,opened!,now);}catch(error){definitive=error instanceof InstagramOAuthError&&['authentication','permission','identity_mismatch','account_type'].includes(error.kind);}
        if(result&&(result.providerId!==row.provider_account_id||result.subjectId!==c!.subjectId)){result=undefined;definitive=true;}
        const applied=await transaction(this.pool,async client=>{
          await client.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[row.workspace_id]);
          const brand=(await client.query('SELECT id FROM brands WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE',[row.workspace_id,row.brand_id])).rowCount;
          const current=(await client.query('SELECT * FROM instagram_connections WHERE id=$1 FOR UPDATE',[row.id])).rows[0];
          if(!brand||!current||current.state!=='connected'||current.version!==row.version||current.token_ciphertext!==row.token_ciphertext||current.active_attempt_id)return false;
          if(definitive&&row.account_id)await revokeInstagramAuthority(client,row.workspace_id,row.brand_id,row.account_id,now);
          if(result)await client.query("UPDATE instagram_connections SET username=$2,account_type=$3,token_ciphertext=$4,token_expires_at=$5,checked_at=$6,last_error=NULL,retry_at=NULL,version=version+1,updated_at=$6 WHERE id=$1",[row.id,result.username,result.accountType,this.vault!.seal(this.context(row),result.credential),result.expiresAt,now]);
          else await client.query("UPDATE instagram_connections SET state=CASE WHEN $2 THEN 'reconnect_required' ELSE state END,token_ciphertext=CASE WHEN $2 THEN NULL ELSE token_ciphertext END,last_error=$3,retry_at=$4,version=version+1,updated_at=$5 WHERE id=$1",[row.id,definitive,definitive?'reconnect_required':'refresh_retry_required',new Date(now.getTime()+900000),now]);
          await client.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'system',$2,$2,$3,'instagram.connection_maintenance',$4,$5)",[randomUUID(),row.workspace_id,row.brand_id,row.id,JSON.stringify({refreshed:Boolean(result),attention:!result})]);return true;
        });
        if(!applied)summary.deferred++;else if(result)summary.refreshed++;else summary.attention++;
      }catch{summary.attention++;}
      finally{try{if(acquired)await lock.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[`sosiolab:instagram-refresh:${initial.id}`]);}finally{lock.release();}}
    }
    return summary;
  }

}
