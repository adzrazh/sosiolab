import {createHmac} from 'node:crypto';

export const FACEBOOK_API_VERSION='v26.0';
export const FACEBOOK_SCOPES=['pages_show_list','pages_read_engagement','pages_manage_posts'] as const;
const BUSINESS_DISCOVERY_SCOPE='business_management';
type Stage='code_exchange'|'token_exchange'|'identity'|'pages'|'check';
type Kind='invalid_input'|'transport'|'timeout'|'redirect'|'malformed_response'|'response_too_large'|'authentication'|'permission'|'business_permission_missing'|'rate_limit'|'transient'|'identity_mismatch'|'page_limit'|'rejected';
export class FacebookOAuthError extends Error {
  constructor(readonly stage:Stage,readonly kind:Kind){super(`facebook_${stage}_${kind}`);this.name='FacebookOAuthError';}
}
type Data=Record<string,unknown>;
const object=(v:unknown):v is Data=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v);
const token=(v:unknown):v is string=>typeof v==='string'&&/^[\x21-\x7e]{1,8192}$/.test(v);
const strings=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=100&&v.every(s=>typeof s==='string'&&/^[A-Za-z_]{1,100}$/.test(s))&&new Set(v).size===v.length;
const name=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=250&&[...v].every(c=>c.charCodeAt(0)>=32&&c.charCodeAt(0)!==127);
function redirect(value:string){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&!['localhost','127.0.0.1','[::1]'].includes(u.hostname);}catch{return false;}}
function seconds(value:unknown){return Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<8640000000000;}
function expires(value:unknown,now:Date,bound:number){if(!seconds(value))throw new FacebookOAuthError('identity','malformed_response');const at=Number(value)===0?bound:Math.min(Number(value)*1000,bound);if(at<=now.getTime())throw new FacebookOAuthError('identity','authentication');return at;}
export interface FacebookPageIdentity {providerId:string;pageName:string;subjectId:string;scopes:string[];tasks:string[];credential:string;expiresAt:Date}
export interface FacebookLoginOptions {businessPortfolio?:boolean}
export interface FacebookGateway {exchange(code:string,now:Date,options?:FacebookLoginOptions):Promise<FacebookPageIdentity[]>;check(pageId:string,credential:string,now:Date):Promise<FacebookPageIdentity>}
interface Config {clientId:string;clientSecret:string;redirectUri:string}
interface Credential {version:1;provider:'facebook';appId:string;subjectId:string;pageId:string;pageToken:string;scopes:string[];tasks:string[];expiresAt:number}
export function readFacebookCredential(value:string,appId:string,pageId:string,now:Date):Credential|null{
  try{const c=JSON.parse(value) as Credential;if(c.version!==1||c.provider!=='facebook'||c.appId!==appId||c.pageId!==pageId||!id(c.appId)||!id(c.subjectId)||!id(c.pageId)||!token(c.pageToken)||!strings(c.scopes)||!strings(c.tasks)||!Number.isSafeInteger(c.expiresAt)||c.expiresAt<=now.getTime())return null;return c;}catch{return null;}
}
/** Server-only OAuth and read checks; this adapter cannot publish or delete. */
export class FacebookOAuthClient {
  constructor(private readonly fetcher:(url:URL,init:RequestInit)=>Promise<Response>,private readonly timeoutMs=15000){if(typeof fetcher!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)throw new Error('facebook_configuration_invalid');}
  authorizationUrl(input:{clientId:string;redirectUri:string;state:string}&FacebookLoginOptions):string{
    if(!id(input.clientId)||!redirect(input.redirectUri)||!/^[A-Za-z0-9_-]{43}$/.test(input.state))throw new FacebookOAuthError('code_exchange','invalid_input');
    const url=new URL(`https://www.facebook.com/${FACEBOOK_API_VERSION}/dialog/oauth`);
    const scopes=input.businessPortfolio?[...FACEBOOK_SCOPES,BUSINESS_DISCOVERY_SCOPE]:FACEBOOK_SCOPES;
    const params=new URLSearchParams({client_id:input.clientId,redirect_uri:input.redirectUri,state:input.state,response_type:'code',scope:scopes.join(',')});
    if(input.businessPortfolio)params.set('auth_type','rerequest');
    url.search=params.toString();
    return url.href;
  }
  private async request(stage:Stage,path:string,params:Record<string,string>,bearer?:string):Promise<Data>{
    const url=new URL(`/${FACEBOOK_API_VERSION}/${path}`,'https://graph.facebook.com');url.search=new URLSearchParams(params).toString();
    const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const operation=async()=>{
        const response=await this.fetcher(url,{method:'GET',headers:{Accept:'application/json',...(bearer?{Authorization:`Bearer ${bearer}`}:{})},signal:abort.signal,redirect:'error'});
        if(response.redirected||response.status>=300&&response.status<400||response.url&&new URL(response.url).origin!==url.origin)throw new FacebookOAuthError(stage,'redirect');
        const limit=262144;if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel().catch(()=>undefined);throw new FacebookOAuthError(stage,'response_too_large');}
        const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let count=0;
        if(reader)try{while(true){const next=await reader.read();if(next.done)break;count+=next.value.length;if(count>limit){await reader.cancel().catch(()=>undefined);throw new FacebookOAuthError(stage,'response_too_large');}chunks.push(next.value);}}finally{reader.releaseLock();}
        let data:unknown;try{data=JSON.parse(Buffer.concat(chunks,count).toString('utf8'),(key:string,value:unknown,context?:{source?:string})=>(['id','app_id','user_id','profile_id'].includes(key)||/^\d+$/.test(key))&&typeof value==='number'&&context?.source&&/^[1-9][0-9]{0,31}$/.test(context.source)?context.source:value);}catch{throw new FacebookOAuthError(stage,'malformed_response');}
        if(!object(data))throw new FacebookOAuthError(stage,'malformed_response');
        if(!response.ok||data.error){const e=object(data.error)?data.error:{};const kind:Kind=response.status===401||e.code===190?'authentication':response.status===403||e.code===10||e.code===200?'permission':response.status===429||[4,17,32,613].includes(Number(e.code))?'rate_limit':response.status>=500||response.status===408||e.is_transient===true?'transient':'rejected';throw new FacebookOAuthError(stage,kind);}
        return data;
      };
      return await Promise.race([operation(),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new FacebookOAuthError(stage,'timeout'));},this.timeoutMs);})]);
    }catch(error){if(error instanceof FacebookOAuthError)throw error;throw new FacebookOAuthError(stage,'transport');}finally{if(timer)clearTimeout(timer);}
  }
  private async debug(accessToken:string,config:Config,now:Date,bound:number,pageId?:string,subjectId?:string){
    const result=await this.request('check','debug_token',{input_token:accessToken},`${config.clientId}|${config.clientSecret}`),d=result.data;
    if(!object(d)||d.is_valid!==true)throw new FacebookOAuthError('check','authentication');
    if(d.app_id!==config.clientId||!id(d.user_id)||subjectId&&d.user_id!==subjectId||pageId&&d.profile_id!==pageId||!pageId&&d.type!=='USER')throw new FacebookOAuthError('check','identity_mismatch');
    if(!strings(d.scopes))throw new FacebookOAuthError('check','malformed_response');
    let scopes=d.scopes.filter(s=>(FACEBOOK_SCOPES as readonly string[]).includes(s));const targets:Record<string,string[]>={};
    if(d.granular_scopes!==undefined){
      if(!Array.isArray(d.granular_scopes)||d.granular_scopes.length>100)throw new FacebookOAuthError('check','malformed_response');
      const seen=new Set<string>();
      for(const g of d.granular_scopes){if(!object(g)||typeof g.scope!=='string'||seen.has(g.scope)||g.target_ids!==undefined&&(!Array.isArray(g.target_ids)||!g.target_ids.every(id)))throw new FacebookOAuthError('check','malformed_response');seen.add(g.scope);if(Array.isArray(g.target_ids))targets[g.scope]=g.target_ids;if(pageId&&Array.isArray(g.target_ids)&&!g.target_ids.includes(pageId))scopes=scopes.filter(s=>s!==g.scope);}
    }
    let validUntil=expires(d.expires_at,now,bound);if(d.data_access_expires_at!==undefined)validUntil=expires(d.data_access_expires_at,now,validUntil);
    return {subjectId:d.user_id,scopes,expiresAt:validUntil,targets,businessDiscovery:d.scopes.includes(BUSINESS_DISCOVERY_SCOPE)};
  }
  private proof(accessToken:string,secret:string){return createHmac('sha256',secret).update(accessToken).digest('hex');}
  async exchange(code:string,config:Config,now:Date,options:FacebookLoginOptions={}):Promise<FacebookPageIdentity[]>{
    if(!id(config.clientId)||!token(config.clientSecret)||!redirect(config.redirectUri)||!token(code))throw new FacebookOAuthError('code_exchange','invalid_input');
    const short=await this.request('code_exchange','oauth/access_token',{client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:config.redirectUri,code});
    if(!token(short.access_token))throw new FacebookOAuthError('code_exchange','malformed_response');
    const long=await this.request('token_exchange','oauth/access_token',{grant_type:'fb_exchange_token',client_id:config.clientId,client_secret:config.clientSecret,fb_exchange_token:short.access_token});
    if(!token(long.access_token)||typeof long.token_type!=='string'||long.token_type.toLowerCase()!=='bearer'||!Number.isSafeInteger(long.expires_in)||Number(long.expires_in)<1||Number(long.expires_in)>90*86400)throw new FacebookOAuthError('token_exchange','malformed_response');
    const bound=now.getTime()+Math.min(Number(long.expires_in),60*86400)*1000;
    const user=await this.debug(long.access_token,config,now,bound),proof=this.proof(long.access_token,config.clientSecret);
    if(options.businessPortfolio&&!user.businessDiscovery)throw new FacebookOAuthError('pages','business_permission_missing');
    const pages:FacebookPageIdentity[]=[],seen=new Set<string>(),cursors=new Set<string>();let after:string|undefined;
    for(let page=0;page<4;page++){
      const result=await this.request('pages',`${user.subjectId}/accounts`,{fields:'id,name,access_token,tasks',limit:'25',appsecret_proof:proof,...(after?{after}:{})},long.access_token);
      if(!Array.isArray(result.data)||result.data.length>100||pages.length+result.data.length>100)throw new FacebookOAuthError('pages','page_limit');
      for(const p of result.data){
        if(!object(p)||!id(p.id)||!name(p.name)||!token(p.access_token)||!strings(p.tasks)||seen.has(p.id))throw new FacebookOAuthError('pages','malformed_response');seen.add(p.id);
        const scopes=user.scopes.filter(s=>!Object.hasOwn(user.targets,s)||user.targets[s].includes(p.id as string));
        const credential:Credential={version:1,provider:'facebook',appId:config.clientId,subjectId:user.subjectId,pageId:p.id,pageToken:p.access_token,scopes,tasks:p.tasks,expiresAt:user.expiresAt};
        pages.push({providerId:p.id,pageName:p.name,subjectId:user.subjectId,scopes,tasks:p.tasks,credential:JSON.stringify(credential),expiresAt:new Date(user.expiresAt)});
      }
      if(!result.paging)break;
      if(!object(result.paging))throw new FacebookOAuthError('pages','malformed_response');
      if(!result.paging.next)break;
      // Never follow the provider's URL: it may contain a token or an unexpected host.
      const cursor=object(result.paging.cursors)?result.paging.cursors.after:undefined;
      if(typeof cursor!=='string'||!/^[A-Za-z0-9_=-]{1,2048}$/.test(cursor)||cursors.has(cursor))throw new FacebookOAuthError('pages','malformed_response');
      if(page===3)throw new FacebookOAuthError('pages','page_limit');cursors.add(cursor);after=cursor;
    }
    return pages;
  }
  async check(pageId:string,credential:string,config:Config,now:Date):Promise<FacebookPageIdentity>{
    const c=readFacebookCredential(credential,config.clientId,pageId,now);if(!c)throw new FacebookOAuthError('check','authentication');
    const checked=await this.debug(c.pageToken,config,now,c.expiresAt,pageId,c.subjectId);
    const p=await this.request('identity','me',{fields:'id,name',appsecret_proof:this.proof(c.pageToken,config.clientSecret)},c.pageToken);
    if(p.id!==pageId||!name(p.name))throw new FacebookOAuthError('identity','identity_mismatch');
    const current:Credential={...c,scopes:checked.scopes,expiresAt:checked.expiresAt};
    return {providerId:pageId,pageName:p.name,subjectId:c.subjectId,scopes:checked.scopes,tasks:c.tasks,credential:JSON.stringify(current),expiresAt:new Date(checked.expiresAt)};
  }
}
export function facebookGateway(client:FacebookOAuthClient,config:Config):FacebookGateway{return {exchange:(code,now,options)=>client.exchange(code,config,now,options),check:(pageId,credential,now)=>client.check(pageId,credential,config,now)};}
