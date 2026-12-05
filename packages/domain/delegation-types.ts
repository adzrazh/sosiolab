export const MCP_AUDIENCE = 'sosiolab:local-mcp';
export const UPLOAD_AUDIENCE = 'sosiolab:local-upload';
export const AI_AUDIENCES = [MCP_AUDIENCE, UPLOAD_AUDIENCE] as const;
export type CredentialAudience = typeof AI_AUDIENCES[number];
export const DELEGATED_CAPABILITIES = ['brand:read','content:read','content:write','media:read','media:write','calendar:read','account:read','schedule:approved','delivery:read','delivery:cancel'] as const;
export type DelegatedCapability = typeof DELEGATED_CAPABILITIES[number];
export interface AIPrincipalDTO { id:string; workspace_id:string; owner_user_id:string; display_name:string; state:'inactive'|'active'; disabled_at:string|null; version:number; created_at:string; updated_at:string }
export interface GrantAccountDTO { account_id:string; provider:'threads'|'instagram'|'facebook'; provider_account_id:string; binding_version:number }
export interface AccessGrantDTO { id:string; workspace_id:string; principal_id:string; brand_id:string; capabilities:DelegatedCapability[]; accounts:GrantAccountDTO[]; version:number; enabled_at:string|null; expires_at:string; revoked_at:string|null; created_at:string; updated_at:string }
export interface CredentialDTO { id:string; principal_id:string; audiences:CredentialAudience[]; expires_at:string; revoked_at:string|null; version:number; created_at:string }
export interface CreatePrincipalInput { display_name:string }
export interface SetPrincipalStateInput { expected_version:number; state:'inactive'|'active' }
export interface CreateGrantInput { principal_id:string; brand_id:string; capabilities:DelegatedCapability[]; account_ids:string[]; expires_at:string }
export interface UpdateGrantInput { expected_version:number; capabilities:DelegatedCapability[]; account_ids:string[]; expires_at:string }
export interface SetGrantEnabledInput { expected_version:number; enabled:boolean }
export interface VersionInput { expected_version:number }
export interface IssueCredentialInput { expires_at:string; audiences?:CredentialAudience[] }
