/** Server-only values. Persist this envelope ONLY inside TokenVault ciphertext/AAD.
 * No endpoint accepts an envelope or an imported token from a client.
 */
export interface ThreadsCredential {
 version:1; source:'authenticated_code_exchange'; appId:string; userId:string;
 accessToken:string; issuedAt:number; refreshedAt:number; expiresAt:number;
}
export interface ThreadsRefreshStatus {ready:boolean;available_at:string|null;reason:'ready'|'reconnect_required'|'too_soon'|'expired'}
// Local conservative cadence, not a promise about a provider's future limits.
export const THREADS_REFRESH_INTERVAL_MS=24*60*60*1000;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,39}$/.test(v);
const instant=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0&&Number(v)<8640000000000000;
export function readThreadsCredential(sealedPlaintext:string,appId:string,userId:string,now:Date):ThreadsCredential|null{
 try{
  if(sealedPlaintext.length>18000)return null;
  const v=JSON.parse(sealedPlaintext) as ThreadsCredential;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='accessToken,appId,expiresAt,issuedAt,refreshedAt,source,userId,version'||v.version!==1||v.source!=='authenticated_code_exchange'||!id(v.appId)||!id(v.userId)||v.appId!==appId||v.userId!==userId||typeof v.accessToken!=='string'||!/^[\x21-\x7e]{1,8192}$/.test(v.accessToken)||![v.issuedAt,v.refreshedAt,v.expiresAt].every(instant)||v.issuedAt>v.refreshedAt||v.refreshedAt>now.getTime()||v.expiresAt<=v.refreshedAt)return null;
  return v;
 }catch{return null;}
}
export function threadsRefreshStatus(value:string,appId:string,userId:string,now:Date):ThreadsRefreshStatus{
 const credential=readThreadsCredential(value,appId,userId,now);
 if(!credential)return {ready:false,available_at:null,reason:'reconnect_required'};
 if(credential.expiresAt<=now.getTime())return {ready:false,available_at:null,reason:'expired'};
 const next=credential.refreshedAt+THREADS_REFRESH_INTERVAL_MS;
 return {ready:now.getTime()>=next,available_at:new Date(next).toISOString(),reason:now.getTime()>=next?'ready':'too_soon'};
}
