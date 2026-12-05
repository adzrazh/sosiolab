import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import sharp from 'sharp';
import type {PoolClient} from 'pg';
import type {Principal} from './index.js';
import {DomainError} from './index.js';
import {MediaService} from './media.js';
import type {SnapshotAsset,VariantDTO} from './editorial-types.js';
import {FACEBOOK_REEL_MAX_SECONDS,FACEBOOK_REEL_MIN_SECONDS} from '../providers/facebook-reels.js';

export interface FacebookPhotoPublication{version:1;type:'photo';item:{asset:SnapshotAsset;mime:'image/jpeg';bytes:number;checksum:string}}
export interface FacebookReelPublication{version:1;type:'reel';asset:SnapshotAsset}
export function facebookReelIssue(variant:VariantDTO): string|null {
 const [asset] = variant.assets;
 if(variant.provider!=='facebook'||variant.format!=='video'||variant.assets.length!==1||asset.mime!=='video/mp4'||asset.video?.codec!=='h264')return 'facebook_reel_required';
 if(asset.video.duration<FACEBOOK_REEL_MIN_SECONDS||asset.video.duration>FACEBOOK_REEL_MAX_SECONDS)return 'facebook_reel_duration';
 if(asset.width<540||asset.height<960||Math.abs(asset.width/asset.height-9/16)>.01)return 'facebook_reel_dimensions';
 // eslint-disable-next-line no-control-regex
 if(Array.from(variant.text).length>2200||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(variant.text))return 'facebook_reel_caption';
 return asset.rights_note.trim()?null:'media_incomplete';
}

export const facebookReelMessages: Record<string,string> = {
 facebook_reel_required:'Tambahkan satu video MP4 untuk menjadwalkan Reel Facebook.',
 facebook_reel_duration:`Reel Facebook yang dijadwalkan harus berdurasi ${FACEBOOK_REEL_MIN_SECONDS}–${FACEBOOK_REEL_MAX_SECONDS} detik.`,
 facebook_reel_dimensions:'Reel Facebook harus vertikal 9:16 dengan resolusi minimal 540 × 960.',
 facebook_reel_caption:'Caption Reel Facebook maksimal 2.200 karakter.',
 media_incomplete:'Catat sumber dan hak penggunaan video.',
};

export function facebookReelPlan(variant:VariantDTO):FacebookReelPublication {
 const issue=facebookReelIssue(variant);
 if(issue)throw new DomainError(422,issue,facebookReelMessages[issue]);
 return {version:1,type:'reel',asset:variant.assets[0]};
}
const invalid=()=>new DomainError(422,'facebook_photo_invalid','Facebook Page menerima satu gambar dengan caption maksimal 2.200 karakter dan hak penggunaan yang tercatat.');
export function facebookVariantIssue(v:VariantDTO):string|null{
 // eslint-disable-next-line no-control-regex
 if(v.provider!=='facebook'||v.format!=='image'||v.assets.length!==1||v.assets[0].mime!=='image/webp'||v.text.length>2200||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v.text))return 'variant_incomplete';
 const asset=v.assets[0];if(!asset.rights_note||!v.alt_text.trim()||v.alt_text.length>1000||asset.width<1||asset.height<1||asset.width/asset.height>10||asset.height/asset.width>10)return 'media_incomplete';
 return null;
}
/** Approval-bound deterministic JPEG derivative. Original upload and its rights remain immutable. */
export class FacebookPublicationService{
 private readonly media:MediaService;
 constructor(pool:import('pg').Pool,root:string){this.media=new MediaService(pool,root);}
 async item(client:PoolClient,principal:Principal,brandId:string,expected:SnapshotAsset):Promise<{plan:FacebookPhotoPublication;bytes:Buffer}>{
  const source=await this.media.readForApproval(client,principal,expected.id),asset=source.asset;
  const actual={id:asset.id,checksum:asset.checksum,mime:asset.mime,bytes:asset.bytes,width:asset.width,height:asset.height,rights_note:asset.rights_note,...asset.video?{video:asset.video}:{}};
  if(asset.brand_id!==brandId||!isDeepStrictEqual(actual,expected)||asset.mime!=='image/webp')throw invalid();
  const bytes=await sharp(source.bytes,{limitInputPixels:16000000}).jpeg({quality:90,progressive:false,chromaSubsampling:'4:2:0',mozjpeg:false}).toBuffer();
  if(bytes.length<1||bytes.length>8_000_000)throw invalid();
  return {plan:{version:1,type:'photo',item:{asset:expected,mime:'image/jpeg',bytes:bytes.length,checksum:createHash('sha256').update(bytes).digest('hex')}},bytes};
 }
 async plan(client:PoolClient,principal:Principal,brandId:string,variant:VariantDTO):Promise<FacebookPhotoPublication>{
  if(facebookVariantIssue(variant))throw invalid();return (await this.item(client,principal,brandId,variant.assets[0])).plan;
 }
}
export function facebookPhotoProofMatches(plan:FacebookPhotoPublication|undefined,proof:{pageId:string;postId:string;photoId:string;message:string;createdAt:Date},expected:{pageId:string;postId:string;photoId:string;caption:string;notBefore:Date;notAfter:Date}):boolean{
 return Boolean(plan&&plan.version===1&&proof.pageId===expected.pageId&&proof.postId===expected.postId&&proof.photoId===expected.photoId&&proof.message===expected.caption&&proof.createdAt instanceof Date&&Number.isFinite(proof.createdAt.getTime())&&proof.createdAt.getTime()>=expected.notBefore.getTime()-60_000&&proof.createdAt.getTime()<=expected.notAfter.getTime()+60_000&&plan.item.mime==='image/jpeg'&&/^[a-f0-9]{64}$/.test(plan.item.checksum));
}
