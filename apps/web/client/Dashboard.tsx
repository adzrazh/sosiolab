import {BrandIcon} from './icons.js';
import {useEffect,useRef,useState} from 'react';
import type {WorkspaceDashboard} from '../../../packages/domain/dashboard.js';
import type {Brand} from './types.js';
import {api,failureMessage} from './api.js';
import {Badge,Icon,Link,PageIntro} from './ui.js';
const names={threads:'Threads',instagram:'Instagram'};
function destination(provider:string){return `/app/${provider==='facebook'?'facebook':provider==='instagram'?'instagram':'threads'}`;}
export function Dashboard({brands,selected}:{brands:Brand[];selected:string}){
 const visible=brands.filter(b=>!b.archived_at&&(!selected||b.id===selected));
 const [days,setDays]=useState(30),[record,setRecord]=useState<{scope:string;value:WorkspaceDashboard}|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const generation=useRef(0),scope=selected+':'+days,summary=record?.scope===scope?record.value:null;
 async function load(){const seq=++generation.current;setLoading(true);setError('');setRecord(null);try{
  const q=new URLSearchParams({days:String(days)});if(selected)q.set('brand_id',selected);
  const result=await api<{overview:WorkspaceDashboard}>('/dashboard/overview?'+q);if(!result.overview)throw new Error('Ringkasan belum tersedia pada server ini.');
  if(seq===generation.current)setRecord({scope,value:result.overview});
 }catch(e){if(seq===generation.current)setError(failureMessage(e));}finally{if(seq===generation.current)setLoading(false);}}
 useEffect(()=>{void load();return()=>{generation.current++;};},[scope]);
 const zone=summary?.timezone??visible[0]?.timezone??'Asia/Jakarta';
 const date=(value:string)=>new Intl.DateTimeFormat('id-ID',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:zone}).format(new Date(value));
 const peak=Math.max(1,...(summary?.activity??[]).map(d=>d.scheduled));
 const statuses:Record<string,string>={scheduled:'Dijadwalkan',preparing:'Disiapkan',retry_wait:'Menunggu persiapan',publishing:'Sedang dikirim',needs_review:'Perlu pemeriksaan',blocked:'Terblokir',failed:'Gagal'};
 const rows=(items:WorkspaceDashboard['priorities'])=><div className="dashboard-post-rows">{items.map(item=><Link key={item.id} href={destination(item.provider)} className="dashboard-post-row"><span className={'channel-symbol '+item.provider}><BrandIcon name={item.provider} size={20}/></span><div><strong>{item.title}</strong><small>{item.account_name} · {date(item.scheduled_at)}</small></div><Badge tone={['needs_review','blocked','failed'].includes(item.status)?'warning':'neutral'}>{statuses[item.status]??item.status}</Badge><Icon name="chevron" size={15}/></Link>)}</div>;
 return <div className="workspace-dashboard">
  <PageIntro eyebrow={selected?`RINGKASAN · ${visible[0]?.name??'BRAND'}`:'OVERVIEW SEMUA BRAND'} title={selected?'Ringkasan brand':'Semua brand, satu pandangan.'}>Pantau akun, rencana penerbitan dan hal yang perlu ditindaklanjuti.</PageIntro>
  <div className="dashboard-period-toolbar"><span><span className="status-dot"/>Data tersimpan · Threads & Instagram</span><div><label>Periode aktivitas<select aria-label="Periode aktivitas" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={7}>7 hari terakhir</option><option value={30}>30 hari terakhir</option><option value={90}>90 hari terakhir</option></select></label><button className="icon-button" disabled={loading} aria-label="Muat ulang ringkasan" onClick={()=>void load()}><Icon name="pulse" size={18}/></button></div></div>
  {error&&<div role="alert" className="error-message">{error} <button className="button secondary small" onClick={()=>void load()}>Coba lagi ringkasan</button></div>}
  <section className="workspace-metrics" aria-label="Ringkasan penerbitan asli" aria-busy={loading}>
   {[{label:'Akun terhubung',key:'connected',icon:'link',help:'Koneksi asli dengan akses yang berlaku'},{label:'Posting terbit',key:'published',icon:'send',help:`Sesuai tanggal jadwal · ${days} hari terakhir`},{label:'Dalam antrean',key:'queued',icon:'calendar',help:'Seluruh jadwal aktif, termasuk di luar periode'},{label:'Perlu perhatian',key:'attention',icon:'pulse',help:'Hasil perlu diperiksa, terblokir atau gagal'}].map(m=><article key={m.key} className={'workspace-metric '+(m.key==='attention'&&summary?.totals.attention?'attention':'')}><div><span>{m.label}</span><Icon name={m.icon as 'link'|'send'|'calendar'|'pulse'} size={18}/></div><strong>{summary?.totals[m.key as keyof WorkspaceDashboard['totals']]??'—'}</strong><small>{m.help}</small></article>)}
  </section>
  <div className="dashboard-analysis-grid">
   <section className="panel-card activity-panel"><div className="section-heading"><div><h2>Aktivitas penerbitan</h2><p>Jadwal dan hasil berdasarkan tanggal rencana.</p></div><span className="activity-range">{summary?`${summary.from} — ${summary.to}`:'Memuat periode…'}</span></div>
    <div className="chart-legend"><span><i/>Jadwal tercatat</span><span><i className="published"/>Sudah terbit</span><span>{zone}</span></div>
    <div className="activity-chart" aria-label="Grafik aktivitas penerbitan" aria-busy={loading}>
     <div className="chart-grid-lines" aria-hidden="true"><span/><span/><span/><span/></div>
     {summary&&summary.activity.some(d=>d.scheduled>0)?<div className="activity-bars">{summary.activity.map((d,i)=><div key={d.day} className="activity-column" title={`${d.day}: ${d.scheduled} jadwal, ${d.published} terbit, ${d.attention} perlu perhatian`}><div className="activity-bar" role="img" aria-label={`${d.day}: ${d.scheduled} jadwal, ${d.published} terbit`} style={{height:`${d.scheduled/peak*100}%`}}><span style={{height:`${d.scheduled?d.published/d.scheduled*100:0}%`}}/></div><small>{i===0||i===summary.activity.length-1||i%Math.ceil(days/5)===0?d.day.slice(8):''}</small></div>)}</div>:<div className="chart-empty"><Icon name="calendar" size={28}/><strong>{loading?'Membaca aktivitas…':error?'Data aktivitas belum tersedia':'Belum ada aktivitas penerbitan'}</strong><p>{loading?'Menyiapkan data periode pilihan.':'Jadwal dan hasil akun asli akan muncul pada periode yang sesuai.'}</p></div>}
    </div>
    {summary&&<details className="activity-data"><summary>Lihat data aktivitas</summary><div className="activity-data-scroll"><table><thead><tr><th>Tanggal</th><th>Jadwal</th><th>Terbit</th><th>Perhatian</th></tr></thead><tbody>{summary.activity.map(d=><tr key={d.day}><td>{d.day}</td><td>{d.scheduled}</td><td>{d.published}</td><td>{d.attention}</td></tr>)}</tbody></table></div></details>}
   </section>
   <section className="panel-card dashboard-channels"><div className="section-heading"><h2>Kanal brand</h2></div>
    {(['threads','instagram'] as const).map(provider=>{const p=summary?.platforms.find(p=>p.provider===provider);return <div key={provider} className="dashboard-channel"><span className={'channel-symbol '+provider}><BrandIcon name={provider} size={20}/></span><div><strong>{names[provider]}</strong><small>{p?`${p.connected} terhubung · ${p.queued} dalam antrean`:'Status belum terbaca'}</small></div></div>;})}
    <p className="dashboard-access-note"><Icon name="shield" size={17}/><span>Koneksi tidak otomatis memberi izin mengirim. Izin operasi dan kendali jeda diperiksa per akun.</span></p>
    <p className="muted">Pilih kanal di sidebar untuk menyiapkan konten, melihat kalender, atau mengelola koneksi.</p>
   </section>
  </div>
  <div className="dashboard-work-grid">
   <section className="panel-card"><div className="section-heading"><div><h2>Perlu ditindaklanjuti</h2><p>Antrean dan perhatian memakai status saat ini.</p></div><Badge tone={summary?.totals.attention?'warning':'neutral'}>{summary?.totals.attention??'—'}</Badge></div>{summary?.priorities.length?rows(summary.priorities):<div className="dashboard-small-empty"><span className="empty-status"><Icon name="check" size={23}/></span><strong>{loading?'Membaca status…':error?'Status belum tersedia':'Tidak ada hasil yang perlu diperiksa'}</strong><p>Hasil ambigu tetap menunggu pemeriksaan sebelum dikirim ulang.</p></div>}</section>
   <section className="panel-card"><div className="section-heading"><div><h2>Jadwal berikutnya</h2><p>Enam jadwal terdekat · status saat ini.</p></div></div>{summary?.upcoming.length?rows(summary.upcoming):<div className="dashboard-small-empty"><span className="empty-status"><Icon name="calendar" size={23}/></span><strong>{loading?'Membaca jadwal…':error?'Jadwal belum tersedia':'Ruang untuk rencana berikutnya'}</strong><p>Siapkan konten, tinjau snapshot dan simpan jadwal.</p></div>}</section>
  </div>
  <section className="panel-card workspace-brands"><div className="section-heading"><div><h2>{selected?'Konteks brand':'Brand dalam ruang kerjamu'}</h2><p>Setiap brand punya akun, konten dan jadwal sendiri.</p></div><Link href="/app/brands/new" className="text-link"><Icon name="plus" size={16}/>Tambah brand</Link></div>
   {visible.length?<div className="brand-rows">{visible.map(brand=><Link key={brand.id} href={'/app/brands/'+brand.id} className="brand-row"><span className="brand-avatar" style={{'--brand-color':brand.color} as React.CSSProperties}>{brand.name.replace(/^Brand\s+/i,'').slice(0,2).toUpperCase()}</span><div className="brand-row-info"><strong>{brand.name}</strong><small>{brand.description||'Deskripsi belum diisi'}</small></div>{brand.is_demo&&<Badge>Demo</Badge>}<span className="brand-timezone">{brand.timezone}</span><Icon name="chevron" size={17}/></Link>)}</div>:<p className="muted">Tambahkan brand untuk mulai bekerja.</p>}
  </section>
  <p className="dashboard-source-note" role="status">{loading?'Membaca ringkasan…':summary?`Diperbarui ${date(summary.checked_at)} · ${zone}. Grafik mengikuti tanggal jadwal; bukan statistik jangkauan atau engagement.${selected?'':' Riwayat brand arsip tetap dihitung.'}`:'Ringkasan belum dapat dimuat.'}</p>
 </div>;
}
