import {ThreadsClient,THREADS_GRAPH_ORIGIN,THREADS_REQUIRED_SCOPES,type ThreadsFetch,type ThreadsFailure} from './threads.js';

type Stage='profile'|'debug_token'|'publishing_limit'|'publications'|'publication';
type FieldType='missing'|'null'|'string'|'number'|'boolean'|'object'|'array';
type Step={status:'passed'|'failed'|'not_tested';reason?:ThreadsFailure['kind']|'identity_mismatch'|'scope_missing'|'expired'|'no_posts'};
export interface ThreadsReadinessReport {
 read_only:true;public_effect_requests:0;checked_at:string;identity_verified:boolean;
 steps:Partial<Record<Stage,Step>>;
 quota?:{usage:number;total:number;duration_seconds:number};
 shapes:Partial<Record<Stage,Partial<Record<'id'|'data'|'owner'|'owner_id'|'username'|'text'|'timestamp'|'quota_usage'|'config'|'quota_total'|'quota_duration',FieldType>>>>;
}
const object=(v:unknown):v is Record<string,unknown>=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v);
const numericId=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,39}$/.test(v);
function fieldType(v:unknown):FieldType{return v===undefined?'missing':v===null?'null':Array.isArray(v)?'array':typeof v as FieldType;}
function parse(bytes:Uint8Array):unknown{
 return JSON.parse(new TextDecoder().decode(bytes),(key:string,value:unknown,context?:{source?:string})=>['id','user_id','app_id','owner_id'].includes(key)&&typeof value==='number'&&context?.source&&/^[1-9][0-9]{0,39}$/.test(context.source)?context.source:value);
}
function stageFor(url:URL,userId:string):Stage|null{
 const fields=url.searchParams.get('fields');
 if(url.pathname==='/v1.0/me'&&fields==='id,username')return 'profile';
 if(url.pathname==='/debug_token'&&[...url.searchParams.keys()].every(k=>k==='input_token'))return 'debug_token';
 if(url.pathname===`/v1.0/${userId}/threads_publishing_limit`&&fields==='quota_usage,config')return 'publishing_limit';
 if(url.pathname==='/v1.0/me/threads'&&fields==='id'&&url.searchParams.get('limit')==='1')return 'publications';
 if(/^\/v1\.0\/[1-9][0-9]{0,39}$/.test(url.pathname)&&fields==='id,owner,username,text,permalink,timestamp')return 'publication';
 return null;
}
/** Read-only diagnostic transport. Only closed field types leave this boundary, never bodies or URLs. */
export function threadsReadinessTransport(fetcher:ThreadsFetch,userId:string,shapes:ThreadsReadinessReport['shapes']):ThreadsFetch{
 if(!numericId(userId))throw new Error('probe_target_invalid');
 return async(input,init)=>{
  const url=new URL(input),stage=stageFor(url,userId);
  if(!stage||url.origin!==THREADS_GRAPH_ORIGIN||url.username||url.password||url.hash||init.method!=='GET'||init.body!==undefined||init.redirect!=='error')throw new Error('probe_request_denied');
  if([...url.searchParams.keys()].some(k=>!['fields','limit','input_token'].includes(k)))throw new Error('probe_request_denied');
  const signal=init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000);
  let response:Response;try{response=await fetcher(url,{...init,signal});}catch{throw new Error('probe_transport_unavailable');}
  if(response.redirected||response.status>=300&&response.status<400||response.url&&new URL(response.url).origin!==THREADS_GRAPH_ORIGIN)throw new Error('probe_redirect_denied');
  if(Number(response.headers.get('content-length'))>65536){void response.body?.cancel();throw new Error('probe_response_too_large');}
  const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{if(reader)while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){void reader.cancel();throw new Error('probe_response_too_large');}chunks.push(part.value);}}finally{reader?.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  let data:unknown;try{data=parse(bytes);}catch{/* Client reports malformed response; no raw data escapes. */}
  if(object(data)){
   const shape:NonNullable<ThreadsReadinessReport['shapes'][Stage]>={};
   if(stage==='publication'){for(const key of ['id','owner','username','text','timestamp'] as const)shape[key]=fieldType(data[key]);shape.owner_id=fieldType(object(data.owner)?data.owner.id:undefined);}
   else if(stage==='publishing_limit'){
    shape.data=fieldType(data.data);const row=Array.isArray(data.data)&&object(data.data[0])?data.data[0]:{};
    shape.quota_usage=fieldType(row.quota_usage);shape.config=fieldType(row.config);
    for(const key of ['quota_total','quota_duration'] as const)shape[key]=fieldType(object(row.config)?row.config[key]:undefined);
   }else if(stage==='publications')shape.data=fieldType(data.data);
   else if(stage==='profile'){shape.id=fieldType(data.id);shape.username=fieldType(data.username);}
   shapes[stage]=shape;
  }
  return new Response(bytes,{status:response.status,headers:{'content-type':'application/json'}});
 };
}

/** Internal server-only token input. Importing this module never chooses a transport or credentials. */
export async function probeThreadsReadiness(fetcher:ThreadsFetch,input:{userId:string;appId:string;accessToken:string;now?:Date}):Promise<ThreadsReadinessReport>{
 const now=input.now??new Date(),report:ThreadsReadinessReport={read_only:true,public_effect_requests:0,checked_at:now.toISOString(),identity_verified:false,steps:{},shapes:{}};
 if(!numericId(input.userId)||!numericId(input.appId))throw new Error('probe_target_invalid');
 const transport=threadsReadinessTransport(fetcher,input.userId,report.shapes),client=new ThreadsClient(transport);
 function failed(stage:Stage,reason:NonNullable<Step['reason']>){report.steps[stage]={status:'failed',reason};return report;}
 const profile=await client.profile({accessToken:input.accessToken});
 if(!profile.ok)return failed('profile',profile.error.kind);
 if(profile.value.id!==input.userId)return failed('profile','identity_mismatch');report.steps.profile={status:'passed'};
 const inspection=await client.debugToken({accessToken:input.accessToken,appAccessToken:input.accessToken});
 if(!inspection.ok)return failed('debug_token',inspection.error.kind);
 const info=inspection.value;
 if(!info.is_valid||info.user_id!==input.userId||info.app_id!==undefined&&info.app_id!==input.appId)return failed('debug_token','identity_mismatch');
 if(info.expires_at*1000<=now.getTime()+15000)return failed('debug_token','expired');
 if(THREADS_REQUIRED_SCOPES.some(s=>!info.scopes.includes(s)))return failed('debug_token','scope_missing');
 report.steps.debug_token={status:'passed'};report.identity_verified=true;
 const quota=await client.publishingLimit({userId:input.userId,accessToken:input.accessToken});
 if(!quota.ok)report.steps.publishing_limit={status:'failed',reason:quota.error.kind};
 else if(quota.value.quota_total<1||quota.value.quota_total>1000000||quota.value.quota_duration<1||quota.value.quota_duration>31536000)report.steps.publishing_limit={status:'failed',reason:'malformed_response'};
 else{report.steps.publishing_limit={status:'passed'};report.quota={usage:quota.value.quota_usage,total:quota.value.quota_total,duration_seconds:quota.value.quota_duration};}
 let postId:string|null;
 try{
  const url=new URL('/v1.0/me/threads',THREADS_GRAPH_ORIGIN);url.search=new URLSearchParams({fields:'id',limit:'1'}).toString();
  const response=await transport(url,{method:'GET',headers:{Authorization:`Bearer ${input.accessToken}`},redirect:'error'}),data=parse(new Uint8Array(await response.arrayBuffer()));
  if(!response.ok||!object(data)||!Array.isArray(data.data)||data.data.length>1||data.data.some(row=>!object(row)||!numericId(row.id)))return failed('publications','malformed_response');
  report.steps.publications={status:'passed'};postId=data.data[0]?.id??null;
 }catch{return failed('publications','transport');}
 if(!postId){report.steps.publication={status:'not_tested',reason:'no_posts'};return report;}
 const publication=await client.publication({postId,accessToken:input.accessToken});
 if(!publication.ok)return failed('publication',publication.error.kind);
 if(publication.value.owner_id!==input.userId)return failed('publication','identity_mismatch');
 report.steps.publication={status:'passed'};return report;
}
