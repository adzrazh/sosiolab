import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {transaction} from '../database/index.js';
import {DomainError,type Principal} from './index.js';
import {assertOwner,assertOwnerBrand,requireResourceId} from './access.js';
import {TokenVaultError,type TokenVault,type TokenContext} from '../security/token-vault.js';
import {FACEBOOK_SCOPES,FacebookOAuthError,type FacebookGateway,type FacebookLoginOptions,type FacebookPageIdentity} from '../providers/facebook-oauth.js';

export interface FacebookPageDTO {id:string;provider_account_id:string;page_name:string;granted_scopes:string[];missing_scopes:string[];tasks:string[];can_create_content:boolean;access_valid_until:string}
export interface FacebookConnectionDTO {id:string;brand_id:string;provider:'facebook';state:string;account_id:string|null;provider_account_id:string|null;page_name:string|null;granted_scopes:string[];tasks:string[];version:number;publishing_paused:true;checked_at:string|null;access_valid_until:string|null;review_expires_at:string|null;reason:string|null;candidates:FacebookPageDTO[]}
type Row=Record<string,unknown>;
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const iso=(v:unknown)=>v?(v as Date).toISOString():null;
const missing=()=>new DomainError(404,'not_found','Koneksi Facebook tidak ditemukan.');
const conflict=()=>new DomainError(409,'connection_changed','Koneksi berubah. Muat data terbaru sebelum melanjutkan.');
function body(input:unknown,allowed:string[]):Row{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw new DomainError(422,'payload_invalid','Data koneksi tidak valid.');return input as Row;}
function session(v:string){if(!/^[a-f0-9]{64}$/.test(v))throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');}
function key(v:string){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(v))throw new DomainError(400,'idempotency_key_required','Kunci permintaan diperlukan.');}
const ready=(p:FacebookPageIdentity)=>FACEBOOK_SCOPES.every(s=>p.scopes.includes(s))&&p.tasks.includes('CREATE_CONTENT');
export class FacebookConnectionService {
  constructor(private readonly pool:Pool,private readonly vault?:TokenVault,private readonly options:{gateway?:FacebookGateway;now?:()=>Date}={}){}
  private now(){return this.options.now?.()??new Date();}
  private gateway(){if(!this.vault||!this.options.gateway)throw new DomainError(503,'facebook_not_configured','Koneksi Facebook belum disiapkan oleh pengelola.');return this.options.gateway;}
  private context(row:Row,candidateId?:string):TokenContext{return {workspaceId:row.workspace_id as string,brandId:row.brand_id as string,connectionId:candidateId??row.id as string,purpose:'facebook_page_access_token'};}
  private async row(c:Pool|PoolClient,p:Principal,id:string,lock=false):Promise<Row>{
    requireResourceId(id);await assertOwner(c,p,lock);
    const initial=(await c.query('SELECT * FROM facebook_connections WHERE workspace_id=$1 AND id=$2',[p.workspaceId,id])).rows[0];if(!initial)throw missing();
    if(!lock)return initial;
    await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);await c.query('SELECT id FROM brands WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[p.workspaceId,initial.brand_id]);
    return (await c.query('SELECT * FROM facebook_connections WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[p.workspaceId,id])).rows[0];
  }
  private async dto(c:Pool|PoolClient,row:Row):Promise<FacebookConnectionDTO>{
    let candidates:FacebookPageDTO[]=[],reviewExpiry:string|null=null,state=row.state as string;
    if(row.active_attempt_id){
      const a=(await c.query("SELECT * FROM facebook_oauth_attempts WHERE id=$1 AND status='candidate'",[row.active_attempt_id])).rows[0];
      if(a&&a.review_expires_at>this.now()){
        reviewExpiry=iso(a.review_expires_at);state='awaiting_confirmation';
        candidates=(await c.query('SELECT id,provider_account_id,page_name,granted_scopes,tasks,access_valid_until FROM facebook_page_candidates WHERE attempt_id=$1 AND token_ciphertext IS NOT NULL AND access_valid_until>$2 ORDER BY page_name,id LIMIT 100',[a.id,this.now()])).rows.map(r=>({id:r.id,provider_account_id:r.provider_account_id,page_name:r.page_name,granted_scopes:r.granted_scopes,missing_scopes:FACEBOOK_SCOPES.filter(s=>!r.granted_scopes.includes(s)),tasks:r.tasks,can_create_content:r.tasks.includes('CREATE_CONTENT'),access_valid_until:r.access_valid_until.toISOString()}));
      }else if(a&&state!=='connected')state='reconnect_required';
    }
    if(state==='connected'&&(!row.access_valid_until||(row.access_valid_until as Date)<=this.now()))state='reconnect_required';
    return {id:row.id as string,brand_id:row.brand_id as string,provider:'facebook',state,account_id:row.account_id as string|null,provider_account_id:row.provider_account_id as string|null,page_name:row.page_name as string|null,granted_scopes:row.granted_scopes as string[],tasks:row.tasks as string[],version:Number(row.version),publishing_paused:true,checked_at:iso(row.checked_at),access_valid_until:iso(row.access_valid_until),review_expires_at:reviewExpiry,reason:row.last_error as string|null,candidates};
  }
  private async audit(c:PoolClient,p:Principal,row:Row,action:string){await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'owner',$2,$3,$4,$5,$6,$7)",[randomUUID(),p.type==='owner'?p.userId:null,p.workspaceId,row.brand_id,action,row.id,JSON.stringify({provider:'facebook',version:row.version})]);}
  private async clearCandidates(c:PoolClient,id:string){await c.query('UPDATE facebook_page_candidates SET token_ciphertext=NULL WHERE connection_id=$1 AND token_ciphertext IS NOT NULL',[id]);}
  private async pause(c:PoolClient,p:Principal,row:Row){if(row.account_id){await c.query('UPDATE social_accounts SET publishing_paused=true WHERE workspace_id=$1 AND brand_id=$2 AND id=$3',[p.workspaceId,row.brand_id,row.account_id]);await c.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='facebook_connection_changed' WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3 AND invalidated_at IS NULL",[p.workspaceId,row.brand_id,row.account_id]);}}
  async list(p:Principal,brandId?:string){await assertOwner(this.pool,p);if(brandId){requireResourceId(brandId);await assertOwnerBrand(this.pool,p,brandId);}const rows=(await this.pool.query('SELECT * FROM facebook_connections WHERE workspace_id=$1 AND ($2::uuid IS NULL OR brand_id=$2) ORDER BY created_at DESC LIMIT 200',[p.workspaceId,brandId??null])).rows;return Promise.all(rows.map(r=>this.dto(this.pool,r)));}
  async get(p:Principal,id:string){return this.dto(this.pool,await this.row(this.pool,p,id));}
  async start(p:Principal,sessionHash:string,brandId:string,input:unknown,requestKey:string){
    await assertOwner(this.pool,p);session(sessionHash);key(requestKey);this.gateway();
    const data=body(input,['connection_id','business_portfolio']);
    if(data.connection_id!==undefined)requireResourceId(data.connection_id);
    if(data.business_portfolio!==undefined&&typeof data.business_portfolio!=='boolean')throw new DomainError(422,'payload_invalid','Pilihan login Facebook tidak valid.');
    const state=randomBytes(32).toString('base64url'),businessPortfolio=data.business_portfolio===true;
    return transaction(this.pool,async c=>{
      await c.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[p.workspaceId]);await assertOwnerBrand(c,p,brandId,true);const actor=p.type==='owner'?p.userId:'';
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${actor}:facebook.start:${requestKey}`]);
      if((await c.query("SELECT 1 FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation='facebook.start' AND key=$3",[p.workspaceId,actor,requestKey])).rowCount)throw conflict();
      if(Number((await c.query("SELECT 1 FROM facebook_oauth_attempts WHERE workspace_id=$1 AND owner_id=$2 AND status IN('pending','exchanging') AND expires_at>$3",[p.workspaceId,actor,this.now()])).rowCount)>=10)throw new DomainError(429,'connection_attempt_limit','Selesaikan sesi koneksi sebelumnya.');
      await c.query('UPDATE facebook_page_candidates p SET token_ciphertext=NULL FROM facebook_oauth_attempts a WHERE a.id=p.attempt_id AND a.workspace_id=$1 AND (a.review_expires_at<=$2 OR a.status IN(\'failed\',\'superseded\',\'confirmed\')) AND p.token_ciphertext IS NOT NULL',[p.workspaceId,this.now()]);
      let row:Row;if(data.connection_id){row=await this.row(c,p,data.connection_id as string,true);if(row.brand_id!==brandId)throw missing();}else row=(await c.query('INSERT INTO facebook_connections(id,workspace_id,brand_id,created_by) VALUES($1,$2,$3,$4) RETURNING *',[randomUUID(),p.workspaceId,brandId,actor])).rows[0];
      if(row.active_attempt_id)await c.query("UPDATE facebook_oauth_attempts SET status='superseded' WHERE id=$1",[row.active_attempt_id]);await this.clearCandidates(c,row.id as string);
      const attemptId=randomUUID(),expiresAt=new Date(this.now().getTime()+600000);
      await c.query('INSERT INTO facebook_oauth_attempts(id,workspace_id,brand_id,connection_id,owner_id,session_hash,state_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[attemptId,p.workspaceId,brandId,row.id,actor,sessionHash,hash(state),expiresAt]);
      row=(await c.query("UPDATE facebook_connections SET active_attempt_id=$2,state=CASE WHEN state='connected' THEN state ELSE 'authorization_pending' END,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,attemptId])).rows[0];
      await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,'facebook.start',$3,$4,$5)",[p.workspaceId,actor,requestKey,hash(JSON.stringify({brandId,data})),JSON.stringify({id:row.id})]);await this.audit(c,p,row,'facebook.connection_started');
      return {attempt:{id:attemptId,connection_id:row.id as string,brand_id:brandId,expires_at:expiresAt.toISOString()},state,businessPortfolio};
    });
  }
  async pending(p:Principal,sessionHash:string,state:string){
    await assertOwner(this.pool,p);session(sessionHash);if(typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state))throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');
    const a=(await this.pool.query("SELECT a.id,a.connection_id FROM facebook_oauth_attempts a JOIN facebook_connections c ON c.id=a.connection_id AND c.active_attempt_id=a.id WHERE a.workspace_id=$1 AND a.owner_id=$2 AND a.session_hash=$3 AND a.state_hash=$4 AND a.status='pending' AND a.expires_at>$5",[p.workspaceId,p.type==='owner'?p.userId:null,sessionHash,hash(state),this.now()])).rows[0];
    if(!a)throw new DomainError(403,'oauth_state_invalid','Sesi izin tidak valid.');return {id:a.id as string,connectionId:a.connection_id as string};
  }
  async complete(p:Principal,sessionHash:string,attemptId:string,state:string,code:string|null,options:FacebookLoginOptions={}){
    const gateway=this.gateway(),pending=await this.pending(p,sessionHash,state);if(pending.id!==attemptId)throw missing();
    const initial=await transaction(this.pool,async c=>{const row=await this.row(c,p,pending.connectionId,true);await assertOwnerBrand(c,p,row.brand_id as string);const a=(await c.query('SELECT * FROM facebook_oauth_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];if(row.active_attempt_id!==attemptId||a.status!=='pending'||a.consumed_at||a.expires_at<=this.now())throw conflict();await c.query("UPDATE facebook_oauth_attempts SET status='exchanging',consumed_at=$2 WHERE id=$1",[attemptId,this.now()]);return row;});
    let pages:FacebookPageIdentity[]|undefined,businessPermissionMissing=false;
    try{if(code!==null)pages=await gateway.exchange(code,this.now(),options);}
    catch(cause){businessPermissionMissing=cause instanceof FacebookOAuthError&&cause.kind==='business_permission_missing';}
    return transaction(this.pool,async c=>{
      let row=await this.row(c,p,initial.id as string,true);await assertOwnerBrand(c,p,row.brand_id as string);const a=(await c.query('SELECT * FROM facebook_oauth_attempts WHERE id=$1 FOR UPDATE',[attemptId])).rows[0];if(row.active_attempt_id!==attemptId||a.status!=='exchanging')throw conflict();
      const selected=pages?.filter(page=>!row.provider_account_id||page.providerId===row.provider_account_id);
      const reason=businessPermissionMissing?'business_permission_missing':!pages?(code===null?'authorization_denied':'exchange_failed')
        :!selected?.length?(row.provider_account_id?'identity_mismatch':options.businessPortfolio?'no_business_pages':'no_pages')
        :a.expires_at<=this.now()?'session_expired':null;
      if(reason){await c.query("UPDATE facebook_oauth_attempts SET status='failed' WHERE id=$1",[attemptId]);row=(await c.query("UPDATE facebook_connections SET active_attempt_id=NULL,state=CASE WHEN state='connected' THEN state ELSE 'failed' END,last_error=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id,reason])).rows[0];}
      else{
        if(selected!.length>100)throw new DomainError(422,'page_limit','Terlalu banyak Page pada sesi ini.');
        for(const page of selected!){const candidateId=randomUUID();await c.query('INSERT INTO facebook_page_candidates(id,workspace_id,brand_id,connection_id,attempt_id,provider_account_id,page_name,granted_scopes,tasks,token_ciphertext,access_valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[candidateId,p.workspaceId,row.brand_id,row.id,attemptId,page.providerId,page.pageName,page.scopes,page.tasks,this.vault!.seal(this.context(row,candidateId),page.credential),page.expiresAt]);}
        await c.query("UPDATE facebook_oauth_attempts SET status='candidate',review_expires_at=$2 WHERE id=$1",[attemptId,new Date(this.now().getTime()+600000)]);
        row=(await c.query("UPDATE facebook_connections SET state=CASE WHEN state='connected' THEN state ELSE 'awaiting_confirmation' END,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[row.id])).rows[0];
      }
      await this.audit(c,p,row,'facebook.pages_checked');return this.dto(c,row);
    });
  }
  async mutate(p:Principal,id:string,input:unknown,requestKey:string,operation:'confirm'|'check'|'disconnect'){
    await assertOwner(this.pool,p);key(requestKey);const data=body(input,operation==='confirm'?['expected_version','candidate_id','reviewed_identity']:['expected_version']);
    if(!Number.isSafeInteger(data.expected_version)||Number(data.expected_version)<1||operation==='confirm'&&data.reviewed_identity!==true)throw new DomainError(422,'payload_invalid','Tinjauan Page dan versi koneksi diperlukan.');if(operation==='confirm')requireResourceId(data.candidate_id);
    const actor=p.type==='owner'?p.userId:'',op=`facebook.${operation}`,requestHash=hash(JSON.stringify({id,data}));
    const replay=async(c:Pool|PoolClient)=>{const r=(await c.query("SELECT request_hash FROM idempotency_records WHERE workspace_id=$1 AND actor_type='owner' AND actor_id=$2 AND operation=$3 AND key=$4",[p.workspaceId,actor,op,requestKey])).rows[0];if(r&&r.request_hash!==requestHash)throw conflict();return Boolean(r);};
    const initial=await this.row(this.pool,p,id);if(await replay(this.pool))return this.dto(this.pool,initial);if(initial.version!==data.expected_version)throw conflict();
    let checked:FacebookPageIdentity|undefined,definitive=false;
    if(operation!=='disconnect'){
      await assertOwnerBrand(this.pool,p,initial.brand_id as string);const gateway=this.gateway();let sealed:string,pageId:string,candidateId:string|undefined;
      if(operation==='confirm'){
        const a=(await this.pool.query("SELECT p.* FROM facebook_page_candidates p JOIN facebook_oauth_attempts a ON a.id=p.attempt_id WHERE p.id=$1 AND p.workspace_id=$2 AND p.connection_id=$3 AND p.attempt_id=$4 AND a.status='candidate' AND a.review_expires_at>$5 AND p.access_valid_until>$5 AND p.token_ciphertext IS NOT NULL",[data.candidate_id,p.workspaceId,id,initial.active_attempt_id,this.now()])).rows[0];
        if(!a||initial.provider_account_id&&initial.provider_account_id!==a.provider_account_id)throw conflict();pageId=a.provider_account_id;sealed=a.token_ciphertext;candidateId=a.id;
      }else{if(initial.state!=='connected'||!initial.token_ciphertext||initial.active_attempt_id)throw conflict();pageId=initial.provider_account_id as string;sealed=initial.token_ciphertext as string;}
      try{const credential=this.vault!.open(this.context(initial,candidateId),sealed);checked=await gateway.check(pageId,credential,this.now());if(checked.providerId!==pageId||!ready(checked)||checked.expiresAt<=this.now()){checked=undefined;definitive=true;}}catch(error){definitive=error instanceof TokenVaultError||error instanceof FacebookOAuthError&&['authentication','permission','identity_mismatch'].includes(error.kind);}
      if(operation==='confirm'&&!checked)throw new DomainError(409,'facebook_page_not_ready','Akses Page belum dapat diverifikasi. Periksa izin dan login ulang bila diperlukan.');
    }
    return transaction(this.pool,async c=>{
      let row=await this.row(c,p,id,true);await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:${actor}:${op}:${requestKey}`]);if(await replay(c))return this.dto(c,row);if(row.version!==data.expected_version)throw conflict();
      if(operation==='confirm'){
        await assertOwnerBrand(c,p,row.brand_id as string);const a=(await c.query('SELECT * FROM facebook_oauth_attempts WHERE id=$1 FOR UPDATE',[row.active_attempt_id])).rows[0],candidate=(await c.query('SELECT * FROM facebook_page_candidates WHERE id=$1 AND connection_id=$2 AND attempt_id=$3',[data.candidate_id,id,row.active_attempt_id])).rows[0];
        if(!a||a.status!=='candidate'||a.review_expires_at<=this.now()||!candidate?.token_ciphertext||candidate.access_valid_until<=this.now()||candidate.provider_account_id!==checked!.providerId||checked!.expiresAt<=this.now())throw conflict();
        let accountId=row.account_id;
        if(!accountId){await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${p.workspaceId}:facebook.identity:${checked!.providerId}`]);if((await c.query("SELECT 1 FROM social_accounts WHERE workspace_id=$1 AND provider='facebook' AND provider_account_id=$2",[p.workspaceId,checked!.providerId])).rowCount)throw new DomainError(409,'facebook_already_connected','Page sudah dipasangkan ke brand. Gunakan koneksi yang tersimpan untuk login ulang.');accountId=randomUUID();await c.query("INSERT INTO social_accounts(id,workspace_id,brand_id,provider,display_name,provider_account_id,is_mock,publishing_paused,created_by) VALUES($1,$2,$3,'facebook',$4,$5,false,true,$6)",[accountId,p.workspaceId,row.brand_id,checked!.pageName,checked!.providerId,actor]);}
        await this.pause(c,p,row);
        row=(await c.query("UPDATE facebook_connections SET account_id=$2,provider_account_id=$3,page_name=$4,granted_scopes=$5,tasks=$6,token_ciphertext=$7,access_valid_until=$8,checked_at=$9,state='connected',active_attempt_id=NULL,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id,accountId,checked!.providerId,checked!.pageName,checked!.scopes,checked!.tasks,this.vault!.seal(this.context(row),checked!.credential),checked!.expiresAt,this.now()])).rows[0];await c.query("UPDATE facebook_oauth_attempts SET status='confirmed' WHERE id=$1",[a.id]);await this.clearCandidates(c,id);
      }else if(operation==='disconnect'){
        await this.pause(c,p,row);await c.query("UPDATE facebook_oauth_attempts SET status='superseded' WHERE connection_id=$1 AND status IN('pending','exchanging','candidate')",[id]);await this.clearCandidates(c,id);row=(await c.query("UPDATE facebook_connections SET state='disconnected',token_ciphertext=NULL,active_attempt_id=NULL,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id])).rows[0];
      }else{
        await assertOwnerBrand(c,p,row.brand_id as string);if(row.token_ciphertext!==initial.token_ciphertext||row.active_attempt_id)throw conflict();if(definitive)await this.pause(c,p,row);
        if(checked)row=(await c.query('UPDATE facebook_connections SET page_name=$2,granted_scopes=$3,tasks=$4,token_ciphertext=$5,access_valid_until=$6,checked_at=$7,last_error=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *',[id,checked.pageName,checked.scopes,checked.tasks,this.vault!.seal(this.context(row),checked.credential),checked.expiresAt,this.now()])).rows[0];
        else row=(await c.query("UPDATE facebook_connections SET state=CASE WHEN $2 THEN 'reconnect_required' ELSE state END,token_ciphertext=CASE WHEN $2 THEN NULL ELSE token_ciphertext END,last_error=$3,version=version+1,updated_at=now() WHERE id=$1 RETURNING *",[id,definitive,definitive?'reconnect_required':'check_retry_required'])).rows[0];
      }
      await this.audit(c,p,row,op);await c.query("INSERT INTO idempotency_records(workspace_id,actor_type,actor_id,operation,key,request_hash,response) VALUES($1,'owner',$2,$3,$4,$5,$6)",[p.workspaceId,actor,op,requestKey,requestHash,JSON.stringify({id})]);return this.dto(c,row);
    });
  }
}
