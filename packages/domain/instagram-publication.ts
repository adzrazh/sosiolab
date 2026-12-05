import type {SnapshotAsset,VariantDTO,VariantInput} from './editorial-types.js';
import type {InstagramImageDTO} from './instagram-images.js';
import {MAX_SHARED_VIDEO_AUDIO_BITRATE} from '../providers/instagram-video.js';
export type InstagramPostType='post'|'reel'|'story';
export interface InstagramPublicationPlan {version:1;type:InstagramPostType;share_to_feed:boolean;is_ai_generated:boolean;items:({kind:'image';image:InstagramImageDTO}|{kind:'video';asset:SnapshotAsset})[]}
export function instagramPostType(v:Pick<VariantInput,'instagram'>):InstagramPostType{return v.instagram?.type??'post';}
/** Fail closed on mismatched media; choosing a type never converts it into another placement. */
export function instagramVariantIssue(v:VariantDTO):string|null{
 const type=instagramPostType(v),images=v.assets.every(a=>a.mime==='image/webp'),videos=v.assets.every(a=>a.mime==='video/mp4'&&a.video?.codec==='h264'&&(a.video.audio_bitrate??0)<=MAX_SHARED_VIDEO_AUDIO_BITRATE);
 if(type==='post')return images&&(v.format==='image'&&v.assets.length===1||v.format==='carousel'&&v.assets.length>=2&&v.assets.length<=10)?null:'variant_incomplete';
 if(v.assets.length!==1)return 'variant_incomplete';
 if(type==='reel')return v.format==='video'&&videos?null:'variant_incomplete';
 if(v.text)return 'instagram_story_caption';
 const asset=v.assets[0];
 return (v.format==='image'&&images||v.format==='video'&&videos&&(asset.video?.duration??Infinity)<=60)&&Math.abs(asset.width/asset.height-9/16)<=.01?null:'variant_incomplete';
}
