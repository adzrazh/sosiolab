import {connectionsChanged} from './channel-connections.js';
import {useEffect,useRef,useState} from 'react';
import {useUnsavedBrandChanges} from './BrandContext.js';
import type {FacebookConnectionDTO} from '../../../packages/domain/facebook-connections.js';
import type {Brand,Identity} from './types.js';
import {api,failureMessage} from './api.js';
import {Badge,Icon} from './ui.js';
import {BrandIcon} from './icons.js';
import './accounts.css';
type Readiness={connection_ready:boolean;publishing_ready:false;reason:string};
const labels:Record<string,string>={authorization_pending:'Menunggu login',awaiting_confirmation:'Pilih dan periksa Page',connected:'Terhubung',disconnected:'Diputus',reconnect_required:'Perlu login ulang',failed:'Koneksi belum berhasil'};
const reasons:Record<string,string>={
  authorization_denied:'Login dibatalkan. Mulai lagi jika ingin menghubungkan Page.',
  exchange_failed:'Daftar Page belum berhasil diperiksa. Mulai login baru.',
  identity_mismatch:'Page semula tidak ditemukan dalam akses yang baru. Login ulang dengan akun yang mengelola Page tersebut.',
  no_pages:'Meta belum memberikan daftar Page. Untuk Page milik portofolio, pilih Hubungkan dari portofolio bisnis.',
  business_permission_missing:'Meta belum memberikan izin portofolio bisnis. Mulai lagi dan tinjau izin yang ditampilkan di Facebook.',
  no_business_pages:'Meta belum mengembalikan Page. Pastikan profilmu punya akses ke portofolio dan Page tujuan dipilih saat memberi izin.',
  session_expired:'Sesi login sudah kedaluwarsa. Mulai login baru.',
  reconnect_required:'Akses Page tidak lagi dapat diverifikasi. Login ulang untuk memeriksa izin.',
  check_retry_required:'Pemeriksaan belum berhasil. Coba lagi; akses sebelumnya dipertahankan selama masih berlaku.',
};
const scopeLabels:Record<string,string>={pages_show_list:'Daftar Page',pages_read_engagement:'Data Page',pages_manage_posts:'Kelola posting Page'};
const when=(v:string|null)=>v?new Date(v).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB':'Belum tersedia';

interface PagePickerProps {
  record:FacebookConnectionDTO;
  brandName:string;
  selectedId?:string;
  reviewed:boolean;
  busy:boolean;
  canStart:boolean;
  onSelect(id:string):void;
  onReview(checked:boolean):void;
  onConfirm():void;
}

function FacebookPagePicker({record,brandName,selectedId,reviewed,busy,canStart,onSelect,onReview,onConfirm}:PagePickerProps){
  const [search,setSearch]=useState('');
  const query=search.trim().toLocaleLowerCase('id-ID');
  const choice=record.candidates.find(candidate=>candidate.id===selectedId);
  const visible=record.candidates.filter(candidate=>candidate.page_name.toLocaleLowerCase('id-ID').includes(query)||candidate.provider_account_id.includes(query));

  return <article className="panel-card facebook-picker">
    <header className="facebook-picker-header">
      <div><h2>Page yang tersedia</h2><p>{record.candidates.length} Page dari login Facebook terakhir</p></div>
      {record.candidates.length>4&&<label className="facebook-page-search">
        <span className="sr-only">Cari Facebook Page</span><Icon name="search" size={16}/>
        <input type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Cari nama atau ID Page"/>
      </label>}
    </header>
    <fieldset className="facebook-page-options" disabled={busy}>
      <legend className="sr-only">Pilih Page untuk {brandName}</legend>
      {!visible.length&&<p className="facebook-picker-empty">{record.candidates.length?'Tidak ada Page yang cocok.':'Sesi pemilihan ini sudah tidak memiliki Page yang dapat dipilih.'}</p>}
      {visible.length>0&&<div className="facebook-page-grid">{visible.map(candidate=>{
        const unavailable=!candidate.can_create_content?'Akses membuat konten belum tersedia.':candidate.missing_scopes.length?`Izin belum diberikan: ${candidate.missing_scopes.map(scope=>scopeLabels[scope]??scope).join(', ')}.`:'';
        const initials=candidate.page_name.trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join('').toLocaleUpperCase('id-ID');
        return <label className="facebook-page-option" key={candidate.id}>
          <span className="facebook-page-avatar" aria-hidden="true">{initials}</span>
          <span className="facebook-page-name"><strong>{candidate.page_name}</strong><small>ID {candidate.provider_account_id}</small>{unavailable&&<small className="facebook-option-warning">{unavailable}</small>}</span>
          <input type="radio" name={`page-${record.id}`} value={candidate.id} checked={selectedId===candidate.id} disabled={Boolean(unavailable)} onChange={()=>onSelect(candidate.id)}/>
        </label>;
      })}</div>}
    </fieldset>
    <footer className="facebook-picker-footer">
      {choice?<>
        <div><p><strong>{choice.page_name}</strong> akan dipasangkan ke <strong>{brandName}</strong>.</p>
          <label className="checkbox-label"><input type="checkbox" disabled={busy} checked={reviewed} onChange={event=>onReview(event.target.checked)}/>Saya sudah memeriksa nama, ID Page, dan brand tujuan.</label>
        </div>
        <button type="button" className="button primary" disabled={!canStart||!reviewed} onClick={onConfirm}>Konfirmasi Facebook Page</button>
      </>:<p className="field-help">Pilih satu Page untuk melanjutkan. Pilihan berlaku sampai {when(record.review_expires_at)}.</p>}
    </footer>
  </article>;
}

export function FacebookConnections({identity,brands,selected}:{identity:Identity;brands:Brand[];selected:string}){
  const brandId=selected,brandName=brands.find(b=>b.id===brandId)?.name??'brand ini';
  const [records,setRecords]=useState<FacebookConnectionDTO[]>([]),[readiness,setReadiness]=useState<Readiness|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [pages,setPages]=useState<Record<string,string>>({}),[reviewed,setReviewed]=useState<string[]>([]),[disconnectId,setDisconnectId]=useState('');
  const generation=useRef(0),busyRef=useRef(false),keys=useRef(new Map<string,string>());
  const pageRecords=records.filter(record=>record.state!=='disconnected'&&(record.account_id||record.state==='awaiting_confirmation'));
  const choosing=pageRecords.some(record=>record.state==='awaiting_confirmation');
  const attempts=records.filter(record=>!pageRecords.includes(record));
  const latestAttempt=attempts.find(record=>!record.account_id&&record.state!=='disconnected');
  const reusableAttempt=latestAttempt?.state==='failed'?latestAttempt:undefined;
  const canStart=Boolean(!busy&&!loading&&brandId&&readiness?.connection_ready);
  useUnsavedBrandChanges(Object.keys(pages).length>0||reviewed.length>0,busy);
  async function load(brand:string){
    const request=++generation.current;setLoading(true);setRecords([]);setPages({});setReviewed([]);setDisconnectId('');
    try{const [r,c]=await Promise.all([api<{readiness:Readiness}>('/facebook/readiness'),api<{connections:FacebookConnectionDTO[]}>(`/facebook/connections?brand_id=${encodeURIComponent(brand)}`)]);if(request===generation.current){setReadiness(r.readiness);setRecords(c.connections);}}
    catch(cause){if(request===generation.current){setReadiness(null);setError(failureMessage(cause));}}finally{if(request===generation.current)setLoading(false);}
  }
  useEffect(()=>{setError('');setNotice('');void load(brandId);return()=>{generation.current++;};},[brandId]);
  async function post<T>(path:string,body:unknown){const signature=JSON.stringify({path,body});let k=keys.current.get(signature);if(!k){k=crypto.randomUUID();keys.current.set(signature,k);}return api<T>(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':k},body:JSON.stringify(body)});}
  async function start(record?:FacebookConnectionDTO,businessPortfolio=false){
    if(busyRef.current||!brandId)return;busyRef.current=true;setBusy(true);setError('');const request=generation.current;
    try{
      const body={...(record?{connection_id:record.id}:{}),...(businessPortfolio?{business_portfolio:true}:{})};
      const result=await api<{redirect_path:string}>(`/brands/${brandId}/connections/facebook/oauth`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body)});
      if(request!==generation.current)return;
      if(!/^\/oauth\/facebook\/authorize\/[a-f0-9-]{36}$/.test(result.redirect_path))throw new Error('Arah login Facebook belum dapat diverifikasi.');
      window.location.assign(result.redirect_path);
    }
    catch(cause){if(request===generation.current)setError(failureMessage(cause));}finally{busyRef.current=false;setBusy(false);}
  }
  async function operate(record:FacebookConnectionDTO,action:'confirm'|'check'|'disconnect'){
    if(busyRef.current)return;busyRef.current=true;setBusy(true);setError('');setNotice('');const request=generation.current;
    try{const result=await post<{connection:FacebookConnectionDTO}>(`/facebook/connections/${record.id}/${action}`,{expected_version:record.version,...(action==='confirm'?{candidate_id:pages[record.id],reviewed_identity:true}:{})});if(request===generation.current){connectionsChanged();await load(brandId);setNotice(action==='confirm'?'Page dipasangkan ke brand ini. Penerbitan otomatis belum tersedia.':action==='disconnect'?'Akses Page diputus; riwayat tetap tersimpan.':result.connection.reason?'Pemeriksaan selesai. Baca status akses Page terbaru.':'Identitas dan izin Page berhasil diperiksa.');}}
    catch(cause){if(request===generation.current)setError(failureMessage(cause));}finally{busyRef.current=false;setBusy(false);}
  }
  const connectOptions=<div className="facebook-login-options">
    <div className="account-actions">
      <button type="button" className="button primary" disabled={!canStart} onClick={()=>void start(reusableAttempt)}>Hubungkan Facebook Page</button>
      <button type="button" className="button secondary" aria-describedby="facebook-portfolio-help" disabled={!canStart} onClick={()=>void start(reusableAttempt,true)}>Hubungkan dari portofolio bisnis</button>
    </div>
    <p id="facebook-portfolio-help" className="field-help">Untuk Page di Meta Business Suite, Facebook akan meminta izin untuk menemukan Page di portofolio bisnismu.</p>
  </div>;
  const history=attempts.length>0&&(pageRecords.length>0||attempts.length>1||!latestAttempt)&&<details className="channel-account-history">
    <summary>Riwayat login ({attempts.length})</summary>
    <ul>{attempts.map(attempt=><li key={attempt.id}>
      {attempt.page_name&&<strong>{attempt.page_name} · </strong>}{attempt.reason?reasons[attempt.reason]??labels[attempt.state]:labels[attempt.state]}
      {attempt.state==='disconnected'&&attempt.account_id&&<div className="account-actions">
        <button type="button" className="button secondary small" disabled={!canStart} onClick={()=>void start(attempt)}>Login ulang Page yang sama</button>
        <button type="button" className="button secondary small" disabled={!canStart} onClick={()=>void start(attempt,true)}>Login ulang via portofolio bisnis</button>
      </div>}
    </li>)}</ul>
  </details>;

  return <div className="channel-connection-view">
    <header className="channel-connection-heading">
      <h1>{choosing?'Pilih Facebook Page':loading||pageRecords.length?'Koneksi Facebook':'Hubungkan Facebook Page.'}</h1>
      {choosing&&<p>Pilih Page yang akan dipasangkan ke {brandName}.</p>}
    </header>
    {error&&<div className="error-message" role="alert">{error}<button className="button secondary small" disabled={busy||loading} onClick={()=>{setError('');void load(brandId);}}>Muat data terbaru</button></div>}
    {notice&&<p className="channel-connection-feedback success-notice" role="status"><Icon name="check" size={16}/>{notice}</p>}
    <section className="channel-connection-list" aria-label="Koneksi Facebook">
      {loading?<p className="panel-card" role="status">Membaca koneksi Facebook…</p>:pageRecords.length===0?<article className="panel-card facebook-empty">
        <span className="channel-account-mark" aria-hidden="true"><BrandIcon name="facebook" size={24}/></span>
        <div><h2>Belum ada Facebook Page.</h2>
          <p className="muted">Login dengan profil Facebook untuk menemukan Page yang kamu kelola.</p>
          {latestAttempt?.reason&&<p className="connection-blocked">{reasons[latestAttempt.reason]??'Koneksi terakhir belum selesai.'}</p>}
          {latestAttempt?.state==='authorization_pending'&&<p className="muted">Selesaikan login di Facebook untuk membuka daftar Page.</p>}
          {!readiness?.connection_ready&&<p className="field-help">{readiness?.reason??'Kesiapan koneksi belum dapat dibaca.'}</p>}
          {connectOptions}
        </div>
      </article>:pageRecords.map(record=>{
        if(record.state==='awaiting_confirmation')return <FacebookPagePicker key={record.id} record={record} brandName={brandName}
          selectedId={pages[record.id]} reviewed={reviewed.includes(record.id)} busy={busy} canStart={canStart}
          onSelect={id=>{setPages(value=>({...value,[record.id]:id}));setReviewed(value=>value.filter(id=>id!==record.id));}}
          onReview={checked=>setReviewed(value=>checked?[...value,record.id]:value.filter(id=>id!==record.id))}
          onConfirm={()=>void operate(record,'confirm')}/>;

        const connected=record.state==='connected';
        return <article className="panel-card channel-account-card" key={record.id}>
          <header className="channel-account-header">
            <span className="channel-account-mark" aria-hidden="true"><BrandIcon name="facebook" size={27}/></span>
            <div className="channel-account-identity">
              <div className="channel-account-title"><h2>{record.page_name??'Facebook Page'}</h2><Badge tone={connected?'success':'warning'}>{labels[record.state]??'Perlu diperiksa'}</Badge></div>
              {connected&&<p>Konten bisa disimpan sebagai draf.</p>}
            </div>
          </header>
          {record.reason&&reasons[record.reason]&&<p className="connection-blocked">{reasons[record.reason]}</p>}
          <details className="channel-account-details" open={connected?undefined:true}>
            <summary>Kelola Page</summary>
            <dl className="channel-account-meta">
              {record.provider_account_id&&<div><dt>ID Page</dt><dd>{record.provider_account_id}</dd></div>}
              <div><dt>Terakhir diperiksa</dt><dd>{when(record.checked_at)}</dd></div>
              <div><dt>Login ulang paling lambat</dt><dd>{when(record.access_valid_until)}</dd></div>
            </dl>
            {record.granted_scopes.length>0&&<div className="channel-account-scopes"><strong>Izin Page</strong><ul>{record.granted_scopes.map(scope=><li key={scope}>{scopeLabels[scope]??scope}</li>)}</ul></div>}
            <div className="account-actions">
              {connected&&<button type="button" className="button secondary small" disabled={!canStart} onClick={()=>void operate(record,'check')}>Periksa akses Page</button>}
              <button type="button" className="button secondary small" disabled={!canStart} onClick={()=>void start(record)}>Login ulang Page yang sama</button>
              <button type="button" className="button secondary small" disabled={!canStart} onClick={()=>void start(record,true)}>Login ulang via portofolio bisnis</button>
              {record.state!=='disconnected'&&disconnectId!==record.id&&<button type="button" className="button quiet small" disabled={busy} onClick={()=>setDisconnectId(record.id)}>Putuskan Facebook Page</button>}
            </div>
            {disconnectId===record.id&&<div className="connection-disconnect"><p>Putuskan akses Page {record.page_name??'ini'} untuk {brandName}? Riwayat tetap disimpan.</p><button type="button" className="button danger small" disabled={busy} onClick={()=>void operate(record,'disconnect')}>Ya, putuskan Facebook Page</button><button type="button" className="button secondary small" disabled={busy} onClick={()=>setDisconnectId('')}>Batal</button></div>}
          </details>
        </article>;
      })}
    </section>
    {!loading&&(pageRecords.length>0?<details className="channel-account-options">
      <summary>{choosing?'Opsi login ulang':'Tambah Page dan opsi lain'}</summary>
      <div className="channel-account-option-body">{connectOptions}{history}</div>
    </details>:<div className="channel-account-options">{history}</div>)}
  </div>;
}
