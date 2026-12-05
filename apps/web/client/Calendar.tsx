import {BrandIcon} from './icons.js';
import {lazy, Suspense, useEffect, useRef, useState} from 'react';
import {Temporal} from '@js-temporal/polyfill';
import type {CalendarEntry, PublishingCalendar} from '../../../packages/domain/publishing-calendar.js';
import type {Brand,Identity} from './types.js';
import {ContentActions} from './ContentActions.js';
import {api, failureMessage} from './api.js';
import {Badge, Icon, Link, PageIntro} from './ui.js';
import {Dialog} from './Dialog.js';
import type {Provider} from '../../../packages/domain/editorial-types.js';
import {channelNames,channelPath,showLocalSimulation} from './channel-paths.js';
import {calendarReturnUrl,validCalendarDate} from './composer-location.js';
import type {ComposerResult} from './PostComposer.js';
import type {ContentDTO} from '../../../packages/domain/editorial-types.js';

const PostComposer = lazy(async()=>({default:(await import('./PostComposer.js')).PostComposer}));
type ComposerSelection = {date:string;time:string;id?:string};

const platforms = {threads: 'Threads', instagram: 'Instagram', facebook: 'Facebook'};

const labels: Record<CalendarEntry['status'],string> = {draft:'Draf',scheduled:'Dijadwalkan', preparing:'Disiapkan', retry_wait:'Menunggu persiapan', publishing:'Sedang dikirim', published:'Terbit', blocked:'Terblokir', needs_review:'Perlu pemeriksaan', failed:'Gagal', cancelled:'Dibatalkan', approved:'Disetujui · belum dijadwalkan', invalidated:'Perlu review ulang'};
const waiting = ['scheduled','preparing','retry_wait','blocked'];
const dateLabel = (value: string) => Temporal.PlainDate.from(value).toLocaleString('id-ID',{day:'numeric',month:'long',year:'numeric'});
function stamp(entry: CalendarEntry, zone: string) {return Temporal.Instant.from(entry.scheduled_at).toZonedDateTimeISO(zone);}
function stateLabel(entry: CalendarEntry) {
  if (entry.is_mock && entry.status === 'published') return 'Simulasi selesai';
  return (entry.invalidated&&waiting.includes(entry.status)?'Approval perlu review · ':'') + labels[entry.status] + (entry.paused && waiting.includes(entry.status) ? ' · dijeda' : '');
}
function tone(entry: CalendarEntry) {return entry.status === 'published' ? 'success' : ['blocked','needs_review','failed','invalidated'].includes(entry.status) ? 'warning' : 'neutral';}

function SnapshotMedia({entry}: {entry: CalendarEntry}) {
  if (!entry.asset_id) return <div className="planner-preview-empty"><Icon name={entry.provider==='instagram'?'image':'edit'} size={30}/></div>;
  const source = `/api/v1/assets/${encodeURIComponent(entry.asset_id)}/file`;
  return entry.asset_mime === 'video/mp4'
    ? <video className="calendar-detail-image" src={source} controls playsInline preload="metadata" aria-label="Video pada snapshot"/>
    : <img className="calendar-detail-image" src={source} alt="Media pada snapshot"/>;
}

export function PublishingCalendarPage({brand,identity,initialView='month',channel}: {brand: Brand;identity?:Identity;initialView?:string;channel?:Provider}) {
  const zone = brand.timezone, today = Temporal.Now.plainDateISO(zone).toString();
  const q=new URLSearchParams(window.location.search),sameBrand=q.get('brand')===brand.id;
  const [focusId,setFocusId]=useState(()=>sameBrand&&/^[a-f0-9-]{36}$/i.test(q.get('focus')??'')?q.get('focus')!:'');
  const [savedKind,setSavedKind]=useState(()=>sameBrand&&['draft','scheduled'].includes(q.get('saved')??'')?q.get('saved')!:'');
  const [anchor,setAnchor] = useState(()=>sameBrand?validCalendarDate(q.get('date'))??today:today), [view,setView] = useState(()=>sameBrand&&['month','week','day','list'].includes(q.get('view')??'')?q.get('view')!:initialView);
  const [composer,setComposer]=useState<ComposerSelection|null>(()=>{
    const id=q.get('compose');
    if(!sameBrand||!channel||!id||!/^[a-f0-9-]{36}$/i.test(id))return null;
    return {id,date:anchor,time:''};
  });
  const [refresh,setRefresh]=useState(0);
  const [undated,setUndated]=useState<ContentDTO[]>([]),[undatedError,setUndatedError]=useState('');
  const [account,setAccount]=useState(''),[page,setPage]=useState(0);
  const [provider,setProvider] = useState(channel??''), [status,setStatus] = useState(''), [search,setSearch] = useState('');
  const [record,setRecord] = useState<{scope:string; value:PublishingCalendar}|null>(null), [error,setError] = useState(''), [loading,setLoading] = useState(true);
  const [detail,setDetail] = useState<CalendarEntry|null>(null), [day,setDay] = useState('');
  const sequence = useRef(0);
  const composerChanged=useRef(false);
  const chosen = Temporal.PlainDate.from(anchor || today);
  const monthStart = chosen.with({day:1});
  const first = view==='list'?monthStart:view === 'month' ? monthStart.subtract({days:monthStart.dayOfWeek-1}) : view === 'week' ? chosen.subtract({days:chosen.dayOfWeek-1}) : chosen;
  const count = view==='list'?monthStart.daysInMonth:view === 'month' ? Math.ceil((monthStart.dayOfWeek-1+monthStart.daysInMonth)/7)*7 : view === 'week' ? 7 : 1;
  const days = Array.from({length:count},(_,i)=>first.add({days:i}).toString());
  const from=days[0], to=days.at(-1)!, scope=[brand.id,zone,from,to,channel??''].join(':');
  const calendar=record?.scope===scope?record.value:null;
  async function load() {
    const request=++sequence.current;setLoading(true);setError('');setRecord(null);
    try {
      const query=new URLSearchParams({brand_id:brand.id,from,to,timezone:zone});
      if(channel)query.set('provider',channel);
      const result=await api<{calendar:PublishingCalendar}>(`/publishing-calendar?${query}`);
      const value=showLocalSimulation?result.calendar:{...result.calendar,entries:result.calendar.entries.filter(entry=>!entry.is_mock)};
      if(request===sequence.current){setRecord({scope,value});setDetail(current=>current?value.entries.find(e=>e.id===current.id)??null:null);}
    } catch(e) {if(request===sequence.current)setError(failureMessage(e));}
    finally {if(request===sequence.current)setLoading(false);}
  }
  useEffect(()=>{setDay('');setDetail(null);void load();return()=>{sequence.current++;};},[scope,refresh]);
  useEffect(()=>{
    if(view!=='list'||!channel)return;
    let current=true;
    setUndatedError('');
    const query=new URLSearchParams({brand_id:brand.id,provider:channel});
    void api<{contents:ContentDTO[]}>(`/content?${query}`).then(({contents})=>{
      if(!current)return;
      setUndated(contents.filter(item=>item.brand_id===brand.id&&item.revision.variants.some(variant=>variant.provider===channel)
        &&item.revision.draft_plan?.provider!==channel
        &&!item.approvals.some(approval=>approval.provider===channel&&approval.revision_id===item.revision.id&&!approval.invalidated_at)));
    }).catch(cause=>{if(current)setUndatedError(failureMessage(cause));});
    return()=>{current=false;};
  },[brand.id,channel,view,refresh]);
  const entries=(calendar?.entries??[]).filter(e=>(!channel||e.provider===channel)&&(!provider||e.provider===provider)&&(!account||e.account_id===account)&&(!status||e.status===status)&&(!search||`${e.title} ${e.text} ${e.account_name}`.toLocaleLowerCase('id').includes(search.toLocaleLowerCase('id'))));
  const accounts=[...new Map((calendar?.entries??[]).filter(e=>(!channel||e.provider===channel)&&Boolean(e.account_id)).map(e=>[e.account_id,{name:e.account_name,provider:e.provider}])).entries()];
  useEffect(()=>setPage(0),[scope,provider,status,search,account]);
  const pages=Math.max(1,Math.ceil(entries.length/20)),currentPage=Math.min(page,pages-1);
  const groups=new Map<string,CalendarEntry[]>();
  for(const entry of entries){const key=stamp(entry,zone).toPlainDate().toString();groups.set(key,[...(groups.get(key)??[]),entry]);}
  useEffect(()=>{
    if(!focusId||!calendar)return;
    const target=calendar.entries.find(e=>e.content_id===focusId);if(!target)return;
    const date=stamp(target,zone).toPlainDate().toString();
    if(view==='list'){
      const index=entries.findIndex(e=>e.id===target.id);
      if(index>=0)setPage(Math.floor(index/20));
    }else if(calendar.entries.filter(e=>stamp(e,zone).toPlainDate().toString()===date).length>3)setDay(date);
    const frame=requestAnimationFrame(()=>Array.from(document.querySelectorAll<HTMLElement>('[data-highlighted="true"]')).find(e=>e.getClientRects().length>0)?.scrollIntoView({block:'nearest',behavior:'smooth'}));return()=>cancelAnimationFrame(frame);
  },[calendar,focusId,zone,view]);
  function step(direction:number){setAnchor((['month','list'].includes(view)?chosen.add({months:direction}):chosen.add({days:direction*(view==='week'?7:1)})).toString());}
  function openComposer(date:string,entry?:CalendarEntry,id?:string){
    composerChanged.current=false;
    setDay('');setDetail(null);
    const contentId=entry?.content_id??id;
    setComposer({date,time:entry?.local_time.slice(0,16)??`${date}T09:00`,id:contentId});
    if(contentId)rememberComposer(contentId,false);
  }
  function openEntry(entry:CalendarEntry){
    if(channel&&identity&&entry.status==='draft')openComposer(stamp(entry,zone).toPlainDate().toString(),entry);
    else{setDay('');setDetail(entry);}
  }
  function rememberComposer(id:string,changed=true){
    if(!channel)return;
    if(changed)composerChanged.current=true;
    const url=new URL(calendarReturnUrl(channel,brand.id,anchor,view),window.location.origin);
    url.searchParams.set('compose',id);
    window.history.replaceState({},'',window.location.pathname+url.search);
  }
  function closeComposer(result?:ComposerResult){
    if(!channel)return;
    setComposer(null);
    if(result){
      setAnchor(result.date);setFocusId(result.id);setSavedKind(result.kind);
      setSearch('');setStatus('');setAccount('');
    }
    const persisted=new URLSearchParams(window.location.search).has('compose');
    if(result||persisted){
      const url=calendarReturnUrl(channel,brand.id,result?.date??anchor,view,result?.id,result?.kind);
      window.history.replaceState({},'',window.location.pathname+url.slice(url.indexOf('?')));
    }
    if(result||composerChanged.current)setRefresh(value=>value+1);
    composerChanged.current=false;
  }
  function card(entry:CalendarEntry, compact=true){return <button key={entry.id} type="button" className={`calendar-chip ${compact?'':'agenda-chip'} ${entry.content_id===focusId?'calendar-chip-highlight':''}`} data-status={entry.status} data-highlighted={entry.content_id===focusId||undefined} onClick={()=>openEntry(entry)} aria-label={`${entry.title} · ${platforms[entry.provider]} · ${stamp(entry,zone).toPlainTime().toString().slice(0,5)} · ${stateLabel(entry)}`}>
    <span className="calendar-chip-top"><span className="platform-mark" aria-label={platforms[entry.provider]}><BrandIcon name={entry.provider} size={13}/></span><time dateTime={entry.scheduled_at}>{stamp(entry,zone).toPlainTime().toString().slice(0,5)}</time><span className="calendar-chip-mode">{entry.is_mock?'Simulasi':''}</span></span>
    <strong>{entry.title}</strong>{entry.instagram_type&&<small>{entry.instagram_type==='reel'?'Reel':entry.instagram_type==='story'?'Story':'Post'}</small>}<span className="calendar-chip-caption">{entry.text}</span><span className="calendar-chip-bottom">{entry.asset_id&&(entry.asset_mime==='video/mp4'?<Icon name="image" size={18}/>:<img src={`/api/v1/assets/${encodeURIComponent(entry.asset_id)}/file`} alt="" loading="lazy"/>)}<span>{stateLabel(entry)}</span></span>
  </button>;}
  const agendaStart=chosen.subtract({days:chosen.dayOfWeek-1});
  const agendaDays=view==='day'?days:Array.from({length:7},(_,i)=>agendaStart.add({days:i}).toString());
  const agenda=<div className="compact-agenda">{agendaDays.filter(date=>groups.has(date)).map(date=><section key={date}><h2>{dateLabel(date)}</h2>{groups.get(date)!.slice(0,3).map(e=>card(e,false))}{groups.get(date)!.length>3&&<button className="calendar-more" onClick={()=>setDay(date)}>+{groups.get(date)!.length-3} lainnya pada hari ini</button>}</section>)}</div>;
  function dateButton(date:string){
    return <button type="button" onClick={()=>openComposer(date)} aria-label={`Buat posting pada ${dateLabel(date)}`} className="calendar-create-date">
      <time dateTime={date}>{Temporal.PlainDate.from(date).day}</time><Icon name="plus" size={14}/>
    </button>;
  }
  const undatedVisible=undated.filter(item=>(!status||status==='draft')&&!account&&(!search||
    `${item.revision.title} ${item.revision.variants.find(v=>v.provider===channel)?.text??''}`.toLocaleLowerCase('id').includes(search.toLocaleLowerCase('id'))));
  return <>
    {!channel&&<nav className="workspace-tabs planner-tabs" aria-label="Navigasi perencanaan"><button aria-current={view!=='list'?'page':undefined} onClick={()=>setView('month')}><Icon name="calendar" size={16}/>Kalender</button><button aria-current={view==='list'?'page':undefined} onClick={()=>setView('list')}><Icon name="layers" size={16}/>Daftar</button></nav>}
    <PageIntro eyebrow={channel?`${channelNames[channel]} · ${brand.name}`:`PERENCANAAN · ${brand.name.toLocaleUpperCase('id')}`} title={view==='list'?'Daftar posting':'Kalender penerbitan'} action={channel&&identity&&<button type="button" onClick={()=>openComposer(anchor)} className="button primary"><Icon name="plus" size={17}/> Buat posting</button>}>Tinjau rencana dan hasil per akun. Pilih posting untuk membuka isi dan statusnya.</PageIntro>
    {brand.is_demo&&<p className="pending-notice">Brand demo · data contoh untuk pengujian tampilan, bukan jadwal akun produksi.</p>}
    <div className="publishing-calendar" data-testid="publishing-calendar">
      <div className="calendar-heading"><div><h2>{['month','list'].includes(view)?chosen.toLocaleString('id-ID',{month:'long',year:'numeric'}):dateLabel(from)+(view==='week'?' — '+dateLabel(to):'')}</h2><span>{zone} · {loading?'…':calendar?entries.length:'—'} item{calendar?.truncated?' · hasil dibatasi':''}</span></div><div className="calendar-navigation"><button className="button secondary small" onClick={()=>setAnchor(today)}>Hari ini</button><button className="icon-button" aria-label="Periode sebelumnya" onClick={()=>step(-1)}><Icon name="back" size={18}/></button><button className="icon-button" aria-label="Periode berikutnya" onClick={()=>step(1)}><Icon name="arrow" size={18}/></button><button className="icon-button" aria-label="Muat ulang kalender" onClick={()=>void load()} disabled={loading}><Icon name="refresh" size={18}/></button></div></div>
      <div className="calendar-filters"><label>Mulai tanggal<input type="date" value={anchor} onChange={e=>{if(/^\d{4}-\d{2}-\d{2}$/.test(e.target.value))setAnchor(e.target.value);}}/></label>{!(channel&&view==='list')&&<label>Tampilan<select aria-label="Tampilan" value={view} onChange={e=>setView(e.target.value)}><option value="month">Bulan</option><option value="week">Minggu</option><option value="day">Hari / agenda</option>{!channel&&<option value="list">Daftar</option>}</select></label>}{!channel&&<label>Platform<select aria-label="Platform" value={provider} onChange={e=>setProvider(e.target.value)}><option value="">Semua platform</option>{Object.entries(platforms).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}<label>Akun<select aria-label="Akun kalender" value={account} onChange={e=>setAccount(e.target.value)}><option value="">Semua akun</option>{accounts.map(([id,a])=><option key={id} value={id}>{platforms[a.provider]} · {a.name}</option>)}</select></label><label>Status kalender<select aria-label="Status kalender" value={status} onChange={e=>setStatus(e.target.value)}><option value="">Semua status</option>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label className="calendar-search">Cari konten<input type="search" placeholder="Judul, caption atau akun…" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
      {error&&<p className="error-message" role="alert">{error} <button className="button secondary small" onClick={()=>void load()}>Coba lagi kalender</button></p>}
      {savedKind&&focusId&&<p className="success-notice" role="status">{savedKind==='draft'?'Draf tersimpan pada tanggal pilihan. Belum ada antrean kirim.':'Jadwal tersimpan. Kartu posting disorot pada tanggal pilihan.'}</p>}
      {loading?<div className="loading-state" role="status">Membaca kalender {brand.name}…</div>:calendar&&<>
        {calendar.truncated&&<p className="pending-notice" role="status">Lebih dari1.000 snapshot pada periode ini. Persempit periode untuk melihat hasil lengkap; hitungan ini hanya untuk data yang dimuat.</p>}
        {!['day','list'].includes(view)&&<div className="month-grid" aria-label={`Kalender ${brand.name}`}><div className="calendar-weekdays" aria-hidden="true">{['Sen','Sel','Rab','Kam','Jum','Sab','Min'].map(d=><span key={d}>{d}</span>)}</div><div className="calendar-cells">{days.map(date=>{const group=groups.get(date)??[],out=Temporal.PlainDate.from(date).month!==chosen.month;return <section key={date} className={`calendar-cell ${date===today?'is-today':''} ${view==='month'&&out?'outside-month':''}`} aria-label={dateLabel(date)}><div className="calendar-date">{channel&&identity?dateButton(date):<time dateTime={date}>{Temporal.PlainDate.from(date).day}</time>}{group.length>0&&<small>{group.length}</small>}</div>{group.slice(0,3).map(e=>card(e))}{group.length>3&&<button className="calendar-more" onClick={()=>setDay(date)}>+{group.length-3} lainnya<span className="sr-only"> pada {dateLabel(date)}</span></button>}</section>;})}</div></div>}
        <div className={view==='list'?'planner-hidden':view==='day'?'':'calendar-mobile-agenda'}>{view!=='day'&&<div className="calendar-mobile-week"><button className="icon-button" aria-label="Pekan agenda sebelumnya" onClick={()=>setAnchor(chosen.subtract({days:7}).toString())}><Icon name="back" size={18}/></button><span>Agenda {dateLabel(agendaDays[0])} — {dateLabel(agendaDays.at(-1)!)}</span><button className="icon-button" aria-label="Pekan agenda berikutnya" onClick={()=>setAnchor(chosen.add({days:7}).toString())}><Icon name="arrow" size={18}/></button></div>}{channel&&identity&&<div className="agenda-create-dates" aria-label="Pilih tanggal untuk membuat posting">{agendaDays.map(date=><div key={date}>{dateButton(date)}</div>)}</div>}{agenda}{!agendaDays.some(date=>groups.has(date))&&entries.length>0&&<p className="calendar-empty">Tidak ada jadwal dalam pekan ini. Pilih pekan sebelumnya atau berikutnya.</p>}</div>
        {view==='list'&&entries.length>0&&<div className="planner-list"><div className="planner-table-scroll"><table><thead><tr><th>Posting</th><th>Akun</th><th>Waktu</th><th>Status</th><th><span className="sr-only">Detail</span></th></tr></thead><tbody>{entries.slice(currentPage*20,currentPage*20+20).map(e=><tr key={e.id} className={e.content_id===focusId?'calendar-chip-highlight':undefined} data-highlighted={e.content_id===focusId||undefined}><td><button className="planner-list-title" onClick={()=>openEntry(e)}>{e.asset_id&&(e.asset_mime==='video/mp4'?<Icon name="video" size={18}/>:<img src={`/api/v1/assets/${encodeURIComponent(e.asset_id)}/file`} alt="" loading="lazy"/>)}<span><strong>{e.title}</strong><small>{e.text}</small></span></button></td><td><span className={'channel-symbol '+e.provider}><BrandIcon name={e.provider} size={18}/></span><span>{platforms[e.provider]}<small>{e.account_name}{e.is_mock?' · Simulasi':''}</small></span></td><td><time dateTime={e.scheduled_at}>{dateLabel(stamp(e,zone).toPlainDate().toString())}<small>{stamp(e,zone).toPlainTime().toString().slice(0,5)} · {zone}</small></time></td><td><Badge tone={tone(e)}>{stateLabel(e)}</Badge></td><td><button className="icon-button" aria-label={`Buka detail ${e.title}`} onClick={()=>openEntry(e)}><Icon name="chevron" size={17}/></button></td></tr>)}</tbody></table></div><div className="planner-pagination"><span>{currentPage*20+1}–{Math.min((currentPage+1)*20,entries.length)} dari {entries.length} posting</span><div><button className="icon-button" aria-label="Daftar sebelumnya" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}><Icon name="back" size={18}/></button><span>{currentPage+1} / {pages}</span><button className="icon-button" aria-label="Daftar berikutnya" disabled={currentPage+1>=pages} onClick={()=>setPage(currentPage+1)}><Icon name="arrow" size={18}/></button></div></div></div>}
        {!entries.length&&<div className="calendar-empty" role="status"><Icon name="calendar" size={25}/><h3>{channel?'Belum ada posting pada rentang ini.':'Belum ada snapshot pada rentang ini.'}</h3><p>{search||status?'Coba ubah filter atau periode.':'Jadwal yang kamu simpan untuk brand ini akan terlihat di sini.'}</p></div>}
      </>}
      {view==='list'&&undatedError&&<p role="alert" className="error-message">Draf tanpa tanggal gagal dimuat. <button type="button" className="button secondary small" onClick={()=>setRefresh(value=>value+1)}>Coba lagi</button></p>}
      {view==='list'&&channel&&identity&&undatedVisible.length>0&&<section className="compact-agenda" aria-label="Draf tanpa tanggal">
        <h2>Draf tanpa tanggal</h2>
        {undatedVisible.map(item=><button key={item.id} type="button" className="calendar-chip agenda-chip" onClick={()=>openComposer(anchor,undefined,item.id)}>
          <strong>{item.revision.title||'Draf tanpa judul'}</strong>
          <span className="calendar-chip-caption">{item.revision.variants.find(v=>v.provider===channel)?.text}</span>
        </button>)}
      </section>}
      <p className="calendar-footnote">{channel?'Klik tanggal untuk membuat posting. ':''}Waktu mengikuti {zone}. Berpindah brand tidak mengubah jadwal brand lain.</p>
    </div>
    {day&&<Dialog title={`Agenda ${dateLabel(day)}`} onClose={()=>setDay('')}><p className="muted">{brand.name} · {zone}</p><div className="day-dialog-list">{(groups.get(day)??[]).map(e=>card(e,false))}</div></Dialog>}
    {detail&&<Dialog title={detail.title} className="planner-detail-dialog" onClose={()=>setDetail(null)}>
      <div className="planner-detail-body"><section className="planner-detail-content">
        <div className="badge-group"><Badge tone={tone(detail)}>{stateLabel(detail)}</Badge>{detail.is_mock&&<Badge>Simulasi · bukan posting nyata</Badge>}</div>
        <dl className="calendar-detail-meta"><div><dt>Brand</dt><dd>{brand.name}</dd></div><div><dt>Akun tujuan</dt><dd>{platforms[detail.provider]} · {detail.account_name}</dd></div><div><dt>Waktu pada kalender</dt><dd>{dateLabel(stamp(detail,zone).toPlainDate().toString())} · {stamp(detail,zone).toPlainTime().toString().slice(0,5)} · {zone}</dd></div><div><dt>Waktu snapshot asli</dt><dd>{detail.local_time.replace('T',' ')} · {detail.timezone}</dd></div></dl>
        {detail.invalidated&&<p className="pending-notice">Approval ini sudah tidak berlaku. Riwayat delivery tetap mengikuti hasil tersimpan.</p>}{detail.reason&&<p className="pending-notice">Alasan tersimpan: {detail.reason}</p>}{detail.remote_id&&<p>ID publikasi: <code>{detail.remote_id}</code></p>}
        <div className="account-actions">{channel&&identity?<button type="button" className="button secondary" onClick={()=>openComposer(stamp(detail,zone).toPlainDate().toString(),detail)}>Buka konten</button>:<Link href={channelPath(detail.provider,`content/${detail.content_id}`)+'?'+new URLSearchParams({brand:brand.id,return_date:anchor,return_view:view})} className="button secondary">Buka konten</Link>}{detail.delivery_id&&<Link href={detail.is_mock?`/app/publications/${detail.delivery_id}`:channelPath(detail.provider,'settings/controls')} className="button secondary">Lihat hasil pengiriman</Link>}</div>
        {identity&&<ContentActions contentId={detail.content_id} brandId={brand.id} identity={identity} label={waiting.includes(detail.status)||detail.status==='publishing'?'Batalkan jadwal':'Hapus konten'} onChanged={()=>void load()} onDeleted={()=>setDetail(null)}/>}
        <p className="calendar-footnote">Untuk mengubah isi atau waktu, buka konten dan simpan jadwal baru.</p>
      </section><aside className="planner-detail-preview"><p className="planner-preview-label">Pratinjau snapshot</p><div className="planner-post-preview"><div className="planner-post-preview-header"><span className={'channel-symbol '+detail.provider}><BrandIcon name={detail.provider} size={18}/></span><strong>{detail.account_name}</strong></div><SnapshotMedia entry={detail}/><div className="calendar-detail-copy">{detail.text||'Snapshot tanpa teks.'}</div></div><p className="calendar-footnote">Tampilan perkiraan dari snapshot tersimpan. Bukan bukti posting sudah terbit.</p></aside></div>
    </Dialog>}
    {composer&&channel&&identity&&<Suspense fallback={<p role="status">Membuka editor posting…</p>}>
      <PostComposer provider={channel} brand={brand} identity={identity} contentId={composer.id}
        popup={{date:composer.date,view,time:composer.time,onPersist:rememberComposer,onChanged:()=>{composerChanged.current=true;},onClose:closeComposer}}/>
    </Suspense>}

  </>;
}
