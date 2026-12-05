import { useEffect,useState } from 'react';
import type { FormEvent } from 'react';
import { api, failureMessage } from './api.js';
import { Badge, Icon, Link, Logo, ThemeToggle } from './ui.js';
import type {PublicInformation} from '../server/runtime-config.js';
import {policyContent,publicPolicyInformation} from './PolicyContent.js';

const footerLinks = [['/help', 'Bantuan'], ['/privacy', 'Privasi'], ['/terms', 'Ketentuan'], ['/data-deletion', 'Penghapusan data'], ['/contact', 'Kontak']];

function PublicHeader() {
  return <header className="public-header"><Link href="/" aria-label="SosioLab beranda"><Logo /></Link><nav aria-label="Navigasi publik"><Link href="/features" className="desktop-link">Kemampuan</Link><Link href="/help" className="desktop-link">Alur kerja</Link><ThemeToggle /><Link href="/login" className="button secondary small">Masuk operator <Icon name="arrow" size={16} /></Link></nav></header>;
}

function PublicFooter() {
  return <footer className="public-footer"><span>SosioLab · Ruang kerja privat.</span><nav aria-label="Bantuan dan kebijakan">{footerLinks.map(([href, label]) => <Link key={href} href={href ?? '/'}>{label}</Link>)}</nav></footer>;
}

export function PublicLayout({ children }: { children: React.ReactNode }) {
  return <div className="public-wrap"><a className="skip-link" href="#main">Lewati ke konten</a><PublicHeader />{children}<PublicFooter /></div>;
}

function WorkspacePreview() {
  const [channel, setChannel] = useState('Threads');
  return <div className="preview-frame"><div className="preview-label"><span>SEKILAS RUANG KERJAMU</span><span>Contoh visual</span></div><div className="preview-window"><div className="preview-heading"><strong>Satu ide, tujuan yang tepat.</strong><Badge>Pratinjau</Badge></div><div className="preview-brands" aria-label="Brand contoh"><span className="letter a">A</span><span className="letter b">B</span><span className="letter c">C</span><span className="letter d">D</span><span className="letter e">E</span><small>Brand tetap berbeda.</small></div><article className="preview-post"><div className="row"><span className="letter a">A</span><div><strong>Brand A</strong><small>{channel} · Contoh konsep</small></div><Badge tone="neutral">Ilustrasi</Badge></div><p>{channel === 'Threads' ? 'Ide bagus kadang muncul di sela hari yang sibuk.' : channel === 'Instagram' ? 'Cerita kecil, perspektif yang baru.' : 'Selalu ada ruang untuk rencana berikutnya.'}</p><p>Catat dulu. Beri ruang untuk dikembangkan,<br />lalu bagikan pada waktu yang tepat.</p><div className="preview-meta"><span>Alur editorial yang direncanakan</span><span><Icon name="clock" size={14} /> Tinjau dahulu</span></div></article><div className="preview-tabs" role="group" aria-label="Contoh varian kanal">{['Threads', 'Instagram', 'Facebook'].map(name => <button key={name} className={channel === name ? 'selected' : ''} aria-pressed={channel === name} onClick={() => setChannel(name)}>{name}</button>)}</div><div className="preview-flow"><span>Ide</span><Icon name="chevron" size={13} /><span>Review</span><Icon name="chevron" size={13} /><span>Jadwalkan</span><Icon name="chevron" size={13} /><span>Pantau</span></div></div><p className="preview-disclaimer">Data fiktif untuk ilustrasi. Contoh visual ini tidak membuat koneksi atau jadwal.</p></div>;
}

export function Landing() {
  return <PublicLayout><main id="main"><section className="hero"><div className="hero-copy"><p className="eyebrow accent"><span className="status-dot" /> RUANG KERJA KONTEN, MILIKMU</p><h1>Semua brand,<br />satu alur kerja<br /><em>konten.</em></h1><p className="hero-description">Dari ide yang masih berantakan sampai rencana yang terarah. Ruang pribadi untuk mengelola setiap brand dengan suara dan ritmenya sendiri.</p><div className="hero-actions"><Link className="button primary" href="/login">Masuk sebagai operator <Icon name="arrow" size={18} /></Link><Link className="button secondary" href="/help">Lihat alur kerja</Link></div><p className="hero-note">Akses privat. Ruang kerja untuk brand yang kamu kelola.</p><div className="hero-promises"><span><Icon name="layers" size={17} /> Banyak brand</span><span><Icon name="calendar" size={17} /> Alur yang tertata</span><span><Icon name="shield" size={17} /> Kendali operator</span></div></div><WorkspacePreview /></section><div className="platform-strip"><span>Dibangun bertahap untuk ekosistem Meta</span><div><strong>Threads <small>Rencana pilot</small></strong><strong>Instagram <small>Professional</small></strong><strong>Facebook <small>Pages</small></strong></div></div><section className="value-section"><div className="value-heading"><h2>Lebih tertata.<br />Tetap terasa seperti brand-mu.</h2><p>Satu tempat untuk menjaga konteks tiap brand dan melihat apa yang perlu dilakukan berikutnya.</p></div><div className="value-grid"><article><Icon name="layers" /><h3>Satu brand, satu identitas</h3><p>Nama, deskripsi dan zona waktu punya tempatnya sendiri. Konteks tetap jelas saat berpindah brand.</p><Badge tone="success">Tersedia lokal</Badge></article><article><Icon name="calendar" /><h3>Ritme yang bisa direncanakan</h3><p>Brief, revisi, media dan approval sudah tertata secara lokal. Kalender menampilkan rencana editorial yang disetujui.</p><Badge tone="success">Editorial lokal</Badge></article><article><Icon name="spark" /><h3>AI dalam kendali operator</h3><p>MCP pribadi dan otomasi berbatas mengikuti delegasi, budget dan kontrol stop milik operator.</p><Badge tone="neutral">Komitmen F3A / F7A</Badge></article></div></section><section className="workflow-strip"><strong>Dari ide sampai terbit.</strong><ol>{['Pilih brand', 'Siapkan', 'Review', 'Jadwalkan', 'Pantau'].map((step, i) => <li key={step}><span>0{i + 1}</span> {step}{i < 4 && <Icon name="chevron" size={14} />}</li>)}</ol></section><div className="local-note"><span className="status-dot" /><span>F3 tersedia lokal: editorial, approval, kalender dan scheduler mock yang dapat dipantau. Integrasi sosial dan publishing belum aktif.</span><Link href="/features">Lihat status kemampuan <Icon name="arrow" size={15} /></Link></div></main></PublicLayout>;
}

const publicPages: Record<string, { eyebrow: string; title: string; intro: string; sections: { title: string; body: string }[] }> = {
  '/features': { eyebrow: 'KEMAMPUAN SOSIOLAB', title: 'Dibangun bertahap. Statusnya jelas.', intro: 'Ruang kerja privat dan editorial tersedia secara lokal. Setiap integrasi memiliki gate dan pengujiannya sendiri.', sections: [
    { title: 'Tersedia lokal · Fondasi privat', body: 'Login owner tertutup, sesi operator, pengelolaan brand konfigurabel, arsip brand, PostgreSQL dan panel privat. Data demo diberi label. Publishing tetap dijeda.' },
    { title: 'Tersedia lokal · Editorial', body: 'Profil brand berversi, brief dan sumber, revisi konten, varian kanal, upload gambar privat, preview, approval owner dan kalender rencana editorial. Semua target akun adalah simulasi. Antrean dan worker mock tersedia terpisah dari integrasi nyata.' },
    { title: 'Tersedia lokal · Scheduler mock', body: 'Approval dapat dijadwalkan secara eksplisit menjadi job persisten. Worker mock mempunyai lease, riwayat attempt, retry persiapan terbatas, kontrol jeda, pembatalan dan rekonsiliasi hasil tidak pasti. Simulasi selesai bukan bukti konten terbit di Meta.' },
    { title: 'Direncanakan · MCP pribadi dan operator AI', body: 'MCP assisted pada F3A memakai service yang sama dengan panel. Autonomous_bounded pada F7A mengevaluasi policy owner sehingga item yang memenuhi batas tidak memerlukan klik per posting. Keduanya memerlukan scope, audit dan kontrol stop.' },
    { title: 'Pilot mendatang · Threads, Instagram, Facebook', body: 'Threads teks menjadi pilot pertama. Instagram Professional gambar tunggal dan Facebook Pages menyusul setelah akses, format dan pengujian masing-masing lulus. Tidak ada OAuth atau akun nyata yang terhubung pada versi lokal ini.' },
  ] },
  '/help': { eyebrow: 'PANDUAN OPERATOR', title: 'Mulai dari konteks yang tepat.', intro: 'Setiap ruang kerja digunakan satu operator untuk banyak brand. Akun baru dibuat lewat undangan pengelola.', sections: [
    { title: '1 · Masuk ke ruang kerja', body: 'Gunakan akun owner yang dibuat melalui prosedur bootstrap lokal. Jika akses bermasalah, ikuti prosedur pemulihan owner pada guide proyek; halaman publik tidak menyediakan reset password terbuka.' },
    { title: '2 · Siapkan brand', body: 'Buka Brand, tambah nama, slug, deskripsi dan zona waktu. Nama boleh sama; setiap brand mempunyai identitas tersendiri. Brand A–E yang berlabel Demo adalah fixture dan dapat diarsipkan.' },
    { title: '3 · Periksa hasil simpan', body: 'Form menampilkan konfirmasi setelah server menyimpan data. Jika versi berubah, muat data terbaru sebelum menyunting kembali. Arsip menyimpan riwayat dan berbeda dari penghapusan data.' },
    { title: '4 · Lanjutkan sesuai tahap', body: 'Lengkapi profil editorial brand, lalu buka Konten untuk menyimpan brief, sumber dan varian kanal. Unggah gambar melalui Media. Approval owner membekukan revisi, target simulasi dan waktu pada Kalender; publishing dan runner AI tetap mati.' },
  ] },
  ...policyContent(publicPolicyInformation),
};

export function PublicPage({ path }: { path: string }) {
  const [information,setInformation]=useState<PublicInformation|null>(null);
  useEffect(()=>{let active=true;void api<{information:PublicInformation|null}>('/public/info').then(r=>{if(active)setInformation(r.information);}).catch(()=>undefined);return()=>{active=false;};},[]);
  const configured=information?policyContent(information):null;
  const page = (configured as typeof publicPages|null)?.[path]??publicPages[path];
  if (!page) return <PublicLayout><main className="document-page" id="main"><p className="eyebrow">404</p><h1>Halaman tidak ditemukan.</h1><p className="muted">Kembali ke halaman utama untuk melanjutkan.</p><Link href="/" className="button primary">Ke beranda <Icon name="arrow" /></Link></main></PublicLayout>;
  return <PublicLayout><main className="document-page" id="main"><Link className="back-link" href="/"><Icon name="back" size={16}/> Kembali ke beranda</Link><p className="eyebrow accent">{page.eyebrow}</p><h1>{page.title}</h1><p className="document-intro">{page.intro}</p><div className="document-sections">{page.sections.map(section => <section key={section.title}><h2>{section.title}</h2><p>{section.body}</p></section>)}</div><div className="document-end"><Icon name="shield" /><span>Ruang kerja privat · Publishing default dijeda</span><Link href="/login">Masuk operator <Icon name="arrow" size={16} /></Link></div></main></PublicLayout>;
}

export function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp,setTotp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try {
      const { csrfToken } = await api<{ csrfToken: string }>('/auth/csrf');
      await api('/auth/login', { method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ email, password,...(totp?{totp}:{}) }) });
      setPassword('');
      window.location.assign('/app');
    } catch (cause) { setError(failureMessage(cause)); setTotp(''); setBusy(false); }
  }
  return <PublicLayout><main className="login-page" id="main"><div className="login-context"><p className="eyebrow accent">KEMBALI KE RUANG KERJAMU</p><h1>Rencana berikutnya,<br />mulai di sini.</h1><p>Setiap brand punya suara sendiri.<br />Semua konteksnya ada dalam satu tempat.</p><div className="login-context-card"><Icon name="shield" size={24} /><div><strong>Akses privat</strong><p>Akun dibuat lewat undangan pengelola. Gunakan login dan autentikator milikmu.</p></div></div></div><section className="login-card" aria-labelledby="login-title"><div className="login-icon"><Icon name="layers" size={27} /></div><h2 id="login-title">Masuk sebagai operator</h2><p className="muted">Gunakan akun owner SosioLab.</p><form onSubmit={submit}><label htmlFor="email">Email</label><input id="email" type="email" autoComplete="username" autoFocus value={email} onChange={e => setEmail(e.target.value)} required disabled={busy} placeholder="Email owner" maxLength={254} /><label htmlFor="password">Password</label><input id="password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required disabled={busy} maxLength={128} /><label htmlFor="totp">Kode autentikator</label><input id="totp" inputMode="numeric" autoComplete="one-time-code" value={totp} onChange={e => setTotp(e.target.value.replace(/[^0-9]/g, "").slice(0,6))} disabled={busy} maxLength={6} placeholder="6 digit, bila MFA sudah aktif" aria-describedby="totp-help" /><p id="totp-help" className="field-help">Gunakan kode baru dari autentikator jika MFA sudah dipasang. Kode hanya dapat dipakai sekali.</p>{error && <p className="error-message" role="alert">{error}</p>}<button className="button primary full" type="submit" disabled={busy}>{busy ? 'Memeriksa akses…' : 'Masuk ke ruang kerja'}{!busy && <Icon name="arrow" size={18} />}</button></form><p className="login-help">Akses bermasalah? <Link href="/help">Baca panduan pemulihan.</Link></p></section></main></PublicLayout>;
}
