import type {Provider} from '../../../packages/domain/editorial-types.js';
export const channels:Provider[]=['threads','instagram','facebook'];
export const channelNames:Record<Provider,string>={threads:'Threads',instagram:'Instagram',facebook:'Facebook'};
export const showLocalSimulation = typeof window!=='undefined'&&['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);
export function channelFromPath(path:string):Provider|undefined{return channels.find(p=>path===`/app/${p}`||path.startsWith(`/app/${p}/`));}
export function channelPath(provider:Provider,section=''){return `/app/${provider}${section?'/'+section:''}`;}
export function canonicalChannelPath(path:string){
 if(!showLocalSimulation&&(path==='/app/operations'||path==='/app/publications'||path.startsWith('/app/publications/')))return '/app';
 if(path==='/app/accounts')return '/app/threads/settings';
 for(const p of channels)if(path===`/app/accounts/${p}`)return channelPath(p,'settings');
 for(const p of channels)if(path===channelPath(p,'content'))return channelPath(p,'list');
 if(path==='/app/threads/guide')return '/app/threads/settings/guide';
 return path;
}
