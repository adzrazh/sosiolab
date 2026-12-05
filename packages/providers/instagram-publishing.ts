import {INSTAGRAM_API_VERSION,type InstagramFetch} from './instagram-oauth.js';

type Stage='create'|'status'|'publish'|'result'|'quota';
type Kind='invalid_input'|'transport'|'timeout'|'redirect'|'malformed_response'|'response_too_large'|'authentication'|'permission'|'rate_limit'|'transient'|'rejected';
export class InstagramPublishingError extends Error {
 constructor(readonly stage:Stage,readonly kind:Kind){super(`instagram_${stage}_${kind}`);this.name='InstagramPublishingError';}
}
export type InstagramContainerStatus='IN_PROGRESS'|'FINISHED'|'PUBLISHED'|'ERROR'|'EXPIRED';
export type InstagramPublishResult={outcome:'published';remote_id:string}|{outcome:'rejected'|'ambiguous';reason:'instagram_publish_rejected'|'instagram_publish_uncertain'};
export interface InstagramPublication {id:string;owner_id:string;caption:string;media_type:'IMAGE'|'VIDEO'|'CAROUSEL_ALBUM';media_product_type?:'FEED'|'REELS'|'STORY';children?:{id:string;media_type:string}[];permalink:string;timestamp:string}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const identifier=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v);
const access=(v:unknown):v is string=>typeof v==='string'&&/^[\x21-\x7e]{1,8192}$/.test(v);
export function instagramImageTextValid(caption:unknown,alt:unknown):boolean {
 // Conservative symbol counts also reject excess literal #/@, rather than guessing provider parsing.
 // eslint-disable-next-line no-control-regex
 return typeof caption==='string'&&typeof alt==='string'&&[...caption].length<=2200&&[...alt].length<=1000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(caption+alt)&&(caption.match(/#/g)?.length??0)<=30&&(caption.match(/@/g)?.length??0)<=20;
}
function mediaOrigin(value:string){const u=new URL(value);if(u.origin!==value||u.protocol!=='https:'||u.username||u.password||/^[\d.]+$/.test(u.hostname)||u.hostname.includes(':')||['localhost','localhost.localdomain'].includes(u.hostname)||u.hostname.endsWith('.localhost'))throw new Error('instagram_media_origin_invalid');return u.origin;}
export function instagramPermalink(value:unknown,typed=false):string|null {
 if(typeof value!=='string'||value.length>300)return null;
    try{const u=new URL(value);const path=typed?/^(?:\/(?:p|reel)\/[A-Za-z0-9_-]{1,100}\/|\/stories\/[A-Za-z0-9_.]{1,100}\/[1-9][0-9]{0,31}\/?)$/:/^\/p\/[A-Za-z0-9_-]{1,100}\/$/;return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&['www.instagram.com','instagram.com'].includes(u.hostname)&&path.test(u.pathname)?u.href:null;}catch{return null;}
}

/** Protocol adapter only. Callers must enforce approval, binding, lease, quota, pause and a durable send boundary. */
export class InstagramPublishingClient {
 private readonly origin:string;
 constructor(private readonly fetcher:InstagramFetch,origin:string,private readonly timeoutMs=15000){
  this.origin=mediaOrigin(origin);
  if(typeof fetcher!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)throw new Error('instagram_publishing_configuration_invalid');
 }
 private async request(stage:Stage,resource:string,accessToken:string,payload?:Record<string,unknown>,fields?:string):Promise<Record<string,unknown>>{
  if(!access(accessToken))throw new InstagramPublishingError(stage,'invalid_input');
  const url=new URL(`/${INSTAGRAM_API_VERSION}/${resource}`,'https://graph.instagram.com');
  if(!payload)url.searchParams.set('fields',fields??(stage==='status'?'id,status_code':stage==='quota'?'config,quota_usage':'id,owner,caption,media_type,permalink,timestamp'));
  const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const operation=async()=>{
    const response=await this.fetcher(url,{method:payload?'POST':'GET',headers:{Accept:'application/json',Authorization:`Bearer ${accessToken}`,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{}),redirect:'error',signal:abort.signal});
    if(response.redirected||response.status>=300&&response.status<400||response.url&&new URL(response.url).origin!=='https://graph.instagram.com')throw new InstagramPublishingError(stage,'redirect');
    if(Number(response.headers.get('content-length'))>65536){await response.body?.cancel().catch(()=>undefined);throw new InstagramPublishingError(stage,'response_too_large');}
    const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let length=0;
    if(reader)try{while(true){const next=await reader.read();if(next.done)break;length+=next.value.length;if(length>65536){await reader.cancel().catch(()=>undefined);throw new InstagramPublishingError(stage,'response_too_large');}chunks.push(next.value);}}finally{reader.releaseLock();}
    let data:unknown;
    try{data=JSON.parse(Buffer.concat(chunks,length).toString('utf8'),(key:string,value:unknown,context?:{source?:string})=>key==='id'&&typeof value==='number'&&context?.source&&/^[1-9][0-9]{0,31}$/.test(context.source)?context.source:value);}catch{throw new InstagramPublishingError(stage,'malformed_response');}
    if(!record(data))throw new InstagramPublishingError(stage,'malformed_response');
    if(!response.ok||data.error){
     if(!record(data.error)||!Number.isSafeInteger(data.error.code))throw new InstagramPublishingError(stage,'malformed_response');
     const error=data.error,kind:Kind=response.status>=500||response.status===408||error.is_transient===true?'transient':response.status===429||[4,17,32,613].includes(Number(error.code))?'rate_limit':response.status===401||error.code===190?'authentication':response.status===403||[10,200].includes(Number(error.code))?'permission':'rejected';
     throw new InstagramPublishingError(stage,kind);
    }
    return data;
   };
   return await Promise.race([operation(),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new InstagramPublishingError(stage,'timeout'));},this.timeoutMs);})]);
  }catch(error){if(error instanceof InstagramPublishingError)throw error;throw new InstagramPublishingError(stage,'transport');}
  finally{if(timer)clearTimeout(timer);}
 }
 async createImageContainer(input:{igUserId:string;accessToken:string;imageUrl:string;caption:string;altText:string;isAiGenerated:boolean}):Promise<{id:string}>{
  let url:URL;try{url=new URL(input.imageUrl);}catch{throw new InstagramPublishingError('create','invalid_input');}
  // Only a future short-lived, approval-bound SosioLab fetch capability may be sent to Meta.
  if(!identifier(input.igUserId)||!instagramImageTextValid(input.caption,input.altText)||typeof input.isAiGenerated!=='boolean'||url.origin!==this.origin||url.username||url.password||url.search||url.hash||!/^\/provider-media\/instagram\/[A-Za-z0-9_-]{43}\.jpg$/.test(url.pathname))throw new InstagramPublishingError('create','invalid_input');
  const data=await this.request('create',`${input.igUserId}/media`,input.accessToken,{image_url:url.href,caption:input.caption,alt_text:input.altText,is_ai_generated:input.isAiGenerated});
  if(!identifier(data.id))throw new InstagramPublishingError('create','malformed_response');return {id:data.id};
 }
 async containerStatus(input:{containerId:string;accessToken:string}):Promise<{id:string;status:InstagramContainerStatus}>{
  if(!identifier(input.containerId))throw new InstagramPublishingError('status','invalid_input');
  const data=await this.request('status',input.containerId,input.accessToken);
  if(data.id!==input.containerId||!['IN_PROGRESS','FINISHED','PUBLISHED','ERROR','EXPIRED'].includes(String(data.status_code)))throw new InstagramPublishingError('status','malformed_response');
  return {id:data.id as string,status:data.status_code as InstagramContainerStatus};
 }
 async createTypedContainer(input:{igUserId:string;accessToken:string;type:'reel'|'story'|'carousel_item'|'carousel';url?:string;mime?:'image/jpeg'|'video/mp4';caption:string;altText:string;shareToFeed:boolean;isAiGenerated:boolean;children?:string[]}):Promise<{id:string}>{
  if(!identifier(input.igUserId)||!instagramImageTextValid(input.caption,input.altText)||typeof input.shareToFeed!=='boolean'||typeof input.isAiGenerated!=='boolean'||!['reel','story','carousel_item','carousel'].includes(input.type)||input.type!=='reel'&&input.shareToFeed)throw new InstagramPublishingError('create','invalid_input');
  let body:Record<string,unknown>;
  if(input.type==='carousel'){
   if(input.url||!input.children||input.children.length<2||input.children.length>10||input.children.some(id=>!identifier(id))||new Set(input.children).size!==input.children.length)throw new InstagramPublishingError('create','invalid_input');
   body={media_type:'CAROUSEL',children:input.children,caption:input.caption};
  }else{
   let url:URL;try{url=new URL(input.url!);}catch{throw new InstagramPublishingError('create','invalid_input');}
   const video=input.mime==='video/mp4';
   if(!['image/jpeg','video/mp4'].includes(input.mime??'')||url.origin!==this.origin||url.username||url.password||url.search||url.hash||!new RegExp('^/provider-media/instagram/[A-Za-z0-9_-]{43}\\.'+(video?'mp4':'jpg')+'$').test(url.pathname)||input.type==='reel'&&!video||input.type==='carousel_item'&&video||input.type==='story'&&input.caption)throw new InstagramPublishingError('create','invalid_input');
   body={...(video?{video_url:url.href}:{image_url:url.href}),...(input.type==='reel'?{media_type:'REELS',share_to_feed:input.shareToFeed,caption:input.caption}:input.type==='story'?{media_type:'STORIES'}:{is_carousel_item:true,alt_text:input.altText}),is_ai_generated:input.isAiGenerated};
  }
  const data=await this.request('create',`${input.igUserId}/media`,input.accessToken,body);if(!identifier(data.id))throw new InstagramPublishingError('create','malformed_response');return {id:data.id};
 }
 async publishingLimit(input:{igUserId:string;accessToken:string}):Promise<{quota_usage:number;quota_total:number;quota_duration:number}>{
  if(!identifier(input.igUserId))throw new InstagramPublishingError('quota','invalid_input');
  const d=await this.request('quota',`${input.igUserId}/content_publishing_limit`,input.accessToken);
  const item=Array.isArray(d.data)&&d.data.length===1?d.data[0]:null;
  if(!record(item)||!record(item.config)||![item.quota_usage,item.config.quota_total,item.config.quota_duration].every(Number.isSafeInteger)||Number(item.quota_usage)<0||Number(item.config.quota_total)<1||Number(item.config.quota_total)>1000000||Number(item.config.quota_duration)<1||Number(item.config.quota_duration)>31536000)throw new InstagramPublishingError('quota','malformed_response');
  return {quota_usage:Number(item.quota_usage),quota_total:Number(item.config.quota_total),quota_duration:Number(item.config.quota_duration)};
 }
 async publishContainer(input:{igUserId:string;containerId:string;accessToken:string}):Promise<InstagramPublishResult>{
  try{
   if(!identifier(input.igUserId)||!identifier(input.containerId))throw new InstagramPublishingError('publish','invalid_input');
   const data=await this.request('publish',`${input.igUserId}/media_publish`,input.accessToken,{creation_id:input.containerId});
   if(!identifier(data.id))throw new InstagramPublishingError('publish','malformed_response');return {outcome:'published',remote_id:data.id};
  }catch(error){
   const rejected=error instanceof InstagramPublishingError&&['invalid_input','authentication','permission','rate_limit','rejected'].includes(error.kind);
   return {outcome:rejected?'rejected':'ambiguous',reason:rejected?'instagram_publish_rejected':'instagram_publish_uncertain'};
  }
 }
 async publication(input:{mediaId:string;accessToken:string;typed?:boolean}):Promise<InstagramPublication>{
  if(!identifier(input.mediaId))throw new InstagramPublishingError('result','invalid_input');
  const d=await this.request('result',input.mediaId,input.accessToken,undefined,input.typed?'id,owner,caption,media_type,media_product_type,permalink,timestamp,children{id,media_type}':undefined),link=instagramPermalink(d.permalink,input.typed);
  if(d.id!==input.mediaId||!record(d.owner)||!identifier(d.owner.id)||!(input.typed?['IMAGE','VIDEO','CAROUSEL_ALBUM']:['IMAGE']).includes(String(d.media_type))||d.caption!==undefined&&typeof d.caption!=='string'||!instagramImageTextValid(d.caption??'','')||!link||typeof d.timestamp!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|\+0000|\+00:00)$/.test(d.timestamp)||!Number.isFinite(Date.parse(d.timestamp))||input.typed&&!['FEED','REELS','STORY'].includes(String(d.media_product_type)))throw new InstagramPublishingError('result','malformed_response');
  let children:InstagramPublication['children'];if(d.children!==undefined){if(!record(d.children)||!Array.isArray(d.children.data)||d.children.data.length>10||d.children.data.some(c=>!record(c)||!identifier(c.id)||c.media_type!=='IMAGE'))throw new InstagramPublishingError('result','malformed_response');children=d.children.data.map(c=>({id:c.id as string,media_type:c.media_type as string}));}
  return {id:d.id as string,owner_id:d.owner.id,caption:(d.caption??'') as string,media_type:d.media_type as InstagramPublication['media_type'],permalink:link,timestamp:new Date(d.timestamp).toISOString(),...input.typed?{media_product_type:d.media_product_type as InstagramPublication['media_product_type']}:{},...children?{children}:{}};
 }
}
