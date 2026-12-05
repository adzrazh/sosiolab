export const THREADS_SCOPES=['threads_basic','threads_content_publish'] as const;
export type ConnectionState='authorization_pending'|'awaiting_confirmation'|'limited'|'connected'|'disconnected'|'reconnect_required'|'failed';
export type ConnectionScenario='success'|'missing_scope'|'denied'|'exchange_timeout'|'other_identity';
export interface ConnectionAttemptDTO {id:string;connection_id:string;brand_id:string;expires_at:string;mode:'simulation'|'live'}
export interface ConnectionIdentityDTO {provider_account_id:string|null;display_name:string|null;username:string|null;granted_scopes:string[];missing_scopes:string[];token_expires_at:string|null}
export interface ConnectionDTO extends ConnectionIdentityDTO {id:string;brand_id:string;provider:'threads';state:ConnectionState;mode:'simulation'|'live';is_mock:boolean;publishing_paused:boolean;account_id:string|null;version:number;checked_at:string|null;created_at:string;updated_at:string;active_attempt_id:string|null;candidate:ConnectionIdentityDTO|null;reason:string|null;refresh: {ready:boolean;available_at:string|null;reason:'ready'|'reconnect_required'|'too_soon'|'expired'|'retry_later'}|null}
