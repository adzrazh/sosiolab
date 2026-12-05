import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import sharp from 'sharp';
import type {Pool,PoolClient} from 'pg';
import {DomainError,type Principal} from './index.js';
import {MediaService} from './media.js';
import type {VariantDTO,SnapshotAsset} from './editorial-types.js';
import {MAX_SHARED_VIDEO_AUDIO_BITRATE} from '../providers/instagram-video.js';

export interface ThreadsMediaItem {asset:SnapshotAsset;mime:'image/png'|'video/mp4';checksum:string;bytes:number}
export interface ThreadsPublication {version:1;format:'image'|'video'|'carousel';items:ThreadsMediaItem[]}
export function threadsMediaProofMatches(plan:ThreadsPublication|undefined,post:{media_type?:string;children?:{media_type:string}[]}):boolean{
 if(!plan)return true;
 const expected=plan.format==='carousel'?'CAROUSEL_ALBUM':plan.format==='video'?'VIDEO':'IMAGE';
 return post.media_type===expected&&(plan.format!=='carousel'||post.children?.length===plan.items.length&&post.children.every((c,i)=>c.media_type===(plan.items[i].mime==='video/mp4'?'VIDEO':'IMAGE')));
}
const invalid=()=>new DomainError(422,'threads_media_invalid','Threads menerima satu gambar/video atau carousel 2–10 media. Video MP4 maksimal 300 detik; lengkapi alt text dan hak penggunaan.');
export function threadsVariantIssue(v:Pick<VariantDTO,'format'|'text'|'assets'|'alt_text'>):string|null{
 if(Array.from(v.text).length>500||v.alt_text.length>1000)return 'variant_incomplete';
 if(v.format==='text')return !v.text.trim()||v.assets.length?'variant_incomplete':null;
 if(!['image','video','carousel'].includes(v.format)||(v.format==='carousel'?v.assets.length<2||v.assets.length>10:v.assets.length!==1))return 'variant_incomplete';
 if(v.assets.some(a=>!a.rights_note||a.width/a.height>10||a.height/a.width>100||!['image/webp','video/mp4'].includes(a.mime)||a.mime==='video/mp4'&&(!a.video||a.video.duration>300||a.width>1920||(a.video.audio_bitrate??0)>MAX_SHARED_VIDEO_AUDIO_BITRATE)))return 'variant_incomplete';
 if(v.format==='image'&&v.assets[0]?.mime!=='image/webp'||v.format==='video'&&v.assets[0]?.mime!=='video/mp4')return 'variant_incomplete';
 return v.assets.some(a=>a.mime.startsWith('image/'))&&!v.alt_text.trim()?'media_incomplete':null;
}
/** Deterministic lossless PNG derivative. Original private asset and approved checksum remain immutable. */
export class ThreadsMediaService{
 private readonly media:MediaService;
 constructor(pool:Pool,root:string){this.media=new MediaService(pool,root);}
 async item(client:PoolClient,p:Principal,brandId:string,expected:SnapshotAsset):Promise<{item:ThreadsMediaItem;bytes:Buffer}>{
  const source=await this.media.readForApproval(client,p,expected.id),a=source.asset;
  const actual={id:a.id,checksum:a.checksum,mime:a.mime,bytes:a.bytes,width:a.width,height:a.height,rights_note:a.rights_note,...a.video?{video:a.video}:{}};
  if(a.brand_id!==brandId||!isDeepStrictEqual(actual,expected))throw invalid();
  const video=a.mime==='video/mp4',bytes=video?source.bytes:await sharp(source.bytes,{limitInputPixels:16000000}).png({compressionLevel:9,adaptiveFiltering:false}).toBuffer();
  if(!video&&bytes.length>8_000_000)throw invalid();
  return {item:{asset:expected,mime:video?'video/mp4':'image/png',bytes:bytes.length,checksum:createHash('sha256').update(bytes).digest('hex')},bytes};
 }
 async plan(client:PoolClient,p:Principal,brandId:string,v:VariantDTO):Promise<ThreadsPublication>{
  if(v.provider!=='threads'||v.format==='text'||threadsVariantIssue(v))throw invalid();
  const items:ThreadsMediaItem[]=[];for(const asset of v.assets)items.push((await this.item(client,p,brandId,asset)).item);
  return {version:1,format:v.format as ThreadsPublication['format'],items};
 }
}
