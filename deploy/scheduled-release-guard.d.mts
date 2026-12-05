import type {Pool} from 'pg';
export interface ReleaseSnapshot {checked_at:string;read_only:true;schema:number;immutable_sha256:string;hashes:Record<string,string>;inflight:number;due60:number;overdue:number;needs_review:number;next_due_at:Date|null;states:{provider:string;status:string;count:number}[];attempts:number;deliveries:number}
export function schemaState(pool:Pick<Pool,'query'>,root:string):Promise<number>;
export function snapshot(pool:Pool,root:string):Promise<ReleaseSnapshot>;
export function migrateScheduled(pool:Pool,root:string):Promise<{schema:number;migrated:true}>;
export function receiptReady(pool:Pool,report:{encrypted_files:Record<string,string>;created_at:string}):Promise<{receipt:true}>;
export function freshWorkers(pool:Pool,since:string):Promise<{ready:boolean;workers:{provider:string;heartbeat:Date}[]}>;
export function effectiveAccounts(pool:Pool,scope:{workspace_id:string;brand_id:string}):Promise<{id:string;provider:string;legacy_paused:boolean;manually_paused:boolean;owner_schedule_authorized:boolean}[]>;
