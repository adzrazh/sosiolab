import {ThreadsClient} from './threads.js';
import type {SimulationIdentity} from './threads-simulation.js';
import {ThreadsOAuthFailure} from './threads-oauth-diagnostics.js';
import type {ThreadsResult} from './threads.js';
import {readThreadsCredential,threadsRefreshStatus,type ThreadsCredential,type ThreadsRefreshStatus} from './threads-credentials.js';
export class ThreadsRefreshUnavailable extends Error {
 constructor(readonly reason:Exclude<ThreadsRefreshStatus['reason'],'ready'>){super('threads_refresh_unavailable');}
}
export interface ThreadsOAuthGateway {
 exchange(connectionId:string,code:string,now:Date):Promise<SimulationIdentity|null>;
 refresh(providerId:string,accessToken:string,now:Date):Promise<SimulationIdentity|null>;
 refreshStatus?(providerId:string,credential:string,now:Date):ThreadsRefreshStatus;
}
/** Only token/profile/inspection operations. This gateway has no publication method. */
export function threadsOAuthGateway(client:ThreadsClient,config:{clientId:string;clientSecret:string;redirectUri:string}):ThreadsOAuthGateway {
 function checked<T>(result:ThreadsResult<T>):T{
  if(result.ok)return result.value;
  throw new ThreadsOAuthFailure(result.error.stage,result.error.kind,result.error.validation_field,result.error.actual_type);
 }
 async function inspect(accessToken:string,lifetime:number,now:Date,expectedId:string):Promise<SimulationIdentity>{
  const profile=checked(await client.profile({accessToken}));
  // The official sample authenticates debug_token with the token being inspected.
  const data=checked(await client.debugToken({accessToken,appAccessToken:accessToken}));
  if(!data.is_valid)throw new ThreadsOAuthFailure('inspection','invalid');
  // Callers prove app binding via fresh authenticated exchanges or a validated
  // server-created envelope loaded from TokenVault. Never infer it from app name.
  if(data.app_id!==undefined&&data.app_id!==config.clientId)throw new ThreadsOAuthFailure('inspection','app_mismatch');
  if(data.user_id!==profile.id||data.user_id!==expectedId)throw new ThreadsOAuthFailure('inspection','user_mismatch');
  if(data.expires_at*1000<=now.getTime())throw new ThreadsOAuthFailure('inspection','expired');
  const expiresAt=new Date(Math.min(now.getTime()+lifetime*1000,data.expires_at*1000));
  return {providerId:data.user_id,name:`@${profile.username}`,username:profile.username,scopes:data.scopes,token:accessToken,expiresAt};
 }
 return {
  refreshStatus(providerId,credential,now){return threadsRefreshStatus(credential,config.clientId,providerId,now);},
  async exchange(_id,code,now){
   const short=checked(await client.exchangeCode({...config,code}));
   const long=checked(await client.exchangeLongLived({clientSecret:config.clientSecret,accessToken:short.access_token}));
   const identity=await inspect(long.access_token,long.expires_in,now,short.user_id);
   const credential:ThreadsCredential={version:1,source:'authenticated_code_exchange',appId:config.clientId,userId:identity.providerId,accessToken:identity.token,issuedAt:now.getTime(),refreshedAt:now.getTime(),expiresAt:identity.expiresAt.getTime()};
   return {...identity,token:JSON.stringify(credential)};
  },
  async refresh(providerId,value,now){
   const status=threadsRefreshStatus(value,config.clientId,providerId,now);
   if(!status.ready)throw new ThreadsRefreshUnavailable(status.reason as Exclude<ThreadsRefreshStatus['reason'],'ready'>);
   const previous=readThreadsCredential(value,config.clientId,providerId,now)!;
   const result=checked(await client.refreshToken({accessToken:previous.accessToken}));
   const identity=await inspect(result.access_token,result.expires_in,now,providerId);
   return {...identity,token:JSON.stringify({...previous,accessToken:identity.token,refreshedAt:now.getTime(),expiresAt:identity.expiresAt.getTime()})};
  }
 };
}
