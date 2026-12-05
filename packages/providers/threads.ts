/** Protocol adapter only. Runtime wiring and authorization belong to application services.
 * A transport is mandatory: importing or constructing this module never chooses global fetch.
 */
export const THREADS_GRAPH_ORIGIN = 'https://graph.threads.com';
export const THREADS_AUTH_ORIGIN = 'https://www.threads.com';
export const THREADS_API_VERSION = 'v1.0';
export const THREADS_REQUIRED_SCOPES = ['threads_basic', 'threads_content_publish'] as const;
export type ThreadsFetch = (input: URL, init: RequestInit) => Promise<Response>;
export type ThreadsStage = 'authorize' | 'code_exchange' | 'token_exchange' | 'refresh' | 'profile' | 'debug_token' | 'create' | 'container_status' | 'publish' | 'publication' | 'publishing_limit';
export type ThreadsErrorKind = 'invalid_input' | 'authentication' | 'permission' | 'rate_limit' | 'rejected' | 'transient' | 'transport' | 'timeout' | 'malformed_response' | 'response_too_large' | 'redirect';
type ValidationField='access_token'|'user_id'|'expires_in'|'token_type'|'id'|'username'|'inspection'|'app_id'|'is_valid'|'expires_at'|'scopes';
export interface ThreadsFailure { stage: ThreadsStage; kind: ThreadsErrorKind; http_status?: number; provider_code?: number; provider_subcode?: number; retry_after_seconds?: number; validation_field?:ValidationField; actual_type?:'missing'|'string'|'number'|'boolean'|'object'|'array'|'null' }
export type ThreadsResult<T> = { ok: true; value: T } | { ok: false; error: ThreadsFailure };
/** These token DTOs are internal server values, never UI, audit or MCP DTOs. */
export interface ThreadsShortToken { access_token: string; user_id: string; expires_in?: number }
export interface ThreadsLongToken { access_token: string; token_type: 'bearer'; expires_in: number }
export interface ThreadsProfile { id: string; username: string }
export interface ThreadsTokenInspection { is_valid: boolean; app_id?: string; user_id: string; expires_at: number; scopes: string[] }
export interface ThreadsContainer { id: string }
export interface ThreadsContainerStatus { id: string; status: 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'ERROR' | 'EXPIRED' }
export interface ThreadsPublication { id: string; owner_id: string; username: string; text: string; permalink: string | null; timestamp: string;media_type?:string;children?:{id:string;media_type:string}[] }
export interface ThreadsPublishingLimit { quota_usage: number; quota_total: number; quota_duration: number }
export type ThreadsPublishOutcome = { outcome: 'published'; remote_id: string } | { outcome: 'rejected' | 'uncertain'; error: ThreadsFailure };

type RecordValue = Record<string, unknown>;
const MAX_RESPONSE_BYTES = 64 * 1024;
const numericId = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,39}$/.test(value);
const object = (value: unknown): value is RecordValue => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const token = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 8192 && /^[\x21-\x7e]+$/.test(value);
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const failure = <T>(stage: ThreadsStage, kind: ThreadsErrorKind): ThreadsResult<T> => ({ ok: false, error: { stage, kind } });
function schemaFailure<T>(stage:ThreadsStage,field:ValidationField,value:unknown):ThreadsResult<T>{
 const actualType=value===undefined?'missing':value===null?'null':Array.isArray(value)?'array':typeof value;
 return {ok:false,error:{stage,kind:'malformed_response',validation_field:field,actual_type:['string','number','boolean','object','array','null'].includes(actualType)?actualType as Exclude<ThreadsFailure['actual_type'],'missing'>:'missing'}};
}
const success = <T>(value: T): ThreadsResult<T> => ({ ok: true, value });
function redirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1' && url.hostname !== '[::1]';
  } catch { return false; }
}
function boundedString(value: unknown, max: number): value is string { return typeof value === 'string' && value.length <= max; }
function permalink(value: unknown): string | null {
  if (!boundedString(value, 2000)) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && ['www.threads.com', 'threads.com', 'www.threads.net', 'threads.net'].includes(url.hostname) && !url.username && !url.password && !url.search && !url.hash ? url.href : null; }
  catch { return null; }
}

export class ThreadsClient {
  private readonly timeoutMs: number;
  constructor(private readonly fetcher: ThreadsFetch, options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? 15000;
    if (typeof fetcher !== 'function' || !Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 15000) throw new Error('threads_configuration_invalid');
  }
  authorizationUrl(input: { clientId: string; redirectUri: string; state: string }): ThreadsResult<string> {
    if (!numericId(input.clientId) || !redirectUri(input.redirectUri) || !/^[A-Za-z0-9_-]{32,128}$/.test(input.state)) return failure('authorize', 'invalid_input');
    const url = new URL('/oauth/authorize', THREADS_AUTH_ORIGIN);
    url.search = new URLSearchParams({ client_id: input.clientId, redirect_uri: input.redirectUri, response_type: 'code', scope: THREADS_REQUIRED_SCOPES.join(','), state: input.state }).toString();
    return success(url.href); // Sensitive state: only the owner redirect boundary may consume this internal value.
  }
  private async request(stage: ThreadsStage, path: string, options: { method?: 'GET' | 'POST'; accessToken?: string; params?: Record<string, string>; oauth?: boolean } = {}): Promise<ThreadsResult<RecordValue>> {
    const url = new URL(`/${options.oauth ? '' : THREADS_API_VERSION + '/'}${path}`, THREADS_GRAPH_ORIGIN);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.accessToken) headers.Authorization = `Bearer ${options.accessToken}`;
    const method = options.method ?? 'GET';
    const params = new URLSearchParams(options.params);
    let body: string | undefined;
    if (method === 'POST') { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = params.toString(); }
    else url.search = params.toString();
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timeout = false;
    try {
      const operation = async (): Promise<ThreadsResult<RecordValue>> => {
        const response = await this.fetcher(url, { method, headers, body, redirect: 'error', signal: abort.signal });
        if (response.redirected || response.status >= 300 && response.status < 400 || response.url && new URL(response.url).origin !== THREADS_GRAPH_ORIGIN) return failure(stage, 'redirect');
        const declared = Number(response.headers.get('content-length'));
        if (declared > MAX_RESPONSE_BYTES) { await response.body?.cancel().catch(() => undefined); return failure(stage, 'response_too_large'); }
        const reader = response.body?.getReader();
        let bytes = 0; const chunks: Uint8Array[] = [];
        if (reader) {
          try {
            while (true) {
              const next = await reader.read(); if (next.done) break;
              bytes += next.value.byteLength;
              if (bytes > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => undefined); return failure(stage, 'response_too_large'); }
              chunks.push(next.value);
            }
          } finally { reader.releaseLock(); }
        }
        let data: unknown;
        try {
          // Node 24 supplies the original numeric lexeme, before Number precision is lost.
          data=JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'),(key:string,value:unknown,context?:{source?:string})=>{
            if(['id','user_id','app_id','owner_id'].includes(key)&&typeof value==='number'&&context?.source&&/^[1-9][0-9]{0,39}$/.test(context.source))return context.source;
            return value;
          }) as unknown;
        } catch { return failure(stage, 'malformed_response'); }
        if (!object(data)) return failure(stage, 'malformed_response');
        if (response.ok && data.error === undefined) return success(data);
        if (data.error !== undefined && !object(data.error)) return failure(stage, 'malformed_response');
        const graphError = object(data.error) ? data.error : {};
        const providerCode = integer(graphError.code) ? graphError.code : undefined;
        const kind: ThreadsErrorKind = response.status >= 500 || response.status === 408 || graphError.is_transient === true ? 'transient' : response.status === 401 || providerCode === 190 ? 'authentication' : response.status === 403 || providerCode === 10 || providerCode === 200 ? 'permission' : response.status === 429 || providerCode === 4 || providerCode === 17 || providerCode === 613 ? 'rate_limit' : 'rejected';
        const retry = response.headers.get('retry-after');
        return { ok: false, error: { stage, kind, http_status: response.status, ...(providerCode !== undefined ? { provider_code: providerCode } : {}), ...(integer(graphError.error_subcode) ? { provider_subcode: graphError.error_subcode } : {}), ...(retry && /^\d{1,7}$/.test(retry) ? { retry_after_seconds: Math.min(Number(retry), 86400) } : {}) } };
      };
      return await Promise.race([operation(), new Promise<ThreadsResult<RecordValue>>(resolve => { timer = setTimeout(() => { timeout = true; abort.abort(); resolve(failure(stage, 'timeout')); }, this.timeoutMs); })]);
    } catch { return failure(stage, timeout ? 'timeout' : 'transport'); }
    finally { if (timer) clearTimeout(timer); }
  }
  async exchangeCode(input: { clientId: string; clientSecret: string; redirectUri: string; code: string }): Promise<ThreadsResult<ThreadsShortToken>> {
    if (!numericId(input.clientId) || !token(input.clientSecret) || !token(input.code) || !redirectUri(input.redirectUri)) return failure('code_exchange', 'invalid_input');
    const result = await this.request('code_exchange', 'oauth/access_token', { oauth: true, method: 'POST', params: { client_id: input.clientId, client_secret: input.clientSecret, redirect_uri: input.redirectUri, code: input.code, grant_type: 'authorization_code' } });
    if (!result.ok) return result;
    const data = result.value;
    if(!token(data.access_token))return schemaFailure('code_exchange','access_token',data.access_token);
    if(!numericId(data.user_id))return schemaFailure('code_exchange','user_id',data.user_id);
    if(data.expires_in!==undefined&&(!integer(data.expires_in)||data.expires_in===0))return schemaFailure('code_exchange','expires_in',data.expires_in);
    return success({ access_token: data.access_token, user_id: data.user_id, ...(integer(data.expires_in) ? { expires_in: data.expires_in } : {}) });
  }
  private async longToken(stage: 'token_exchange' | 'refresh', path: string, params: Record<string, string>): Promise<ThreadsResult<ThreadsLongToken>> {
    const result = await this.request(stage, path, { oauth: true, params });
    if (!result.ok) return result;
    const data = result.value;
    if(!token(data.access_token))return schemaFailure(stage,'access_token',data.access_token);
    if(typeof data.token_type!=='string'||data.token_type.toLowerCase()!=='bearer')return schemaFailure(stage,'token_type',data.token_type);
    if(!integer(data.expires_in)||data.expires_in===0)return schemaFailure(stage,'expires_in',data.expires_in);
    return success({ access_token: data.access_token, token_type: 'bearer', expires_in: data.expires_in });
  }
  async exchangeLongLived(input: { clientSecret: string; accessToken: string }): Promise<ThreadsResult<ThreadsLongToken>> {
    if (!token(input.clientSecret) || !token(input.accessToken)) return failure('token_exchange', 'invalid_input');
    return this.longToken('token_exchange', 'access_token', { grant_type: 'th_exchange_token', client_secret: input.clientSecret, access_token: input.accessToken });
  }
  async refreshToken(input: { accessToken: string }): Promise<ThreadsResult<ThreadsLongToken>> {
    if (!token(input.accessToken)) return failure('refresh', 'invalid_input');
    return this.longToken('refresh', 'refresh_access_token', { grant_type: 'th_refresh_token', access_token: input.accessToken });
  }
  async profile(input: { accessToken: string }): Promise<ThreadsResult<ThreadsProfile>> {
    if (!token(input.accessToken)) return failure('profile', 'invalid_input');
    const result = await this.request('profile', 'me', { accessToken: input.accessToken, params: { fields: 'id,username' } });
    if (!result.ok) return result;
    const data = result.value;
    if(!numericId(data.id))return schemaFailure('profile','id',data.id);
    if(!boundedString(data.username,100)||!/^[A-Za-z0-9_.]{1,100}$/.test(data.username))return schemaFailure('profile','username',data.username);
    return success({ id: data.id, username: data.username });
  }
  async debugToken(input: { accessToken: string; appAccessToken: string }): Promise<ThreadsResult<ThreadsTokenInspection>> {
    if (!token(input.accessToken) || !token(input.appAccessToken)) return failure('debug_token', 'invalid_input');
    const result = await this.request('debug_token', 'debug_token', { oauth: true, accessToken: input.appAccessToken, params: { input_token: input.accessToken } });
    if (!result.ok) return result;
    const data = result.value.data;
    if(!object(data))return schemaFailure('debug_token','inspection',data);
    if(typeof data.is_valid!=='boolean')return schemaFailure('debug_token','is_valid',data.is_valid);
    if(data.app_id!==undefined&&!numericId(data.app_id))return schemaFailure('debug_token','app_id',data.app_id);
    if(!numericId(data.user_id))return schemaFailure('debug_token','user_id',data.user_id);
    if(!integer(data.expires_at))return schemaFailure('debug_token','expires_at',data.expires_at);
    if(!Array.isArray(data.scopes)||data.scopes.length>50||data.scopes.some(scope=>typeof scope!=='string'||!/^[a-z_]{1,100}$/.test(scope)))return schemaFailure('debug_token','scopes',data.scopes);
    return success({ is_valid: data.is_valid, ...(data.app_id!==undefined?{app_id:data.app_id as string}:{}), user_id: data.user_id, expires_at: data.expires_at, scopes: [...new Set(data.scopes)] as string[] });
  }
  async createTextContainer(input: { userId: string; accessToken: string; text: string }): Promise<ThreadsResult<ThreadsContainer>> {
    // The fixed false flag is mandatory. Never accept auto_publish_text or additional options from callers.
    if (!numericId(input.userId) || !token(input.accessToken) || typeof input.text !== 'string' || !input.text.trim() || Array.from(input.text).length > 500) return failure('create', 'invalid_input');
    const result = await this.request('create', `${input.userId}/threads`, { method: 'POST', accessToken: input.accessToken, params: { media_type: 'TEXT', text: input.text, auto_publish_text: 'false' } });
    if (!result.ok) return result;
    return numericId(result.value.id) ? success({ id: result.value.id }) : failure('create', 'malformed_response');
  }
  async containerStatus(input: { containerId: string; accessToken: string }): Promise<ThreadsResult<ThreadsContainerStatus>> {
    if (!numericId(input.containerId) || !token(input.accessToken)) return failure('container_status', 'invalid_input');
    const result = await this.request('container_status', input.containerId, { accessToken: input.accessToken, params: { fields: 'id,status' } });
    if (!result.ok) return result;
    const data = result.value;
    if (data.id !== input.containerId || !['IN_PROGRESS', 'FINISHED', 'PUBLISHED', 'ERROR', 'EXPIRED'].includes(data.status as string)) return failure('container_status', 'malformed_response');
    return success({ id: input.containerId, status: data.status as ThreadsContainerStatus['status'] });
  }
  async createMediaContainer(input:{userId:string;accessToken:string;text:string;altText:string;kind:'IMAGE'|'VIDEO';url:string;carouselItem:boolean}):Promise<ThreadsResult<ThreadsContainer>>{
    let validUrl=false;try{const u=new URL(input.url);validUrl=u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.search&&!u.hash&&u.hostname!=='localhost'&&!u.hostname.endsWith('.localhost')&&!/^[\d.]+$/.test(u.hostname)&&!u.hostname.includes(':')&&new RegExp('^/provider-media/threads/[A-Za-z0-9_-]{43}\\.'+(input.kind==='VIDEO'?'mp4':'png')+'$').test(u.pathname);}catch{/* Closed validation. */}
    if(!numericId(input.userId)||!token(input.accessToken)||!validUrl||!['IMAGE','VIDEO'].includes(input.kind)||typeof input.carouselItem!=='boolean'||typeof input.text!=='string'||Array.from(input.text).length>500||typeof input.altText!=='string'||input.altText.length>1000)return failure('create','invalid_input');
    const result=await this.request('create',`${input.userId}/threads`,{method:'POST',accessToken:input.accessToken,params:{media_type:input.kind,[input.kind==='IMAGE'?'image_url':'video_url']:input.url,is_carousel_item:String(input.carouselItem),auto_publish_text:'false',...input.carouselItem?{}:{text:input.text},...input.altText?{alt_text:input.altText}:{}}});
    if(!result.ok)return result;return numericId(result.value.id)?success({id:result.value.id}):failure('create','malformed_response');
  }
  async createCarouselContainer(input:{userId:string;accessToken:string;text:string;children:string[]}):Promise<ThreadsResult<ThreadsContainer>>{
    if(!numericId(input.userId)||!token(input.accessToken)||typeof input.text!=='string'||Array.from(input.text).length>500||!Array.isArray(input.children)||input.children.length<2||input.children.length>10||input.children.some(v=>!numericId(v))||new Set(input.children).size!==input.children.length)return failure('create','invalid_input');
    const result=await this.request('create',`${input.userId}/threads`,{method:'POST',accessToken:input.accessToken,params:{media_type:'CAROUSEL',children:input.children.join(','),text:input.text,auto_publish_text:'false'}});
    if(!result.ok)return result;return numericId(result.value.id)?success({id:result.value.id}):failure('create','malformed_response');
  }
  async publishContainer(input: { userId: string; containerId: string; accessToken: string }): Promise<ThreadsPublishOutcome> {
    if (!numericId(input.userId) || !numericId(input.containerId) || !token(input.accessToken)) return { outcome: 'rejected', error: { stage: 'publish', kind: 'invalid_input' } };
    const result = await this.request('publish', `${input.userId}/threads_publish`, { method: 'POST', accessToken: input.accessToken, params: { creation_id: input.containerId } });
    if (result.ok) return numericId(result.value.id) ? { outcome: 'published', remote_id: result.value.id } : { outcome: 'uncertain', error: { stage: 'publish', kind: 'malformed_response' } };
    const error = result.error;
    // A retry decision is never made here. Even an explicit rejection is returned to the service for review.
    const rejected = error.http_status !== undefined && error.http_status >= 400 && error.http_status < 500 && ![408, 409, 425, 429].includes(error.http_status) && error.provider_code !== undefined && !['transient', 'transport', 'timeout'].includes(error.kind);
    return { outcome: rejected ? 'rejected' : 'uncertain', error };
  }
  async publication(input: { postId: string; accessToken: string;includeMedia?:boolean }): Promise<ThreadsResult<ThreadsPublication>> {
    if (!numericId(input.postId) || !token(input.accessToken)) return failure('publication', 'invalid_input');
    const result = await this.request('publication', input.postId, { accessToken: input.accessToken, params: { fields: 'id,owner,username,text,permalink,timestamp'+(input.includeMedia?',media_type,children{id,media_type}':'') } });
    if (!result.ok) return result;
    const data = result.value;
    if (data.id !== input.postId || !object(data.owner) || !numericId(data.owner.id) || !boundedString(data.username, 100) || !boundedString(data.text, 10000) || !boundedString(data.timestamp, 100) || !Number.isFinite(Date.parse(data.timestamp))) return failure('publication', 'malformed_response');
    if(input.includeMedia&&(!['IMAGE','VIDEO','CAROUSEL_ALBUM'].includes(String(data.media_type))||data.media_type==='CAROUSEL_ALBUM'&&(!object(data.children)||!Array.isArray(data.children.data)||data.children.data.length>10||data.children.data.some((c:unknown)=>!object(c)||!numericId(c.id)||!['IMAGE','VIDEO'].includes(String(c.media_type))))))return failure('publication','malformed_response');
    return success({...(input.includeMedia?{media_type:data.media_type as string,...data.media_type==='CAROUSEL_ALBUM'?{children:(data.children as {data:{id:string;media_type:string}[]}).data}:{}}:{}), id: input.postId, owner_id: data.owner.id, username: data.username, text: data.text, permalink: permalink(data.permalink), timestamp: data.timestamp });
  }
  async publishingLimit(input: { userId: string; accessToken: string }): Promise<ThreadsResult<ThreadsPublishingLimit>> {
    if (!numericId(input.userId) || !token(input.accessToken)) return failure('publishing_limit', 'invalid_input');
    const result = await this.request('publishing_limit', `${input.userId}/threads_publishing_limit`, { accessToken: input.accessToken, params: { fields: 'quota_usage,config' } });
    if (!result.ok) return result;
    const data = result.value.data;
    if (!Array.isArray(data) || data.length !== 1 || !object(data[0]) || !integer(data[0].quota_usage) || !object(data[0].config) || !integer(data[0].config.quota_total) || !integer(data[0].config.quota_duration)) return failure('publishing_limit', 'malformed_response');
    return success({ quota_usage: data[0].quota_usage, quota_total: data[0].config.quota_total, quota_duration: data[0].config.quota_duration });
  }
}
