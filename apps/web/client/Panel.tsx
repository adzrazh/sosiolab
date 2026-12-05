import {useChannelConnections} from './channel-connections.js';
import {BrandIcon} from './icons.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError, failureMessage } from './api.js';
import type { Brand, Identity } from './types.js';
import { Badge, Icon, Link, Logo, PageIntro, ThemeToggle } from './ui.js';
import type { IconName } from './ui.js';
import { EditorialPage, ProfileEditor } from './Editorial.js';
import { SchedulerPage, SchedulerOperations } from './Scheduler.js';
import { Delegation } from './Delegation.js';
import {Dashboard} from './Dashboard.js';
import {BrandContext, useUnsavedBrandChanges} from './BrandContext.js';
import {Dialog} from './Dialog.js';
import {BrandPicker} from './BrandPicker.js';
import {ChannelWorkspace} from './ChannelWorkspace.js';
import {canonicalChannelPath,channelFromPath} from './channel-paths.js';
import './calendar.css';
const PublishingCalendarPage=lazy(async()=>({default:(await import('./Calendar.js')).PublishingCalendarPage}));

const navigation: {path:string;label:string;icon:IconName;stage?:string}[]=[
 {path:'/app',label:'Ringkasan',icon:'grid'},
 {path:'/app/threads',label:'Threads',icon:'send'},
 {path:'/app/instagram',label:'Instagram',icon:'image'},
 {path:'/app/facebook',label:'Facebook',icon:'link'},
 {path:'/app/brands',label:'Profil brand',icon:'layers'},
 {path:'/app/automation',label:'Otomasi AI',icon:'spark'},
 {path:'/app/settings',label:'Pengaturan ruang kerja',icon:'settings'},
];

function BrandAvatar({ brand, size = '' }: { brand: Brand; size?: string }) {
  return <span className={`brand-avatar ${size}`} style={{ '--brand-color': brand.color } as React.CSSProperties}>{brand.name.replace(/^Brand\s+/i, '').slice(0, 2).toUpperCase()}</span>;
}

function Brands({ brands, selected, status }: { brands: Brand[]; selected: string; status: string }) {
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const visible = brands.filter(brand => (archived || !brand.archived_at) && (!selected || brand.id === selected) && `${brand.name} ${brand.slug} ${brand.description}`.toLocaleLowerCase('id').includes(search.toLocaleLowerCase('id')));
  const activeCount = brands.filter(brand => !brand.archived_at).length;
  return <><PageIntro eyebrow="PENGELOLAAN GLOBAL" title="Kelola seluruh brand" action={<Link href="/app/brands/new" className="button primary"><Icon name="plus" size={18} /> Tambah brand</Link>}>Area pengelolaan seluruh brand dan arsip. Pilih brand di header untuk kembali ke ruang kerjanya.</PageIntro>{status && <div className="success-notice" role="status"><Icon name="check" size={18} />{status}</div>}<div className="brand-toolbar"><div className="search-field"><Icon name="search" size={18} /><label className="sr-only" htmlFor="brand-search">Cari brand</label><input id="brand-search" type="search" placeholder="Cari nama atau deskripsi brand…" value={search} onChange={e => setSearch(e.target.value)} /></div><label className="checkbox-label"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />Tampilkan arsip</label><span className="muted">{activeCount} brand aktif</span></div>{visible.length ? <div className="brand-card-grid">{visible.map(brand => <article className={`panel-card brand-card ${brand.archived_at ? 'is-archived' : ''}`} key={brand.id}><div className="brand-card-heading"><BrandAvatar brand={brand} size="large" /><div className="badge-group">{brand.is_demo && <Badge tone="neutral">Demo</Badge>}{brand.archived_at && <Badge tone="warning">Diarsipkan</Badge>}</div></div><h2><Link href={`/app/brands/${brand.id}`}>{brand.name}</Link></h2><p>{brand.description || 'Belum ada deskripsi. Tambahkan konteks brand ini.'}</p><div className="brand-card-meta"><span><Icon name="clock" size={15} /> {brand.timezone}</span><span><Icon name="pause" size={14} /> Publishing dijeda</span></div><div className="brand-card-footer"><code>{brand.slug}</code><Link href={`/app/brands/${brand.id}`} className="text-link">Kelola <Icon name="arrow" size={16} /></Link></div></article>)}</div> : <section className="panel-card empty-state"><span className="empty-icon"><Icon name="layers" size={27} /></span><h2>{search || selected ? 'Tidak ada brand yang cocok.' : 'Brand pertamamu dimulai di sini.'}</h2><p>{search || selected ? 'Sesuaikan pencarian atau filter brand untuk melihat data lainnya.' : 'Tambahkan nama, deskripsi dan zona waktu. Brand dapat dilengkapi secara bertahap.'}</p>{!search && !selected && <Link href="/app/brands/new" className="button primary">Tambah brand <Icon name="plus" size={17} /></Link>}</section>}<div className="inline-info"><Icon name="shield" size={18} /><p>Arsip mempertahankan data dan riwayat. Semua brand baru memiliki publishing yang dijeda.</p></div></>;
}

function ActiveBrand({brand,status}:{brand?:Brand;status:string}) {
 return <>{status&&<p className="success-notice" role="status">{status}</p>}{brand?<>
  <PageIntro eyebrow="IDENTITAS BRAND AKTIF" title={brand.name} action={<Link href={`/app/brands/${brand.id}`} className="button primary"><Icon name="edit" size={17}/>Ubah identitas</Link>}>Akun sosial, konten, media dan kalender di ruang ini milik {brand.name}.</PageIntro>
  <section className="panel-card active-brand-summary"><BrandAvatar brand={brand} size="large"/><div><h2>{brand.name}</h2><p>{brand.description||'Lengkapi deskripsi untuk memberi konteks pada brand ini.'}</p><span className="muted">{brand.timezone} · {brand.slug}</span></div></section>
  <div className="active-brand-links"><Link className="panel-card" href={`/app/brands/${brand.id}/profile`}><Icon name="layers"/><strong>Profil editorial</strong><span>Suara, audiens dan panduan konten</span><Icon name="arrow"/></Link></div>
 </>:<section className="panel-card empty-state"><h1>Brand pertamamu dimulai di sini.</h1><p>Tambahkan brand untuk membuka ruang kerja.</p><Link className="button primary" href="/app/brands/new">Tambah brand</Link></section>}</>;
}

type BrandFormState = { name: string; slug: string; description: string; timezone: string; color: string };
const emptyForm: BrandFormState = { name: '', slug: '', description: '', timezone: 'Asia/Jakarta', color: '#7C6BE8' };
const colors = ['#7C6BE8', '#DB995D', '#62AB91', '#C784B5', '#6D9DCF', '#4F46E5'];
const slugify = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function BrandForm({ brand, identity, onSaved }: { brand?: Brand; identity: Identity; onSaved: (brand: Brand, message: string) => Promise<void> }) {
  const [form, setForm] = useState<BrandFormState>(brand ? { name: brand.name, slug: brand.slug, description: brand.description, timezone: brand.timezone, color: brand.color } : emptyForm);
  const [busy, setBusy] = useState(false);
  useUnsavedBrandChanges(JSON.stringify(form) !== JSON.stringify(brand ? { name: brand.name, slug: brand.slug, description: brand.description, timezone: brand.timezone, color: brand.color } : emptyForm), busy);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [customSlug, setCustomSlug] = useState(Boolean(brand));
  const createKey = useRef(crypto.randomUUID());
  const previousBody = useRef('');
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  function change<K extends keyof BrandFormState>(key: K, value: BrandFormState[K]) {
    setForm(current => ({ ...current, [key]: value, ...(key === 'name' && !customSlug ? { slug: slugify(value) } : {}) }));
  }
  async function save(event?: FormEvent, archive?: boolean) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setConflict(false);
    const body = JSON.stringify(brand ? archive === undefined ? { ...form, expected_version: brand.version } : { expected_version: brand.version, archived: archive } : form);
    if (previousBody.current && body !== previousBody.current) createKey.current = crypto.randomUUID();
    previousBody.current = body;
    try {
      const { brand: result } = await api<{ brand: Brand }>(brand ? `/brands/${brand.id}` : '/brands', { method: brand ? 'PATCH' : 'POST', headers: { 'X-CSRF-Token': identity.csrfToken, 'Idempotency-Key': createKey.current }, body });
      await onSaved(result, archive === true ? 'Brand diarsipkan. Data tetap tersimpan.' : archive === false ? 'Brand dipulihkan. Publishing tetap dijeda.' : brand ? 'Perubahan brand tersimpan.' : 'Brand baru tersimpan. Publishing tetap dijeda.');
    } catch (cause) {
      setError(failureMessage(cause));
      setConflict(cause instanceof ApiError && cause.status === 409);
      setBusy(false);
    }
  }
  return <><Link href={brand?.archived_at?"/app/brands/manage":"/app/brands"} className="back-link"><Icon name="back" size={16}/> Kembali ke brand</Link><PageIntro eyebrow={brand ? 'IDENTITAS BRAND' : 'BRAND BARU'} title={brand ? brand.name : 'Beri tempat untuk brand berikutnya.'}>{brand ? 'Perubahan berlaku setelah tersimpan di server.' : 'Mulai dari identitas dasar. Profil editorial berversi dapat dilengkapi setelah identitas dasar tersimpan.'}</PageIntro>{brand && !brand.archived_at && <div className="brand-editor-shortcuts"><Link href={`/app/brands/${brand.id}/profile`} className="button secondary"><Icon name="layers" size={17} />Kelola profil editorial</Link><Link href="/app/calendar/list" className="text-link">Lihat daftar posting <Icon name="arrow" size={15} /></Link></div>}<div className="brand-editor-grid"><section className="panel-card editor-card"><div className="section-heading"><h2>Informasi dasar</h2><div className="badge-group">{brand?.is_demo && <Badge tone="neutral">Data demo</Badge>}{brand?.archived_at && <Badge tone="warning">Diarsipkan</Badge>}</div></div><form onSubmit={event => void save(event)}><fieldset disabled={busy || Boolean(brand?.archived_at)}><label htmlFor="brand-name">Nama brand <span aria-hidden="true">*</span></label><input id="brand-name" name="name" autoFocus value={form.name} onChange={e => change('name', e.target.value)} placeholder="Misalnya, nama brand-mu" maxLength={100} required /><p className="field-help">Nama boleh sama. Setiap brand memiliki ID dan slug tersendiri.</p><label htmlFor="brand-slug">Slug <span aria-hidden="true">*</span></label><input id="brand-slug" name="slug" value={form.slug} onChange={e => { setCustomSlug(true); change('slug', e.target.value); }} placeholder="nama-brand" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxLength={60} required /><p className="field-help">Huruf kecil, angka dan tanda hubung. Unik dalam ruang kerja ini.</p><label htmlFor="brand-description">Deskripsi</label><textarea id="brand-description" name="description" value={form.description} onChange={e => change('description', e.target.value)} rows={4} placeholder="Apa yang membedakan brand ini?" maxLength={2000} /><div className="form-two-col"><div><label htmlFor="brand-timezone">Zona waktu <span aria-hidden="true">*</span></label><input id="brand-timezone" name="timezone" list="timezones" value={form.timezone} onChange={e => change('timezone', e.target.value)} required maxLength={100} /><datalist id="timezones"><option value="Asia/Jakarta" /><option value="Asia/Makassar" /><option value="Asia/Jayapura" /><option value="UTC" /><option value="America/New_York" /><option value="Europe/London" /></datalist><p className="field-help">Gunakan nama zona waktu IANA.</p></div><div><label htmlFor="brand-color">Warna penanda</label><div className="color-input"><input id="brand-color" name="color" type="color" value={form.color} onChange={e => change('color', e.target.value)} /><span>{form.color.toUpperCase()}</span></div><div className="color-options" role="group" aria-label="Pilihan warna brand">{colors.map(color => <button key={color} type="button" style={{ backgroundColor: color }} aria-label={`Warna ${color}`} aria-pressed={form.color.toLowerCase() === color.toLowerCase()} onClick={() => change('color', color)}>{form.color.toLowerCase() === color.toLowerCase() && <Icon name="check" size={13} />}</button>)}</div></div></div></fieldset>{error && <p ref={errorRef} className="error-message" role="alert" tabIndex={-1}>{error}{conflict && <span className="conflict-help">Data mungkin telah berubah. Catat perubahanmu, lalu <button type="button" className="inline-button" onClick={() => window.location.reload()}>muat versi terbaru</button>.</span>}</p>}{!brand?.archived_at && <div className="form-actions"><Link href="/app/brands" className="button secondary">Batal</Link><button className="button primary" type="submit" disabled={busy}>{busy ? 'Menyimpan…' : brand ? 'Simpan perubahan' : 'Simpan brand'}<Icon name="check" size={18} /></button></div>}</form></section><aside className="editor-aside"><section className="panel-card"><p className="eyebrow">PRATINJAU IDENTITAS</p><span className="brand-avatar extra-large" style={{ '--brand-color': form.color } as React.CSSProperties}>{(form.name.replace(/^Brand\s+/i, '') || 'B').slice(0, 2).toUpperCase()}</span><h2>{form.name || 'Nama brand'}</h2><p className="muted preview-description">{form.description || 'Deskripsi singkat brand akan tampil di sini.'}</p><div className="editor-detail"><Icon name="clock" size={16} /><span>{form.timezone || 'Zona waktu'}</span></div><Badge tone="warning">Publishing dijeda</Badge><p className="card-footnote">Warna ini hanya penanda di panel. Identitas artwork tiap brand dikelola terpisah.</p></section>{brand && <section className="panel-card archive-card"><Icon name="archive" size={22} /><h3>{brand.archived_at ? 'Brand telah diarsipkan' : 'Arsip brand'}</h3><p>{brand.archived_at ? 'Pulihkan untuk menampilkannya kembali di daftar aktif.' : 'Sembunyikan dari daftar aktif tanpa menghapus data atau riwayat.'}</p>{brand.archived_at ? <button className="button secondary full" disabled={busy} onClick={() => void save(undefined, false)}>Pulihkan brand</button> : !confirmArchive ? <button className="button secondary full" disabled={busy} onClick={() => setConfirmArchive(true)}>Arsipkan brand</button> : <div className="archive-confirm" role="group" aria-label="Konfirmasi arsip"><p>Arsipkan {brand.name}?</p><button className="button danger full" disabled={busy} onClick={() => void save(undefined, true)}>{busy ? 'Mengarsipkan…' : 'Ya, arsipkan brand'}</button><button className="button quiet full" disabled={busy} onClick={() => setConfirmArchive(false)}>Batal</button></div>}</section>}{brand && <p className="record-details">ID: <code>{brand.id}</code><br />Versi {brand.version} · {brand.timezone}</p>}</aside></div></>;
}

function Settings({ identity }: { identity: Identity }) {
  return <><PageIntro eyebrow="RUANG KERJA PRIBADI" title="Satu owner. Konteks yang mandiri.">Pengaturan dasar SosioLab terpisah dari produk atau runtime lain.</PageIntro><section className="panel-card"><div className="section-heading"><h2>Identitas operator</h2><Badge tone="success">Owner</Badge></div><dl className="status-list spacious"><div><dt>Email owner</dt><dd className="wrap-text">{identity.user.email}</dd></div><div><dt>Ruang kerja</dt><dd>{identity.workspace.name}</dd></div><div><dt>Zona waktu default</dt><dd>{identity.workspace.timezone}</dd></div><div><dt>Pendaftaran publik</dt><dd>Tertutup</dd></div><div><dt>Publishing</dt><dd>Dijeda</dd></div></dl></section><section className="panel-card settings-note"><Icon name="shield" size={24} /><div><h2>Akses MCP memakai principal tersendiri</h2><p>Delegasi brand, akun dan capability tidak diwarisi dari sesi owner. Kelola principal, grant dan pencabutan credential pada halaman Otomasi AI.</p></div></section></>;
}

function Planned({ path }: { path: string }) {
  const item = navigation.find(entry => entry.path === path);
  const descriptions: Record<string, string> = {
    '/app/calendar': 'Kalender akan menampilkan waktu lokal per akun, approval snapshot dan status delivery setelah alur editorial serta scheduler tersedia.',
    '/app/content': 'Brief, sumber, draf, varian kanal dan revisi akan dibangun pada F2. Belum ada konten tersimpan pada versi ini.',
    '/app/media': 'Upload byte, validasi MIME, checksum, hak pakai dan isolasi brand akan dibangun bersama alur editorial. Belum ada aset yang diunggah.',
    '/app/publications': 'Antrean durable, attempt, pause dan needs_review akan diuji dengan adapter mock pada F3 sebelum pilot akun nyata.',
  };
  return <><PageIntro eyebrow={`TAHAP ${item?.stage ?? 'BERIKUTNYA'}`} title={item?.label ?? 'Halaman tidak ditemukan'}>{descriptions[path] ?? 'Halaman ini belum tersedia. Kembali ke ringkasan untuk melanjutkan.'}</PageIntro><section className="panel-card planned-state"><span className="empty-icon"><Icon name={item?.icon ?? 'grid'} size={29} /></span><Badge tone="neutral">{item ? 'Belum tersedia di F1' : '404'}</Badge><h2>{path === '/app/calendar' ? 'Ritme kontenmu akan terlihat di sini.' : item ? 'Fondasinya disiapkan. Alurnya menyusul.' : 'Tidak ada halaman pada alamat ini.'}</h2><p>Mulai dengan mengelola identitas brand. Semua publishing tetap dijeda.</p><Link href="/app/brands" className="button primary">Kelola brand <Icon name="arrow" size={17} /></Link></section></>;
}

function ChannelSidebarStatus({connection}:{connection:import('./channel-connections.js').ChannelConnection}){const state=connection.state,first=connection.accounts[0];const title=state==='connected'?connection.accounts.map(a=>a.name).join(', '):state==='loading'?'Memeriksa koneksi':state==='error'?'Koneksi belum dapat diperiksa':state==='review'?'Selesaikan pemeriksaan akun':state==='reconnect'?'Perlu sambung ulang':'Belum terhubung';return <span className="channel-sidebar-status" data-state={state} title={title} aria-label={title}>{first&&state==='connected'?<span className="channel-account-avatar" aria-hidden="true">{first.name.replace(/^@/,'').slice(0,2).toUpperCase()}</span>:<Icon name={state==='loading'?'more':state==='error'?'pulse':state==='reconnect'?'refresh':state==='review'?'clock':'plus'} size={17}/>}</span>;}
export function Panel({path:incomingPath}:{path:string}) {
  const path=canonicalChannelPath(incomingPath),channel=channelFromPath(path);
  useEffect(()=>{if(path!==incomingPath){window.history.replaceState({},'',path+window.location.search);window.dispatchEvent(new PopStateEvent('popstate'));}},[path,incomingPath]);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [selected, setSelected] = useState('');
  const [pendingBrand, setPendingBrand] = useState('');
  const [pendingNavigation,setPendingNavigation]=useState('');
  const [switchNotice, setSwitchNotice] = useState('');
  const guards = useRef(new Map<string, {dirty:boolean;busy:boolean}>());
  const guard = useCallback((id:string,value:{dirty:boolean;busy:boolean}|null) => { if(value)guards.current.set(id,value);else guards.current.delete(id); }, []);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [status, setStatus] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  async function load() {
    setLoading(true); setError('');
    try {
      const me = await api<Identity>('/me');
      setIdentity(me);
      const result = await api<{ brands: Brand[] }>('/brands?include_archived=true');
      setBrands(result.brands);
      const active = result.brands.filter(b=>!b.archived_at);
      let saved='';try {saved=localStorage.getItem(`sosiolab-brand:${me.workspace.id}:${me.user.id}`)??'';} catch { /* Selection works without storage. */ }
      setSelected(active.find(b=>b.id===saved)?.id ?? active.find(b=>!b.is_demo)?.id ?? active[0]?.id ?? '');
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) { window.location.replace('/login'); return; }
      setError(failureMessage(cause));
    } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { setMobileMenu(false); mainRef.current?.focus(); }, [path]);
  useEffect(() => {
    if (!mobileMenu) return;
    const opener = document.activeElement as HTMLElement | null;
    const controls = () => Array.from(sidebarRef.current?.querySelectorAll<HTMLElement>('a[href],button:not(:disabled)') ?? []).filter(element => element.getClientRects().length > 0);
    controls()[0]?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileMenu(false);
      if (event.key === 'Tab') {
        const elements = controls();
        if (event.shiftKey && document.activeElement === elements[0]) { event.preventDefault(); elements.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === elements.at(-1)) { event.preventDefault(); elements[0]?.focus(); }
      }
    };
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('keydown', close); opener?.focus(); };
  }, [mobileMenu]);
  async function onSaved(brand: Brand, message: string) {
    const result = await api<{ brands: Brand[] }>('/brands?include_archived=true');
    setBrands(result.brands); setStatus(message);
    setSelected(brand.archived_at?'':brand.id);
    window.history.pushState({}, '', brand.archived_at?'/app/brands/manage':'/app/brands');
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  async function logout() {
    if (!identity || loggingOut) return;
    setLoggingOut(true);
    try {
      await api('/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': identity.csrfToken }, body: '{}' });
      window.location.assign('/login');
    } catch (cause) { setError(failureMessage(cause)); setLoggingOut(false); }
  }
  const current = navigation.find(item => item.path === path || item.path !== '/app' && path.startsWith(`${item.path}/`));
  const sectionLabel = path === '/app/operations' ? 'Simulasi' : current?.label ?? 'Ringkasan';
  const activeBrands = brands.filter(brand => !brand.archived_at);
  const globalArea=path==='/app/overview'||path==='/app/brands/manage'||path==='/app/brands/new';
  const brandId = path.startsWith('/app/brands/') ? path.split('/')[3] : undefined;
  const editing = brands.find(brand => brand.id === brandId);
  const selectedBrandId = editing && !editing.archived_at ? editing.id : activeBrands.some(b=>b.id===selected) ? selected : activeBrands[0]?.id ?? '';
  const activeBrand = activeBrands.find(b=>b.id===selectedBrandId);
  const scopedBrands = activeBrand ? [activeBrand] : [];
  const {channels,reload:reloadChannels}=useChannelConnections(activeBrand?.id??'');
  useEffect(()=>{if(editing&&!editing.archived_at)setSelected(editing.id);},[editing?.id,editing?.archived_at]);
  useEffect(()=>{if(identity&&selectedBrandId){try{localStorage.setItem(`sosiolab-brand:${identity.workspace.id}:${identity.user.id}`,selectedBrandId);}catch{/* Optional preference only. */}}},[identity,selectedBrandId]);
  function commitSwitch(id:string) {
    setSelected(id);setPendingBrand('');setSwitchNotice('');setStatus('');setMobileMenu(false);
    let next=path;
    if(globalArea)next=path==='/app/overview'?'/app':'/app/brands';
    else if(path.startsWith('/app/brands/'))next=`/app/brands/${id}${path.endsWith('/profile')?'/profile':''}`;
    else if(channel&&path.startsWith(`/app/${channel}/content/`))next=`/app/${channel}/list`;
    else if(path.startsWith('/app/content/'))next='/app/content';
    else if(path.startsWith('/app/publications/'))next='/app/publications';
    if(next!==path){window.history.pushState({},'',next);window.dispatchEvent(new PopStateEvent('popstate'));}
  }
  function switchBrand(id:string) {
    if(id===selectedBrandId&&!globalArea||!activeBrands.some(b=>b.id===id))return;
    if([...guards.current.values()].some(g=>g.busy)){setSwitchNotice('Tunggu penyimpanan atau tindakan yang sedang berlangsung sebelum berpindah brand.');return;}
    if([...guards.current.values()].some(g=>g.dirty)){setPendingBrand(id);return;}
    commitSwitch(id);
  }
  function navigateGlobal(next:string,confirmed=false) {
    if([...guards.current.values()].some(g=>g.busy)){setSwitchNotice('Tunggu tindakan yang sedang berlangsung sebelum berpindah halaman.');return;}
    if(!confirmed&&[...guards.current.values()].some(g=>g.dirty)){setPendingNavigation(next);return;}
    setPendingNavigation('');setSwitchNotice('');setMobileMenu(false);
    window.history.pushState({},'',next);window.dispatchEvent(new PopStateEvent('popstate'));window.scrollTo({top:0});
  }
  const context = useMemo(()=>({switchBrand,guard,navigate:(next:string)=>navigateGlobal(next)}),[selectedBrandId,path,brands,guard]);

  return <BrandContext.Provider value={context}><div className="app-shell metric-workspace">
    <a className="skip-link" href="#panel-main">Lewati ke konten</a>
    <header className="workspace-topbar" inert={mobileMenu}>
      <button className="icon-button mobile-menu" aria-label="Buka navigasi" aria-expanded={mobileMenu} onClick={()=>setMobileMenu(true)}><Icon name="menu"/></button>
      <Link href="/app" className="workspace-logo" aria-label="SosioLab dashboard"><Logo/></Link>
      <span className="workspace-title">Ruang konten brand</span>
      <div className="workspace-user-tools">
        <BrandPicker brands={activeBrands} selectedId={selectedBrandId} disabled={loading} contextKey={path} onSelect={switchBrand} onAdd={()=>navigateGlobal('/app/brands/new')}/>
        <ThemeToggle/>
      </div>
    </header>
    {mobileMenu&&<button className="nav-scrim" onClick={()=>setMobileMenu(false)} aria-label="Tutup menu navigasi"/>}
    <aside ref={sidebarRef} role={mobileMenu?'dialog':undefined} aria-modal={mobileMenu||undefined} aria-label="Navigasi ruang kerja" className={`sidebar ${mobileMenu?'open':''}`}>
      <div className="sidebar-logo"><Link href="/app" aria-label="SosioLab ringkasan"><Logo/></Link><button className="icon-button mobile-close" onClick={()=>setMobileMenu(false)} aria-label="Tutup navigasi"><Icon name="close"/></button></div>
      <div className="workspace-brand-context">{!globalArea&&activeBrand&&<BrandAvatar brand={activeBrand}/>}<div><strong>{globalArea?'Pengelolaan brand':activeBrand?.name??'Ruang kerja'}</strong><small>{globalArea?'Seluruh brand · area global':activeBrand?.is_demo?'Brand demo':activeBrand?.timezone??'Workspace privat'}</small></div></div>
      <p className="sidebar-label">RUANG KONTEN</p>
      <nav className="sidebar-nav" aria-label="Ruang konten">{navigation.slice(0,4).map(item=><Link key={item.path} href={item.path} className={current?.path===item.path?'active':''} aria-label={item.label} aria-description={item.path==='/app'?undefined:channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook'].state==='connected'?'Terhubung: '+channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook'].accounts.map(a=>a.name).join(', '):channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook'].state==='empty'?'Belum terhubung':'Status koneksi: '+channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook'].state} aria-current={current?.path===item.path?'page':undefined}>{item.path==='/app'?<Icon name="grid" size={19}/>:<span aria-hidden="true" className={'channel-symbol '+item.path.split('/')[2]}><BrandIcon name={item.path.endsWith('threads')?'threads':item.path.endsWith('instagram')?'instagram':'facebook'} size={20}/></span>}<span className="channel-sidebar-label">{item.label}{item.path!=='/app'&&channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook'].state==='connected'&&<small>{channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook'].accounts.map(a=>a.name).join(', ')}</small>}</span>{item.path!=='/app'&&<ChannelSidebarStatus connection={channels[item.path.split('/')[2] as 'threads'|'instagram'|'facebook']}/>}</Link>)}</nav>
      <nav className="workspace-utilities" aria-label="Peralatan brand">{navigation.slice(4).map(item=><Link key={item.path} href={item.path} className={current?.path===item.path?'active':''} aria-current={current?.path===item.path?'page':undefined}><Icon name={item.icon} size={18}/>{item.label}</Link>)}</nav>
      <div className="sidebar-owner"><span className="owner-avatar">O</span><div><strong>Operator</strong><small>{activeBrands.length} brand · privat</small></div><button className="icon-button" aria-label="Keluar dari ruang kerja" onClick={()=>void logout()} disabled={loggingOut||!identity}><Icon name="logout" size={17}/></button></div>
    </aside>
    <div className="app-content" inert={mobileMenu}>
      <header className="app-header"><div className="breadcrumb"><span>{globalArea?'Seluruh brand':activeBrand?.name??'Ruang kerja'}</span><span>/</span><strong>{path==='/app/brands/manage'?'Pengelolaan':path==='/app/overview'?'Ringkasan global':path==='/app/brands/new'?'Tambah brand':sectionLabel}</strong></div><div className="workspace-context-tools"><span className="timezone-label"><Icon name="clock" size={13}/>{globalArea?(identity?.workspace.timezone??'Asia/Jakarta'):(activeBrand?.timezone??identity?.workspace.timezone??'Asia/Jakarta')}</span>{!globalArea&&activeBrand?.is_demo&&<Badge tone="neutral">Data demo</Badge>}<span className="workspace-private"><Icon name="shield" size={13}/>Workspace privat</span></div></header>

<main id="panel-main" className="panel-main" tabIndex={-1} ref={mainRef}>{error && <div className="error-message global-error" role="alert">{error}<button className="button secondary small" onClick={() => void load()}>Coba lagi</button></div>}{loading ? <div className="loading-state" role="status"><span className="loading-dots"><Icon name="more" size={28}/></span><h1>Menyiapkan ruang kerjamu…</h1><p>Membaca data ruang kerja.</p></div> : identity && <div key={selectedBrandId} className="scope-brand-only">{switchNotice&&<p className="pending-notice" role="status">{switchNotice}</p>}{!['/app/overview','/app/brands','/app/brands/new','/app/settings'].includes(path)&&activeBrand&&<p className="brand-context-note"><span className="brand-dot" style={{background:activeBrand.color}}/>Bekerja untuk <strong>{activeBrand.name}</strong> · Ganti brand melalui pilihan di header.</p>}{channel && activeBrand ? <ChannelWorkspace key={channel} provider={channel} path={path} brand={activeBrand} identity={identity} connection={channels[channel]} onRetry={reloadChannels}/> : path === '/app/overview' ? <Dashboard brands={brands} selected="" /> : path.startsWith('/app/calendar') && activeBrand ? <Suspense fallback={<p role="status">Menyiapkan kalender…</p>}><PublishingCalendarPage key={path} identity={identity} brand={activeBrand} initialView={path.endsWith('/list')?'list':'month'}/></Suspense> : !activeBrand&&!['/app/brands','/app/brands/manage','/app/brands/new','/app/settings'].includes(path)?<section className="panel-card empty-state"><h1>Tambahkan brand untuk mulai bekerja.</h1><Link href="/app/brands/new" className="button primary">Tambah brand</Link></section> : path === '/app' ? <Dashboard brands={scopedBrands} selected={selectedBrandId} /> : path === '/app/brands/manage' ? <Brands brands={brands} selected="" status={status} /> : path === '/app/brands' ? <ActiveBrand brand={activeBrand} status={status}/>  : path.startsWith('/app/content') || path === '/app/media' || path === '/app/calendar' ? <EditorialPage key={path} path={path} brands={scopedBrands} selected={selectedBrandId} identity={identity} /> : brandId && path.endsWith('/profile') && editing ? <ProfileEditor key={editing.id} brand={editing} identity={identity} /> : brandId === 'new' ? <BrandForm key="new" identity={identity} onSaved={onSaved} /> : brandId ? editing ? <BrandForm key={`${editing.id}:${editing.version}`} brand={editing} identity={identity} onSaved={onSaved} /> : <Planned path={path} /> : path === '/app/automation' ? <Delegation identity={identity} brands={scopedBrands} selected={selectedBrandId} /> : path === '/app/operations' ? <SchedulerOperations brands={scopedBrands} selected={selectedBrandId} identity={identity} /> : path.startsWith('/app/publications') ? <SchedulerPage key={path} path={path} brands={scopedBrands} selected={selectedBrandId} identity={identity} /> : path === '/app/settings' ? <Settings identity={identity} /> : <Planned path={path} />}</div>}</main><footer className="panel-footer"><span>SosioLab · Ruang kerja pribadi</span><span>Konten dan jadwal sesuai brand aktif</span></footer></div></div>{pendingBrand&&<Dialog title="Pindah brand?" onClose={()=>setPendingBrand('')}><p>Perubahan formulir belum disimpan. Simpan atau tetap di brand ini jika masih dibutuhkan. Berpindah akan membuka konteks {brands.find(b=>b.id===pendingBrand)?.name}.</p><div className="brand-switch-dialog-actions"><button className="button secondary" onClick={()=>setPendingBrand('')}>Tetap di brand ini</button><button className="button primary" onClick={()=>commitSwitch(pendingBrand)}>Tinggalkan perubahan dan pindah</button></div></Dialog>}{pendingNavigation&&<Dialog title="Tinggalkan perubahan?" onClose={()=>setPendingNavigation('')}><p>Perubahan formulir belum disimpan. Berpindah halaman akan meninggalkan perubahan ini.</p><div className="brand-switch-dialog-actions"><button className="button secondary" onClick={()=>setPendingNavigation('')}>Tetap di halaman ini</button><button className="button primary" onClick={()=>navigateGlobal(pendingNavigation,true)}>Tinggalkan perubahan dan lanjutkan</button></div></Dialog>}</BrandContext.Provider>;
}
