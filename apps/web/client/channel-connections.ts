import {useCallback,useEffect,useState} from 'react';
import type {Provider} from '../../../packages/domain/editorial-types.js';
import type {ConnectionDTO} from '../../../packages/domain/connections-types.js';
import type {InstagramConnectionDTO} from '../../../packages/domain/instagram-connections.js';
import type {FacebookConnectionDTO} from '../../../packages/domain/facebook-connections.js';
import {api} from './api.js';
export type ChannelConnection={state:'loading'|'empty'|'connected'|'review'|'reconnect'|'error';accounts:{id:string;name:string}[]};
type Channels=Record<Provider,ChannelConnection>;
const initial=():Channels=>({threads:{state:'loading',accounts:[]},instagram:{state:'loading',accounts:[]},facebook:{state:'loading',accounts:[]}});
const providers=['threads','instagram','facebook'] as const;
export const connectionsChanged=()=>window.dispatchEvent(new Event('sosiolab:connections-changed'));
export function useChannelConnections(brandId:string){
 const [revision,setRevision]=useState(0),[snapshot,setSnapshot]=useState<{brand:string;channels:Channels}>({brand:'',channels:initial()});
 const reload=useCallback(()=>setRevision(v=>v+1),[]);
 useEffect(()=>{window.addEventListener('sosiolab:connections-changed',reload);return()=>window.removeEventListener('sosiolab:connections-changed',reload);},[reload]);
 useEffect(()=>{
  let active=true;if(!brandId)return;setSnapshot(old=>old.brand===brandId?old:{brand:brandId,channels:initial()});
  for(const provider of providers){const path=provider==='threads'?'/connections':`/${provider}/connections`;
   void api<{connections:(ConnectionDTO|InstagramConnectionDTO|FacebookConnectionDTO)[]}>(`${path}?brand_id=${encodeURIComponent(brandId)}`).then(result=>{
    if(!Array.isArray(result.connections))throw new Error('invalid_connections');
    const rows=result.connections.filter(r=>r.brand_id===brandId&&r.provider===provider&&(!('is_mock'in r)||r.is_mock===false)&&(!('mode'in r)||r.mode==='live'));
    const valid=rows.filter(r=>{const expiry='access_valid_until'in r?r.access_valid_until:r.token_expires_at;return r.state==='connected'&&typeof r.account_id==='string'&&Boolean(r.account_id)&&(!('missing_scopes'in r)||r.missing_scopes.length===0)&&(!expiry||Number.isFinite(Date.parse(expiry))&&Date.parse(expiry)>Date.now());});
    const accounts=valid.map(r=>({id:r.account_id!,name:'page_name'in r?r.page_name||'Facebook Page':'username'in r&&r.username?'@'+r.username.replace(/^@/,''):'display_name'in r&&r.display_name?r.display_name:'Akun '+provider})).filter((a,i,all)=>all.findIndex(b=>b.id===a.id)===i);
    const state:ChannelConnection['state']=accounts.length?'connected':rows.some(r=>['connected','reconnect_required','limited'].includes(r.state))?'reconnect':rows.some(r=>['awaiting_confirmation','authorization_pending'].includes(r.state))?'review':'empty';
    if(active)setSnapshot(old=>old.brand===brandId?{brand:brandId,channels:{...old.channels,[provider]:{state,accounts}}}:old);
   }).catch(()=>{if(active)setSnapshot(old=>old.brand===brandId?{brand:brandId,channels:{...old.channels,[provider]:{state:'error',accounts:[]}}}:old);});
  }
  return()=>{active=false;};
 },[brandId,revision]);
 return {channels:snapshot.brand===brandId?snapshot.channels:initial(),reload};
}
