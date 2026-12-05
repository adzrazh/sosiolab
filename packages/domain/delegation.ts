import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../database/index.js';
import { DomainError, type Principal } from './index.js';
import { assertOwner, assertOwnerBrand, requireResourceId } from './access.js';
import { AI_AUDIENCES, DELEGATED_CAPABILITIES, type AccessGrantDTO, type AIPrincipalDTO, type CredentialAudience, type CredentialDTO, type DelegatedCapability, type GrantAccountDTO } from './delegation-types.js';
export * from './delegation-types.js';

type Row = Record<string,unknown>;
const invalid=(message='Data delegasi tidak valid.')=>new DomainError(422,'delegation_invalid',message);
const missing=()=>new DomainError(404,'not_found','Delegasi tidak ditemukan.');
const changed=()=>new DomainError(409,'revision_changed','Versi delegasi berubah. Muat ulang sebelum menyimpan.');
const iso=(value:unknown)=>(value as Date).toISOString();
const nullableISO=(value:unknown)=>value?iso(value):null;
function object(input:unknown,keys:string[]):Row {
  if(!input || typeof input!=='object' || Array.isArray(input))throw invalid();
  const value=input as Row;if(Object.keys(value).some(key=>!keys.includes(key)))throw invalid('Field delegasi tidak didukung.');return value;
}
function expected(value:unknown):number {if(!Number.isSafeInteger(value)||Number(value)<1)throw invalid('expected_version diperlukan.');return Number(value);}
function expiry(value:unknown):Date {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}T/.test(value))throw invalid('Expiry memerlukan waktu ISO dengan zona waktu.');
  if(!/(?:Z|[+-]\d{2}:\d{2})$/.test(value))throw invalid('Expiry memerlukan zona waktu.');
  const date=new Date(value);const duration=date.getTime()-Date.now();
  if(!Number.isFinite(date.getTime()) || duration<=0 || duration>366*86400000)throw invalid('Expiry harus di masa depan, maksimum 366 hari.');return date;
}
function capabilities(value:unknown):DelegatedCapability[] {
  if(!Array.isArray(value)||value.length>DELEGATED_CAPABILITIES.length||value.some(item=>!DELEGATED_CAPABILITIES.includes(item as DelegatedCapability)))throw invalid('Capability tidak didukung.');
  if(new Set(value).size!==value.length)throw invalid('Capability tidak boleh berulang.');return [...value].sort() as DelegatedCapability[];
}
function accountIds(value:unknown):string[] {
  if(!Array.isArray(value)||value.length>100)throw invalid('Account allowlist wajib berupa daftar maksimum 100 akun.');
  for(const id of value)requireResourceId(id);if(new Set(value).size!==value.length)throw invalid('Akun tidak boleh berulang.');return [...value].sort() as string[];
}
function principalDTO(row:Row):AIPrincipalDTO {return {id:String(row.id),workspace_id:String(row.workspace_id),owner_user_id:String(row.owner_user_id),display_name:String(row.display_name),state:row.state as AIPrincipalDTO['state'],disabled_at:nullableISO(row.disabled_at),version:Number(row.version),created_at:iso(row.created_at),updated_at:iso(row.updated_at)};}
function credentialDTO(row:Row):CredentialDTO {return {id:String(row.id),principal_id:String(row.principal_id),audiences:row.audiences as CredentialAudience[],expires_at:iso(row.expires_at),revoked_at:nullableISO(row.revoked_at),version:Number(row.version),created_at:iso(row.created_at)};}

export class DelegationService {
  constructor(private readonly pool:Pool){}
  private async audit(client:PoolClient,principal:Principal,action:string,targetId:string,brandId:string|null=null):Promise<void> {
    if(principal.type!=='owner')throw new DomainError(403,'forbidden','Kontrol delegasi memerlukan owner.');
    await client.query('INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),'owner',principal.userId,principal.workspaceId,brandId,action,targetId]);
  }
  /** Same workspace/brand ordering as scheduler writes, before mutable controls. */
  private async lockControls(client:PoolClient,principal:Principal):Promise<void> {
    await assertOwner(client,principal,true);
    await client.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[principal.workspaceId]);
    await client.query('SELECT id FROM brands WHERE workspace_id=$1 ORDER BY id FOR UPDATE',[principal.workspaceId]);
  }
  private async principalRow(client:Pool|PoolClient,principal:Principal,id:string,lock=false):Promise<Row> {
    requireResourceId(id);
    const result=await client.query(`SELECT * FROM ai_principals WHERE workspace_id=$1 AND id=$2 ${lock?'FOR UPDATE':''}`,[principal.workspaceId,id]);
    if(!result.rows[0])throw missing();return result.rows[0] as Row;
  }
  private async grantRow(client:Pool|PoolClient,principal:Principal,id:string,lock=false):Promise<Row> {
    requireResourceId(id);
    const result=await client.query(`SELECT * FROM internal_access_grants WHERE workspace_id=$1 AND id=$2 ${lock?'FOR UPDATE':''}`,[principal.workspaceId,id]);
    if(!result.rows[0])throw missing();return result.rows[0] as Row;
  }
  private async grantDTO(client:Pool|PoolClient,row:Row):Promise<AccessGrantDTO> {
    const accounts=await client.query<GrantAccountDTO>('SELECT account_id,provider,provider_account_id,binding_version FROM internal_access_grant_accounts WHERE grant_id=$1 ORDER BY account_id',[row.id]);
    return {id:String(row.id),workspace_id:String(row.workspace_id),principal_id:String(row.principal_id),brand_id:String(row.brand_id),capabilities:row.capabilities as DelegatedCapability[],accounts:accounts.rows,version:Number(row.version),enabled_at:nullableISO(row.enabled_at),expires_at:iso(row.expires_at),revoked_at:nullableISO(row.revoked_at),created_at:iso(row.created_at),updated_at:iso(row.updated_at)};
  }
  private async bindAccounts(client:PoolClient,principal:Principal,grant:Row,ids:string[]):Promise<void> {
    for(const id of ids){
      const result=await client.query('SELECT id,provider,provider_account_id,binding_version FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 FOR SHARE',[principal.workspaceId,grant.brand_id,id]);
      const row=result.rows[0];if(!row)throw invalid('Akun harus berasal dari brand grant yang sama.');
      await client.query('INSERT INTO internal_access_grant_accounts(workspace_id,brand_id,principal_id,grant_id,account_id,provider,provider_account_id,binding_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[principal.workspaceId,grant.brand_id,grant.principal_id,grant.id,id,row.provider,row.provider_account_id,row.binding_version]);
    }
  }
  async listPrincipals(principal:Principal):Promise<AIPrincipalDTO[]> {
    await assertOwner(this.pool,principal);
    return (await this.pool.query('SELECT * FROM ai_principals WHERE workspace_id=$1 ORDER BY created_at,id',[principal.workspaceId])).rows.map(principalDTO);
  }
  async createPrincipal(principal:Principal,input:unknown):Promise<AIPrincipalDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['display_name']);
    // eslint-disable-next-line no-control-regex
    if(typeof data.display_name!=='string'||!data.display_name.trim()||data.display_name.trim().length>100||/[\u0000-\u001f\u007f]/u.test(data.display_name))throw invalid('Nama principal wajib 1–100 karakter.');
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);if(principal.type!=='owner')throw missing();
      const result=await client.query('INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name) VALUES($1,$2,$3,$4) RETURNING *',[randomUUID(),principal.workspaceId,principal.userId,(data.display_name as string).trim()]);
      await this.audit(client,principal,'delegation.principal_created',result.rows[0].id);return principalDTO(result.rows[0]);
    });
  }
  async setPrincipalState(principal:Principal,id:string,input:unknown):Promise<AIPrincipalDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['expected_version','state']);const version=expected(data.expected_version);
    if(!['active','inactive'].includes(data.state as string))throw invalid('State principal tidak didukung.');
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);const row=await this.principalRow(client,principal,id,true);if(row.version!==version)throw changed();
      const result=await client.query('UPDATE ai_principals SET state=$1,disabled_at=$2,version=version+1,updated_at=now() WHERE id=$3 RETURNING *',[data.state,data.state==='inactive'?new Date():null,id]);
      await this.audit(client,principal,data.state==='active'?'delegation.principal_activated':'delegation.principal_disabled',id);return principalDTO(result.rows[0]);
    });
  }
  async listGrants(principal:Principal,principalId?:string):Promise<AccessGrantDTO[]> {
    await assertOwner(this.pool,principal);if(principalId)await this.principalRow(this.pool,principal,principalId);
    const result=await this.pool.query(`SELECT * FROM internal_access_grants WHERE workspace_id=$1 ${principalId?'AND principal_id=$2':''} ORDER BY created_at,id`,principalId?[principal.workspaceId,principalId]:[principal.workspaceId]);
    return Promise.all(result.rows.map(row=>this.grantDTO(this.pool,row)));
  }
  async createGrant(principal:Principal,input:unknown):Promise<AccessGrantDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['principal_id','brand_id','capabilities','account_ids','expires_at']);
    requireResourceId(data.principal_id);requireResourceId(data.brand_id);const caps=capabilities(data.capabilities),ids=accountIds(data.account_ids),expires=expiry(data.expires_at);
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);await assertOwnerBrand(client,principal,data.brand_id as string);await this.principalRow(client,principal,data.principal_id as string,true);
      if(principal.type!=='owner')throw missing();
      const result=await client.query('INSERT INTO internal_access_grants(id,workspace_id,principal_id,brand_id,capabilities,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[randomUUID(),principal.workspaceId,data.principal_id,data.brand_id,caps,principal.userId,expires]);
      const row=result.rows[0];await this.bindAccounts(client,principal,row,ids);await this.audit(client,principal,'delegation.grant_created',row.id,row.brand_id);return this.grantDTO(client,row);
    });
  }
  async updateGrant(principal:Principal,id:string,input:unknown):Promise<AccessGrantDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['expected_version','capabilities','account_ids','expires_at']);
    const version=expected(data.expected_version),caps=capabilities(data.capabilities),ids=accountIds(data.account_ids),expires=expiry(data.expires_at);
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);const row=await this.grantRow(client,principal,id,true);if(row.version!==version)throw changed();if(row.revoked_at)throw invalid('Grant revoked tidak dapat diubah.');
      const result=await client.query('UPDATE internal_access_grants SET capabilities=$1,expires_at=$2,enabled_at=NULL,version=version+1,updated_at=now() WHERE id=$3 RETURNING *',[caps,expires,id]);
      await client.query('DELETE FROM internal_access_grant_accounts WHERE grant_id=$1',[id]);await this.bindAccounts(client,principal,result.rows[0],ids);
      await this.audit(client,principal,'delegation.grant_updated',id,String(row.brand_id));return this.grantDTO(client,result.rows[0]);
    });
  }
  async setGrantEnabled(principal:Principal,id:string,input:unknown):Promise<AccessGrantDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['expected_version','enabled']);const version=expected(data.expected_version);if(typeof data.enabled!=='boolean')throw invalid('enabled wajib boolean.');
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);const row=await this.grantRow(client,principal,id,true);if(row.version!==version)throw changed();if(row.revoked_at)throw invalid('Grant revoked tidak dapat diaktifkan.');
      if(data.enabled){await assertOwnerBrand(client,principal,String(row.brand_id));const p=await this.principalRow(client,principal,String(row.principal_id));if(p.state!=='active'||p.disabled_at)throw invalid('Aktifkan principal terlebih dahulu.');if((row.expires_at as Date).getTime()<=Date.now())throw invalid('Grant sudah expired.');}
      const result=await client.query('UPDATE internal_access_grants SET enabled_at=$1,version=version+1,updated_at=now() WHERE id=$2 RETURNING *',[data.enabled?new Date():null,id]);
      await this.audit(client,principal,data.enabled?'delegation.grant_enabled':'delegation.grant_disabled',id,String(row.brand_id));return this.grantDTO(client,result.rows[0]);
    });
  }
  async revokeGrant(principal:Principal,id:string,input:unknown):Promise<AccessGrantDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['expected_version']);const version=expected(data.expected_version);
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);const row=await this.grantRow(client,principal,id,true);if(row.version!==version)throw changed();if(row.revoked_at)return this.grantDTO(client,row);
      const result=await client.query('UPDATE internal_access_grants SET revoked_at=now(),enabled_at=NULL,version=version+1,updated_at=now() WHERE id=$1 RETURNING *',[id]);
      await this.audit(client,principal,'delegation.grant_revoked',id,String(row.brand_id));return this.grantDTO(client,result.rows[0]);
    });
  }
  async listCredentials(principal:Principal,principalId?:string):Promise<CredentialDTO[]> {
    await assertOwner(this.pool,principal);if(principalId)await this.principalRow(this.pool,principal,principalId);
    return (await this.pool.query(`SELECT id,principal_id,audiences,expires_at,revoked_at,version,created_at FROM ai_credentials WHERE workspace_id=$1 ${principalId?'AND principal_id=$2':''} ORDER BY created_at,id`,principalId?[principal.workspaceId,principalId]:[principal.workspaceId])).rows.map(credentialDTO);
  }
  /** Internal local CLI only: never expose this method via UI or MCP tools. */
  async issueCredential(principal:Principal,principalId:string,input:unknown):Promise<CredentialDTO & {token:string}> {
    await assertOwner(this.pool,principal);const data=object(input,['expires_at','audiences']);const expires=expiry(data.expires_at);const audiences=data.audiences??[...AI_AUDIENCES];
    if(!Array.isArray(audiences)||!audiences.length||audiences.length>AI_AUDIENCES.length||new Set(audiences).size!==audiences.length||audiences.some(a=>!AI_AUDIENCES.includes(a as CredentialAudience)))throw invalid('Audience credential tidak didukung.');
    const token=`slai_${randomBytes(32).toString('base64url')}`,tokenHash=createHash('sha256').update(token).digest('hex');
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);await this.principalRow(client,principal,principalId,true);if(principal.type!=='owner')throw missing();
      const result=await client.query('INSERT INTO ai_credentials(id,workspace_id,principal_id,token_hash,audiences,expires_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,principal_id,audiences,expires_at,revoked_at,version,created_at',[randomUUID(),principal.workspaceId,principalId,tokenHash,audiences,expires,principal.userId]);
      await this.audit(client,principal,'delegation.credential_issued',result.rows[0].id);return {...credentialDTO(result.rows[0]),token};
    });
  }
  async revokeCredential(principal:Principal,id:string,input:unknown):Promise<CredentialDTO> {
    await assertOwner(this.pool,principal);const data=object(input,['expected_version']);const version=expected(data.expected_version);requireResourceId(id);
    return transaction(this.pool,async client=>{
      await this.lockControls(client,principal);const result=await client.query('SELECT id,principal_id,audiences,expires_at,revoked_at,version,created_at FROM ai_credentials WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[principal.workspaceId,id]);
      const row=result.rows[0];if(!row)throw missing();if(row.version!==version)throw changed();if(row.revoked_at)return credentialDTO(row);
      const updated=await client.query('UPDATE ai_credentials SET revoked_at=now(),version=version+1 WHERE id=$1 RETURNING id,principal_id,audiences,expires_at,revoked_at,version,created_at',[id]);
      await this.audit(client,principal,'delegation.credential_revoked',id);return credentialDTO(updated.rows[0]);
    });
  }
  async authenticateCredential(token:unknown,audience:CredentialAudience):Promise<Extract<Principal,{type:'ai'}>> {
    const denied=()=>new DomainError(401,'credential_invalid','Credential AI tidak valid atau tidak aktif.');
    if(typeof token!=='string'||!/^slai_[A-Za-z0-9_-]{43}$/.test(token)||!AI_AUDIENCES.includes(audience))throw denied();
    const hash=createHash('sha256').update(token).digest('hex');
    const result=await this.pool.query<{id:string;workspace_id:string;principal_id:string}>(`SELECT c.id,c.workspace_id,c.principal_id FROM ai_credentials c
      JOIN ai_principals p ON p.workspace_id=c.workspace_id AND p.id=c.principal_id
      JOIN memberships m ON m.workspace_id=p.workspace_id AND m.user_id=p.owner_user_id AND m.role='owner'
      JOIN users u ON u.id=m.user_id AND u.disabled_at IS NULL
      WHERE c.token_hash=$1 AND $2=ANY(c.audiences) AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
        AND p.state='active' AND p.disabled_at IS NULL`,[hash,audience]);
    const row=result.rows[0];if(!row)throw denied();return {type:'ai',principalId:row.principal_id,workspaceId:row.workspace_id,credentialId:row.id};
  }
}
