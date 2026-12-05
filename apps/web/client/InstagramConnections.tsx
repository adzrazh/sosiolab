import {connectionsChanged} from './channel-connections.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import {useEffect,useRef,useState} from 'react';
import type {InstagramConnectionDTO} from '../../../packages/domain/instagram-connections.js';
import type {Brand,Identity} from './types.js';
import {api,failureMessage} from './api.js';
import {Badge,Link} from './ui.js';
import {BrandIcon} from './icons.js';
import {channelPath} from './channel-paths.js';
type Readiness={connection_ready:boolean;publishing_ready:boolean;automatic_scheduling?:boolean;reason:string};
const labels:Record<string,string>={authorization_pending:'Menunggu login',awaiting_confirmation:'Perlu konfirmasi',limited:'Izin belum lengkap',connected:'Terhubung',disconnected:'Diputus',reconnect_required:'Perlu login ulang',failed:'Koneksi belum berhasil'};
const reasons:Record<string,string>={authorization_denied:'Izin login dibatalkan. Mulai lagi bila ingin menghubungkan akun.',exchange_failed:'Identitas belum berhasil diperiksa. Mulai login baru; jangan membagikan kode atau token.',professional_required:'Gunakan akun Instagram Professional bertipe Business atau Creator.',identity_mismatch:'Akun berbeda dari target yang tersimpan. Sambungkan ulang menggunakan akun semula.',refresh_retry_required:'Perpanjangan akses belum berhasil. Akses lama dipertahankan selama masih berlaku.',reconnect_required:'Akses perlu diperbarui melalui login ulang.'};
const when=(value:string|null)=>value?new Date(value).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB':'Belum tersedia';
export function InstagramConnections({identity,brands,selected}:{identity:Identity;brands:Brand[];selected:string}){
 const brandId=selected;
 const [records,setRecords]=useState<InstagramConnectionDTO[]>([]),[readiness,setReadiness]=useState<Readiness|null>(null);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[reviewed,setReviewed]=useState<string[]>([]),[disconnectId,setDisconnectId]=useState('');
 useUnsavedBrandChanges(false,busy);
 const generation=useRef(0),busyRef=useRef(false),currentBrand=useRef(brandId);currentBrand.current=brandId;
 const brandName=(id:string)=>brands.find(b=>b.id===id)?.name??'Brand tidak tersedia';
 async function load(brand:string){
  const request=++generation.current;setLoading(true);setRecords([]);setReviewed([]);setDisconnectId('');
  try{const [r,c]=await Promise.all([api<{readiness:Readiness}>('/instagram/readiness'),api<{connections:InstagramConnectionDTO[]}>(`/instagram/connections${brand?`?brand_id=${encodeURIComponent(brand)}`:''}`)]);if(request===generation.current){setReadiness(r.readiness);setRecords(c.connections);}}
  catch(cause){if(request===generation.current){setReadiness(null);setError(failureMessage(cause));}}
  finally{if(request===generation.current)setLoading(false);}
 }
 useEffect(()=>{setError('');setNotice('');void load(brandId);return()=>{generation.current++;};},[brandId]);
 async function post<T>(path:string,body:unknown){return api<T>(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body)});}
 async function start(record?:InstagramConnectionDTO){
  const brand=record?.brand_id??brandId;if(busyRef.current||!brand)return;busyRef.current=true;setBusy(true);setError('');const request=generation.current;
  try{const result=await post<{redirect_path:string}>(`/brands/${brand}/connections/instagram/oauth`,record?{connection_id:record.id}:{});
   if(request!==generation.current)return;
   if(!/^\/oauth\/instagram\/authorize\/[a-f0-9-]{36}$/.test(result.redirect_path))throw new Error('Arah login Instagram belum dapat diverifikasi.');
   window.location.assign(result.redirect_path);
  }catch(cause){if(request===generation.current)setError(failureMessage(cause));}finally{busyRef.current=false;setBusy(false);}
 }
 async function operate(record:InstagramConnectionDTO,action:'confirm'|'refresh'|'disconnect'){
  if(busyRef.current)return;busyRef.current=true;setBusy(true);setError('');setNotice('');const request=generation.current;
  try{await post(`/instagram/connections/${record.id}/${action}`,{expected_version:record.version,...(action==='confirm'?{reviewed_identity:true}:{})});
   connectionsChanged();if(request===generation.current){const target=currentBrand.current;await load(target);if(currentBrand.current===target)setNotice(action==='confirm'?(readiness?.automatic_scheduling?'Akun Instagram tersimpan. Konten yang dijadwalkan mengikuti persetujuan dan kendali akun.':'Akun Instagram tersimpan. Penerbitan tetap dijeda.'):action==='disconnect'?'Koneksi diputus; riwayat tetap tersimpan.':'Pemeriksaan perpanjangan akses selesai. Baca status akun terbaru.');}
  }catch(cause){if(request===generation.current)setError(failureMessage(cause));}finally{busyRef.current=false;setBusy(false);}
 }
 const connected=records.filter(record=>record.state==='connected');
 const previous=records.filter(record=>record.state==='disconnected'||!record.account_id&&!record.candidate&&['authorization_pending','failed'].includes(record.state));
 const visible=[...connected,...records.filter(record=>record.state!=='connected'&&!previous.includes(record))];
 const latest=previous.find(record=>record.state!=='disconnected');
 const canStart=Boolean(!busy&&!loading&&brandId&&readiness?.connection_ready);
 function card(record:InstagramConnectionDTO){
  const candidate=record.candidate??record,needsReview=record.state==='awaiting_confirmation'&&record.candidate;
  return <article className="panel-card channel-account-card" key={record.id}>
   <header className="channel-account-header">
    <span className="channel-account-mark" aria-hidden="true"><BrandIcon name="instagram" size={26}/></span>
    <div className="channel-account-identity">
     <div className="channel-account-title"><h2>{candidate.username?'@'+candidate.username:'Login belum diselesaikan'}</h2><Badge tone={record.state==='connected'?'success':record.state==='reconnect_required'||record.state==='limited'?'warning':'neutral'}>{labels[record.state]??'Perlu diperiksa'}</Badge></div>
     {record.state==='connected'&&<p>{record.publishing_paused?'Posting sedang dijeda.':readiness?.automatic_scheduling&&readiness.publishing_ready?'Posting yang kamu jadwalkan akan terbit otomatis.':'Koneksi tersimpan.'}</p>}
    </div>
   </header>
   {record.reason&&reasons[record.reason]&&<p className="connection-blocked">{reasons[record.reason]}</p>}
   {needsReview&&<div className="channel-account-body connection-review"><p>Akun <strong>@{candidate.username}</strong> akan dipasangkan ke <strong>{brandName(record.brand_id)}</strong>.</p><label className="checkbox-label"><input type="checkbox" checked={reviewed.includes(record.id)} disabled={busy} onChange={e=>setReviewed(v=>e.target.checked?[...v,record.id]:v.filter(id=>id!==record.id))}/>Saya sudah memeriksa username, tipe akun dan brand ini.</label><button className="button primary" disabled={!canStart||!reviewed.includes(record.id)} onClick={()=>void operate(record,'confirm')}>Konfirmasi akun Instagram</button></div>}
   {(record.state==='reconnect_required'||record.state==='limited')&&<div className="channel-account-body"><button className="button primary" disabled={!canStart} onClick={()=>void start(record)}>Login ulang akun yang sama</button></div>}
   <details className="channel-account-details"><summary>Kelola akun</summary>
    {(candidate.granted_scopes.length>0||candidate.missing_scopes.length>0)&&<div className="connection-scopes"><h4>Akses Instagram</h4><ul>{candidate.granted_scopes.map(scope=><li key={scope}><span>{scope==='instagram_business_basic'?'Identitas akun':scope==='instagram_business_content_publish'?'Penerbitan konten':scope}</span><Badge tone="success">Diberikan</Badge></li>)}{candidate.missing_scopes.map(scope=><li key={scope}><span>{scope==='instagram_business_basic'?'Identitas akun':'Penerbitan konten'}</span><Badge tone="warning">Belum diberikan</Badge></li>)}</ul></div>}
    <dl className="channel-account-meta">{candidate.account_type&&<div><dt>Jenis akun</dt><dd>{candidate.account_type==='MEDIA_CREATOR'?'Creator':'Business'}</dd></div>}<div><dt>Akses berlaku sampai</dt><dd>{when(candidate.token_expires_at)}</dd></div><div><dt>Terakhir diperiksa</dt><dd>{when(record.checked_at)}</dd></div></dl>
    <div className="account-actions">{!needsReview&&!['reconnect_required','limited'].includes(record.state)&&<button className="button secondary small" disabled={!canStart} onClick={()=>void start(record)}>Login ulang akun yang sama</button>}{record.state==='connected'&&<button className="button secondary small" disabled={!canStart} onClick={()=>void operate(record,'refresh')}>Perbarui akses Instagram</button>}{record.state!=='disconnected'&&disconnectId!==record.id&&<button className="button quiet small" disabled={busy} onClick={()=>setDisconnectId(record.id)}>Putuskan Instagram</button>}</div>
    {disconnectId===record.id&&<div className="connection-disconnect"><p>Putuskan akses Instagram untuk {brandName(record.brand_id)}? Riwayat tetap disimpan.</p><button className="button danger small" disabled={busy} onClick={()=>void operate(record,'disconnect')}>Ya, putuskan Instagram</button><button className="button secondary small" disabled={busy} onClick={()=>setDisconnectId('')}>Batal</button></div>}
   </details>
  </article>;
 }
 const history=previous.length>0&&<details className="channel-account-history"><summary>Riwayat login ({previous.length})</summary>
  <ul>{previous.map(record=><li key={record.id}>{record.username&&<strong>@{record.username} · </strong>}{record.reason&&reasons[record.reason]||labels[record.state]}
   {record.state==='disconnected'&&record.account_id&&<div><button type="button" className="button quiet small" disabled={!canStart} onClick={()=>void start(record)}>Login ulang akun ini</button></div>}
  </li>)}</ul>
 </details>;
 return <div className="channel-connection-view">
  <header className="channel-connection-heading"><h1>Koneksi Instagram</h1></header>
  {error&&<div className="error-message" role="alert">{error}<button className="button secondary small" disabled={busy} onClick={()=>{setError('');void load(brandId);}}>Muat data terbaru</button></div>}
  {notice&&<p className="success-notice" role="status">{notice}</p>}
  <section className="channel-connection-list" aria-label="Koneksi Instagram">
   {loading?<p className="panel-card" role="status">Membaca koneksi Instagram…</p>:visible.length?visible.map(card):<article className="panel-card channel-account-start">
    <h2>Hubungkan Instagram</h2>
    <p>Gunakan akun Business atau Creator milik brand ini.</p>
    {latest?.reason&&reasons[latest.reason]&&<p className="connection-blocked">{reasons[latest.reason]}</p>}
    {latest?.state==='authorization_pending'&&<p>Login terakhir belum selesai. Kamu bisa mulai lagi.</p>}
    {!readiness?.connection_ready&&readiness?.reason&&<p>{readiness.reason}</p>}
    <div className="account-actions"><button className="button primary" disabled={!canStart} onClick={()=>void start()}>Hubungkan Instagram</button></div>
   </article>}
  </section>
  {!loading&&(visible.length>0?<details className="channel-account-options"><summary>Tambah akun dan opsi lain</summary>
   <div className="channel-account-option-body">
    <button className="button secondary small" disabled={!canStart} onClick={()=>void start()}>Hubungkan akun lain</button>
    {visible.some(record=>record.account_id)&&<Link className="text-link" href={channelPath('instagram','settings/controls')}>Jeda posting dan periksa hasil</Link>}
    {history}
   </div>
  </details>:<div className="channel-account-options">{history}</div>)}
 </div>;
}
