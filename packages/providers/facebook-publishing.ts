/** Facebook Page photo publishing. This adapter accepts only a server-issued media capability URL. */
export const FACEBOOK_PUBLISHING_API_VERSION='v26.0';
type Data=Record<string,unknown>;
export type FacebookPublishFailure='invalid_input'|'transport'|'timeout'|'redirect'|'malformed_response'|'response_too_large'|'authentication'|'permission'|'rate_limit'|'transient'|'rejected';
export class FacebookPublishingError extends Error{
 constructor(readonly stage:'publish'|'proof',readonly kind:FacebookPublishFailure,
  readonly details?:{httpStatus:number;code?:number;subcode?:number}){super(`facebook_${stage}_${kind}`);this.name='FacebookPublishingError';}
}
export interface FacebookPhotoProof{postId:string;pageId:string;message:string;createdAt:Date;photoId:string}
export type FacebookPhotoResult={outcome:'published';postId:string;photoId:string}|{outcome:'rejected'|'ambiguous';reason:'facebook_publish_rejected'|'facebook_publish_uncertain'};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,31}(?:_[1-9][0-9]{0,31})?$/.test(v);
const token=(v:unknown):v is string=>typeof v==='string'&&/^[\x21-\x7e]{1,8192}$/.test(v);
// Control characters are not valid in a Facebook Page caption.
// eslint-disable-next-line no-control-regex
const cleanText=(v:unknown):v is string=>typeof v==='string'&&v.length<=2200&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
const object=(v:unknown):v is Data=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v);
function capability(value:string,origin:string):boolean{
 try{const u=new URL(value),expected=new URL(origin);return expected.protocol==='https:'&&u.origin===expected.origin&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname.length<=512&&/^\/provider-media\/facebook\/[A-Za-z0-9_-]{43}\.jpg$/.test(u.pathname);}catch{return false;}
}
function graphError(d:Data):FacebookPublishFailure{
 const e=object(d.error)?d.error:{};const code=Number(e.code),sub=Number(e.error_subcode);
 if(code===190)return 'authentication';if(code===10||code===200||sub===2108006)return 'permission';if(code===4||code===17||code===32||code===613)return 'rate_limit';if(code===1||code===2||code===341)return 'transient';return 'rejected';
}
/** One public photo POST per durable attempt. Ambiguous responses must never be retried automatically. */
export class FacebookPublishingClient{
 constructor(private readonly fetcher:(url:URL,init:RequestInit)=>Promise<Response>,private readonly mediaOrigin:string,private readonly timeoutMs=15000){let valid=false;try{const u=new URL(mediaOrigin);valid=u.origin===mediaOrigin&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash;}catch{/* Invalid configuration stays closed. */}if(typeof fetcher!=='function'||!valid||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)throw new Error('facebook_configuration_invalid');}
 private async request(stage:'publish'|'proof',path:string,accessToken:string,body?:URLSearchParams):Promise<Data>{
  if(!token(accessToken)||!/^\d{1,32}(?:\/photos|_[1-9][0-9]{0,31})?$/.test(path))throw new FacebookPublishingError(stage,'invalid_input');
  const url=new URL(`/${FACEBOOK_PUBLISHING_API_VERSION}/${path}`,'https://graph.facebook.com');if(stage==='proof')url.search=new URLSearchParams({fields:'id,from,message,created_time,attachments{media,target}'}).toString();const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const operation=async()=>{
    const response=await this.fetcher(url,{method:body?'POST':'GET',headers:{Accept:'application/json',Authorization:`Bearer ${accessToken}`,...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{})},...(body?{body:body.toString()}:{}),signal:abort.signal,redirect:'error'});
    if(response.redirected||response.status>=300&&response.status<400||response.url&&new URL(response.url).origin!==url.origin)throw new FacebookPublishingError(stage,'redirect');
    const limit=262144;if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel().catch(()=>undefined);throw new FacebookPublishingError(stage,'response_too_large');}
    const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;if(reader)try{while(true){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>limit){await reader.cancel();throw new FacebookPublishingError(stage,'response_too_large');}chunks.push(next.value);}}finally{reader.releaseLock();}
    let data:unknown;try{data=JSON.parse(Buffer.concat(chunks,size).toString('utf8'),(key:string,value:unknown,context?:{source?:string})=>(['id','post_id'].includes(key)||/^\d+$/.test(key))&&typeof value==='number'&&context?.source&&/^[1-9][0-9]{0,31}$/.test(context.source)?context.source:value);}catch{throw new FacebookPublishingError(stage,'malformed_response');}
    if(!object(data))throw new FacebookPublishingError(stage,'malformed_response');
    if(!response.ok||data.error){const e=object(data.error)?data.error:{};const code=Number(e.code);const kind:FacebookPublishFailure=response.status===401||code===190?'authentication':response.status===403||code===10||code===200?'permission':response.status===429||[4,17,32,613].includes(code)?'rate_limit':response.status===408||response.status>=500||e.is_transient===true?'transient':graphError(data);throw new FacebookPublishingError(stage,kind);}
    return data;
   };
   const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new FacebookPublishingError(stage,'timeout'));},this.timeoutMs);});
   return await Promise.race([operation(),timeout]);
  }catch(error){if(error instanceof FacebookPublishingError)throw error;if(error instanceof Error&&error.name==='AbortError')throw new FacebookPublishingError(stage,'timeout');throw new FacebookPublishingError(stage,'transport');}finally{if(timer)clearTimeout(timer);}
 }
 async publishPhoto(input:{pageId:string;accessToken:string;mediaUrl:string;caption:string}):Promise<FacebookPhotoResult>{
  if(!/^\d{1,32}$/.test(input.pageId)||!capability(input.mediaUrl,this.mediaOrigin)||!cleanText(input.caption))throw new FacebookPublishingError('publish','invalid_input');
  try{const result=await this.request('publish',`${input.pageId}/photos`,input.accessToken,new URLSearchParams({url:input.mediaUrl,caption:input.caption,published:'true'}));if(!id(result.id)||!id(result.post_id))throw new FacebookPublishingError('publish','malformed_response');return {outcome:'published',postId:result.post_id,photoId:result.id};}
  catch(error){if(error instanceof FacebookPublishingError&&['transport','timeout','transient'].includes(error.kind))return {outcome:'ambiguous',reason:'facebook_publish_uncertain'};if(error instanceof FacebookPublishingError&&['rejected','permission','authentication','rate_limit'].includes(error.kind))return {outcome:'rejected',reason:'facebook_publish_rejected'};throw error;}
 }
 async photoProof(input:{postId:string;pageId:string;photoId:string;accessToken:string;caption:string}):Promise<FacebookPhotoProof>{
  if(!id(input.postId)||!/^\d{1,32}$/.test(input.pageId)||!/^\d{1,32}$/.test(input.photoId)||!token(input.accessToken)||!cleanText(input.caption))throw new FacebookPublishingError('proof','invalid_input');
  const d=await this.request('proof',input.postId,input.accessToken);const attachments=object(d.attachments)?d.attachments:{};const data=Array.isArray(attachments.data)?attachments.data:[];const matched=data.find((v)=>object(v)&&(v.target as Data|undefined)?.id===input.photoId) as Data|undefined;const timestamp=typeof d.created_time==='string'?new Date(d.created_time):new Date(NaN);
  if(d.id!==input.postId||!object(d.from)||d.from.id!==input.pageId||d.message!==input.caption||!(matched&&matched.media&&object(matched.media))||!Number.isFinite(timestamp.getTime()))throw new FacebookPublishingError('proof','malformed_response');
  return {postId:input.postId,pageId:input.pageId,message:d.message,createdAt:timestamp,photoId:input.photoId};
 }
}
