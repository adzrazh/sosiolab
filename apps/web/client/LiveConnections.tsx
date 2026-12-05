import {connectionsChanged} from './channel-connections.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import {useEffect,useState,type ReactNode} from 'react';
import {api,failureMessage} from './api.js';
import type {ConnectionDTO} from '../../../packages/domain/connections-types.js';
import type {Identity} from './types.js';
import {Badge,Link} from './ui.js';
import {BrandIcon} from './icons.js';
import {channelPath} from './channel-paths.js';
import {oauthDiagnosticLabel} from '../../../packages/providers/threads-oauth-diagnostics.js';
const states:Record<ConnectionDTO['state'],string>={authorization_pending:'Menunggu login',awaiting_confirmation:'Perlu konfirmasi',limited:'Izin belum lengkap',connected:'Terhubung',disconnected:'Diputus',reconnect_required:'Perlu login ulang',failed:'Login belum berhasil'};
const scopeLabels:Record<string,string>={threads_basic:'Profil Threads',threads_content_publish:'Penerbitan konten'};
export function LiveConnections({identity,brandId,enabled,children}:{identity:Identity;brandId:string;enabled:boolean;children:ReactNode}){
 const [records,setRecords]=useState<ConnectionDTO[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[reviewed,setReviewed]=useState<string[]>([]),[disconnectId,setDisconnectId]=useState('');
 const [reload,setReload]=useState(0);
 useUnsavedBrandChanges(false,busy);
 useEffect(()=>{let active=true;setRecords([]);setLoading(true);setError('');setReviewed([]);setDisconnectId('');api<{connections:ConnectionDTO[]}>(`/connections${brandId?`?brand_id=${encodeURIComponent(brandId)}`:''}`).then(r=>{if(active)setRecords(r.connections.filter(c=>!c.is_mock));}).catch(e=>{if(active)setError(failureMessage(e));}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[brandId,reload]);
 async function mutate(path:string,body:unknown){return api<{connection:ConnectionDTO}>(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body)});}
 async function start(connection?:ConnectionDTO){if(busy||!brandId)return;setBusy(true);setError('');try{const r=await api<{redirect_path:string}>(`/brands/${brandId}/connections/threads/oauth`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(connection?{connection_id:connection.id}:{})});if(!/^\/oauth\/threads\/authorize\/[a-f0-9-]{36}$/.test(r.redirect_path))throw new Error('Arah login belum dapat diverifikasi.');window.location.assign(r.redirect_path);}catch(e){setError(failureMessage(e));setBusy(false);}}
 async function operate(c:ConnectionDTO,action:'confirm'|'refresh'|'disconnect'){
  if(busy)return;setBusy(true);setError('');try{const r=await mutate(`/connections/${c.id}/${action}`,{expected_version:c.version,...(action==='confirm'?{reviewed_identity:true}:{})});setRecords(items=>items.map(i=>i.id===r.connection.id?r.connection:i));connectionsChanged();setDisconnectId('');}catch(e){setError(failureMessage(e));}finally{setBusy(false);}
 }
 const connected=records.filter(record=>record.state==='connected');
 const previous=records.filter(record=>record.state==='disconnected'||!record.account_id&&!record.candidate&&['authorization_pending','failed'].includes(record.state));
 const visible=[...connected,...records.filter(record=>record.state!=='connected'&&!previous.includes(record))];
 const latest=previous.find(record=>record.state!=='disconnected');
 const canStart=Boolean(enabled&&brandId&&!loading&&!busy);
 return <div className="channel-connection-view">
  <header className="channel-connection-heading"><h1>Koneksi Threads</h1></header>
  {error&&<div role="alert" className="error-message">{error}<button type="button" className="button secondary small" disabled={busy} onClick={()=>setReload(value=>value+1)}>Muat koneksi Threads</button></div>}
  <section className="channel-connection-list" aria-label="Koneksi Threads asli">
   {loading?<p className="panel-card" role="status">Membaca koneksi Threads…</p>:visible.length?visible.map(record=>{
    const account=record.candidate??record;
    const name=account.username?`@${account.username.replace(/^@/,'')}`:account.display_name??'Login belum diselesaikan';
    const reconnect=record.state==='reconnect_required'||record.state==='limited';
    return <article key={record.id} className="panel-card channel-account-card">
     <header className="channel-account-header">
      <span className="channel-account-mark" aria-hidden="true"><BrandIcon name="threads" size={26}/></span>
      <div className="channel-account-identity">
       <div className="channel-account-title"><h2>{name}</h2><Badge tone={record.state==='connected'?'success':reconnect?'warning':'neutral'}>{states[record.state]}</Badge></div>
       {record.state==='connected'&&record.publishing_paused&&<p>Posting sedang dijeda.</p>}
      </div>
     </header>
     {record.reason&&<p className="connection-blocked">{oauthDiagnosticLabel(record.reason)??'Akses perlu diperiksa. Mulai login ulang bila diperlukan.'}</p>}
     {record.state==='awaiting_confirmation'&&<div className="channel-account-body connection-review">
      <label className="checkbox-label"><input type="checkbox" disabled={busy} checked={reviewed.includes(record.id)} onChange={event=>setReviewed(ids=>event.target.checked?[...ids,record.id]:ids.filter(id=>id!==record.id))}/>Saya sudah memeriksa identitas dan brand akun Threads ini.</label>
      <button className="button primary" disabled={!canStart||!reviewed.includes(record.id)} onClick={()=>void operate(record,'confirm')}>Konfirmasi akun Threads</button>
     </div>}
     {reconnect&&<div className="channel-account-body"><button type="button" className="button primary" disabled={!canStart} onClick={()=>void start(record)}>Login ulang Threads</button></div>}
     <details className="channel-account-details">
      <summary>Kelola akun</summary>
      {account.provider_account_id&&<dl className="channel-account-meta"><div><dt>ID Threads</dt><dd>{account.provider_account_id}</dd></div></dl>}
      {account.granted_scopes.length>0&&<div className="channel-account-scopes"><strong>Izin akun</strong><ul>{account.granted_scopes.map(scope=><li key={scope}>{scopeLabels[scope]??scope}</li>)}</ul></div>}
      {account.missing_scopes.length>0&&<p>Izin belum diberikan: {account.missing_scopes.map(scope=>scopeLabels[scope]??scope).join(', ')}</p>}
      {record.state==='connected'&&<p className="field-help">{record.refresh?.reason==='reconnect_required'?'Login ulang Threads satu kali untuk menyiapkan perpanjangan akses yang aman.':record.refresh?.available_at&&!record.refresh.ready?`Akses masih berlaku. Perpanjangan berikutnya tersedia ${new Date(record.refresh.available_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})} WIB.`:'Akses dapat diperpanjang tanpa mengganti akun.'}</p>}
      <div className="account-actions">
       {record.state==='connected'&&<button className="button secondary small" disabled={!canStart||!record.refresh?.ready} onClick={()=>void operate(record,'refresh')}>Perbarui akses Threads</button>}
       {!reconnect&&<button className="button secondary small" disabled={!canStart} onClick={()=>void start(record)}>Login ulang Threads</button>}
       {disconnectId!==record.id&&<button className="button quiet small" disabled={busy} onClick={()=>setDisconnectId(record.id)}>Putuskan koneksi Threads</button>}
      </div>
      {disconnectId===record.id&&<div className="connection-disconnect"><p>Putuskan akses akun ini? Riwayat tetap disimpan.</p><button className="button danger small" disabled={busy} onClick={()=>void operate(record,'disconnect')}>Konfirmasi putus koneksi</button><button className="button quiet small" onClick={()=>setDisconnectId('')}>Batal</button></div>}
     </details>
    </article>;
   }):<article className="panel-card channel-account-start">
    <h2>Hubungkan Threads</h2>
    <p>{enabled?'Login di Threads, lalu pilih akun milik brand ini.':'Login Threads belum diaktifkan pada server ini.'}</p>
    {latest?.reason&&<p className="connection-blocked">{oauthDiagnosticLabel(latest.reason)??'Login sebelumnya belum berhasil. Coba lagi.'}</p>}
    {latest?.state==='authorization_pending'&&<p>Login terakhir belum selesai. Kamu bisa mulai lagi.</p>}
    <div className="account-actions"><button className="button primary" disabled={!canStart} onClick={()=>void start()}>Hubungkan akun asli</button></div>
   </article>}
  </section>
  {!loading&&<details className="channel-account-options">
   <summary>{visible.length?'Tambah akun dan opsi lain':'Opsi lain'}</summary>
   <div className="channel-account-option-body">
    {visible.length>0&&<button className="button secondary small" disabled={!canStart} onClick={()=>void start()}>Hubungkan akun lain</button>}
    {visible.some(record=>record.account_id)&&<Link className="text-link" href={channelPath('threads','settings/controls')}>Jeda posting dan periksa hasil</Link>}
    <Link className="text-link" href={channelPath('threads','settings/guide')}>Panduan Threads</Link>
    {previous.length>0&&<details className="channel-account-history"><summary>Riwayat login ({previous.length})</summary><ul>
     {previous.map(record=><li key={record.id}>{record.username&&<strong>@{record.username.replace(/^@/,'')} · </strong>}{states[record.state]}
      {record.reason&&oauthDiagnosticLabel(record.reason)&&<p>{oauthDiagnosticLabel(record.reason)}</p>}
      <button type="button" className="button quiet small" disabled={!canStart} onClick={()=>void start(record)}>Login ulang Threads</button>
     </li>)}
    </ul></details>}
    {children}
   </div>
  </details>}
 </div>;
}
