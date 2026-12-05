import {BrandIcon} from './icons.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import { useEffect, useRef, useState } from 'react';
import type { ConnectionDTO, ConnectionAttemptDTO } from '../../../packages/domain/connections-types.js';
import { api, ApiError, failureMessage } from './api.js';
import type { Brand, Identity } from './types.js';
import { Badge, Icon, PageIntro } from './ui.js';
import './accounts.css';
import {LiveConnections} from './LiveConnections.js';
import {showLocalSimulation} from './channel-paths.js';

interface Readiness { simulation_ready:boolean; live_ready:boolean; publishing_paused:boolean; reason:string }
type Scenario = 'success'|'missing_scope'|'denied'|'exchange_timeout'|'other_identity';
interface PendingFlow { id:string; connectionId:string; brandId:string; expiresAt?:string }
const stateLabels:Record<ConnectionDTO['state'],string>={authorization_pending:'Menunggu simulasi izin',awaiting_confirmation:'Periksa identitas',limited:'Izin belum lengkap',connected:'Terhubung · simulasi',disconnected:'Diputus',reconnect_required:'Perlu sambung ulang',failed:'Simulasi gagal'};
const scopeLabels:Record<string,string>={threads_basic:'Profil Threads',threads_content_publish:'Publikasi konten'};
const reasonLabels:Record<string,string>={provider_identity_changed:'Identitas sambung ulang berbeda. Akun dan antrean lama tetap pada target semula. Buat koneksi baru untuk akun yang berbeda.',authorization_denied:'Izin simulasi ditolak. Mulai sesi baru untuk mencoba lagi.',exchange_unconfirmed:'Pertukaran akses tidak terkonfirmasi. Mulai sesi baru; sesi sebelumnya tidak diulang.'};


export function AccountsPage({identity,brands,selected}:{identity:Identity;brands:Brand[];selected:string}) {
  const when=(value:string|null)=>value?new Date(value).toLocaleString('id-ID',{timeZone:identity.workspace.timezone}):'Belum diperiksa';
  const brandId=selected;
  const [connections,setConnections]=useState<ConnectionDTO[]>([]);
  const [readiness,setReadiness]=useState<Readiness|null>(null);
  const [pending,setPending]=useState<PendingFlow|null>(null);
  const [scenario,setScenario]=useState<Scenario>('success');
  const [reviewed,setReviewed]=useState<string[]>([]);
  const [disconnectId,setDisconnectId]=useState('');
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [conflict,setConflict]=useState(false);
  const flowGeneration=useRef(0),readGeneration=useRef(0),busyRef=useRef(false),currentBrand=useRef(brandId);
  const keys=useRef(new Map<string,string>());
  const errorRef=useRef<HTMLDivElement>(null);
  useUnsavedBrandChanges(false,busy);
  const brandName=(id:string)=>brands.find(brand=>brand.id===id)?.name??'Brand';
  useEffect(()=>{if(error)errorRef.current?.focus();},[error]);

  async function load(filter:string) {
    const generation=++readGeneration.current;
    const listRequest=showLocalSimulation?api<{connections:ConnectionDTO[]}>(`/connections${filter?`?brand_id=${encodeURIComponent(filter)}`:''}`):Promise.resolve({connections:[]});
    const [list,status]=await Promise.all([listRequest,api<{readiness:Readiness}>('/connections/readiness')]);
    if(generation!==readGeneration.current)return;
    setConnections(list.connections.filter(c=>c.is_mock));setReadiness(status.readiness);
  }
  useEffect(()=>{
    currentBrand.current=brandId;flowGeneration.current++;setPending(null);setScenario('success');setReviewed([]);setDisconnectId('');setNotice('');setError('');setConflict(false);setLoading(true);
    void load(brandId).catch(cause=>{if(currentBrand.current===brandId)setError(failureMessage(cause));}).finally(()=>{if(currentBrand.current===brandId)setLoading(false);});
    return()=>{readGeneration.current++;};
  },[brandId]);
  function requestKey(path:string,body:unknown) {
    if(path.endsWith('/simulations'))return crypto.randomUUID();
    const signature=JSON.stringify({path,body});let value=keys.current.get(signature);
    if(!value){value=crypto.randomUUID();keys.current.set(signature,value);}return value;
  }
  async function mutate<T>(path:string,body:unknown,onSuccess:(value:T)=>void,message:string) {
    if(busyRef.current)return;
    busyRef.current=true;setBusy(true);setError('');setNotice('');setConflict(false);
    const generation=flowGeneration.current;
    try {
      const result=await api<T>(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':requestKey(path,body)},body:JSON.stringify(body)});
      if(generation===flowGeneration.current){onSuccess(result);setNotice(message);}
      await load(currentBrand.current);
    }catch(cause){
      if(generation===flowGeneration.current){setError(failureMessage(cause));setConflict(cause instanceof ApiError&&cause.status===409);}
    }finally{busyRef.current=false;setBusy(false);}
  }
  function start(connection?:ConnectionDTO) {
    const target=connection?.brand_id??brandId;if(!target)return;
    void mutate<{attempt:ConnectionAttemptDTO}>(`/brands/${target}/connections/threads/simulations`,connection?{connection_id:connection.id}:{},result=>{
      setPending({id:result.attempt.id,connectionId:result.attempt.connection_id,brandId:result.attempt.brand_id,expiresAt:result.attempt.expires_at});setScenario('success');
    },'Simulasi disiapkan. Lanjutkan untuk memeriksa identitas dan izin akun contoh.');
  }
  function complete() {
    if(!pending)return;
    void mutate<{connection:ConnectionDTO}>(`/connections/threads/simulations/${pending.id}/complete`,{scenario},()=>{setPending(null);},'Hasil simulasi tersimpan. Periksa identitas dan izin sebelum memasangkan akun.');
  }
  function confirm(connection:ConnectionDTO) {
    void mutate(`/connections/${connection.id}/confirm`,{expected_version:connection.version,reviewed_identity:true},()=>setReviewed(current=>current.filter(id=>id!==connection.id)),'Akun contoh dipasangkan. Penerbitan tetap dijeda.');
  }
  function refresh(connection:ConnectionDTO) {
    void mutate(`/connections/${connection.id}/refresh`,{expected_version:connection.version},()=>undefined,'Akses akun contoh diperbarui. Akun dan target jadwal tetap sama.');
  }
  function disconnect(connection:ConnectionDTO) {
    void mutate(`/connections/${connection.id}/disconnect`,{expected_version:connection.version},()=>{setDisconnectId('');setPending(current=>current?.connectionId===connection.id?null:current);},'Koneksi simulasi diputus. Antrean yang terdampak ditahan; riwayat tetap tersimpan.');
  }
  async function reload(){setError('');setConflict(false);setLoading(true);try{await load(currentBrand.current);}catch(cause){setError(failureMessage(cause));}finally{setLoading(false);}}
  const activePending=pending&&(!brandId||pending.brandId===brandId)?pending:null;
  return <LiveConnections identity={identity} brandId={brandId} enabled={Boolean(readiness?.live_ready)}>
   {showLocalSimulation&&<details className="channel-simulation">
    <summary>Simulasi koneksi Threads</summary>
    <PageIntro eyebrow="AKUN YANG TEPAT, BRAND YANG JELAS" title="Hubungkan dengan konteks yang pasti.">Periksa identitas dan izin akun sosial untuk {brandName(brandId)}.</PageIntro>
    <div className="account-mode-note"><span className="pause-icon"><Icon name="shield" size={21}/></span><div><strong>{readiness?.live_ready?'Login Threads tersedia':'Simulasi tersedia'}</strong><p>Akun asli ditampilkan pada bagian Koneksi Threads asli. Akun contoh memiliki label Simulasi.</p></div><Badge tone={readiness?.publishing_paused===false?"neutral":"warning"}>{readiness?.publishing_paused===false?"Kendali akun berlaku":"Penerbitan dijeda"}</Badge></div>
    {error&&<div ref={errorRef} className="error-message accounts-error" role="alert" tabIndex={-1}>{error}{conflict&&<p>Data berubah atau sesi simulasi sudah dipakai. Muat data terbaru sebelum melanjutkan.</p>}<button className="button secondary small" disabled={busy} onClick={()=>void reload()}>Muat data terbaru</button></div>}
    {notice&&<p className="success-notice" role="status">{notice}</p>}
    <div className="account-setup-grid">
      <section className="panel-card account-start-card"><div className="section-heading"><div><span className="provider-icon"><BrandIcon name="threads" size={28}/></span><h2>Threads</h2></div><Badge>Simulasi tersedia</Badge></div><p>Identitas dan izin akun akan ditampilkan sebelum dipasangkan ke {brandName(brandId)}.</p>
        <button className="button primary" disabled={busy||loading||!brandId||!readiness?.simulation_ready||Boolean(activePending)} onClick={()=>start()}><Icon name="link" size={17}/>{busy?'Memproses…':'Mulai simulasi Threads'}</button>
        {!brandId&&<p className="field-help">Tambahkan brand melalui pemilih di header terlebih dahulu.</p>}{readiness&&!readiness.simulation_ready&&<p className="field-help">{readiness.reason||'Simulasi lokal belum siap.'}</p>}
      </section>
      <aside className="panel-card live-connection-card"><Icon name="pause" size={24}/><Badge tone="neutral">Tahap pilot</Badge><h2>Login resmi, akun tetap dijeda.</h2><p>Koneksi Threads asli terpisah dari simulasi. Tidak perlu mengisi password sosial di SosioLab.</p></aside>
    </div>
    {activePending&&<section className="panel-card connection-consent" data-testid="connection-consent"><div className="section-heading"><div><p className="eyebrow">LANGKAH BERIKUTNYA</p><h2>Simulasi izin · {brandName(activePending.brandId)}</h2></div><Badge tone="neutral">Akun contoh</Badge></div><p>Lanjutkan untuk melihat identitas dan izin yang diberikan. Belum ada akun yang dipasangkan pada langkah ini.</p><details><summary>Pilihan skenario pengujian</summary><label htmlFor="connection-scenario">Hasil simulasi</label><select id="connection-scenario" value={scenario} disabled={busy} onChange={event=>setScenario(event.target.value as Scenario)}><option value="success">Izin lengkap</option><option value="missing_scope">Izin publikasi tidak diberikan</option><option value="denied">Izin ditolak</option><option value="exchange_timeout">Pertukaran akses tidak terkonfirmasi</option><option value="other_identity">Identitas berbeda saat sambung ulang</option></select></details><div className="account-actions"><button className="button primary" disabled={busy} onClick={complete}>Lanjutkan simulasi izin <Icon name="arrow" size={16}/></button><button className="button quiet" disabled={busy} onClick={()=>setPending(null)}>Tutup langkah ini</button></div>{activePending.expiresAt&&<p className="field-help">Sesi berlaku sampai {when(activePending.expiresAt)}.</p>}</section>}
    <section className="accounts-list" aria-label="Koneksi simulasi yang tersimpan"><div className="section-heading"><div><h2>Koneksi simulasi · {brandId?brandName(brandId):'semua brand'}</h2><p>Bagian pengujian dengan akun contoh, terpisah dari koneksi asli di atas.</p></div><button className="button secondary small" disabled={busy||loading} onClick={()=>void reload()}>Perbarui daftar</button></div>
      {loading?<div className="panel-card account-empty" role="status"><span className="loading-dots"><Icon name="more" size={28}/></span><h3>Membaca koneksi…</h3></div>:connections.length===0?<div className="panel-card account-empty"><Icon name="link" size={27}/><h3>Belum ada koneksi simulasi.</h3><p>Mulai alur Threads untuk brand ini, lalu periksa identitas serta izin akun.</p></div>:<div className="connection-record-grid">{connections.map(connection=>{
        const candidate=connection.candidate;
        const preview=connection.state==='awaiting_confirmation'||connection.state==='limited'?candidate:null;
        const identityData=preview??connection;
        const scopes=identityData.granted_scopes;
        const missing=identityData.missing_scopes;
        const connected=connection.state==='connected';
        return <article className="panel-card connection-record" key={connection.id} data-testid="connection-record" data-connection-id={connection.id}><div className="section-heading"><div><p className="connection-brand-name">{brandName(connection.brand_id)} · Threads</p><h3>{identityData.display_name??'Akun contoh belum dipilih'}</h3>{identityData.username&&<p className="connection-username">@{identityData.username.replace(/^@/,'')}</p>}</div><Badge tone={connected?'success':['limited','reconnect_required','failed'].includes(connection.state)?'warning':'neutral'}>{stateLabels[connection.state]}</Badge></div>
          <div className="connection-status-row"><Badge tone="neutral">Simulasi</Badge><Badge tone={readiness?.publishing_paused===false?"neutral":"warning"}>{readiness?.publishing_paused===false?"Kendali akun berlaku":"Penerbitan dijeda"}</Badge></div>
          {connection.reason&&reasonLabels[connection.reason]&&<p className="connection-blocked">{reasonLabels[connection.reason]}</p>}
          {connection.state==='authorization_pending'&&<><p>Langkah izin belum selesai. Identitas baru disimpan setelah diperiksa dan dikonfirmasi.</p>{connection.active_attempt_id&&<button className="button secondary" disabled={busy} onClick={()=>{setPending({id:connection.active_attempt_id!,connectionId:connection.id,brandId:connection.brand_id});setScenario('success');}}>Lanjutkan simulasi yang tertunda</button>}</>}
          {(scopes.length>0||missing.length>0)&&<div className="connection-scopes"><h4>Izin akun</h4><ul>{scopes.map(scope=><li key={scope}><Icon name="check" size={15}/><span>{scopeLabels[scope]??scope}</span><Badge tone="success">Diberikan</Badge></li>)}{missing.map(scope=><li key={scope}><Icon name="pause" size={15}/><span>{scopeLabels[scope]??scope}</span><Badge tone="warning">Belum diberikan</Badge></li>)}</ul></div>}
          {connection.state==='limited'&&<p className="connection-blocked">Izin belum lengkap. Ulangi simulasi dengan izin yang diperlukan sebelum memasangkan akun.</p>}
          {connection.state==='awaiting_confirmation'&&candidate&&<div className="connection-review"><p>Periksa nama akun dan brand di atas. Konfirmasi ini memasangkan akun contoh ke <strong>{brandName(connection.brand_id)}</strong>.</p><label className="checkbox-label"><input type="checkbox" checked={reviewed.includes(connection.id)} disabled={busy} onChange={event=>setReviewed(current=>event.target.checked?[...current,connection.id]:current.filter(id=>id!==connection.id))}/>Saya sudah memeriksa identitas dan brand akun contoh ini.</label><button className="button primary" disabled={busy||!reviewed.includes(connection.id)||missing.length>0} onClick={()=>confirm(connection)}>Konfirmasi akun contoh</button></div>}
          <dl className="connection-metadata"><div><dt>Akses berlaku sampai</dt><dd>{when(identityData.token_expires_at)}</dd></div><div><dt>Terakhir diperiksa</dt><dd>{when(connection.checked_at)}</dd></div></dl>
          {identityData.provider_account_id&&<details className="connection-details"><summary>Detail identitas</summary><p>ID akun contoh</p><code>{identityData.provider_account_id}</code>{connection.account_id&&<><p>ID target tersimpan</p><code>{connection.account_id}</code></>}</details>}
          <div className="account-actions">{connected&&<button className="button secondary small" disabled={busy} onClick={()=>refresh(connection)}>Perbarui akses simulasi</button>}{['connected','disconnected','reconnect_required','limited','failed'].includes(connection.state)&&<button className="button secondary small" disabled={busy||!readiness?.simulation_ready} onClick={()=>start(connection)}>{connected?'Simulasikan sambung ulang':'Ulangi koneksi simulasi'}</button>}{connection.state!=='disconnected'&&disconnectId!==connection.id&&<button className="button quiet small" disabled={busy} onClick={()=>setDisconnectId(connection.id)}>Putuskan simulasi</button>}</div>
          {disconnectId===connection.id&&<div className="connection-disconnect"><p>Putuskan koneksi contoh ini? Antrean yang belum dikirim akan ditahan. Riwayat tetap tersimpan.</p><div className="account-actions"><button className="button danger small" disabled={busy} onClick={()=>disconnect(connection)}>Ya, putuskan simulasi</button><button className="button secondary small" disabled={busy} onClick={()=>setDisconnectId('')}>Batal</button></div></div>}
        </article>;
      })}</div>}
    </section>
   </details>}
  </LiveConnections>;
}
