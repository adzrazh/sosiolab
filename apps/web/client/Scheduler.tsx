import {useBrandScope, useUnsavedBrandChanges} from './BrandContext.js';
import { useEffect, useRef, useState } from 'react';
import type { ApprovalDTO, Provider } from '../../../packages/domain/editorial-types.js';
import type { ControlDTO as Control, DeliveryDTO as Delivery, SchedulerHealth as Health, DeliveryStatus } from '../../../packages/domain/scheduler-types.js';
import { api, failureMessage } from './api.js';
import type { Brand, Identity } from './types.js';
import { Badge, Icon, Link, PageIntro } from './ui.js';

export type { DeliveryDTO as Delivery, DeliveryStatus } from '../../../packages/domain/scheduler-types.js';
interface Props { brands: Brand[]; selected: string; identity: Identity }

const platform: Record<Provider, string> = { threads: 'Threads', instagram: 'Instagram', facebook: 'Facebook' };
const statusLabels: Record<DeliveryStatus, string> = {
  scheduled: 'Menunggu waktu', preparing: 'Persiapan simulasi', retry_wait: 'Menunggu persiapan ulang',
  publishing: 'Simulasi berlangsung', published: 'Simulasi selesai', blocked: 'Terblokir',
  needs_review: 'Perlu pemeriksaan', failed: 'Gagal', cancelled: 'Dibatalkan',
};
const reasonLabels: Record<string, string> = {
  mock_workspace_paused: 'Simulasi workspace dijeda.', mock_brand_paused: 'Simulasi brand dijeda.',
  mock_account_paused: 'Simulasi akun dijeda.', mock_emergency_stop: 'Stop darurat simulasi aktif.',
  mock_account_cooldown: 'Akun mock menunggu batas waktu limit.', schedule_too_late: 'Jadwal melewati grace 15 menit. Review waktu baru.',
  mock_prepare_retry: 'Persiapan belum berhasil; retry aman dijadwalkan.', mock_prepare_rejected: 'Mock menolak persiapan.',
  mock_rate_limit: 'Akun mock terkena limit sementara.', mock_publish_timeout: 'Efek mock mungkin sudah terjadi. Periksa receipt, tanpa kirim ulang.',
  mock_publish_rejected: 'Mock menolak pengiriman secara pasti.', result_unavailable: 'Efek mungkin sudah terjadi; hasil belum tersimpan.',
  worker_interrupted_after_send: 'Worker berhenti sesudah batas pengiriman. Rekonsiliasi receipt diperlukan.',
  worker_interrupted: 'Worker berhenti sebelum hasil dapat dipastikan.', reconciled_mock_receipt: 'Receipt mock yang cocok telah diverifikasi.',
  cancelled_before_send: 'Dibatalkan sebelum efek mock dimulai.', media_unavailable: 'Byte media privat tidak tersedia atau tidak lagi sah.',
  brand_or_content_archived: 'Brand atau konten telah diarsipkan.', owner_unavailable: 'Owner pemberi persetujuan tidak aktif.',
  snapshot_changed: 'Snapshot tidak lagi cocok; review ulang diperlukan.', media_changed: 'Metadata media tidak lagi cocok.',
  request_may_be_in_flight: 'Permintaan sudah dimulai; hasilnya tetap perlu diperiksa.',
  simulation_paused: 'Simulasi sedang dijeda.', workspace_paused: 'Simulasi workspace dijeda.',
  brand_paused: 'Simulasi brand dijeda.', account_paused: 'Simulasi akun dijeda.',
  emergency_stop: 'Stop darurat simulasi aktif.', approval_invalidated: 'Approval berubah. Review dan approval baru diperlukan.',
  approval_invalid: 'Approval tidak lagi sah.', content_revised: 'Revisi konten berubah. Review snapshot terbaru.',
  profile_changed: 'Profil brand berubah. Review snapshot terbaru.', revision_changed: 'Revisi konten berubah.',
  account_binding_changed: 'Binding akun berubah. Target lama tetap dipertahankan.', binding_changed: 'Binding akun berubah.',
  brand_archived: 'Brand telah diarsipkan.', owner_disabled: 'Owner pemberi persetujuan tidak aktif.',
  media_invalid: 'Media tidak lolos pemeriksaan.', media_checksum_mismatch: 'Checksum media tidak cocok.',
  late_grace_exceeded: 'Terlambat melewati grace 15 menit. Review waktu baru.', overdue: 'Jadwal melewati grace 15 menit.',
  lease_expired_after_send: 'Lease berakhir setelah simulasi pengiriman dimulai. Periksa receipt sebelum tindakan baru.',
  publish_timeout: 'Hasil pengiriman simulasi belum pasti. Tidak dikirim ulang otomatis.',
  result_unknown: 'Hasil belum pasti. Periksa receipt simulasi.', publish_rejected: 'Mock menolak pengiriman secara pasti.',
  preparation_failed: 'Persiapan gagal.', preparation_retry_exhausted: 'Batas lima kegagalan persiapan tercapai.',
  prepare_retry: 'Persiapan belum berhasil; retry aman dijadwalkan.', rate_limited: 'Akun mock terkena limit sementara.',
  cancelled_by_owner: 'Owner membatalkan sebelum simulasi pengiriman.', confirmed_not_published: 'Dipastikan tidak ada efek mock. Jadwal baru memerlukan approval baru.',
  permalink_unavailable: 'Receipt tersimpan; keterangan hasil tambahan belum tersedia.',
};
const scenarios = [
  ['success', 'Berhasil'], ['prepare_retry_once', 'Persiapan gagal sekali, lalu pulih'],
  ['prepare_always_fail', 'Persiapan selalu gagal'], ['rate_limit_once', 'Limit akun sekali'],
  ['publish_timeout', 'Hasil tidak pasti setelah pengiriman'], ['publish_rejected', 'Pengiriman ditolak pasti'],
  ['permalink_failure', 'Receipt berhasil, detail tambahan gagal'],
] as const;
export const deliveryLabel = (status: DeliveryStatus) => statusLabels[status] ?? status;
const toneFor = (status: DeliveryStatus) => status === 'published' ? 'success' : ['needs_review', 'blocked', 'failed'].includes(status) ? 'warning' : 'neutral';
const reasonLabel = (reason: string | null) => reason ? reasonLabels[reason] ?? `Alasan sistem: ${reason}` : '';
const stamp = (value: string | null | undefined) => value ? new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value)) : '—';
const localStamp = (delivery: Pick<Delivery, 'local_time' | 'timezone'>) => `${delivery.local_time.replace('T', ' ')} · ${delivery.timezone}`;

function useKey() {
  const last = useRef({ signature: '', key: crypto.randomUUID() });
  return (signature: unknown) => {
    const serialized = JSON.stringify(signature);
    if (serialized !== last.current.signature) last.current = { signature: serialized, key: crypto.randomUUID() };
    return last.current.key;
  };
}
const mutation = (identity: Identity, key: string) => ({ 'X-CSRF-Token': identity.csrfToken, 'Idempotency-Key': key });
function Notice({ error, message }: { error?: string; message?: string }) {
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  return <>{error && <div className="error-message" role="alert" tabIndex={-1} ref={errorRef}>{error}</div>}{message && <div className="success-notice" role="status"><Icon name="check" size={17} />{message}</div>}</>;
}
function Loading() { return <div className="loading-state" role="status"><span className="loading-dots"><Icon name="more" size={28}/></span><h2>Membaca status simulasi…</h2></div>; }
export function SimulationBanner() {
  return <div className="scheduler-banner"><span className="scheduler-banner-icon"><Icon name="shield" size={21} /></span><div><strong>Lingkungan simulasi lokal</strong><p>Job memakai akun dan adapter mock. Publishing nyata tetap dijeda; tidak ada konten yang dikirim ke Meta.</p></div><Badge tone="neutral">F3 · Mock</Badge></div>;
}
export function DeliveryBadge({ delivery }: { delivery: Pick<Delivery, 'status' | 'cancel_requested_at'> }) {
  return <div className="badge-group"><Badge tone={toneFor(delivery.status)}>{deliveryLabel(delivery.status)}</Badge>{delivery.cancel_requested_at && delivery.status !== 'cancelled' && <Badge tone="warning">Pembatalan diminta</Badge>}</div>;
}
function BrandTag({ brand }: { brand?: Brand }) {
  return <span className="scheduler-brand"><span className="brand-dot" style={{ background: brand?.color }} />{brand?.name ?? 'Brand tersimpan'}{brand?.is_demo && <Badge tone="neutral">Demo</Badge>}</span>;
}

export function ApprovalScheduleAction({ approval, expectedRevision, identity, existing, disabled = false, onScheduled }: {
  approval: ApprovalDTO; expectedRevision: number; identity: Identity; existing?: Delivery; disabled?: boolean;
  onScheduled: (delivery: Delivery) => void;
}) {
  const [scenario, setScenario] = useState('success');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keyFor = useKey();
  if (existing) return <div className="approval-delivery"><DeliveryBadge delivery={existing} /><Link href={`/app/publications/${existing.id}`} className="text-link">Lihat job simulasi <Icon name="arrow" size={15} /></Link></div>;
  if (approval.invalidated_at) return null;
  const account = approval.snapshot.account as { binding_version?: number } | undefined;
  const binding = account?.binding_version;
  async function schedule() {
    if (busy || !confirm || disabled || !binding) return;
    setBusy(true); setError('');
    const body = { expected_approval_version: approval.approval_version, expected_revision: expectedRevision,
      expected_snapshot_hash: approval.snapshot_hash, expected_binding_version: binding, scenario };
    try {
      const result = await api<{ delivery: Delivery }>(`/approvals/${approval.id}/schedule`, { method: 'POST', headers: mutation(identity, keyFor({ approval_id: approval.id, ...body })), body: JSON.stringify(body) });
      onScheduled(result.delivery); setConfirm(false);
    } catch (cause) { setError(failureMessage(cause)); }
    finally { setBusy(false); }
  }
  return <div className="approval-schedule-action">
    <p>Jadwalkan snapshot ini sebagai job mock. Target dan waktu tetap seperti yang disetujui.</p>
    <details><summary>Skenario simulasi</summary><label htmlFor={`scenario-${approval.id}`}>Hasil yang diuji<select id={`scenario-${approval.id}`} value={scenario} disabled={busy} onChange={event => { setScenario(event.target.value); setConfirm(false); }}>{scenarios.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></details>
    <label className="scheduler-confirm"><input type="checkbox" checked={confirm} disabled={busy || disabled} onChange={event => setConfirm(event.target.checked)} /><span>Jadwalkan target mock ini pada {approval.local_time.replace('T', ' ')} · {approval.timezone}.</span></label>
    {disabled && <p className="field-help">Simpan atau muat revisi terbaru sebelum menjadwalkan.</p>}
    <Notice error={error} />
    <button className="button secondary full" disabled={busy || disabled || !confirm || !binding} onClick={() => void schedule()}>{busy ? 'Menyimpan job…' : 'Jadwalkan simulasi'}<Icon name="clock" size={16} /></button>
  </div>;
}

function DeliveryList({ brands, selected }: Props) {
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [status, setStatus] = useState('');
  const [account, setAccount] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  async function load(silent = false) {
    const request = ++sequence.current;
    if (!silent) setLoading(true); setError('');
    try {
      const query = new URLSearchParams(); if (selected) query.set('brand_id', selected);
      const result = await api<{ deliveries: Delivery[] }>(`/deliveries?${query}`);
      if (request === sequence.current) setDeliveries(result.deliveries);
    } catch (cause) { if (request === sequence.current) setError(failureMessage(cause)); }
    finally { if (request === sequence.current) setLoading(false); }
  }
  useEffect(() => {
    setAccount(''); void load();
    const interval = window.setInterval(() => void load(true), 10000);
    return () => { sequence.current++; window.clearInterval(interval); };
  }, [selected]);
  const accounts = [...new Map(deliveries.map(delivery => [delivery.account_id, delivery.account_display_name || `${platform[delivery.provider]} · ${delivery.account_id.slice(0, 8)}`])).entries()];
  const visible = deliveries.filter(delivery => (!status || delivery.status === status) && (!account || delivery.account_id === account));
  const waiting = deliveries.filter(delivery => ['scheduled', 'preparing', 'retry_wait', 'publishing'].includes(delivery.status)).length;
  const review = deliveries.filter(delivery => ['needs_review', 'blocked'].includes(delivery.status)).length;
  return <>
    <PageIntro eyebrow="ANTREAN DAN RIWAYAT MOCK" title="Setiap tujuan punya jejaknya." action={<Link href="/app/operations" className="button secondary"><Icon name="pulse" size={17} />Kontrol simulasi</Link>}>Jadwal, persiapan, hasil dan pemeriksaan tersimpan terpisah untuk tiap target.</PageIntro>
    <SimulationBanner />
    <div className="scheduler-stats"><article><Icon name="clock" size={19} /><span>Menunggu / diproses</span><strong>{waiting}</strong></article><article><Icon name="shield" size={19} /><span>Perlu perhatian</span><strong>{review}</strong></article><article><Icon name="check" size={19} /><span>Simulasi selesai</span><strong>{deliveries.filter(delivery => delivery.status === 'published').length}</strong></article></div>
    <div className="scheduler-toolbar"><label>Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">Semua status</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Akun mock<select value={account} onChange={event => setAccount(event.target.value)}><option value="">Semua akun</option>{accounts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><button className="button secondary small" onClick={() => void load()}>Muat ulang</button><span>{visible.length} job dalam tampilan</span></div>
    <Notice error={error} />
    {loading ? <Loading /> : visible.length ? <div className="delivery-list" data-testid="delivery-list">{visible.map(delivery => <article className={`panel-card delivery-card state-${delivery.status}`} key={delivery.id}>
      <div className="delivery-main"><div className="delivery-card-header"><BrandTag brand={brands.find(brand => brand.id === delivery.brand_id)} /><DeliveryBadge delivery={delivery} /></div><h2><Link href={`/app/publications/${delivery.id}`}>{delivery.title || `Konten ${delivery.content_id.slice(0, 8)}`}</Link></h2><p>{platform[delivery.provider]} · {delivery.account_display_name || 'Target mock'} · <code>{delivery.account_id.slice(0, 8)}</code></p>{delivery.reason && <p className="delivery-reason">{reasonLabel(delivery.reason)}</p>}</div>
      <div className="delivery-card-time"><strong>{delivery.local_time.slice(11, 16)}</strong><span>{delivery.local_time.slice(0, 10)} · {delivery.timezone}</span>{delivery.next_attempt_at && delivery.status === 'retry_wait' && <small>Persiapan berikutnya {stamp(delivery.next_attempt_at)} WIB</small>}<Link href={`/app/publications/${delivery.id}`} className="text-link">Lihat detail <Icon name="arrow" size={15} /></Link></div>
    </article>)}</div> : <section className="panel-card empty-state"><span className="empty-icon"><Icon name="send" size={26} /></span><h2>{deliveries.length ? 'Tidak ada job yang cocok.' : 'Antrean dimulai dari snapshot yang disetujui.'}</h2><p>{deliveries.length ? 'Ubah filter status atau akun untuk melihat job lainnya.' : 'Buka konten, tinjau snapshot lalu pilih Jadwalkan simulasi. Approval lama tidak otomatis menjadi job.'}</p><Link href="/app/content" className="button primary">Buka bank konten <Icon name="arrow" size={17} /></Link></section>}
    <p className="scheduler-footnote">Ringkasan dihitung dari data pada daftar ini. Status diperbarui tiap 10 detik. Simulasi selesai tidak berarti konten terbit di platform.</p>
  </>;
}

function DeliveryDetail({ id, brands, identity, selected }: Props & { id: string }) {
  const scope=useBrandScope();
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useUnsavedBrandChanges(false,busy);
  const sequence = useRef(0);
  const keyFor = useKey();
  async function load(silent = false) {
    const request = ++sequence.current; if (!silent) setLoading(true);
    try { const result = await api<{ delivery: Delivery }>(`/deliveries/${id}`); if (request === sequence.current) { setDelivery(current => !current || result.delivery.version >= current.version ? result.delivery : current); setError(''); } }
    catch (cause) { if (request === sequence.current) setError(failureMessage(cause)); }
    finally { if (request === sequence.current) setLoading(false); }
  }
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(true), 5000); return () => { sequence.current++; window.clearInterval(timer); }; }, [id]);
  useEffect(() => { setConfirm(''); }, [delivery?.version]);
  async function act(action: 'cancel' | 'requeue' | 'reconcile', decision?: string) {
    if (!delivery || busy) return;
    sequence.current++; setBusy(true); setError(''); setMessage('');
    const body = { expected_version: delivery.version, ...(decision ? { decision } : {}) };
    try {
      const result = await api<{ delivery: Delivery }>(`/deliveries/${id}/${action}`, { method: 'POST', headers: mutation(identity, keyFor({ id, action, ...body })), body: JSON.stringify(body) });
      sequence.current++; setDelivery(result.delivery); setConfirm('');
      setMessage(action === 'cancel' ? result.delivery.status === 'cancelled' ? 'Job dibatalkan sebelum efek mock dimulai.' : 'Permintaan pembatalan tersimpan. Simulasi yang sedang berlangsung tetap perlu diperiksa.' : action === 'requeue' ? 'Preflight lulus. Job mock kembali menunggu waktu yang disetujui.' : 'Hasil pemeriksaan mock tersimpan. Tidak ada pengiriman ulang.');
    } catch (cause) { setError(failureMessage(cause)); }
    finally { setBusy(false); }
  }
  if(delivery&&selected&&delivery.brand_id!==selected)return <section className="panel-card"><h1>Publikasi ini berada di brand lain.</h1><p>Pindah brand sebelum membuka detail dan kendalinya.</p><button className="button secondary" onClick={()=>scope.switchBrand(delivery.brand_id)}>Pindah ke brand pemilik</button></section>;
  const cancellable = delivery && ['scheduled', 'preparing', 'retry_wait', 'publishing', 'blocked'].includes(delivery.status) && !delivery.cancel_requested_at;
  return <>
    <Link href="/app/publications" className="back-link"><Icon name="back" size={16}/> Kembali ke publikasi mock</Link>
    <PageIntro eyebrow="SATU SNAPSHOT, SATU TUJUAN" title={delivery?.title || 'Detail job simulasi'} action={<button className="button secondary small" onClick={() => void load()} disabled={busy}>Muat ulang</button>}>Target, waktu dan revisi mengikuti snapshot yang tersimpan di server.</PageIntro><SimulationBanner /><Notice error={error} message={message} />
    {loading ? <Loading /> : delivery && <div className="delivery-detail-layout" data-testid="delivery-detail"><div className="delivery-detail-main">
      <section className="panel-card"><div className="section-heading"><BrandTag brand={brands.find(brand => brand.id === delivery.brand_id)} /><DeliveryBadge delivery={delivery} /></div><h2 className="delivery-target">{platform[delivery.provider]} · {delivery.account_display_name || 'Target mock'}</h2><p className="delivery-schedule"><Icon name="clock" size={17} />{localStamp(delivery)}</p>{delivery.reason && <div className="delivery-reason-box">{reasonLabel(delivery.reason)}</div>}<dl className="scheduler-details"><div><dt>Akun ID</dt><dd><code>{delivery.account_id}</code></dd></div><div><dt>Provider account ID</dt><dd><code>{delivery.provider_account_id}</code> · binding v{delivery.binding_version}</dd></div><div><dt>UTC</dt><dd>{delivery.scheduled_at}</dd></div><div><dt>Grace</dt><dd>{delivery.late_grace_seconds / 60} menit; lewat batas perlu review</dd></div><div><dt>Tahap</dt><dd>{delivery.stage || 'Menunggu'}</dd></div><div><dt>Hasil mock</dt><dd><code>{delivery.remote_id || 'Belum ada remote ID mock'}</code></dd></div></dl><Link href={`/app/content/${delivery.content_id}`} className="text-link">Buka revisi dan approval konten <Icon name="arrow" size={15} /></Link><details className="scheduler-technical"><summary>Identitas snapshot</summary><dl className="scheduler-details"><div><dt>Delivery ID</dt><dd><code>{delivery.id}</code></dd></div><div><dt>Approval ID</dt><dd><code>{delivery.approval_id}</code></dd></div><div><dt>Revisi ID</dt><dd><code>{delivery.revision_id}</code></dd></div><div><dt>Snapshot hash</dt><dd><code>{delivery.snapshot_hash}</code></dd></div><div><dt>Versi state</dt><dd>{delivery.version}</dd></div><div><dt>Skenario</dt><dd>{scenarios.find(([value]) => value === delivery.scenario)?.[1] || delivery.scenario}</dd></div></dl></details></section>
      <section className="panel-card"><div className="section-heading"><h2>Riwayat attempt</h2><Badge tone="neutral">{delivery.attempts.length}</Badge></div>{delivery.attempts.length ? <ol className="attempt-list">{delivery.attempts.map(attempt => <li key={attempt.id}><div className="attempt-marker">{attempt.attempt_no}</div><div><div className="section-heading"><strong>Attempt {attempt.attempt_no}</strong><Badge tone="neutral">{attempt.outcome ? ({ published: 'Simulasi selesai', rejected: 'Ditolak mock', ambiguous: 'Perlu pemeriksaan' })[attempt.outcome] : 'Berlangsung'}</Badge></div><p>Pengiriman mock dimulai {stamp(attempt.send_started_at)} WIB</p><p>Batas request {stamp(attempt.request_deadline_at)} WIB</p>{attempt.completed_at && <p>Selesai {stamp(attempt.completed_at)} WIB</p>}{attempt.reason && <p>{reasonLabel(attempt.reason)}</p>}{attempt.remote_id && <code>{attempt.remote_id}</code>}</div></li>)}</ol> : <div className="scheduler-empty"><Icon name="clock" size={25} /><p>Belum ada attempt. Job menunggu waktu atau kontrol simulasi.</p></div>}</section>
      <section className="panel-card"><div className="section-heading"><h2>Jejak tahapan</h2><Badge tone="neutral">{delivery.events.length}</Badge></div><ol className="attempt-list">{delivery.events.map(event => <li key={event.id}><div className="attempt-marker"><Icon name="clock" size={14} /></div><div><strong>{event.event === 'preparation.progress' ? `Persiapan · ${event.stage}` : event.event === 'mock.effect_recorded' ? 'Receipt efek mock tersimpan' : event.event === 'lease.recovered_before_send' ? 'Lease sebelum pengiriman dipulihkan' : event.event === 'delivery.cancel_requested' ? 'Pembatalan diminta' : deliveryLabel(event.event.replace('delivery.', '') as DeliveryStatus)}</strong><p>{stamp(event.created_at)} WIB</p>{event.reason && <p>{reasonLabel(event.reason)}</p>}</div></li>)}</ol></section>
    </div><aside className="delivery-detail-aside">
      <section className="panel-card"><div className="section-heading"><h2>Kontrol job</h2><Icon name="shield" size={20} /></div><p className="scheduler-copy">Pause berlaku pada tahap berikutnya. Request simulasi yang sudah dimulai tidak dianggap pasti batal.</p>
        {cancellable && <div className="delivery-action"><button className="button secondary full" disabled={busy} onClick={() => setConfirm(confirm === 'cancel' ? '' : 'cancel')}>{delivery.status === 'publishing' ? 'Minta pembatalan' : 'Batalkan job'}</button>{confirm === 'cancel' && <div className="action-confirm"><p>{delivery.status === 'publishing' ? 'Simpan permintaan pembatalan? Hasil yang sedang berlangsung tetap direkonsiliasi.' : 'Batalkan job ini sebelum efek mock dimulai?'}</p><button className="button danger full" disabled={busy} onClick={() => void act('cancel')}>{busy ? 'Menyimpan…' : 'Ya, simpan pembatalan'}</button></div>}</div>}
        {delivery.status === 'blocked' && <div className="delivery-action"><p>Perbaiki penyebab blokir, lalu periksa ulang snapshot. Melanjutkan kontrol tidak otomatis mengantrekan job terblokir.</p><button className="button secondary full" disabled={busy} onClick={() => setConfirm(confirm === 'requeue' ? '' : 'requeue')}>Periksa dan antrekan ulang</button>{confirm === 'requeue' && <div className="action-confirm"><p>Backend akan memeriksa ulang snapshot, target dan waktu yang sama.</p><button className="button primary full" disabled={busy} onClick={() => void act('requeue')}>{busy ? 'Memeriksa…' : 'Jalankan preflight dan antrekan'}</button></div>}</div>}
        {delivery.cancel_requested_at && delivery.status !== 'cancelled' && <p className="scheduler-action-note">Pembatalan diminta {stamp(delivery.cancel_requested_at)} WIB. Status hasil tetap menjadi acuan.</p>}
        {!cancellable && delivery.status !== 'blocked' && <p className="scheduler-action-note">{delivery.status === 'published' ? 'Receipt hasil dipertahankan. Tidak ada aksi kirim ulang.' : 'Tidak ada aksi pengiriman langsung pada status ini.'}</p>}
        <Link href="/app/operations" className="text-link">Jeda workspace, brand atau akun <Icon name="arrow" size={15} /></Link>
      </section>
      {delivery.status === 'needs_review' && <section className="panel-card reconcile-card"><Icon name="search" size={23} /><h2>Periksa hasil mock</h2><p>Periksa receipt yang terikat pada akun dan hash snapshot ini. Tidak ada retry publish otomatis.</p><button className="button primary full" disabled={busy} onClick={() => void act('reconcile', 'check_mock_receipt')}>{busy ? 'Memeriksa…' : 'Periksa receipt mock'}</button><details><summary>Jika dipastikan tidak ada efek</summary><p>Backend menolak bila request atau lease lama masih mungkin berjalan. Pemeriksaan ini menutup job tanpa mengirim ulang.</p><label className="scheduler-confirm"><input type="checkbox" checked={confirm === 'not_published'} disabled={busy} onChange={event => setConfirm(event.target.checked ? 'not_published' : '')} /><span>Saya ingin memeriksa kepastian belum ada efek mock.</span></label><button className="button secondary full" disabled={busy || confirm !== 'not_published'} onClick={() => void act('reconcile', 'confirm_not_published')}>Konfirmasi belum ada efek</button></details></section>}
      <section className="panel-card"><h2>Ubah waktu melalui review baru.</h2><p className="scheduler-copy">Target dan waktu pada job ini dibekukan. Buka konten untuk meninjau waktu baru dan membuat approval baru; hasil ambigu harus diselesaikan dahulu.</p><Link href={`/app/content/${delivery.content_id}`} className="text-link">Review konten <Icon name="arrow" size={15} /></Link></section>
    </aside></div>}
  </>;
}

function ControlCard({ control, name, identity, onChanged }: { control: Control; name: string; identity: Identity; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  useUnsavedBrandChanges(false,busy);
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const keyFor = useKey();
  useEffect(() => { setConfirm(''); }, [control.version]);
  async function change(action: 'toggle' | 'emergency') {
    if (busy) return; setBusy(true); setError('');
    const body = { scope: control.scope, resource_id: control.resource_id, expected_version: control.version,
      paused: action === 'emergency' && !control.emergency_stop ? true : action === 'toggle' ? !control.paused : control.paused,
      ...(control.scope === 'workspace' ? { emergency_stop: action === 'emergency' ? !control.emergency_stop : Boolean(control.emergency_stop) } : {}) };
    try { await api('/simulation/controls', { method: 'POST', headers: mutation(identity, keyFor(body)), body: JSON.stringify(body) }); await onChanged(); setConfirm(''); }
    catch (cause) { setError(failureMessage(cause)); }
    finally { setBusy(false); }
  }
  return <article className={`panel-card mock-control ${control.emergency_stop ? 'emergency-active' : ''}`} data-testid={`mock-control-${control.scope}`}><div className="section-heading"><span className="scheduler-control-scope">{control.scope === 'workspace' ? 'SELURUH WORKSPACE' : control.scope === 'brand' ? 'SATU BRAND' : 'SATU AKUN MOCK'}</span><Badge tone={control.paused || control.emergency_stop ? 'warning' : 'success'}>{control.emergency_stop ? 'Stop darurat' : control.paused ? 'Dijeda' : 'Diizinkan'}</Badge></div><h3>{name}</h3><small className="mock-control-id">{control.resource_id}</small><p>{control.scope === 'workspace' ? 'Kontrol ini berlaku untuk semua job mock di workspace.' : control.scope === 'brand' ? 'Job brand ini juga mengikuti kontrol workspace dan akun.' : 'Job akun ini juga mengikuti kontrol workspace dan brand.'}</p><button className="button secondary full" disabled={busy} onClick={() => setConfirm(confirm === 'toggle' ? '' : 'toggle')}>{control.paused ? 'Izinkan simulasi' : 'Jeda simulasi'}</button>{confirm === 'toggle' && <div className="action-confirm"><p>{control.paused ? 'Izinkan tahap baru pada scope ini? Kontrol lain dan snapshot tetap diperiksa. Publishing nyata tetap dijeda.' : 'Jeda tahap simulasi berikutnya? Request yang sudah dimulai tetap diperiksa hasilnya.'}</p><div className="scheduler-inline-actions"><button className="button primary small" disabled={busy} onClick={() => void change('toggle')}>{busy ? 'Menyimpan…' : 'Ya, simpan kontrol'}</button><button className="button quiet small" disabled={busy} onClick={() => setConfirm('')}>Batal</button></div></div>}{control.scope === 'workspace' && <><button className={`button ${control.emergency_stop ? 'secondary' : 'danger'} full emergency-button`} disabled={busy} onClick={() => setConfirm(confirm === 'emergency' ? '' : 'emergency')}>{control.emergency_stop ? 'Lepas stop darurat simulasi' : 'Stop darurat simulasi'}</button>{confirm === 'emergency' && <div className="action-confirm"><p>{control.emergency_stop ? 'Lepas stop darurat? Status jeda workspace, brand dan akun tetap berlaku.' : 'Hentikan klaim dan efek mock baru. Request in-flight tidak dianggap pasti batal.'}</p><button className="button danger full" disabled={busy} onClick={() => void change('emergency')}>{busy ? 'Menyimpan…' : 'Ya, simpan stop darurat'}</button></div>}</>}<Notice error={error} /></article>;
}

export function SchedulerOperations({ brands, selected, identity }: Props) {
  const [controls, setControls] = useState<Control[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState('');
  const sequence = useRef(0);
  async function load(silent = false) {
    const request = ++sequence.current; if (!silent) setLoading(true);
    try {
      const [controlResult, healthResult] = await Promise.all([api<{ controls: Control[] }>('/simulation/controls'), api<{ health: Health }>('/operations/health')]);
      if (request !== sequence.current) return;
      setControls(controlResult.controls); setHealth(healthResult.health); setError(''); setUpdated(healthResult.health.server_time);
    } catch (cause) { if (request === sequence.current) setError(failureMessage(cause)); }
    finally { if (request === sequence.current) setLoading(false); }
  }
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(true), 10000); return () => { sequence.current++; window.clearInterval(timer); }; }, []);
  const visible = controls.filter(control => control.scope === 'workspace' || !selected || control.scope === 'brand' && control.resource_id === selected || control.brand_id === selected);
  function nameOf(control: Control) { return control.name || (control.scope === 'workspace' ? identity.workspace.name : control.scope === 'brand' ? brands.find(brand => brand.id === control.resource_id)?.name : undefined) || `${control.scope === 'account' ? 'Akun mock' : 'Brand'} ${control.resource_id.slice(0, 8)}`; }
  return <>
    <PageIntro eyebrow="OPERASI SIMULASI LOKAL" title="Status terbaca. Kendali tersedia." action={<button className="button secondary" onClick={() => void load()}>Muat ulang <Icon name="pulse" size={17} /></button>}>Kontrol worker mock dipisahkan dari koneksi sosial dan publishing nyata.</PageIntro><SimulationBanner /><Notice error={error} />
    {loading ? <Loading /> : <>
      <section className="panel-card worker-health" data-testid="worker-health"><div className="section-heading"><div><h2>Heartbeat worker mock</h2><p>{updated ? `Dibaca ${stamp(updated)} WIB · diperbarui tiap 10 detik` : 'Belum ada pembacaan status'}</p></div><Badge tone="neutral">Proses terpisah</Badge></div>{health?.workers.length ? <div className="worker-list">{health.workers.map(worker => <article key={worker.worker_id}><span className="worker-symbol"><Icon name="pulse" size={19} /></span><div><strong>Worker {worker.worker_id.slice(0, 8)}</strong><p>{worker.state === 'stopped' ? 'Berhenti' : worker.state === 'working' ? 'Bekerja' : 'Menunggu'} · heartbeat {stamp(worker.last_heartbeat_at)} WIB</p></div><Badge tone={Date.now() - Date.parse(worker.last_heartbeat_at) > 20000 ? 'warning' : 'neutral'}>{worker.state === 'stopped' ? 'Berhenti' : Date.now() - Date.parse(worker.last_heartbeat_at) > 20000 ? 'Tidak terkini' : 'Terkini'}</Badge></article>)}</div> : <div className="scheduler-empty"><Icon name="pulse" size={27} /><p>Belum ada heartbeat worker. Periksa proses worker lokal; menyimpan job tidak menjalankan worker dari browser.</p></div>}<p className="card-footnote">Heartbeat menunjukkan pembacaan proses lokal. Backup otomatis, alert eksternal, OAuth dan runner AI belum aktif.</p></section>
      <div className="section-heading scheduler-controls-heading"><div><h2>Kontrol simulasi</h2><p>Scope harus sama-sama diizinkan sebelum worker dapat melanjutkan. Baru dibuat selalu dijeda.</p></div><Link href="/app/publications" className="text-link">Lihat seluruh job <Icon name="arrow" size={16} /></Link></div>
      {visible.length ? <div className="mock-controls-grid">{visible.map(control => <ControlCard key={`${control.scope}:${control.resource_id}`} control={control} name={nameOf(control)} identity={identity} onChanged={() => load(true)} />)}</div> : <section className="panel-card scheduler-empty"><p>Belum ada kontrol dalam filter ini.</p></section>}
      <div className="inline-info"><Icon name="shield" size={20} /><p>Mengizinkan simulasi tidak mengaktifkan publishing nyata. Job yang terblokir memerlukan preflight dan aksi antrekan ulang sendiri. Hasil tidak pasti tetap perlu rekonsiliasi, tanpa retry publish otomatis.</p></div>
    </>}
  </>;
}

export function SchedulerPage({ path, ...props }: Props & { path: string }) {
  const id = path.split('/')[3];
  return id ? <DeliveryDetail key={id} {...props} id={id} /> : <DeliveryList {...props} />;
}
