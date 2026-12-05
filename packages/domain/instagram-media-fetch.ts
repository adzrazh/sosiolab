import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Pool} from 'pg';
import {DomainError} from './index.js';
import {SchedulerService} from './scheduler.js';
import type {WorkerClaim} from './scheduler-types.js';
import type {InstagramPublicationPlan} from './instagram-publication.js';
import {InstagramImageService,type InstagramImageDTO} from './instagram-images.js';
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const absent=()=>new DomainError(404,'not_found','Resource tidak tersedia.');
type FetchRow={id:string;workspace_id:string;brand_id:string;delivery_id:string;image_id:string|null;asset_id?:string|null;job_id:string;claim_token:string;worker_id:string;snapshot_hash:string;expires_at:Date;revoked_at:Date|null;fetch_count:number};

/** Capability URLs are transport credentials. Internal worker only; no UI/MCP issue endpoint. */
export class InstagramMediaFetchService {
 private readonly origin:string;
 constructor(private readonly pool:Pool,private readonly images:InstagramImageService,private readonly scheduler:SchedulerService,origin:string,private readonly enabled=false){
  const url=new URL(origin);
  if(url.origin!==origin||url.protocol!=='https:'||url.username||url.password||url.port||/^[\d.]+$/.test(url.hostname)||url.hostname.includes(':')||url.hostname==='localhost'||url.hostname.endsWith('.localhost'))throw new Error('instagram_media_origin_invalid');
  this.origin=origin;
 }
 private async mediaItem(context:Parameters<Parameters<SchedulerService['withPreparationResource']>[1]>[0],selectedId:string){
  const snapshot=context.snapshot,plan=snapshot.instagram_publication as InstagramPublicationPlan|undefined;
  const variant=snapshot.variant as {format?:string;assets?:import('./editorial-types.js').SnapshotAsset[]};
  const brand=(snapshot.account as {brand_id:string}).brand_id;
  if(plan){
   const item=plan.items.find(item=>(item.kind==='image'?item.image.id:item.asset.id)===selectedId);if(!item)throw absent();
   if(item.kind==='video'){const actual=await this.images.readVideoForApproval(context.client,context.owner,brand,item.asset);return {bytes:actual.bytes,mime:'video/mp4' as const,image_id:null,asset_id:item.asset.id,brand_id:brand};}
   const asset=variant.assets?.find(a=>a.id===item.image.source_asset_id);if(!asset)throw absent();
   const actual=await this.images.readForApproval(context.client,context.owner,selectedId,brand,asset);if(!isDeepStrictEqual(actual.image,item.image))throw absent();return {bytes:actual.bytes,mime:'image/jpeg' as const,image_id:selectedId,asset_id:null,brand_id:brand};
  }
  const image=snapshot.instagram_image as InstagramImageDTO|undefined;
  if(!image||image.id!==selectedId||image.brand_id!==brand||variant.format!=='image'||variant.assets?.length!==1)throw absent();
  const actual=await this.images.readForApproval(context.client,context.owner,selectedId,brand,variant.assets[0]);if(!isDeepStrictEqual(actual.image,image))throw absent();return {bytes:actual.bytes,mime:'image/jpeg' as const,image_id:selectedId,asset_id:null,brand_id:brand};
 }
 async issue(claim:WorkerClaim,selectedId?:string):Promise<{url:string;expires_at:string}>{
  if(!this.enabled)throw absent();
  const token=randomBytes(32).toString('base64url');
  const result=await this.scheduler.withPreparationResource(claim,async context=>{
   const selected=context.snapshot.instagram_image as InstagramImageDTO|undefined;
   const data=await this.mediaItem(context,selectedId??selected?.id??''),expires=new Date(context.now.getTime()+300000);
   // Independent capabilities for carousel items; issuing one never revokes another item.
   await context.client.query('UPDATE instagram_media_fetches SET revoked_at=$2 WHERE delivery_id=$1 AND image_id IS NOT DISTINCT FROM $3 AND asset_id IS NOT DISTINCT FROM $4 AND revoked_at IS NULL',[claim.delivery_id,context.now,data.image_id,data.asset_id]);
   await context.client.query(`INSERT INTO instagram_media_fetches(id,workspace_id,brand_id,delivery_id,image_id,asset_id,token_hash,job_id,claim_token,worker_id,snapshot_hash,created_at,expires_at)
    SELECT $1,d.workspace_id,d.brand_id,d.id,$2,$10,$3,$4,$5,$6,d.snapshot_hash,$7,$8 FROM deliveries d WHERE d.id=$9`,[randomUUID(),data.image_id,hash(token),claim.job_id,claim.token,claim.worker_id,context.now,expires,claim.delivery_id,data.asset_id]);
   await context.client.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,brand_id,action,target_id,metadata) VALUES($1,'system',$2,$3,$4,'instagram.media_fetch_issued',$5,$6)",[randomUUID(),claim.worker_id,context.owner.workspaceId,data.brand_id,claim.delivery_id,JSON.stringify({image_id:data.image_id,asset_id:data.asset_id,expires_at:expires.toISOString()})]);
   return {url:`${this.origin}/provider-media/instagram/${token}.${data.mime==='video/mp4'?'mp4':'jpg'}`,expires_at:expires.toISOString()};
  });
  if(!result)throw absent();return result;
 }
 async read(token:string):Promise<Buffer>{return (await this.readMedia(token)).bytes;}
 async readMedia(token:string):Promise<{bytes:Buffer;mime:'image/jpeg'|'video/mp4'}>{
  try{
   if(!this.enabled||typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)throw absent();
   const row=(await this.pool.query('SELECT * FROM instagram_media_fetches WHERE token_hash=$1',[hash(token)])).rows[0] as FetchRow|undefined;
   if(!row)throw absent();
   // Only opaque claim identifiers are reconstructed; scheduler derives the actual owner/snapshot from DB.
   const claim={job_id:row.job_id,delivery_id:row.delivery_id,token:row.claim_token,worker_id:row.worker_id,owner:{type:'owner',workspaceId:row.workspace_id}} as WorkerClaim;
   const bytes=await this.scheduler.withPreparationResource(claim,async context=>{
    const cap=(await context.client.query('SELECT * FROM instagram_media_fetches WHERE id=$1 AND token_hash=$2 AND snapshot_hash=$3 FOR UPDATE',[row.id,hash(token),context.snapshotHash])).rows[0] as FetchRow|undefined;
    if(!cap||cap.revoked_at||cap.expires_at<=context.now||cap.fetch_count>=16)throw absent();
    const data=await this.mediaItem(context,cap.image_id??cap.asset_id??'');
    const fresh=(await context.client.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
    if(cap.expires_at<=fresh)throw absent();
    await context.client.query('UPDATE instagram_media_fetches SET fetch_count=fetch_count+1 WHERE id=$1',[cap.id]);return {bytes:data.bytes,mime:data.mime};
   });
   if(!bytes)throw absent();return bytes;
  }catch{throw absent();}
 }
}
