import type {Pool} from 'pg';
export function schemaState(pool:Pool,root:string):Promise<number>;
export function snapshot(pool:Pool):Promise<{immutable_sha256:string;tables:number}>;
export function quiet(pool:Pool):Promise<{inflight:number;leased:number;due10:number;ready:boolean}>;
