import {randomBytes} from 'node:crypto';
import type {ConnectionScenario} from '../domain/connections-types.js';
export interface SimulationIdentity {providerId:string;name:string;username:string;scopes:string[];token:string;expiresAt:Date}
/** No HTTP transport. Every identity and credential produced here is fictitious. */
export async function simulateThreads(connectionId:string,scenario:ConnectionScenario,now:Date):Promise<SimulationIdentity|null>{
 if(scenario==='denied'||scenario==='exchange_timeout')return null;
 return {providerId:`mock:threads:${scenario==='other_identity'?'different:':''}${connectionId}`,name:'Akun Threads contoh',username:`demo_${connectionId.replaceAll('-','').slice(0,8)}`,scopes:scenario==='missing_scope'?['threads_basic']:['threads_basic','threads_content_publish'],token:`fixture-threads-${randomBytes(32).toString('base64url')}`,expiresAt:new Date(now.getTime()+60*86400000)};
}
