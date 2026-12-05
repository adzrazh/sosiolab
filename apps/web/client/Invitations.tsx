import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api,failureMessage} from './api.js';
import {Badge,Link,PageIntro} from './ui.js';
import {PublicLayout} from './Public.js';
import type {Identity} from './types.js';
import './invitations.css';

interface Invitation {id:string;email:string;expires_at:string;status:'pending'|'accepted'|'revoked'|'expired'}
const labels={pending:'Menunggu penerima',accepted:'Sudah dipakai',revoked:'Dicabut',expired:'Kedaluwarsa'};

function InvitationManager({identity}:{identity:Identity}) {
  const [items,setItems]=useState<Invitation[]>([]),[email,setEmail]=useState('');
  const [link,setLink]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const key=useRef(crypto.randomUUID());
  async function load(){setLoading(true);try{setItems((await api<{invitations:Invitation[]}>('/invitations')).invitations);}catch(cause){setError(failureMessage(cause));}finally{setLoading(false);}}
  useEffect(()=>{void load();},[]);
  async function create(event:FormEvent){
    event.preventDefault();if(busy)return;setBusy(true);setError('');setNotice('');
    try{
      const result=await api<{invitation_url:string|null}>('/invitations',{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':key.current},body:JSON.stringify({email})});
      setLink(result.invitation_url??'');setEmail('');key.current=crypto.randomUUID();
      setNotice(result.invitation_url?'Undangan dibuat. Salin tautan dan bagikan langsung kepada penerima.':'Undangan sudah dibuat sebelumnya. Tautan hanya ditampilkan sekali; cabut undangan lalu buat lagi jika tautannya hilang.');
      await load();
    }catch(cause){setError(failureMessage(cause));}finally{setBusy(false);}
  }
  async function revoke(id:string){
    if(busy)return;setBusy(true);setError('');setNotice('');
    try{await api(`/invitations/${id}/revoke`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken},body:'{}'});setLink('');setNotice('Undangan dicabut. Tautan tersebut tidak dapat dipakai lagi.');await load();}
    catch(cause){setError(failureMessage(cause));}finally{setBusy(false);}
  }
  return <section className="panel-card invitation-manager" aria-labelledby="invite-heading">
    <h2 id="invite-heading">Undang pengguna</h2><p>Pengguna undangan mendapat ruang kerja kosong miliknya sendiri. Brand, konten, medsos dan jadwalmu tetap terpisah. Hanya administrator instalasi yang dapat mengundang.</p>
    <form onSubmit={event=>void create(event)} className="invitation-create"><label htmlFor="invite-email">Email penerima</label><div><input id="invite-email" type="email" autoComplete="off" maxLength={254} required value={email} disabled={busy} onChange={e=>{setEmail(e.target.value);key.current=crypto.randomUUID();}}/><button className="button primary" disabled={busy} type="submit">{busy?'Memproses…':'Buat undangan'}</button></div></form>
    <p className="field-help">Tautan berlaku 3 hari dan hanya dapat dipakai sekali. SosioLab tidak mengirim email otomatis.</p>
    {error&&<p className="error-message" role="alert">{error}</p>}{notice&&<p role="status" className="success-notice">{notice}</p>}
    {link&&<div className="invitation-link"><label htmlFor="invite-link">Tautan undangan</label><textarea id="invite-link" readOnly value={link} rows={3}/><button className="button secondary" onClick={()=>void navigator.clipboard.writeText(link).then(()=>setNotice('Tautan disalin. Bagikan langsung kepada penerima.'),()=>setError('Salin tautan secara manual dari kotak di atas.'))}>Salin tautan</button><p className="field-help">Simpan sekarang. Tautan tidak ditampilkan lagi setelah halaman ditutup. Jangan bagikan di tempat umum.</p></div>}
    <h3>Undangan terakhir</h3>{loading?<p role="status">Memuat undangan…</p>:!items.length?<p>Belum ada undangan.</p>:<ul className="invitation-list">{items.map(item=><li key={item.id}><div><strong>{item.email}</strong><small>{labels[item.status]} · Berlaku sampai {new Date(item.expires_at).toLocaleString('id-ID',{timeZone:identity.workspace.timezone})}</small></div>{item.status==='pending'&&<button className="button secondary" disabled={busy} onClick={()=>void revoke(item.id)}>Cabut undangan</button>}</li>)}</ul>}
  </section>;
}

export function WorkspaceSettings({identity}:{identity:Identity}) {
  return <><PageIntro eyebrow="RUANG KERJA PRIVAT" title="Pengaturan ruang kerjamu">Akun dan data dalam ruang kerja ini dikelola secara mandiri.</PageIntro>
    <section className="panel-card"><div className="section-heading"><h2>Identitas operator</h2><Badge tone="success">{identity.canInvite?'Administrator':'Owner ruang kerja'}</Badge></div><dl className="status-list spacious"><div><dt>Email</dt><dd className="wrap-text">{identity.user.email}</dd></div><div><dt>Ruang kerja</dt><dd>{identity.workspace.name}</dd></div><div><dt>Zona waktu</dt><dd>{identity.workspace.timezone}</dd></div><div><dt>Pendaftaran</dt><dd>Hanya lewat undangan</dd></div></dl></section>
    {identity.canInvite&&<InvitationManager identity={identity}/>}
    <section className="panel-card"><h2>Koneksi medsos milikmu</h2><p>Tambahkan brand, lalu hubungkan akun melalui login resmi pada halaman Threads, Instagram atau Facebook. Izin aplikasi Meta berlaku terpisah dari undangan SosioLab; bila akses masih terbatas, pengelola perlu memeriksa role pengujian atau persetujuan aplikasi Meta.</p><p>Akses MCP memakai principal dan grant tersendiri dalam ruang kerjamu.</p></section>
  </>;
}

interface Enrollment {email:string;expires_at:string;mfa_secret:string;otpauth_uri:string}
export function AcceptInvitation() {
  const [token]=useState(()=>{const value=window.location.hash.slice(1);window.history.replaceState(null,'',window.location.pathname);return value;});
  const [enrollment,setEnrollment]=useState<Enrollment|null>(null),[csrf,setCsrf]=useState('');
  const [workspace,setWorkspace]=useState(''),[password,setPassword]=useState(''),[confirmation,setConfirmation]=useState(''),[totp,setTotp]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[done,setDone]=useState(false);
  async function prepare(){
    setLoading(true);setError('');setEnrollment(null);setTotp('');
    try{
      if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Buka tautan undangan lengkap yang diberikan pengelola.');
      const {csrfToken}=await api<{csrfToken:string}>('/auth/csrf');setCsrf(csrfToken);
      setEnrollment(await api<Enrollment>('/auth/invitations/prepare',{method:'POST',headers:{'X-CSRF-Token':csrfToken},body:JSON.stringify({token})}));
    }catch(cause){setError(failureMessage(cause));}finally{setLoading(false);}
  }
  useEffect(()=>{void prepare();},[]);
  async function accept(event:FormEvent){
    event.preventDefault();if(busy||!enrollment)return;setError('');
    if(password!==confirmation){setError('Konfirmasi password belum sama.');return;}
    setBusy(true);
    try{
      await api('/auth/invitations/accept',{method:'POST',headers:{'X-CSRF-Token':csrf},body:JSON.stringify({token,email:enrollment.email,password,workspace_name:workspace,totp})});
      setPassword('');setConfirmation('');setTotp('');setEnrollment(null);setDone(true);
    }catch(cause){setError(failureMessage(cause));}finally{setBusy(false);}
  }
  return <PublicLayout><main id="main" className="invitation-page"><section className="panel-card invitation-accept">
    <p className="eyebrow accent">UNDANGAN SOSIOLAB</p><h1>{done?'Ruang kerjamu siap.':'Buat ruang kerjamu sendiri.'}</h1>
    {done?<><p role="status">Akun berhasil dibuat. Masuk dengan password yang baru dibuat dan kode autentikator berikutnya.</p><Link className="button primary" href="/login">Masuk ke SosioLab</Link></>:<>
      <p>Mulai dengan akun pribadi. Brand, koneksi medsos, konten dan jadwalmu terpisah dari pengguna lain.</p>
      {loading?<p role="status">Memeriksa undangan…</p>:enrollment&&<form onSubmit={event=>void accept(event)}>
        <fieldset disabled={busy}><label htmlFor="accepted-email">Email undangan</label><input id="accepted-email" type="email" autoComplete="username" readOnly value={enrollment.email}/>
        <label htmlFor="workspace-name">Nama ruang kerja</label><input id="workspace-name" required maxLength={100} value={workspace} onChange={e=>setWorkspace(e.target.value)} autoComplete="organization" placeholder="Misalnya, Ruang kerja Rina"/>
        <label htmlFor="invite-password">Password baru</label><input id="invite-password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/>
        <label htmlFor="invite-password-confirm">Ulangi password</label><input id="invite-password-confirm" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={confirmation} onChange={e=>setConfirmation(e.target.value)}/>
        <div className="invitation-mfa"><h2>Pasang autentikator</h2><p>Tambahkan akun baru di aplikasi autentikator, pilih memasukkan kunci secara manual, lalu simpan kunci ini dengan nama SosioLab.</p><code aria-label="Kunci autentikator">{enrollment.mfa_secret}</code><p className="field-help">Kunci hanya untuk autentikatormu. Persiapan ini berlaku 15 menit.</p>
        <label htmlFor="invite-totp">Kode autentikator</label><input id="invite-totp" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} value={totp} onChange={e=>setTotp(e.target.value.replace(/[^0-9]/g,'').slice(0,6))}/></div>
        <button type="submit" className="button primary full" disabled={busy}>{busy?'Membuat akun…':'Buat akun dan ruang kerja'}</button></fieldset>
      </form>}
      {error&&<p className="error-message" role="alert">{error}</p>}
      {!loading&&token&&<button type="button" className="button secondary" disabled={busy} onClick={()=>void prepare()}>Periksa ulang undangan</button>}
      <p className="field-help">Tidak ada pendaftaran umum. Untuk menautkan medsos, masuk setelah akun siap lalu tambahkan brand milikmu.</p>
    </>}
  </section></main></PublicLayout>;
}
