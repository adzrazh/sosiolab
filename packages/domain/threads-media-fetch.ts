import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Pool} from 'pg';
import {DomainError} from './index.js';
import type {SchedulerService} from './scheduler.js';
import type {WorkerClaim} from './scheduler-types.js';
import type {ThreadsMediaService,ThreadsPublication} from './threads-media.js';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const absent=()=>new DomainError(404,'not_found','Resource tidak tersedia.');
export class ThreadsMediaFetchService{
 constructor(private readonly pool:Pool,private readonly media:ThreadsMediaService,private readonly scheduler:SchedulerService,private readonly origin:string,private readonly enabled=false){
  const u=new URL(origin);if(u.origin!==origin||u.protocol!=='https:'||u.username||u.password||u.port||/^[\d.]+$/.test(u.hostname)||u.hostname.includes(':')||u.hostname==='localhost'||u.hostname.endsWith('.localhost'))throw new Error('threads_media_origin_invalid');
 }
 private async item(c:Parameters<Parameters<SchedulerService['withPreparationResource']>[1]>[0],assetId:string){
  const plan=c.snapshot.threads_publication as ThreadsPublication|undefined,brand=(c.snapshot.account as {brand_id:string}).brand_id,item=plan?.items.find(i=>i.asset.id===assetId);
  if(!item)throw absent();const actual=await this.media.item(c.client,c.owner,brand,item.asset);if(!isDeepStrictEqual(actual.item,item))throw absent();return actual;
 }
 async issue(claim:WorkerClaim,assetId:string){
  if(!this.enabled||claim.delivery.provider!=='threads')throw absent();const token=randomBytes(32).toString('base64url');
  const result=await this.scheduler.withPreparationResource(claim,async c=>{
   const {item}=await this.item(c,assetId),expires=new Date(c.now.getTime()+600000);
   await c.client.query('UPDATE threads_media_fetches SET revoked_at=$3 WHERE delivery_id=$1 AND asset_id=$2 AND revoked_at IS NULL',[claim.delivery_id,assetId,c.now]);
   await c.client.query(`INSERT INTO threads_media_fetches(id,workspace_id,brand_id,delivery_id,asset_id,token_hash,job_id,claim_token,worker_id,snapshot_hash,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[randomUUID(),c.owner.workspaceId,claim.delivery.brand_id,claim.delivery_id,assetId,hash(token),claim.job_id,claim.token,claim.worker_id,c.snapshotHash,c.now,expires]);
   return {url:`${this.origin}/provider-media/threads/${token}.${item.mime==='video/mp4'?'mp4':'png'}`};
  });if(!result)throw absent();return result;
 }
 async readMedia(token:string){
  try{
   if(!this.enabled||!/^[A-Za-z0-9_-]{43}$/.test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)throw absent();
   const row=(await this.pool.query('SELECT * FROM threads_media_fetches WHERE token_hash=$1',[hash(token)])).rows[0];if(!row)throw absent();
   const claim={job_id:row.job_id,delivery_id:row.delivery_id,token:row.claim_token,worker_id:row.worker_id,owner:{type:'owner',workspaceId:row.workspace_id}} as WorkerClaim;
   const value=await this.scheduler.withPreparationResource(claim,async c=>{
    const cap=(await c.client.query('SELECT * FROM threads_media_fetches WHERE id=$1 AND snapshot_hash=$2 FOR UPDATE',[row.id,c.snapshotHash])).rows[0];
    if(!cap||cap.revoked_at||cap.expires_at<=c.now||cap.fetch_count>=64)throw absent();const {item,bytes}=await this.item(c,cap.asset_id);
    const now=(await c.client.query('SELECT clock_timestamp() AS now')).rows[0].now;if(cap.expires_at<=now)throw absent();
    await c.client.query('UPDATE threads_media_fetches SET fetch_count=fetch_count+1 WHERE id=$1',[cap.id]);return {bytes,mime:item.mime};
   });if(!value)throw absent();return value;
  }catch{throw absent();}
 }
}
