import {BrandIcon} from './icons.js';
import {lazy,Suspense,useEffect,useState} from 'react';
import type {Provider} from '../../../packages/domain/editorial-types.js';
import type {Brand,Identity} from './types.js';
import {channelNames,channelPath} from './channel-paths.js';
import {Icon,Link} from './ui.js';
const PostComposer=lazy(async()=>({default:(await import('./PostComposer.js')).PostComposer}));
import {AccountsPage} from './Accounts.js';
import {InstagramConnections} from './InstagramConnections.js';
import {FacebookConnections} from './FacebookConnections.js';
import {ThreadsPublishing} from './ThreadsPublishing.js';
import {InstagramPublishing} from './InstagramPublishing.js';
import {ThreadsGuide} from './ThreadsGuide.js';
import {ChannelWelcome} from './ChannelWelcome.js';
import {api} from './api.js';
import type {ChannelConnection} from './channel-connections.js';
const Calendar=lazy(async()=>({default:(await import('./Calendar.js')).PublishingCalendarPage}));
function FacebookPublishingStatus(){
 const [ready,setReady]=useState<boolean|null>(null);
 useEffect(()=>{
  let active=true;
  void api<{readiness:{available:boolean}}>('/facebook-publishing/readiness').then(
   result=>{if(active)setReady(result.readiness.available);},
   ()=>{if(active)setReady(false);},
  );
  return ()=>{active=false;};
 },[]);
 if(ready===null)return <p role="status">Memeriksa penerbitan Facebook…</p>;
 return <section className="panel-card"><h1>{ready?'Penjadwalan Reel Facebook aktif':'Penerbitan Facebook belum tersedia.'}</h1>
  <p>{ready?'Buat Reel dari kalender Facebook. Pilih Page, video, dan waktu terbit.':'Kamu bisa menyimpan video dan caption sebagai draf.'}</p>
  <Link className="button secondary" href={channelPath('facebook','list')}>Buka daftar Facebook</Link>
 </section>;
}
export function ChannelWorkspace({provider,path,brand,identity,connection,onRetry}:{provider:Provider;path:string;brand:Brand;identity:Identity;connection:ChannelConnection;onRetry:()=>void}){
 const base=channelPath(provider),section=path.slice(base.length+1),settings=section.startsWith('settings');
 const tab=settings?'settings':section==='list'?'list':'';
 const publishingSettings=['settings/controls','settings/publishing'].includes(section);
 const guide=section==='settings/guide'&&provider==='threads';
 const props={brands:[brand],selected:brand.id,identity};
 if(connection.state!=='connected'&&!settings)return <div className={`channel-workspace channel-${provider}`} data-channel={provider}><ChannelWelcome key={brand.id+provider} provider={provider} brand={brand} identity={identity} connection={connection} onRetry={onRetry}/></div>;
 if(section.startsWith('content/'))return <div className={`channel-workspace channel-${provider}`} data-channel={provider}><Suspense fallback={<p role="status">Membuka composer…</p>}><PostComposer key={path} provider={provider} brand={brand} identity={identity} contentId={section==='content/new'?undefined:section.slice('content/'.length)}/></Suspense></div>;
 return <div className={`channel-workspace channel-${provider}`} data-channel={provider}>
  <div className="channel-workspace-heading"><span className={'channel-symbol '+provider}><BrandIcon name={provider} size={24}/></span><div><strong>{channelNames[provider]}</strong><span>{!settings&&connection.accounts.length?connection.accounts.map(a=>a.name).join(', ')+' · ':''}{brand.name}</span></div></div>
  <nav className="workspace-tabs channel-tabs" aria-label={`Ruang ${channelNames[provider]}`}>
   {(connection.state==='connected'?[['','Kalender'],['list','Daftar'],['settings','Pengaturan']]:[['','Ringkasan'],['settings','Pengaturan']]).map(([key,label])=><Link key={key} href={channelPath(provider,key)} aria-current={tab===key?'page':undefined}>{label}</Link>)}
  </nav>
  {settings?<>
   {(publishingSettings||guide)&&<Link className="back-link" href={channelPath(provider,'settings')}><Icon name="back" size={16}/> Kembali ke pengaturan akun</Link>}
   {publishingSettings?provider==='threads'?<ThreadsPublishing {...props} managementOnly={section==='settings/controls'}/>:provider==='instagram'?<InstagramPublishing {...props} managementOnly={section==='settings/controls'}/>:<FacebookPublishingStatus/>:guide?<ThreadsGuide/>:provider==='threads'?<AccountsPage {...props}/>:provider==='instagram'?<InstagramConnections {...props}/>:<FacebookConnections {...props}/>}
  </>:<Suspense fallback={<p role="status">Menyiapkan kalender {channelNames[provider]}…</p>}><Calendar key={provider+tab} identity={identity} brand={brand} channel={provider} initialView={tab==='list'?'list':'month'}/></Suspense>}
 </div>;
}
