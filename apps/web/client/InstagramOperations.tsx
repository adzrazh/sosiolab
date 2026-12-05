import {useEffect,useRef,useState} from 'react';
import type {InstagramOperationCheck,InstagramOperationsDTO} from '../../../packages/domain/instagram-operations.js';
import {api,failureMessage} from './api.js';
import {Badge,Link} from './ui.js';
import type {Identity} from './types.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import './instagram-operations.css';

const labels:Record<InstagramOperationCheck,string>={maintenance:'Pemeliharaan berkala',backup:'Backup server',offsite:'Salinan luar VPS sesuai backup terbaru',notification:'Notifikasi gangguan',disk:'Ruang penyimpanan',worker:'Worker Instagram'};
export function InstagramOperations({brandId,timezone,identity}:{brandId:string;timezone:string;identity:Identity}){
 const [data,setData]=useState<InstagramOperationsDTO|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const sequence=useRef(0);
 function date(value:string|null){return value?new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:timezone}).format(new Date(value)):'Belum ada bukti';}
 async function load(){const seq=++sequence.current;setLoading(true);setError('');try{const result=await api<{operations:InstagramOperationsDTO}>(`/instagram-publishing/operations?brand_id=${encodeURIComponent(brandId)}`);if(seq===sequence.current)setData(result.operations);}catch(e){if(seq===sequence.current){setData(null);setError(failureMessage(e));}}finally{if(seq===sequence.current)setLoading(false);}}
 useEffect(()=>{setData(null);void load();return()=>{sequence.current++;};},[brandId]);
 return <section className="panel-card instagram-operations" aria-labelledby="instagram-operations-title" aria-busy={loading}>
  <div className="ig-operations-heading"><h2 id="instagram-operations-title">Kesiapan operasi Instagram</h2><button className="button secondary small" disabled={loading} onClick={()=>void load()}>Muat status operasi</button></div>
  {loading&&<p role="status">Membaca status operasi…</p>}
  {error&&<p role="alert" className="error-message">{error}</p>}
  {data&&!loading&&<>
   <p><Badge tone={data.routine_permission_available?'neutral':'warning'}>{data.automatic_scheduling?'Jadwalkan = setujui posting otomatis':data.routine_permission_available?'Izin rutin per akun':'Operasi rutin belum tersedia'}</Badge></p>
   {data.automatic_scheduling?<p>Konten yang dijadwalkan owner terbit otomatis sesuai isi, format, akun dan waktu yang disetujui. Tidak perlu izin rutin 30 hari atau persetujuan kedua. Backup dan notifikasi dipantau tanpa menahan jadwal. Jeda manual dan koneksi akun tetap berlaku.</p>:<p>{data.routine_permission_available?'Izin rutin berlaku untuk snapshot satu JPEG yang disetujui pada akun ini. Setelah memberi izin, periksa kendali jeda pada antrean.':'Pilot satu gambar sudah mempunyai alur penerbitan. Izin pengiriman rutin lewat panel masih perlu diselesaikan.'} Koneksi aktif saja belum mengizinkan pengiriman. Mulai otomatis setelah VPS menyala belum diverifikasi.</p>}
   <div className="ig-operations-summary"><Badge tone={data.infrastructure_ready?'success':'warning'}>{data.infrastructure_ready?'Pemeriksaan infrastruktur lulus':'Infrastruktur perlu pemeriksaan'}</Badge><span>{data.runtime_enabled?'Layanan pengiriman diaktifkan':'Layanan pengiriman dimatikan'}</span></div>
   {data.checks.some(check=>!check.ok)&&<p className="pending-notice">Perlu perhatian: {data.checks.filter(check=>!check.ok).map(check=>labels[check.code]).join(', ')}.</p>}
   <details className="ig-operations-details"><summary>Rincian enam pemeriksaan layanan</summary><ul className="ig-operations-checks">{data.checks.map(check=><li key={check.code}><div><strong>{labels[check.code]}</strong><small>{date(check.checked_at)}</small></div><Badge tone={check.ok?'success':'warning'}>{check.ok?'Lulus':'Perlu pemeriksaan'}</Badge></li>)}</ul></details>
   {data.accounts.length===0?<p>Belum ada akun Instagram asli untuk brand ini. <Link href="/app/accounts/instagram">Hubungkan akun Instagram</Link>.</p>:data.accounts.map(account=><article key={account.id} className="connection-review">
    <div className="ig-operations-heading"><h3>{account.display_name}</h3><Badge tone={account.connection_ready?'success':'warning'}>{account.connection_ready?'Koneksi siap':'Koneksi perlu diperiksa'}</Badge></div>
    <dl className="ig-operations-account"><div><dt>Kendali akun</dt><dd>{account.paused?'Dijeda':'Tidak dijeda'} · pengiriman mengikuti jadwal dan jeda manual</dd></div><div><dt>Akses akun berlaku sampai</dt><dd>{date(account.token_expires_at)}</dd></div><div><dt>Pemeriksaan identitas tersimpan</dt><dd>{account.identity_check?`${account.identity_check.current?'Masih berlaku':'Kedaluwarsa'} · ${date(account.identity_check.checked_at)}`:'Belum ada pemeriksaan untuk identitas akun saat ini'}</dd></div>{!data.automatic_scheduling&&<div><dt>Izin pilot</dt><dd>{account.pilot_gate_ready?'Izin pilot terverifikasi saat pemeriksaan':'Izin pilot belum siap'}{account.pilot_valid_until&&` · batas ${date(account.pilot_valid_until)}`}</dd></div>}</dl>
    {account.missing_scopes.length>0&&<p className="pending-notice">Izin identitas atau penerbitan belum lengkap. Periksa koneksi di <Link href="/app/accounts/instagram">Akun Instagram</Link>.</p>}
    <p>Kuota terakhir: {account.quota?`${account.quota.usage}/${account.quota.total} publikasi per ${account.quota.duration_seconds/3600} jam · ${date(account.quota.checked_at)}. Nilai ini dapat berubah.`:'Belum ada pemeriksaan kuota tersimpan.'}</p>
    {account.needs_review>0&&<p className="pending-notice">{account.needs_review} hasil pengiriman perlu diperiksa pada antrean di bawah sebelum menerbitkan ulang.</p>}
    {!data.automatic_scheduling&&data.routine_permission_available&&account.routine&&<RoutinePermission key={`${brandId}:${account.id}:${account.routine.operation_version}`} account={account} identity={identity} infrastructureReady={data.infrastructure_ready} date={date} reload={load}/>}
   </article>)}
   <p className="muted">Status tersimpan per {date(data.checked_at)} · {timezone}. Kuota Instagram saat ini dan startup VPS belum diperiksa oleh layar ini.</p>
  </>}
 </section>;
}

function RoutinePermission({account,identity,infrastructureReady,date,reload}:{account:InstagramOperationsDTO['accounts'][number];identity:Identity;infrastructureReady:boolean;date:(v:string|null)=>string;reload:()=>Promise<void>}){
 const [formats,setFormats]=useState(false);
 const [reviewed,setReviewed]=useState(false),[days,setDays]=useState(30),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const intent=useRef({body:'',key:''}),alive=useRef(true);useEffect(()=>()=>{alive.current=false;},[]);
 useUnsavedBrandChanges(reviewed||formats,busy);
 const routine=account.routine!;
 async function action(name:'check'|'permit'|'revoke-permit'){
  const body=name==='permit'?{expected_binding_version:account.binding_version,expected_operation_version:routine.operation_version,reviewed_account:true,no_other_publisher:true,duration_days:days,...formats?{reviewed_formats:true}:{}}:{};
  const serialized=JSON.stringify({name,body});if(intent.current.body!==serialized)intent.current={body:serialized,key:crypto.randomUUID()};
  setBusy(true);setError('');setNotice('');try{
   await api(`/instagram-publishing/accounts/${account.id}/${name}`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':intent.current.key},body:JSON.stringify(body)});
   if(alive.current){setReviewed(false);setNotice(name==='check'?'Identitas dan kuota diperiksa.':name==='permit'?'Izin tersimpan. Kendali jeda tetap mengikuti pilihan sebelumnya.':'Izin dicabut dan akun dijeda.');intent.current={body:'',key:''};await reload();}
  }catch(e){if(alive.current)setError(failureMessage(e));}finally{if(alive.current)setBusy(false);}
 }
 return <div className="ig-routine-permission">
  <p><strong>Izin rutin: </strong>{routine.permit?`Berlaku sampai ${date(routine.permit.valid_until)} · ${(routine.permit.format_version??1)===2?'Post, Carousel, Reel, Story':'JPEG tunggal'}`:'Belum diberikan'} · {routine.gate_ready?'Pemeriksaan izin lulus':'Pengiriman belum memenuhi seluruh pemeriksaan'}</p>
  <button className="button secondary small" disabled={busy||!account.connection_ready} onClick={()=>void action('check')}>Periksa identitas dan kuota</button>
  <details><summary>{routine.permit?'Ganti masa berlaku izin':'Beri izin rutin'}</summary>
   <p>Izin untuk {account.display_name}, hanya pada brand dan koneksi saat ini. Setiap posting tetap memerlukan persetujuan isi, jenis posting, media, akun dan waktu. Pergantian koneksi memerlukan izin baru.</p>
   <label>Masa berlaku (hari)<select value={days} disabled={busy} onChange={e=>{setDays(Number(e.target.value));setReviewed(false);}}>{[1,7,14,30].map(n=><option key={n} value={n}>{n} hari</option>)}</select></label>
   <label className="review-checkbox"><input type="checkbox" checked={formats} disabled={busy} onChange={e=>{setFormats(e.target.checked);setReviewed(false);}}/><span>Izinkan juga Carousel, Reel dan Story pada akun ini. Setiap jenis dan pilihan feed tetap mengikuti snapshot yang saya setujui; Story hanya untuk Business.</span></label>
   <label className="review-checkbox"><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/><span>Saya telah memeriksa akun {account.display_name} dan memastikan tidak ada publisher lain yang mengirim ke akun Instagram ini.</span></label>
   <button className="button small" disabled={busy||!reviewed||!infrastructureReady||!account.connection_ready||!account.identity_check?.current} onClick={()=>void action('permit')}>Simpan izin {days} hari untuk {account.display_name}</button>
  </details>
  {routine.permit&&<button className="button secondary small" disabled={busy} onClick={()=>void action('revoke-permit')}>Cabut izin dan jeda akun Instagram</button>}
  {busy&&<p role="status">Menyimpan pemeriksaan atau izin…</p>}{error&&<p role="alert" className="error-message">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </div>;
}
