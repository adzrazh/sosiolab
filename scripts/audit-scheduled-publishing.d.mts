import type {Pool} from 'pg';
import type {InstagramOperationsDTO} from '../packages/domain/instagram-operations.js';
import type {ThreadsOperations} from '../packages/domain/threads-operations.js';

interface Control {workspace_id:string;resource_id:string|null;paused:boolean;version:number;updated_at:Date;emergency_stop?:boolean}
export interface ScheduledPublishingAudit {
 checked_at:string;read_only:true;provider_requests:0;brand_id:string;workspace_id:string;schema:string;
 instagram:InstagramOperationsDTO;threads:Awaited<ReturnType<ThreadsOperations['status']>>;
 controls:Record<'workspace'|'brand'|'account',Control[]>;
 accounts:{id:string;provider:string;publishing_paused:boolean;binding_version:number}[];
 deliveries:{provider:string;account_id:string;status:string;reason:string|null;count:number;overdue:number;first_at:Date;last_at:Date}[];
 recent:{provider:string;account_id:string;last_published_at:Date}[];
 actions:{action:string;target_id:string;created_at:Date;scope:string|null;paused:string|null}[];
}
export function auditScheduledPublishing(pool:Pool,root:string,configuration:{instagram?:{clientId:string};instagramPublishingEnabled?:boolean}):Promise<ScheduledPublishingAudit>;
