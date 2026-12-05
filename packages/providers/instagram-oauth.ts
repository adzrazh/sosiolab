export const INSTAGRAM_SCOPES = ['instagram_business_basic', 'instagram_business_content_publish'] as const;
export const INSTAGRAM_API_VERSION = 'v26.0';
type Stage = 'code_exchange' | 'token_exchange' | 'profile' | 'refresh';
type Kind = 'invalid_input' | 'transport' | 'timeout' | 'redirect' | 'malformed_response' | 'response_too_large' | 'authentication' | 'permission' | 'rate_limit' | 'transient' | 'rejected' | 'identity_mismatch' | 'account_type';
export class InstagramOAuthError extends Error {
  constructor(readonly stage: Stage, readonly kind: Kind) {super(`instagram_${stage}_${kind}`); this.name = 'InstagramOAuthError';}
}
export type InstagramFetch = (url: URL, init: RequestInit) => Promise<Response>;
export interface InstagramProfile {id: string; user_id: string; username: string; account_type: 'BUSINESS' | 'MEDIA_CREATOR'}
interface ShortToken {access_token: string; user_id: string; scopes: string[]}
interface LongToken {access_token: string; expires_in: number}
type RecordValue = Record<string, unknown>;
const object = (v: unknown): v is RecordValue => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);
const token = (v: unknown): v is string => typeof v === 'string' && /^[\x21-\x7e]{1,8192}$/.test(v);
const epoch = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0 && Number(v) < 8_640_000_000_000_000;
const scopes = (v: unknown): string[] | null => {
  const items = typeof v === 'string' ? v.split(',').map(s => s.trim()) : v;
  return Array.isArray(items) && items.length <= 30 && items.every(s => typeof s === 'string' && /^[a-z_]{1,100}$/.test(s)) ? [...new Set(items)] as string[] : null;
};
function redirect(value: string): boolean {
  try {const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && !['localhost','127.0.0.1','[::1]'].includes(u.hostname);} catch {return false;}
}
function single(data: RecordValue, stage: Stage): RecordValue {
  if (!('data' in data)) return data;
  if (Object.keys(data).some(k => k !== 'data') || !Array.isArray(data.data) || data.data.length !== 1 || !object(data.data[0])) throw new InstagramOAuthError(stage, 'malformed_response');
  return data.data[0];
}
/** Instagram Login only; deliberately has no media creation or publication methods. */
export class InstagramOAuthClient {
  constructor(private readonly fetcher: InstagramFetch, private readonly timeoutMs = 15000) {
    if (typeof fetcher !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000) throw new Error('instagram_configuration_invalid');
  }
  authorizationUrl(input: {clientId: string; redirectUri: string; state: string}): string {
    if (!id(input.clientId) || !redirect(input.redirectUri) || !/^[A-Za-z0-9_-]{43}$/.test(input.state)) throw new InstagramOAuthError('code_exchange', 'invalid_input');
    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.search = new URLSearchParams({client_id: input.clientId, redirect_uri: input.redirectUri, response_type: 'code', scope: INSTAGRAM_SCOPES.join(','), state: input.state, enable_fb_login: 'false', force_reauth: 'true'}).toString();
    return url.href; // Sensitive state is consumed only by the owner redirect route.
  }
  private async request(stage: Stage, path: string, params: Record<string, string>, post = false): Promise<RecordValue> {
    const origin = stage === 'code_exchange' ? 'https://api.instagram.com' : 'https://graph.instagram.com';
    const url = new URL(path, origin), headers = {Accept: 'application/json'};
    let body: FormData | undefined;
    if (post) {body = new FormData(); for (const [k,v] of Object.entries(params)) body.set(k,v);} else url.search = new URLSearchParams(params).toString();
    const abort = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const operation = async () => {
        const response = await this.fetcher(url, {method: post ? 'POST' : 'GET', headers, body, signal: abort.signal, redirect: 'error'});
        if (response.redirected || response.status >= 300 && response.status < 400 || response.url && new URL(response.url).origin !== origin) throw new InstagramOAuthError(stage, 'redirect');
        const limit = 65536;
        if (Number(response.headers.get('content-length')) > limit) {await response.body?.cancel().catch(() => undefined); throw new InstagramOAuthError(stage, 'response_too_large');}
        const reader = response.body?.getReader(); let count = 0; const chunks: Uint8Array[] = [];
        if (reader) try {while (true) {const next = await reader.read(); if (next.done) break; count += next.value.length; if (count > limit) {await reader.cancel().catch(() => undefined); throw new InstagramOAuthError(stage, 'response_too_large');} chunks.push(next.value);}} finally {reader.releaseLock();}
        let data: unknown;
        try {data = JSON.parse(Buffer.concat(chunks,count).toString('utf8'), (key: string, value: unknown, context?: {source?: string}) => ['id','user_id'].includes(key) && typeof value === 'number' && context?.source && /^[1-9][0-9]{0,31}$/.test(context.source) ? context.source : value) as unknown;} catch {throw new InstagramOAuthError(stage, 'malformed_response');}
        if (!object(data)) throw new InstagramOAuthError(stage, 'malformed_response');
        if (!response.ok || data.error || data.error_type || data.error_message) {
          const error = object(data.error) ? data.error : data;
          const kind: Kind = response.status === 401 || error.code === 190 ? 'authentication' : response.status === 403 || error.code === 10 || error.code === 200 ? 'permission' : response.status === 429 ? 'rate_limit' : response.status >= 500 || response.status === 408 || error.is_transient === true ? 'transient' : 'rejected';
          throw new InstagramOAuthError(stage, kind);
        }
        return data;
      };
      return await Promise.race([operation(), new Promise<never>((_resolve,reject) => {timer = setTimeout(() => {abort.abort(); reject(new InstagramOAuthError(stage,'timeout'));},this.timeoutMs);})]);
    } catch (error) {if (error instanceof InstagramOAuthError) throw error; throw new InstagramOAuthError(stage,'transport');}
    finally {if (timer) clearTimeout(timer);}
  }
  async exchangeCode(input: {clientId: string; clientSecret: string; redirectUri: string; code: string}): Promise<ShortToken> {
    if (!id(input.clientId) || !token(input.clientSecret) || !token(input.code) || !redirect(input.redirectUri)) throw new InstagramOAuthError('code_exchange','invalid_input');
    const data = single(await this.request('code_exchange','/oauth/access_token',{client_id: input.clientId, client_secret: input.clientSecret, redirect_uri: input.redirectUri, code: input.code, grant_type: 'authorization_code'},true),'code_exchange');
    const granted = scopes(data.permissions);
    if (!token(data.access_token) || !id(data.user_id) || !granted) throw new InstagramOAuthError('code_exchange','malformed_response');
    return {access_token: data.access_token,user_id: data.user_id,scopes: granted};
  }
  private async longToken(stage: 'token_exchange' | 'refresh', params: Record<string,string>): Promise<LongToken> {
    const data = await this.request(stage,stage === 'refresh' ? '/refresh_access_token' : '/access_token',params);
    if (!token(data.access_token) || typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer' || !Number.isSafeInteger(data.expires_in) || Number(data.expires_in) < 1 || Number(data.expires_in) > 90 * 86400) throw new InstagramOAuthError(stage,'malformed_response');
    return {access_token: data.access_token, expires_in: Number(data.expires_in)};
  }
  exchangeLongLived(input: {clientSecret: string; accessToken: string}): Promise<LongToken> {
    if (!token(input.clientSecret) || !token(input.accessToken)) throw new InstagramOAuthError('token_exchange','invalid_input');
    return this.longToken('token_exchange',{grant_type: 'ig_exchange_token',client_secret: input.clientSecret,access_token: input.accessToken});
  }
  refreshToken(accessToken: string): Promise<LongToken> {
    if (!token(accessToken)) throw new InstagramOAuthError('refresh','invalid_input');
    return this.longToken('refresh',{grant_type: 'ig_refresh_token',access_token: accessToken});
  }
  async profile(accessToken: string): Promise<InstagramProfile> {
    if (!token(accessToken)) throw new InstagramOAuthError('profile','invalid_input');
    const data = single(await this.request('profile',`/${INSTAGRAM_API_VERSION}/me`,{fields: 'id,user_id,username,account_type',access_token: accessToken}),'profile');
    if (!id(data.id) || !id(data.user_id) || typeof data.username !== 'string' || !/^[A-Za-z0-9_.]{1,30}$/.test(data.username) || typeof data.account_type !== 'string') throw new InstagramOAuthError('profile','malformed_response');
    const accountType = data.account_type.toUpperCase();
    if (accountType !== 'BUSINESS' && accountType !== 'MEDIA_CREATOR') throw new InstagramOAuthError('profile','account_type');
    return {id: data.id,user_id: data.user_id,username: data.username,account_type: accountType};
  }
}
interface Credential {
  version: 1; source: 'authenticated_instagram_exchange'; appId: string; subjectId: string; userId: string;
  accessToken: string; scopes: string[]; issuedAt: number; refreshedAt: number; expiresAt: number;
}
export interface InstagramIdentity {providerId: string; subjectId: string; username: string; accountType: 'BUSINESS' | 'MEDIA_CREATOR'; scopes: string[]; credential: string; expiresAt: Date}
export interface InstagramGateway {exchange(code: string, now: Date): Promise<InstagramIdentity>; refresh(providerId: string, credential: string, now: Date): Promise<InstagramIdentity>}
export function readInstagramCredential(value: string, appId: string, userId: string, now: Date): Credential | null {
  try {
    if (value.length > 16384) return null; const c = JSON.parse(value) as Credential;
    if (!object(c) || Object.keys(c).sort().join(',') !== 'accessToken,appId,expiresAt,issuedAt,refreshedAt,scopes,source,subjectId,userId,version' || c.version !== 1 || c.source !== 'authenticated_instagram_exchange' || !id(c.appId) || !id(c.userId) || !id(c.subjectId) || c.appId !== appId || c.userId !== userId || !token(c.accessToken) || !Array.isArray(c.scopes) || !scopes(c.scopes) || ![c.issuedAt,c.refreshedAt,c.expiresAt].every(epoch) || c.issuedAt > c.refreshedAt || c.refreshedAt > now.getTime() || c.expiresAt <= c.refreshedAt) return null;
    return c;
  } catch {return null;}
}
export function instagramGateway(client: InstagramOAuthClient, config: {clientId: string; clientSecret: string; redirectUri: string}): InstagramGateway {
  const identity = (profile: InstagramProfile, c: Credential): InstagramIdentity => ({providerId: profile.user_id,subjectId: profile.id,username: profile.username,accountType: profile.account_type,scopes: c.scopes,credential: JSON.stringify(c),expiresAt: new Date(c.expiresAt)});
  return {
    async exchange(code,now) {
      const short = await client.exchangeCode({...config,code});
      const long = await client.exchangeLongLived({clientSecret: config.clientSecret,accessToken: short.access_token});
      const profile = await client.profile(long.access_token);
      if (profile.id !== short.user_id) throw new InstagramOAuthError('profile','identity_mismatch');
      return identity(profile,{version: 1,source: 'authenticated_instagram_exchange',appId: config.clientId,subjectId: profile.id,userId: profile.user_id,accessToken: long.access_token,scopes: short.scopes,issuedAt: now.getTime(),refreshedAt: now.getTime(),expiresAt: now.getTime()+long.expires_in*1000});
    },
    async refresh(providerId,value,now) {
      const c = readInstagramCredential(value,config.clientId,providerId,now);
      if (!c || c.expiresAt <= now.getTime() || now.getTime() < c.refreshedAt+86400000) throw new InstagramOAuthError('refresh','invalid_input');
      const long = await client.refreshToken(c.accessToken), profile = await client.profile(long.access_token);
      if (profile.id !== c.subjectId || profile.user_id !== providerId) throw new InstagramOAuthError('profile','identity_mismatch');
      // Scope metadata is from the last authenticated OAuth grant; this is not a fresh publish capability check.
      return identity(profile,{...c,accessToken: long.access_token,refreshedAt: now.getTime(),expiresAt: now.getTime()+long.expires_in*1000});
    },
  };
}
