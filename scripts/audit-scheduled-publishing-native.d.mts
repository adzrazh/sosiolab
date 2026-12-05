interface AuditPool {query(sql:string,params?:unknown[]):Promise<{rows:Record<string,unknown>[]}>;end():Promise<void>}
export interface AuditError {phase:string;code:string;reason:string}
interface Control {workspace_id:string;resource_id:string|null;paused:boolean;version:number;updated_at:Date;emergency_stop?:boolean}
export interface NativeScheduledAudit {
 checked_at:string;completed:boolean;read_only:boolean;provider_requests:0;brand_id:string|null;workspace_id:string;schema:string|null;errors:AuditError[];
 instagram:{configured?:boolean;runtime_enabled?:boolean;accounts:Record<string,unknown>[]};threads:{accounts:Record<string,unknown>[]};operations:Record<string,unknown>[];
 controls:Record<'workspace'|'brand'|'account',Control[]>;
 accounts:{id:string;provider:string;display_name:string;publishing_paused:boolean;binding_version:number;provider_account_id:string}[];
 deliveries:{provider:string;account_id:string;status:string;reason:string|null;count:number;overdue:number;first_at:Date;last_at:Date}[];
 recent:{provider:string;account_id:string;last_published_at:Date}[];
 actions:{action:string;target_id:string;created_at:Date;scope:string|null;paused:string|null}[];
}
export function auditFailure(error:unknown,phase:string):AuditError;
export function auditScheduledPublishing(pool:AuditPool,root:string,configuration:{workspaceId?:string;instagram?:{clientId:string};instagramPublishingEnabled?:boolean}):Promise<NativeScheduledAudit>;
export function runScheduledAudit(root:string,env:Record<string,string|undefined>,makePool?:(url:string)=>AuditPool):Promise<NativeScheduledAudit|{checked_at:string;completed:false;read_only:boolean;provider_requests:0;schema:null;errors:AuditError[]}>;
