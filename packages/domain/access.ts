import type { Pool, PoolClient } from 'pg';
import { DomainError, type Principal } from './index.js';
import { DELEGATED_CAPABILITIES, type DelegatedCapability } from './delegation-types.js';

export type QueryClient = Pool | PoolClient;
export const resourceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireResourceId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !resourceIdPattern.test(value)) throw new DomainError(404, 'not_found', 'Resource tidak ditemukan.');
}

export async function assertOwner(client: QueryClient, principal: Principal, lock = false): Promise<void> {
  if (principal.type !== 'owner') throw new DomainError(403, 'forbidden', 'Akses editorial memerlukan owner.');
  requireResourceId(principal.userId);
  requireResourceId(principal.workspaceId);
  const result = await client.query(`SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id
    WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.role='owner' AND u.disabled_at IS NULL
    ${lock ? 'FOR SHARE OF m,u' : ''}`, [principal.userId, principal.workspaceId]);
  if (!result.rowCount) throw new DomainError(403, 'forbidden', 'Akses tidak diizinkan.');
}

export async function assertOwnerBrand(client: QueryClient, principal: Principal, brandId: string, lock = false): Promise<void> {
  await assertOwner(client, principal, lock);
  requireResourceId(brandId);
  const result = await client.query(`SELECT id FROM brands WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [brandId, principal.workspaceId]);
  if (!result.rowCount) throw new DomainError(404, 'not_found', 'Brand aktif tidak ditemukan.');
}

export interface AccessContext { ownerId:string; grantId:string|null; grantVersion:number|null; credentialId:string|null }
export interface AIAuthorizationOptions { accountId?:string; grantId?:string; grantVersion?:number; lock?:boolean }
const denied = () => new DomainError(403,'delegation_denied','Delegasi AI tidak aktif atau tidak mencakup aksi ini.');

/** Trusted principals originate from session/credential auth, never request JSON. */
export async function authorizeAI(client:QueryClient,principal:Principal,brandId:string,capability:DelegatedCapability,options:AIAuthorizationOptions={}):Promise<AccessContext> {
  if(principal.type!=='ai' || !DELEGATED_CAPABILITIES.includes(capability))throw denied();
  requireResourceId(principal.workspaceId);requireResourceId(principal.principalId);requireResourceId(brandId);
  if(options.accountId)requireResourceId(options.accountId);
  if(options.grantId)requireResourceId(options.grantId);
  const brand=await client.query(`SELECT id FROM brands WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL ${options.lock?'FOR UPDATE':''}`,[brandId,principal.workspaceId]);
  if(!brand.rowCount)throw new DomainError(404,'not_found','Brand aktif tidak ditemukan.');
  const values:unknown[]=[principal.workspaceId,principal.principalId,brandId,capability];
  let condition='';
  if(options.grantId){values.push(options.grantId);condition+=` AND g.id=$${values.length}`;}
  if(options.grantVersion!==undefined){values.push(options.grantVersion);condition+=` AND g.version=$${values.length}`;}
  if(options.accountId){
    values.push(options.accountId);
    condition+=` AND EXISTS(SELECT 1 FROM internal_access_grant_accounts ga JOIN social_accounts a
      ON a.workspace_id=ga.workspace_id AND a.brand_id=ga.brand_id AND a.id=ga.account_id
      AND a.provider=ga.provider AND a.provider_account_id=ga.provider_account_id AND a.binding_version=ga.binding_version
      WHERE ga.grant_id=g.id AND ga.account_id=$${values.length})`;
  }
  const result=await client.query<{owner_user_id:string;id:string;version:number}>(`SELECT p.owner_user_id,g.id,g.version FROM ai_principals p
    JOIN memberships m ON m.workspace_id=p.workspace_id AND m.user_id=p.owner_user_id AND m.role='owner'
    JOIN users u ON u.id=m.user_id AND u.disabled_at IS NULL
    JOIN internal_access_grants g ON g.workspace_id=p.workspace_id AND g.principal_id=p.id
    WHERE p.workspace_id=$1 AND p.id=$2 AND p.state='active' AND p.disabled_at IS NULL
      AND g.brand_id=$3 AND $4=ANY(g.capabilities) AND g.enabled_at<=clock_timestamp() AND g.revoked_at IS NULL
      AND g.expires_at>clock_timestamp() ${condition} ORDER BY g.created_at,g.id LIMIT 1 ${options.lock?'FOR SHARE OF p,g,m,u':''}`,values);
  const row=result.rows[0];if(!row)throw denied();
  if(principal.credentialId){
    requireResourceId(principal.credentialId);
    const credential=await client.query(`SELECT id FROM ai_credentials WHERE id=$1 AND workspace_id=$2 AND principal_id=$3
      AND revoked_at IS NULL AND expires_at>clock_timestamp() ${options.lock?'FOR SHARE':''}`,[principal.credentialId,principal.workspaceId,principal.principalId]);
    if(!credential.rowCount)throw denied();
  }
  return {ownerId:row.owner_user_id,grantId:row.id,grantVersion:row.version,credentialId:principal.credentialId??null};
}

export async function authorizeBrand(client:QueryClient,principal:Principal,brandId:string,capability:DelegatedCapability,lock=false):Promise<AccessContext> {
  if(principal.type==='ai')return authorizeAI(client,principal,brandId,capability,{lock});
  await assertOwnerBrand(client,principal,brandId,lock);
  return {ownerId:principal.userId,grantId:null,grantVersion:null,credentialId:null};
}

export async function authorizeAccount(client:QueryClient,principal:Principal,brandId:string,accountId:string,capability:DelegatedCapability,lock=false):Promise<AccessContext> {
  requireResourceId(accountId);
  const context=principal.type==='ai'?await authorizeAI(client,principal,brandId,capability,{accountId,lock}):await authorizeBrand(client,principal,brandId,capability,lock);
  const account=await client.query(`SELECT id FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3 ${lock?'FOR SHARE':''}`,[principal.workspaceId,brandId,accountId]);
  if(!account.rowCount)throw new DomainError(404,'not_found','Akun tidak ditemukan.');
  return context;
}

export async function requireCapability(client:QueryClient,principal:Principal,brandId:string,capability:DelegatedCapability,options:{accountId?:string;lock?:boolean}={}):Promise<AccessContext> {
  return options.accountId?authorizeAccount(client,principal,brandId,options.accountId,capability,options.lock):authorizeBrand(client,principal,brandId,capability,options.lock);
}

export async function accessibleBrandIds(client:QueryClient,principal:Principal,capability:DelegatedCapability):Promise<string[]> {
  if(principal.type==='owner'){
    await assertOwner(client,principal);
    return (await client.query<{id:string}>('SELECT id FROM brands WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY id',[principal.workspaceId])).rows.map(row=>row.id);
  }
  requireResourceId(principal.workspaceId);requireResourceId(principal.principalId);
  const identity=await client.query(`SELECT 1 FROM ai_principals p JOIN memberships m ON m.workspace_id=p.workspace_id AND m.user_id=p.owner_user_id AND m.role='owner'
    JOIN users u ON u.id=m.user_id AND u.disabled_at IS NULL WHERE p.workspace_id=$1 AND p.id=$2 AND p.state='active' AND p.disabled_at IS NULL`,[principal.workspaceId,principal.principalId]);
  if(!identity.rowCount)throw denied();
  if(principal.credentialId){
    requireResourceId(principal.credentialId);
    const credential=await client.query('SELECT 1 FROM ai_credentials WHERE id=$1 AND workspace_id=$2 AND principal_id=$3 AND revoked_at IS NULL AND expires_at>clock_timestamp()',[principal.credentialId,principal.workspaceId,principal.principalId]);
    if(!credential.rowCount)throw denied();
  }
  return (await client.query<{brand_id:string}>(`SELECT DISTINCT g.brand_id FROM internal_access_grants g JOIN brands b ON b.workspace_id=g.workspace_id AND b.id=g.brand_id AND b.archived_at IS NULL
    WHERE g.workspace_id=$1 AND g.principal_id=$2 AND $3=ANY(g.capabilities) AND g.enabled_at<=clock_timestamp() AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp() ORDER BY g.brand_id`,[principal.workspaceId,principal.principalId,capability])).rows.map(row=>row.brand_id);
}
