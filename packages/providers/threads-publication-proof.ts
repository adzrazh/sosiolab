import {createHash} from 'node:crypto';
import type {ThreadsClient} from './threads.js';
export interface PublicationExpected {
 postId:string;userId:string;username:string;text:string;snapshotHash:string;
 scheduledAt:string;sendStartedAt:string;completedAt:string;observedPermalink:string;
}
export type PublicationProof={verified:false;reason:'expected_invalid'|'provider_unavailable'|'identity_mismatch'|'text_mismatch'|'timestamp_mismatch'|'permalink_mismatch'}|{
 verified:true;remote_id:string;owner_id:string;username:string;text_sha256:string;snapshot_hash:string;timestamp:string;permalink:string;
};
function postPath(value:string):string|null{
 try{const u=new URL(value);return u.protocol==='https:'&&['threads.com','www.threads.com','threads.net','www.threads.net'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&/^\/@[A-Za-z0-9_.]{1,100}\/post\/[A-Za-z0-9_-]{1,100}\/?$/.test(u.pathname)?u.pathname.replace(/\/$/,''):null;}catch{return null;}
}
/** One authenticated GET for an exact stored remote ID, never a search or retry of publishing. */
export async function verifyThreadsPublication(client:Pick<ThreadsClient,'publication'>,accessToken:string,expected:PublicationExpected,now=new Date()):Promise<PublicationProof>{
 const times=[expected.scheduledAt,expected.sendStartedAt,expected.completedAt].map(Date.parse),observed=postPath(expected.observedPermalink);
 if(![expected.postId,expected.userId].every(v=>/^[1-9][0-9]{0,39}$/.test(v))||!observed||!observed.startsWith('/@'+expected.username+'/post/')||!/^[a-f0-9]{64}$/.test(expected.snapshotHash)||!times.every(Number.isFinite)||!Number.isFinite(now.getTime())||times[1]<times[0]||times[2]<times[1]||times[1]>times[0]+900000||times[2]>now.getTime()+1000)return {verified:false,reason:'expected_invalid'};
 let result:Awaited<ReturnType<ThreadsClient['publication']>>;
 try{result=await client.publication({postId:expected.postId,accessToken});}catch{return {verified:false,reason:'provider_unavailable'};}
 if(!result.ok)return {verified:false,reason:'provider_unavailable'};
 const p=result.value;
 if(p.id!==expected.postId||p.owner_id!==expected.userId||p.username!==expected.username)return {verified:false,reason:'identity_mismatch'};
 if(p.text!==expected.text)return {verified:false,reason:'text_mismatch'};
 const timestamp=Date.parse(p.timestamp);
 if(!Number.isFinite(timestamp)||timestamp<Math.max(times[0]-1000,times[1]-15000)||timestamp>Math.min(times[2]+15000,now.getTime()+1000))return {verified:false,reason:'timestamp_mismatch'};
 if(!p.permalink||postPath(p.permalink)!==observed)return {verified:false,reason:'permalink_mismatch'};
 return {verified:true,remote_id:p.id,owner_id:p.owner_id,username:p.username,text_sha256:createHash('sha256').update(p.text).digest('hex'),snapshot_hash:expected.snapshotHash,timestamp:new Date(timestamp).toISOString(),permalink:p.permalink};
}
