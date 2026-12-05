import {ContentActions} from './ContentActions.js';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  ApprovalDTO, ContentDTO, ContentInput, MockAccountDTO, ProfileData, ProfileDTO,
  Provider, RevisionDTO, VariantInput,
} from '../../../packages/domain/editorial-types.js';
import { api, ApiError, failureMessage } from './api.js';
import type { Brand, Identity } from './types.js';
import { Badge, Icon, Link, PageIntro } from './ui.js';
import { ApprovalScheduleAction, type Delivery } from './Scheduler.js';
import {useBrandScope, useUnsavedBrandChanges} from './BrandContext.js';
import {InstagramImageReview} from './InstagramImageReview.js';
import {channelPath,showLocalSimulation} from './channel-paths.js';
import {ComposerSchedule} from './ComposerSchedule.js';
import {InlineMediaUpload} from './InlineMediaUpload.js';
import {uploadVideo,videoUploadLabel,type VideoUploadProgress} from './video-upload.js';
import type {InstagramImageDTO} from '../../../packages/domain/instagram-images.js';

interface Asset {
  id: string; brand_id: string; filename: string; mime: string; bytes: number;
  width: number; height: number; checksum: string; rights_note: string;
  state: 'ready'; created_at: string;
}
interface PageProps { brands: Brand[]; selected: string; identity: Identity;channel?:Provider }
const providers: Provider[] = ['threads', 'instagram', 'facebook'];
const platform: Record<Provider, string> = { threads: 'Threads', instagram: 'Instagram', facebook: 'Facebook' };
const emptyProfile: ProfileData = {
  product_description: '', audience: '', objectives: '', voice: '', preferred_words: '',
  forbidden_words: '', visual_rules: '', cta: '', language: 'id', pillars: [], claim_sources: [], official_domains: [],
};
const blankContent = (channel:Provider='threads'): ContentInput => ({
  title: '', brief: '', sources: [], profile_revision_id: null,
  variants: [{ provider: channel, format: channel==='instagram'?'image':'text', text: '', asset_ids: [], alt_text: '' }],
});
const fileUrl = (id: string) => `/api/v1/assets/${encodeURIComponent(id)}/file`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const timestamp = (value: string) => new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(value));
const sizeLabel = (bytes: number) => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const reviewReason = (reason: string | null) => ({
  content_revised: 'Konten direvisi. Tinjau snapshot terbaru.',
  profile_changed: 'Profil brand berubah. Gunakan versi terbaru dan tinjau kembali.',
  target_or_time_changed: 'Target atau waktu berubah. Tinjau snapshot penggantinya.',
})[reason ?? ''] ?? 'Snapshot berubah dan memerlukan review ulang.';
function navigate(path: string) {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0 });
}
function useRequestKey() {
  const previous = useRef({ body: '', key: crypto.randomUUID() });
  return (value: unknown) => {
    const body = JSON.stringify(value);
    if (body !== previous.current.body) previous.current = { body, key: crypto.randomUUID() };
    return previous.current.key;
  };
}
function useLatestRequest() {
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current += 1; }, []);
  return sequence;
}
function mutation(identity: Identity, key: string) {
  return { 'X-CSRF-Token': identity.csrfToken, 'Idempotency-Key': key };
}
function ErrorNotice({ error }: { error: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) ref.current?.focus(); }, [error]);
  return error ? <div ref={ref} className="error-message" tabIndex={-1} role="alert">{error}</div> : null;
}
function SavedNotice({ message }: { message: string }) {
  return message ? <div className="success-notice" role="status"><Icon name="check" size={18} />{message}</div> : null;
}
function Loading() {
  return <section className="loading-state" role="status"><span className="loading-dots"><Icon name="more" size={28}/></span><h2>Membaca ruang editorial…</h2><p>Data dimuat dari server lokal.</p></section>;
}
function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="panel-card empty-state"><span className="empty-icon"><Icon name="edit" size={25} /></span><h2>{title}</h2><div className="empty-copy">{children}</div></section>;
}
function SimulationNote() {
  return <div className="editorial-note"><Icon name="shield" size={17} /><p>Editorial lokal · Target akun simulasi. Approval belum membuat antrean atau mengirim konten ke platform.</p></div>;
}
function BrandLabel({ brand }: { brand: Brand | undefined }) {
  return <span className="editorial-brand"><span className="brand-dot" style={{ background: brand?.color }} />{brand?.name ?? 'Brand'}{brand?.is_demo && <Badge tone="neutral">Demo</Badge>}</span>;
}
function approvalState(content: ContentDTO,channel?:Provider) {
  const approvals=content.approvals.filter(a=>!channel||a.provider===channel);
  return approvals.some(approval => !approval.invalidated_at) ? 'Disetujui' : approvals.length ? 'Perlu review ulang' : 'Draf';
}
function cleanRevision(revision: RevisionDTO): ContentInput {
  const draftPlan=revision.draft_plan?(({scheduled_at:_instant,...value})=>value)(revision.draft_plan):revision.draft_plan;
  return {
    title: revision.title, brief: revision.brief, sources: revision.sources,
    profile_revision_id: revision.profile_revision_id,
    ...(revision.editorial_mode?{editorial_mode:revision.editorial_mode}:{}),...(revision.draft_plan!==undefined?{draft_plan:draftPlan}:{}),
    variants: revision.variants.map(variant => ({ provider: variant.provider, format: variant.format, text: variant.text, asset_ids: variant.asset_ids, alt_text: variant.alt_text,...variant.instagram?{instagram:variant.instagram}:{} })),
  };
}

export function ProfileEditor({ brand, identity }: { brand: Brand; identity: Identity }) {
  const [profiles, setProfiles] = useState<ProfileDTO[]>([]);
  const [form, setForm] = useState<ProfileData>(emptyProfile);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const keyFor = useRequestKey();
  const loadSequence = useLatestRequest();
  async function load() {
    const request = ++loadSequence.current;
    setLoading(true); setError('');
    try {
      const result = await api<{ profiles: ProfileDTO[] }>(`/brands/${brand.id}/profile-revisions`);
      if (request !== loadSequence.current) return;
      const ordered = [...result.profiles].sort((a, b) => b.version - a.version);
      setProfiles(ordered); setVersion(ordered[0]?.version ?? 0); setForm(ordered[0]?.data ?? emptyProfile);
    } catch (cause) { if (request === loadSequence.current) setError(failureMessage(cause)); }
    finally { if (request === loadSequence.current) setLoading(false); }
  }
  useEffect(() => { void load(); return () => { loadSequence.current += 1; }; }, [brand.id]);
  async function save(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError(''); setMessage('');
    const data = { ...form, pillars: form.pillars.map(value => value.trim()).filter(Boolean), claim_sources: form.claim_sources.map(value => value.trim()).filter(Boolean), official_domains: form.official_domains.map(value => value.trim()).filter(Boolean) };
    const body = { expected_version: version, data };
    try {
      const result = await api<{ profile: ProfileDTO }>(`/brands/${brand.id}/profile-revisions`, {
        method: 'POST', headers: mutation(identity, keyFor(body)), body: JSON.stringify(body),
      });
      setVersion(result.profile.version); setForm(result.profile.data); setProfiles(current => [result.profile, ...current]);
      setMessage(`Profil versi ${result.profile.version} tersimpan. Approval yang terpengaruh memerlukan review ulang.`);
    } catch (cause) { setError(failureMessage(cause)); }
    finally { setBusy(false); }
  }
  useUnsavedBrandChanges(!loading && JSON.stringify(form)!==JSON.stringify(profiles[0]?.data??emptyProfile),busy);
  const textFields: { key: keyof Pick<ProfileData, 'product_description' | 'audience' | 'objectives' | 'voice' | 'preferred_words' | 'forbidden_words' | 'visual_rules' | 'cta' | 'language'>; label: string; hint?: string }[] = [
    { key: 'product_description', label: 'Deskripsi produk', hint: 'Wajib terisi sebelum approval: apa yang ditawarkan dan apa pembeda brand ini?' },
    { key: 'audience', label: 'Audiens utama', hint: 'Wajib terisi sebelum approval: kebutuhan, pertanyaan dan konteks audiens.' },
    { key: 'objectives', label: 'Tujuan kanal' },
    { key: 'voice', label: 'Suara dan gaya bahasa', hint: 'Wajib terisi sebelum approval: sapaan, formalitas dan karakter suara brand.' },
    { key: 'preferred_words', label: 'Kata yang dianjurkan' },
    { key: 'forbidden_words', label: 'Kata dan topik yang dihindari' },
    { key: 'visual_rules', label: 'Aturan visual dan aset resmi' },
    { key: 'cta', label: 'CTA utama' },
    { key: 'language', label: 'Bahasa konten' },
  ];
  const arrayFields: { key: 'pillars' | 'claim_sources' | 'official_domains'; label: string; hint: string }[] = [
    { key: 'pillars', label: 'Pilar konten', hint: 'Satu pilar per baris.' },
    { key: 'claim_sources', label: 'Referensi klaim brand', hint: 'Satu referensi atau catatan bukti per baris. Sumber tidak diambil otomatis.' },
    { key: 'official_domains', label: 'Domain resmi', hint: 'Satu URL/domain resmi per baris. Jangan memasukkan URL dengan credential.' },
  ];
  return <>
    <Link href={`/app/brands/${brand.id}`} className="back-link"><Icon name="back" size={16}/> Kembali ke identitas brand</Link>
    <PageIntro eyebrow="KONTEKS EDITORIAL BERVERSI" title={`Profil ${brand.name}`} action={<Badge>Versi {version || 'belum dibuat'}</Badge>}>
      Simpan aturan editorial sebagai versi baru. Riwayat profil tetap dipertahankan.
    </PageIntro>
    <SavedNotice message={message} /><ErrorNotice error={error} />
    {loading ? <Loading /> : <div className="editorial-layout profile-layout" data-testid="profile-editor">
      <section className="panel-card editorial-card">
        <div className="section-heading"><h2>Suara, sumber dan batas brand</h2><BrandLabel brand={brand} /></div>
        <form onSubmit={event => void save(event)}>
          <fieldset disabled={busy || Boolean(brand.archived_at)}>
            {textFields.map(field => <div className="profile-field" key={field.key}>
              <label htmlFor={`profile-${field.key}`}>{field.label}</label>
              {field.key === 'language' ? <input id={`profile-${field.key}`} value={form[field.key]} maxLength={100} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))} /> :
                <textarea id={`profile-${field.key}`} rows={field.key === 'voice' || field.key === 'audience' ? 4 : 3} value={form[field.key]} maxLength={4000} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))} />}
              {field.hint && <p className="field-help">{field.hint}</p>}
            </div>)}
            {arrayFields.map(field => <div className="profile-field" key={field.key}>
              <label htmlFor={`profile-${field.key}`}>{field.label}</label>
              <textarea id={`profile-${field.key}`} rows={4} value={form[field.key].join('\n')} onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value.split('\n') }))} />
              <p className="field-help">{field.hint}</p>
            </div>)}
          </fieldset>
          <div className="form-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={() => void load()}>Muat versi terbaru</button>
            <button className="button primary" disabled={busy || Boolean(brand.archived_at)}>{busy ? 'Menyimpan…' : 'Simpan versi profil'}<Icon name="check" size={17} /></button>
          </div>
        </form>
      </section>
      <aside className="editorial-aside">
        <section className="panel-card"><Icon name="layers" size={24} /><h2>Aturan yang bisa ditelusuri.</h2><p className="muted editorial-help">Setiap revisi konten merujuk satu versi profil. Perubahan profil tidak menulis ulang konten atau approval terdahulu.</p><p className="card-footnote">Profil boleh belum lengkap saat disimpan. Approval memeriksa kelengkapan dan versi terbaru di server.</p></section>
        <section className="panel-card"><div className="section-heading"><h2>Riwayat profil</h2><Badge tone="neutral">{profiles.length} versi</Badge></div>
          {profiles.length ? <ol className="revision-list">{profiles.map(profile => <li key={profile.id}><strong>Versi {profile.version}</strong><small>{timestamp(profile.created_at)} WIB</small><details><summary>Lihat profil tersimpan</summary><dl className="profile-history-data"><dt>Audiens</dt><dd>{profile.data.audience || 'Belum diisi'}</dd><dt>Suara</dt><dd>{profile.data.voice || 'Belum diisi'}</dd><dt>Pilar</dt><dd>{profile.data.pillars.join(', ') || 'Belum diisi'}</dd></dl></details></li>)}</ol> : <p className="editorial-help muted">Belum ada versi profil.</p>}
        </section>
      </aside>
    </div>}
  </>;
}

function ContentList({ brands, selected,channel,identity }: PageProps) {
  const base=channel?channelPath(channel,'content'):'/app/content';
  const [contents, setContents] = useState<ContentDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const loadSequence = useLatestRequest();
  async function load() {
    const request = ++loadSequence.current;
    setLoading(true); setError('');
    try {
      const result = await api<{ contents: ContentDTO[] }>(`/content?${new URLSearchParams({...selected?{brand_id:selected}:{},...channel?{provider:channel}:{}})}`);
      if (request === loadSequence.current) setContents(result.contents);
    }
    catch (cause) { if (request === loadSequence.current) setError(failureMessage(cause)); }
    finally { if (request === loadSequence.current) setLoading(false); }
  }
  useEffect(() => { void load(); return () => { loadSequence.current += 1; }; }, [selected,channel]);
  const scoped=contents.filter(content=>!channel||content.revision.variants.some(v=>v.provider===channel));
  const visible = scoped.filter(content => `${content.revision.title} ${content.revision.brief}`.toLocaleLowerCase('id').includes(search.toLocaleLowerCase('id')));
  return <>
    <PageIntro eyebrow={channel?`KONTEN ${platform[channel].toUpperCase()}`:"BANK KONTEN"} title={channel?`Konten ${platform[channel]}`:"Dari ide, menjadi rencana."} action={<Link href={base+'/new'} className="button primary"><Icon name="plus" size={17} />{channel?channel==='facebook'?'Buat draf':'Buat & jadwalkan':'Buat konten'}</Link>}>Brief, sumber dan varian kanal tersimpan sebagai revisi yang dapat ditelusuri.</PageIntro>
    {!channel&&showLocalSimulation&&<SimulationNote />}<ErrorNotice error={error} />
    <div className="brand-toolbar"><div className="search-field"><Icon name="search" size={18} /><label className="sr-only" htmlFor="content-search">Cari konten</label><input id="content-search" type="search" value={search} placeholder="Cari judul atau brief…" onChange={event => setSearch(event.target.value)} /></div><span className="muted">{scoped.length} konten tersimpan</span><button className="button secondary small" onClick={() => void load()}>Muat ulang</button></div>
    {loading ? <Loading /> : visible.length ? <div className="content-card-grid">{visible.map(content => {
      const brand = brands.find(item => item.id === content.brand_id);
      const state = approvalState(content,channel);
      return <article className="panel-card content-card" key={content.id}>
        <div className="section-heading"><BrandLabel brand={brand} /><Badge tone={state === 'Disetujui' ? 'success' : state === 'Draf' ? 'neutral' : 'warning'}>{state}</Badge></div>
        <h2><Link href={`${base}/${content.id}`}>{content.revision.title || 'Konten tanpa judul'}</Link></h2>
        <p className="content-card-brief">{content.revision.brief || 'Brief belum diisi.'}</p>
        <div className="content-provider-tags">{content.revision.variants.filter(v=>!channel||v.provider===channel).map(variant => <span key={variant.provider}>{platform[variant.provider]} · {variant.format === 'image' ? 'Gambar' : 'Teks'}</span>)}</div>
        <ContentActions contentId={content.id} brandId={content.brand_id} identity={identity} onChanged={()=>void load()}/><div className="content-card-bottom"><small>Revisi {content.version} · {timestamp(content.updated_at)} WIB</small><Link href={`${base}/${content.id}`} className="text-link">Buka <Icon name="arrow" size={15} /></Link></div>
      </article>;
    })}</div> : <Empty title={search ? 'Tidak ada konten yang cocok.' : 'Ide berikutnya dimulai di sini.'}><p>{search ? 'Sesuaikan pencarian untuk melihat konten lainnya.' : 'Pilih satu brand, lalu siapkan brief dan varian kanal. Draft dapat dibuat sebelum ada akun nyata.'}</p><Link href={base+'/new'} className="button primary">Buat konten <Icon name="plus" size={17} /></Link></Empty>}
  </>;
}

function ContentPreview({ brand, variant, assets, dirty,live=false }: {live?:boolean; brand: Brand | undefined; variant: VariantInput | undefined; assets: Asset[]; dirty: boolean }) {
  return <section className="panel-card channel-preview">
    <div className="section-heading"><h2>Pratinjau varian</h2><Badge tone={dirty ? 'warning' : 'neutral'}>{dirty ? 'Belum disimpan' : 'Tersimpan'}</Badge></div>
    <div className="channel-preview-header"><span className="owner-avatar">{brand?.name.slice(0, 1) || 'B'}</span><div><strong>{brand?.name || 'Pilih brand'}</strong><small>{variant ? platform[variant.provider] : 'Varian kanal'}{!live&&' · Simulasi'}</small></div></div>
    <div className="channel-preview-text">{variant?.text || 'Teks varian akan terlihat di sini.'}</div>
    {variant?.asset_ids.map(id => assets.find(a=>a.id===id)?.mime==='video/mp4'?<video key={id} className="channel-preview-image" src={fileUrl(id)} controls playsInline preload="metadata"/>:<img key={id} className="channel-preview-image" src={fileUrl(id)} alt={variant.alt_text || assets.find(asset => asset.id === id)?.filename || 'Media konten'} />)}
    <div className="preview-legend"><Icon name="shield" size={15} /><span>Perkiraan visual. Bukan feed atau bukti terbit pada platform.</span></div>
  </section>;
}

function ApprovalHistory({ approvals, accounts, identity, expectedRevision, dirty, deliveries, onScheduled }: { approvals: ApprovalDTO[]; accounts: MockAccountDTO[]; identity: Identity; expectedRevision: number; dirty: boolean; deliveries: Delivery[]; onScheduled: (delivery: Delivery) => void }) {
  return <section className="panel-card approval-history">
    <div className="section-heading"><h2>Snapshot approval</h2><Badge tone="neutral">{approvals.length}</Badge></div>
    {!approvals.length ? <p className="muted editorial-help">Belum ada approval untuk konten ini.</p> : approvals.map(approval => <article key={approval.id} className="approval-record">
      <div className="badge-group"><Badge tone={approval.invalidated_at ? 'warning' : 'success'}>{approval.invalidated_at ? 'Perlu review ulang' : 'Disetujui'}</Badge><Badge tone="neutral">Simulasi</Badge></div>
      <strong>{platform[approval.provider]} · {accounts.find(account => account.id === approval.account_id)?.display_name || 'Target simulasi'}</strong>
      <p>{approval.local_time.replace('T', ' ')} · {approval.timezone}</p>
      {approval.provider==='instagram'&&approval.snapshot.instagram_image!==null&&typeof approval.snapshot.instagram_image==='object'&&'id' in approval.snapshot.instagram_image&&typeof approval.snapshot.instagram_image.id==='string'&&/^[a-f0-9-]{36}$/.test(approval.snapshot.instagram_image.id)&&<img className="channel-preview-image" src={`/api/v1/instagram/images/${approval.snapshot.instagram_image.id}/file`} alt="JPEG snapshot Instagram yang disetujui"/>}
      <small>{approval.invalidated_at ? reviewReason(approval.invalidation_reason) : 'Belum diantrikan. Tidak ada job atau efek publik.'}</small>
      <details><summary>Detail snapshot</summary><dl className="snapshot-details"><dt>Akun ID</dt><dd><code>{approval.account_id}</code></dd><dt>Revisi ID</dt><dd><code>{approval.revision_id}</code></dd><dt>UTC</dt><dd>{approval.scheduled_at}</dd><dt>Sumber approval</dt><dd>Owner · assisted</dd><dt>Hash snapshot</dt><dd><code>{approval.snapshot_hash}</code></dd></dl><pre>{JSON.stringify(approval.snapshot, null, 2)}</pre></details>
      <ApprovalScheduleAction approval={approval} expectedRevision={expectedRevision} identity={identity} disabled={dirty} existing={deliveries.find(delivery => delivery.approval_id === approval.id)} onScheduled={onScheduled} />
    </article>)}
  </section>;
}

function ApprovalForm({ record, brand, identity, accounts, dirty, provider, onProviderChange, onAccounts, onApproved,lockedProvider }: {
  record: ContentDTO; brand: Brand; identity: Identity; accounts: MockAccountDTO[]; dirty: boolean;
  lockedProvider?:Provider;provider: Provider; onProviderChange: (provider: Provider) => void;
  onAccounts: (accounts: MockAccountDTO[]) => void; onApproved: () => Promise<void>;
}) {
  const [accountId, setAccountId] = useState('');
  const [accountName, setAccountName] = useState(`${brand.name} · target simulasi`);
  const [localTime, setLocalTime] = useState('');
  const [timezone, setTimezone] = useState(brand.timezone);
  const [disambiguation, setDisambiguation] = useState<'reject' | 'earlier' | 'later'>('reject');
  const [reviewed, setReviewed] = useState(false);
  const [instagramImage,setInstagramImage]=useState<InstagramImageDTO|null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const keyFor = useRequestKey();
  const accountKey = useRequestKey();
  const matching = accounts.filter(account => account.provider === provider);
  useEffect(() => { setReviewed(false); setMessage(''); }, [record.version, dirty]);
  useEffect(() => { setAccountId(''); setReviewed(false); setInstagramImage(null);setMessage(''); }, [provider]);
  const instagramAsset=provider==='instagram'?record.revision.variants.find(v=>v.provider==='instagram')?.assets[0]:undefined;
  async function createAccount() {
    if (creating) return; setCreating(true); setError('');
    const body = { provider, display_name: accountName };
    try {
      const result = await api<{ account: MockAccountDTO }>(`/brands/${brand.id}/mock-accounts`, { method: 'POST', headers: mutation(identity, accountKey(body)), body: JSON.stringify(body) });
      const next = await api<{ accounts: MockAccountDTO[] }>(`/brands/${brand.id}/mock-accounts`);
      onAccounts(next.accounts); setAccountId(result.account.id);
    } catch (cause) { setError(failureMessage(cause)); }
    finally { setCreating(false); }
  }
  async function approve(event: FormEvent) {
    event.preventDefault(); if (busy || dirty || !reviewed || provider==='instagram'&&!instagramImage) return;
    setBusy(true); setError(''); setMessage('');
    const body = { expected_version: record.version, provider, account_id: accountId, local_time: localTime, timezone, disambiguation, reviewed_snapshot: true,...(provider==='instagram'&&instagramImage?{instagram_image_id:instagramImage.id}:{}) };
    try {
      await api<{ approval: ApprovalDTO }>(`/content/${record.id}/approvals`, { method: 'POST', headers: mutation(identity, keyFor(body)), body: JSON.stringify(body) });
      await onApproved(); setReviewed(false); setMessage('Snapshot disetujui dan tersimpan. Belum diantrikan; tidak ada pengiriman.');
    } catch (cause) { setError(failureMessage(cause)); }
    finally { setBusy(false); }
  }
  return <section className="panel-card approval-form">
    <div className="section-heading"><h2>Review dan approval</h2><Badge>Assisted</Badge></div>
    <p className="editorial-help muted">Tinjau revisi tersimpan, sumber, media, target dan waktu. Approval F2 hanya untuk simulasi lokal.</p>
    {dirty && <p className="pending-notice">Simpan revisi dengan profil terbaru sebelum memberi approval.</p>}
    <form onSubmit={event => void approve(event)}>
      <fieldset disabled={busy || dirty}>
        <label htmlFor="approval-provider">Kanal yang ditinjau</label>
        <select id="approval-provider" disabled={Boolean(lockedProvider)} value={provider} onChange={event => onProviderChange(event.target.value as Provider)}>
          {record.revision.variants.filter(v=>!lockedProvider||v.provider===lockedProvider).map(variant => <option key={variant.provider} value={variant.provider}>{platform[variant.provider]} · {variant.format === 'image' ? 'Gambar' : 'Teks'}</option>)}
        </select>
        <label htmlFor="approval-account">Target akun simulasi</label>
        <select id="approval-account" value={accountId} required onChange={event => { setAccountId(event.target.value); setReviewed(false); }}>
          <option value="">Pilih target simulasi</option>
          {matching.map(account => <option key={account.id} value={account.id}>{account.display_name} · {account.id.slice(0, 8)}</option>)}
        </select>
        {accountId && <p className="field-help">ID target: <code>{accountId}</code> · binding v{matching.find(account => account.id === accountId)?.binding_version} · publishing dijeda</p>}
        <details className="mock-target-create"><summary>Tambahkan target simulasi</summary><label htmlFor="mock-account-name">Nama target simulasi</label><input id="mock-account-name" value={accountName} maxLength={100} onChange={event => setAccountName(event.target.value)} /><button className="button secondary small" type="button" disabled={creating || !accountName.trim()} onClick={() => void createAccount()}>{creating ? 'Membuat…' : 'Buat target simulasi'}</button><p className="field-help">Menyimpan akun fiktif. Tidak memulai OAuth atau memakai akun nyata.</p></details>
        <label htmlFor="approval-local-time">Waktu rencana lokal</label><input id="approval-local-time" type="datetime-local" value={localTime} required onChange={event => { setLocalTime(event.target.value); setReviewed(false); }} />
        <label htmlFor="approval-timezone">Zona waktu rencana</label><input id="approval-timezone" value={timezone} required onChange={event => { setTimezone(event.target.value); setReviewed(false); }} />
        <label htmlFor="approval-disambiguation">Jika jam lokal berulang karena DST</label><select id="approval-disambiguation" value={disambiguation} onChange={event => { setDisambiguation(event.target.value as 'reject' | 'earlier' | 'later'); setReviewed(false); }}><option value="reject">Minta pilihan bila ambigu</option><option value="earlier">Pilih kemunculan pertama</option><option value="later">Pilih kemunculan kedua</option></select>
        <p className="field-help">Jam lokal yang tidak ada ditolak. Tidak menggeser waktu secara diam-diam.</p>
        {instagramAsset&&<InstagramImageReview key={instagramAsset.id+':'+record.version} asset={instagramAsset} identity={identity} disabled={busy||dirty} onPrepared={image=>{setInstagramImage(image);setReviewed(false);}}/>}
        <label className="review-checkbox"><input type="checkbox" checked={reviewed} required onChange={event => setReviewed(event.target.checked)} /><span>Saya meninjau revisi {record.version}, sumber, media, target akun dan waktu ini.</span></label>
      </fieldset>
      <ErrorNotice error={error} /><SavedNotice message={message} />
      <button className="button primary full" type="submit" disabled={busy || dirty || !accountId || !reviewed || provider==='instagram'&&!instagramImage}>{busy ? 'Menyimpan snapshot…' : 'Setujui snapshot simulasi'}<Icon name="check" size={17} /></button>
    </form>
  </section>;
}

function ContentEditor({ brands, selected, identity, contentId,channel }: PageProps & { contentId?: string }) {
  const base=channel?channelPath(channel,'content'):'/app/content';
  const [scheduleFrozen,setScheduleFrozen]=useState(false),[scheduleBusy,setScheduleBusy]=useState(false),[uploadBusy,setUploadBusy]=useState(false),[scheduledVersion,setScheduledVersion]=useState<number|null>(null);
  const [record, setRecord] = useState<ContentDTO | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const deliverySequence = useLatestRequest();
  const [form, setForm] = useState<ContentInput>(()=>blankContent(channel));
  const brandId = selected;
  const [foreignBrand,setForeignBrand] = useState('');
  const brandScope = useBrandScope();
  const [profiles, setProfiles] = useState<ProfileDTO[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [accounts, setAccounts] = useState<MockAccountDTO[]>([]);
  const [revisions, setRevisions] = useState<RevisionDTO[]>([]);
  const [activeProvider, setActiveProvider] = useState<Provider>(channel??'threads');
  const [loading, setLoading] = useState(Boolean(contentId));
  const [contextLoading, setContextLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [autoSave, setAutoSave] = useState(false);
  const [autoSaveStopped, setAutoSaveStopped] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState('');
  const saveInFlight = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;
  const keyFor = useRequestKey();
  const loadSequence = useLatestRequest();
  const contextSequence = useLatestRequest();
  const recordRef = useRef(record);
  recordRef.current = record;
  const brand = brands.find(item => item.id === brandId);
  const latest = [...profiles].sort((a, b) => b.version - a.version)[0];
  const active = form.variants.find(variant => variant.provider === activeProvider);
  const editorBusy=busy||scheduleBusy||uploadBusy||scheduleFrozen;
  const dirty = !record || JSON.stringify(form) !== JSON.stringify(cleanRevision(record.revision));
  useUnsavedBrandChanges(!loading && (record ? dirty : Boolean(form.title||form.brief||form.variants.some(v=>v.text||v.asset_ids.length))),editorBusy);
  const canAutosave = Boolean(record && record.version!==scheduledVersion && !record.approvals.some(approval => !approval.invalidated_at));
  useEffect(() => {
    const request = ++deliverySequence.current;
    if (!record || !showLocalSimulation) { setDeliveries([]); return; }
    void api<{ deliveries: Delivery[] }>(`/deliveries?content_id=${record.id}`).then(result => {
      if (request === deliverySequence.current) setDeliveries(result.deliveries);
    }).catch(cause => { if (request === deliverySequence.current) setError(failureMessage(cause)); });
    return () => { deliverySequence.current++; };
  }, [record]);

  async function loadRecord(id: string) {
    const request = ++loadSequence.current;
    setLoading(true); setError('');
    try {
      const [result, history] = await Promise.all([
        api<{ content: ContentDTO }>(`/content/${id}`), api<{ revisions: RevisionDTO[] }>(`/content/${id}/revisions`),
      ]);
      if (request !== loadSequence.current) return;
      if(selected && result.content.brand_id!==selected){setForeignBrand(result.content.brand_id);return;}
      setForeignBrand('');setRecord(result.content); setForm(cleanRevision(result.content.revision));
      setRevisions(history.revisions); setActiveProvider(channel??result.content.revision.variants[0]?.provider ?? 'threads');
      setAutoSaveStopped(false); setAutoSaveStatus('');
    } catch (cause) { if (request === loadSequence.current) setError(failureMessage(cause)); }
    finally { if (request === loadSequence.current) setLoading(false); }
  }
  useEffect(() => { if (contentId) void loadRecord(contentId); return () => { loadSequence.current += 1; }; }, [contentId]);
  useEffect(() => {
    const request = ++contextSequence.current;
    if (!brandId) { setProfiles([]); setAssets([]); setAccounts([]); return; }
    let live = true; setContextLoading(true);
    void Promise.all([
      api<{ profiles: ProfileDTO[] }>(`/brands/${brandId}/profile-revisions`),
      api<{ assets: Asset[] }>(`/assets?brand_id=${brandId}`),
      showLocalSimulation?api<{ accounts: MockAccountDTO[] }>(`/brands/${brandId}/mock-accounts`):Promise.resolve({accounts:[]}),
    ]).then(([profileResult, assetResult, accountResult]) => {
      if (!live || request !== contextSequence.current) return;
      setProfiles(profileResult.profiles); setAssets(assetResult.assets); setAccounts(accountResult.accounts);
      if (!contentId) {
        const currentProfile = [...profileResult.profiles].sort((a, b) => b.version - a.version)[0];
        setForm(current => ({ ...current, profile_revision_id: currentProfile?.id ?? null }));
      }
    }).catch(cause => { if (live && request === contextSequence.current) setError(failureMessage(cause)); }).finally(() => { if (live && request === contextSequence.current) setContextLoading(false); });
    return () => { live = false; contextSequence.current += 1; };
  }, [brandId]);
  useEffect(() => { setAutoSaveStopped(false); }, [form]);
  useEffect(() => { if (!canAutosave) { setAutoSave(false); setAutoSaveStatus(''); } }, [canAutosave]);
  useEffect(() => {
    if (!autoSave || !canAutosave || !dirty || editorBusy || contextLoading || autoSaveStopped) return;
    setAutoSaveStatus('Perubahan menunggu disimpan otomatis…');
    const timeout = window.setTimeout(() => { void persistDraft(true); }, 1500);
    return () => window.clearTimeout(timeout);
  }, [autoSave, canAutosave, dirty, form, record?.version, editorBusy, contextLoading, autoSaveStopped]);

  function changeVariant(provider: Provider, patch: Partial<VariantInput>) {
    setForm(current => ({ ...current, variants: current.variants.map(variant => variant.provider === provider ? { ...variant, ...patch } : variant) }));
  }
  function toggleProvider(provider: Provider, enabled: boolean) {
    setForm(current => ({ ...current, variants: enabled ? [...current.variants, { provider, format: provider === 'instagram' ? 'image' : 'text', text: '', asset_ids: [], alt_text: '' }] : current.variants.filter(variant => variant.provider !== provider) }));
    if (enabled) setActiveProvider(provider);
    else if (activeProvider === provider) setActiveProvider(form.variants.find(variant => variant.provider !== provider)?.provider || 'threads');
  }
  async function save(event: FormEvent) {
    event.preventDefault(); await persistDraft(false);
  }
  async function persistDraft(automatic: boolean,stay=false):Promise<ContentDTO|undefined> {
    if (saveInFlight.current || !brandId || (automatic && (!record || !canAutosave))) return;
    saveInFlight.current = true;
    const view = loadSequence.current;
    const submitted = form;
    const submittedText = JSON.stringify(submitted);
    setBusy(true); setError(''); setMessage('');
    if (automatic) setAutoSaveStatus('Menyimpan otomatis ke server…');
    const current=recordRef.current;
    if(stay&&current&&JSON.stringify(form)===JSON.stringify(cleanRevision(current.revision))){saveInFlight.current=false;setBusy(false);return current;}
    const body = current ? { expected_version: current.version, ...form } : form;
    try {
      const result = await api<{ content: ContentDTO }>(current ? `/content/${current.id}/revisions` : `/brands/${brandId}/content`, {
        method: 'POST', headers: mutation(identity, keyFor(body)), body: JSON.stringify(body),
      });
      if (view !== loadSequence.current) return;
      recordRef.current=result.content;setRecord(result.content);
      if (JSON.stringify(formRef.current) === submittedText) setForm(cleanRevision(result.content.revision));
      if (automatic) setAutoSaveStatus(`Tersimpan otomatis · revisi ${result.content.version} dikonfirmasi server.`);
      else setMessage(`Revisi ${result.content.version} tersimpan. Approval sebelumnya yang terpengaruh perlu direview ulang.`);
      if (!contentId&&!stay) navigate(`${base}/${result.content.id}`);
      else setRevisions(current => [result.content.revision, ...current.filter(revision => revision.id !== result.content.revision.id)]);
      if(stay&&!contentId)window.history.replaceState({},'',`${base}/${result.content.id}`);
      return result.content;
    } catch (cause) {
      if (view !== loadSequence.current) return;
      setError(`${failureMessage(cause)}${cause instanceof ApiError && cause.status === 409 ? ' Inputmu tetap ada; muat versi terbaru setelah mencatat perubahan.' : ''}`);
      if (automatic) {
        setAutoSaveStopped(true);
        setAutoSaveStatus('Simpan otomatis dihentikan. Input tetap ada; periksa pesan, ubah input atau muat versi terbaru.');
      }
    } finally { saveInFlight.current = false; if (view === loadSequence.current) setBusy(false); }
  }
  async function approved() {
    if (!record) return;
    const expectedVersion = record.version;
    const current = (await api<{ content: ContentDTO }>(`/content/${record.id}`)).content;
    if (current.version !== expectedVersion || recordRef.current?.version !== expectedVersion) {
      const message = 'Konten berubah di sesi lain setelah review. Inputmu tetap ada; muat versi terbaru sebelum melanjutkan.';
      throw new ApiError(409, 'revision_changed', message);
    }
    setRecord(previous => previous && previous.id === current.id && previous.version === expectedVersion ? { ...previous, approvals: current.approvals } : previous);
  }
  async function refreshContext() {
    if (!brandId) return;
    const request = ++contextSequence.current;
    setContextLoading(true); setError('');
    try {
      const [profileResult, assetResult, accountResult] = await Promise.all([
        api<{ profiles: ProfileDTO[] }>(`/brands/${brandId}/profile-revisions`),
        api<{ assets: Asset[] }>(`/assets?brand_id=${brandId}`),
        showLocalSimulation?api<{ accounts: MockAccountDTO[] }>(`/brands/${brandId}/mock-accounts`):Promise.resolve({accounts:[]}),
      ]);
      if (request !== contextSequence.current) return;
      setProfiles(profileResult.profiles); setAssets(assetResult.assets); setAccounts(accountResult.accounts);
    } catch (cause) { if (request === contextSequence.current) setError(failureMessage(cause)); }
    finally { if (request === contextSequence.current) setContextLoading(false); }
  }
  if (loading) return <Loading />;
  if(foreignBrand)return <section className="panel-card"><h1>Konten ini berada di brand lain.</h1><p>Pindah konteks brand sebelum membuka atau mengubah konten ini.</p><button className="button secondary" onClick={()=>brandScope.switchBrand(foreignBrand)}>Pindah ke brand pemilik</button></section>;
  if(record&&channel&&!record.revision.variants.some(v=>v.provider===channel))return <section className="panel-card"><h1>Konten ini tidak memiliki varian {platform[channel]}.</h1><Link href={base} className="button secondary">Kembali ke konten {platform[channel]}</Link></section>;
  if (contentId && !record) return <><ErrorNotice error={error} /><Link href={base} className="button secondary">Kembali ke bank konten</Link></>;
  return <>
    <Link href={base} className="back-link"><Icon name="back" size={16}/> Kembali ke bank konten</Link>
    <PageIntro eyebrow={record ? `REVISI ${record.version} · KONTEN TERSIMPAN` : 'KONTEN BARU'} title={record ? record.revision.title || 'Ruang editorial' : channel?`Buat posting ${platform[channel]}`:'Bentuk ide berikutnya.'} action={<>{record && <Badge tone={dirty ? 'warning' : 'success'}>{dirty ? 'Perubahan belum disimpan' : `Revisi ${record.version} tersimpan`}</Badge>}{channel&&channel!=='facebook'&&<a href="#jadwal-posting" className="button secondary">Atur tanggal &amp; jam <Icon name="arrow" size={16}/></a>}</>}>{channel?channel==='facebook'?'Tulis caption dan pilih media, lalu simpan draf Facebook. Penerbitan Facebook belum tersedia.':'Tulis caption dan pilih media, lalu tentukan tanggal dan jam di panel Jadwalkan posting pada halaman ini.':'Setiap penyimpanan membuat revisi baru. Teks, media dan sumber yang sudah direview tetap dapat ditelusuri.'}</PageIntro>
    {channel&&record&&record.revision.variants.length>1&&<p className="pending-notice">Konten ini dipakai di beberapa kanal. Varian lain tetap disimpan; perubahan judul, brief, sumber atau revisi membatalkan approval yang terpengaruh.</p>}{!channel&&showLocalSimulation&&<SimulationNote />}<SavedNotice message={message} />
    <div className="editorial-layout composer-layout" data-testid="content-editor">
      <div className="composer-main">
        <div className="autosave-control">
          {record ? <label><input type="checkbox" checked={autoSave} disabled={editorBusy || !canAutosave} onChange={event => { setAutoSave(event.target.checked); setAutoSaveStopped(false); setAutoSaveStatus(event.target.checked ? 'Simpan otomatis aktif untuk draf ini.' : ''); }} />Simpan otomatis</label> : <strong>{channel?'Simpan sebagai draf atau langsung jadwalkan.':'Draf pertama disimpan manual.'}</strong>}
          <span data-testid="autosave-status" aria-live="polite">{autoSaveStatus || (record ? canAutosave ? 'Opsional · revisi disimpan setelah berhenti mengetik.' : 'Konten dengan approval aktif disimpan melalui Simpan revisi baru.' : 'Setelah tersimpan, simpan otomatis dapat diaktifkan untuk draf ini.')}</span>
        </div>
        <form onSubmit={event => void save(event)}>
          <section className="panel-card editorial-card">
            <div className="section-heading"><h2>{channel?'Posting '+platform[channel]:'Konteks konten'}</h2>{brand && <BrandLabel brand={brand} />}</div>
            <fieldset disabled={editorBusy}>{channel?<>
              <label htmlFor="content-title">Judul konten</label><input id="content-title" value={form.title} maxLength={200} required onChange={event => setForm(current => ({ ...current, title: event.target.value }))} placeholder="Misalnya, cerita di balik proses" />
<details className="composer-details"><summary>Brief dan profil editorial</summary>
              {brandId && <div className="profile-binding"><div><strong>Profil editorial</strong><small>{latest ? `Versi terbaru: ${latest.version}` : 'Belum ada profil'}</small></div><Link href={`/app/brands/${brandId}/profile`} className="text-link" target="_blank" rel="noopener noreferrer">Kelola profil <Icon name="arrow" size={14} /></Link></div>}
              {brandId && <button className="context-refresh" type="button" disabled={contextLoading} onClick={() => void refreshContext()}>{contextLoading ? 'Memuat konteks…' : 'Muat ulang media dan profil'}</button>}
              {latest && <label htmlFor="content-profile">Versi profil yang dipakai<select id="content-profile" value={form.profile_revision_id ?? ''} onChange={event => setForm(current => ({ ...current, profile_revision_id: event.target.value || null }))}><option value="">Belum memakai profil</option>{[...profiles].sort((a, b) => b.version - a.version).map(profile => <option value={profile.id} key={profile.id}>Versi {profile.version}{profile.id === latest.id ? ' · terbaru' : ' · riwayat'}</option>)}</select></label>}
              {brandId && !latest && !contextLoading && <p className="pending-notice">Draf boleh disimpan sekarang. Buat profil dengan audiens dan suara brand sebelum approval.</p>}

              <label htmlFor="content-brief">Brief dan tujuan</label><textarea id="content-brief" rows={4} value={form.brief} maxLength={8000} onChange={event => setForm(current => ({ ...current, brief: event.target.value }))} placeholder="Apa pesannya, untuk siapa, dan hasil apa yang diharapkan?" />
            </details></>:<>
              {brandId && <div className="profile-binding"><div><strong>Profil editorial</strong><small>{latest ? `Versi terbaru: ${latest.version}` : 'Belum ada profil'}</small></div><Link href={`/app/brands/${brandId}/profile`} className="text-link" target="_blank" rel="noopener noreferrer">Kelola profil <Icon name="arrow" size={14} /></Link></div>}
              {brandId && <button className="context-refresh" type="button" disabled={contextLoading} onClick={() => void refreshContext()}>{contextLoading ? 'Memuat konteks…' : 'Muat ulang media dan profil'}</button>}
              {latest && <label htmlFor="content-profile">Versi profil yang dipakai<select id="content-profile" value={form.profile_revision_id ?? ''} onChange={event => setForm(current => ({ ...current, profile_revision_id: event.target.value || null }))}><option value="">Belum memakai profil</option>{[...profiles].sort((a, b) => b.version - a.version).map(profile => <option value={profile.id} key={profile.id}>Versi {profile.version}{profile.id === latest.id ? ' · terbaru' : ' · riwayat'}</option>)}</select></label>}
              {brandId && !latest && !contextLoading && <p className="pending-notice">Draf boleh disimpan sekarang. Buat profil dengan audiens dan suara brand sebelum approval.</p>}
              <label htmlFor="content-title">Judul konten</label><input id="content-title" value={form.title} maxLength={200} required onChange={event => setForm(current => ({ ...current, title: event.target.value }))} placeholder="Misalnya, cerita di balik proses" />
              <label htmlFor="content-brief">Brief dan tujuan</label><textarea id="content-brief" rows={4} value={form.brief} maxLength={8000} onChange={event => setForm(current => ({ ...current, brief: event.target.value }))} placeholder="Apa pesannya, untuk siapa, dan hasil apa yang diharapkan?" />
            </>}</fieldset>
          </section>
          <section className="panel-card editorial-card variant-card">
            <div className="section-heading"><h2>{channel?'Caption dan media':'Varian per kanal'}</h2>{!channel&&showLocalSimulation&&<Badge tone="neutral">Format mock F2</Badge>}</div>
            {!channel&&<div className="provider-choices">{providers.map(provider => <label key={provider}><input type="checkbox" checked={form.variants.some(variant => variant.provider === provider)} disabled={editorBusy || (form.variants.length === 1 && form.variants[0]?.provider === provider)} onChange={event => toggleProvider(provider, event.target.checked)} />{platform[provider]}</label>)}</div>}
            {!channel&&<div className="editorial-tabs" role="tablist" aria-label="Varian kanal">{form.variants.filter(v=>!channel||v.provider===channel).map(variant => <button id={`variant-tab-${variant.provider}`} role="tab" type="button" aria-selected={activeProvider === variant.provider} aria-controls={`variant-panel-${variant.provider}`} key={variant.provider} onClick={() => setActiveProvider(variant.provider)}>{platform[variant.provider]}</button>)}</div>}
            {active && <fieldset id={`variant-panel-${active.provider}`} role={channel?undefined:'tabpanel'} aria-labelledby={channel?undefined:`variant-tab-${active.provider}`} disabled={editorBusy}>
              <label htmlFor="variant-format">Format varian</label><select id="variant-format" value={active.format} disabled={active.provider !== 'facebook'} onChange={event => changeVariant(active.provider, { format: event.target.value as 'text' | 'image', asset_ids: [] })}>{active.provider !== 'instagram' && <option value="text">Teks</option>}{active.provider !== 'threads' && <option value="image">Gambar tunggal</option>}</select>
              <label htmlFor="variant-text">Teks {platform[active.provider]}</label><textarea id="variant-text" rows={8} value={active.text} maxLength={10000} placeholder="Tulis dengan suara brand ini…" onChange={event => changeVariant(active.provider, { text: event.target.value })} />
              <p className="field-help">{Array.from(active.text).length} karakter · Teks tidak dipotong otomatis. Batas API nyata diverifikasi pada fase pilot.</p>
              {active.format === 'image' && <div className="variant-media"><div className="section-heading"><h3>Gambar dari brand ini</h3>{!channel&&<Link href="/app/media" className="text-link" target="_blank" rel="noopener noreferrer">Buka media <Icon name="arrow" size={14} /></Link>}</div>{channel&&<InlineMediaUpload brandId={brandId} identity={identity} disabled={busy||scheduleBusy} onBusy={setUploadBusy} onUploaded={asset=>{setAssets(current=>[asset,...current.filter(a=>a.id!==asset.id)]);changeVariant(active.provider,{asset_ids:[asset.id]});}}/>}{assets.length ? <div className="media-choice-grid">{assets.filter(a=>a.mime!=='video/mp4').map(asset => <label key={asset.id} className={active.asset_ids.includes(asset.id) ? 'selected' : ''}><input type="radio" name={`variant-image-${active.provider}`} value={asset.id} checked={active.asset_ids.includes(asset.id)} onChange={() => changeVariant(active.provider, { asset_ids: [asset.id] })} /><img src={fileUrl(asset.id)} alt={asset.filename} /><span>{asset.filename}</span><small>{asset.width}×{asset.height}</small></label>)}</div> : <p className="pending-notice">Belum ada gambar untuk brand ini. Unggah gambar di atas untuk langsung memakainya.</p>}<label htmlFor="variant-alt-text">Alt text gambar</label><textarea id="variant-alt-text" rows={3} value={active.alt_text} onChange={event => changeVariant(active.provider, { alt_text: event.target.value })} /><p className="field-help">Tuliskan informasi visual yang membantu pembaca memahami gambar.</p></div>}
            </fieldset>}
            <ErrorNotice error={error} />
            <div className="form-actions">{record && <button type="button" className="button secondary" disabled={editorBusy} onClick={() => void loadRecord(record.id)}>Muat versi terbaru</button>}<button className="button primary" disabled={editorBusy || !brandId || contextLoading}>{editorBusy ? 'Menyimpan…' : record ? 'Simpan revisi baru' : 'Simpan draf'}<Icon name="check" size={17} /></button></div>
          </section>
          {channel?<details className="composer-details composer-source-details"><summary>Sumber dan bukti</summary>          <section className="panel-card editorial-card source-card">
            <div className="section-heading"><div><h2>Sumber dan bukti</h2><p>Catat apa yang didukung, bukan menyalin seluruh isi sumber.</p></div><button type="button" className="button secondary small" disabled={editorBusy} onClick={() => setForm(current => ({ ...current, sources: [...current.sources, { url: '', note: '', checked_at: today() }] }))}><Icon name="plus" size={15} />Tambah sumber</button></div>
            {form.sources.length ? form.sources.map((source, index) => <fieldset className="source-editor" disabled={editorBusy} key={index}>
              <div className="source-heading"><strong>Sumber {index + 1}</strong><button type="button" className="icon-button" aria-label={`Hapus sumber ${index + 1}`} onClick={() => setForm(current => ({ ...current, sources: current.sources.filter((_source, position) => position !== index) }))}><Icon name="close" size={16} /></button></div>
              <label htmlFor={`source-url-${index}`}>URL sumber {index + 1}</label><input id={`source-url-${index}`} type="url" value={source.url} placeholder="https://sumber-resmi.example/..." onChange={event => setForm(current => ({ ...current, sources: current.sources.map((item, position) => position === index ? { ...item, url: event.target.value } : item) }))} />
              <label htmlFor={`source-note-${index}`}>Catatan bukti {index + 1}</label><textarea id={`source-note-${index}`} rows={3} value={source.note} placeholder="Klaim atau konteks apa yang didukung sumber ini?" onChange={event => setForm(current => ({ ...current, sources: current.sources.map((item, position) => position === index ? { ...item, note: event.target.value } : item) }))} />
              <label htmlFor={`source-date-${index}`}>Diperiksa pada {index + 1}</label><input id={`source-date-${index}`} type="date" value={source.checked_at} onChange={event => setForm(current => ({ ...current, sources: current.sources.map((item, position) => position === index ? { ...item, checked_at: event.target.value } : item) }))} />
            </fieldset>) : <p className="editorial-help muted">Belum ada sumber. Catatan bukti dan tanggal pemeriksaan diperlukan sebelum approval.</p>}
          </section>
</details>:<>          <section className="panel-card editorial-card source-card">
            <div className="section-heading"><div><h2>Sumber dan bukti</h2><p>Catat apa yang didukung, bukan menyalin seluruh isi sumber.</p></div><button type="button" className="button secondary small" disabled={editorBusy} onClick={() => setForm(current => ({ ...current, sources: [...current.sources, { url: '', note: '', checked_at: today() }] }))}><Icon name="plus" size={15} />Tambah sumber</button></div>
            {form.sources.length ? form.sources.map((source, index) => <fieldset className="source-editor" disabled={editorBusy} key={index}>
              <div className="source-heading"><strong>Sumber {index + 1}</strong><button type="button" className="icon-button" aria-label={`Hapus sumber ${index + 1}`} onClick={() => setForm(current => ({ ...current, sources: current.sources.filter((_source, position) => position !== index) }))}><Icon name="close" size={16} /></button></div>
              <label htmlFor={`source-url-${index}`}>URL sumber {index + 1}</label><input id={`source-url-${index}`} type="url" value={source.url} placeholder="https://sumber-resmi.example/..." onChange={event => setForm(current => ({ ...current, sources: current.sources.map((item, position) => position === index ? { ...item, url: event.target.value } : item) }))} />
              <label htmlFor={`source-note-${index}`}>Catatan bukti {index + 1}</label><textarea id={`source-note-${index}`} rows={3} value={source.note} placeholder="Klaim atau konteks apa yang didukung sumber ini?" onChange={event => setForm(current => ({ ...current, sources: current.sources.map((item, position) => position === index ? { ...item, note: event.target.value } : item) }))} />
              <label htmlFor={`source-date-${index}`}>Diperiksa pada {index + 1}</label><input id={`source-date-${index}`} type="date" value={source.checked_at} onChange={event => setForm(current => ({ ...current, sources: current.sources.map((item, position) => position === index ? { ...item, checked_at: event.target.value } : item) }))} />
            </fieldset>) : <p className="editorial-help muted">Belum ada sumber. Catatan bukti dan tanggal pemeriksaan diperlukan sebelum approval.</p>}
          </section>
</>}
        </form>
        {revisions.length > 0 && <section className="panel-card editorial-card"><div className="section-heading"><h2>Riwayat revisi</h2><Badge tone="neutral">{revisions.length} revisi</Badge></div><ol className="revision-list">{[...revisions].sort((a, b) => b.revision_no - a.revision_no).map(revision => <li key={revision.id}><div><strong>Revisi {revision.revision_no} · {revision.title}</strong><small>{timestamp(revision.created_at)} WIB</small></div><details><summary>Lihat isi revisi</summary><p className="revision-brief">{revision.brief || 'Brief belum diisi.'}</p>{revision.variants.filter(v=>!channel||v.provider===channel).map(variant => <div key={variant.provider} className="revision-variant"><strong>{platform[variant.provider]}</strong><p>{variant.text || 'Belum ada teks'}</p><small>Hash: <code>{variant.payload_hash}</code></small></div>)}</details></li>)}</ol></section>}
      </div>
      <aside className="editorial-aside">
        {channel&&brand&&<ComposerSchedule provider={channel} brand={brand} identity={identity} disabled={busy||uploadBusy||contextLoading} signature={JSON.stringify(form)} recordId={record?.id} onFrozen={setScheduleFrozen} onBusy={setScheduleBusy} saveContent={()=>persistDraft(false,true)} onScheduled={delivery=>{setAutoSave(false);setAutoSaveStatus('');setScheduledVersion(recordRef.current?.version??null);setDeliveries(current=>[delivery,...current.filter(d=>d.id!==delivery.id)]);setMessage('Jadwal tersimpan. Lihat kalender untuk memantau posting ini.');}}/>}
        <ContentPreview brand={brand} variant={active} assets={assets} dirty={dirty} live={Boolean(channel)}/>
        {!channel&&showLocalSimulation&&(record && brand ? <ApprovalForm key={`${record.id}:${record.version}`} record={record} brand={brand} identity={identity} accounts={accounts} provider={activeProvider} onProviderChange={setActiveProvider} lockedProvider={channel} dirty={dirty || !latest || form.profile_revision_id !== latest.id} onAccounts={setAccounts} onApproved={approved} /> : <section className="panel-card"><Icon name="shield" size={24} /><h2>Simpan dahulu, lalu review.</h2><p className="muted editorial-help">Approval hanya memakai revisi yang telah tersimpan di server. Target dan waktunya dibekukan dalam snapshot.</p></section>)}
        {!channel&&showLocalSimulation&&record && <ApprovalHistory approvals={record.approvals.filter(a=>!channel||a.provider===channel)} accounts={accounts} identity={identity} expectedRevision={record.version} dirty={dirty} deliveries={deliveries.filter(d=>!channel||d.provider===channel)} onScheduled={delivery => { setDeliveries(current => [...current.filter(item => item.id !== delivery.id), delivery]); setMessage('Job simulasi tersimpan. Kontrol workspace, brand dan akun tetap berlaku.'); }} />}
      </aside>
    </div>
  </>;
}

function MediaLibrary({ brands, selected, identity }: PageProps) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const uploadBrand = selected;
  const [rights, setRights] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [progress,setProgress]=useState<VideoUploadProgress|null>(null);
  const videoAbort=useRef<AbortController|null>(null);
  useUnsavedBrandChanges(Boolean(file||rights),busy);
  const fileRef = useRef<HTMLInputElement>(null);
  const keyFor = useRequestKey();
  const loadSequence = useLatestRequest();
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  async function load() {
    const request = ++loadSequence.current;
    setLoading(true); setError('');
    try {
      const filter = selectedRef.current;
      const result = await api<{ assets: Asset[] }>(`/assets${filter ? `?brand_id=${filter}` : ''}`);
      if (request === loadSequence.current) setAssets(result.assets);
    }
    catch (cause) { if (request === loadSequence.current) setError(failureMessage(cause)); }
    finally { if (request === loadSequence.current) setLoading(false); }
  }
  useEffect(() => { void load(); return () => { loadSequence.current += 1; videoAbort.current?.abort(); }; }, [selected]);
  async function upload(event: FormEvent) {
    event.preventDefault(); if (busy || !file || !uploadBrand) return;
    setBusy(true); setError(''); setMessage('');
    const video=file.name.toLowerCase().endsWith('.mp4');
    if (file.size > (video?50:5) * 1024 * 1024) { setError(video?'Video maksimal 50 MiB. Pilih file yang lebih kecil.':'Gambar maksimal 5 MiB. Pilih file yang lebih kecil.'); setBusy(false); return; }
    try {
      let asset:Asset;
      if(video){
        const controller=new AbortController();videoAbort.current=controller;
        asset=await uploadVideo<Asset>({file,brandId:uploadBrand,scope:`${identity.workspace.id}:${identity.user.id}`,rights,csrfToken:identity.csrfToken,signal:controller.signal,onProgress:setProgress});
      }else{
        const body=new FormData();body.append('rights_note',rights);body.append('file',file);
        const signature={brand_id:uploadBrand,filename:file.name,bytes:file.size,modified:file.lastModified,rights_note:rights};
        asset=(await api<{asset:Asset}>(`/brands/${uploadBrand}/assets`,{method:'POST',headers:mutation(identity,keyFor(signature)),body})).asset;
      }
      setFile(null); setRights(''); if (fileRef.current) fileRef.current.value = '';
      await load(); setMessage(`Media ${asset.filename} tersimpan dan tervalidasi untuk ${brands.find(brand => brand.id === asset.brand_id)?.name || 'brand pemiliknya'}.`);
    } catch (cause) { setError(failureMessage(cause)); }
    finally { setBusy(false); setProgress(null); videoAbort.current=null; }
  }
  return <>
    <PageIntro eyebrow="MEDIA PRIVAT" title="Aset yang tepat, untuk brand yang tepat.">Gambar dan video disimpan privat, tervalidasi dan dapat dipakai saat menjadwalkan posting.</PageIntro>
    <div className="media-workspace" data-testid="media-library">
      <section className="panel-card media-upload"><div className="section-heading"><h2>Unggah gambar atau video</h2><Icon name="image" size={21} /></div><form onSubmit={event => void upload(event)}><fieldset disabled={busy}><label htmlFor="media-file">File gambar atau video</label><input ref={fileRef} id="media-file" type="file" accept="image/png,image/jpeg,image/webp,video/mp4" required onChange={event => { setFile(event.target.files?.[0] ?? null); setError(''); }} /><p className="field-help">PNG, JPEG atau WebP · maksimal 5 MiB · maksimal 16 megapiksel. Gambar diperiksa dan disimpan ulang secara bersih.</p><p className="field-help">Video MP4 H.264, vertikal 9:16, 3–900 detik, maksimal 50 MiB. Audio AAC 48 kHz maksimal 128 kbps. Gunakan sebagai Reel Instagram; Story video maksimal 60 detik.</p><label htmlFor="media-rights">Hak penggunaan dan sumber aset</label><textarea id="media-rights" required rows={4} value={rights} maxLength={2000} onChange={event => setRights(event.target.value)} placeholder="Misalnya, foto produk milik brand; dibuat oleh…" /><p className="field-help">Metadata tidak membuktikan hak dengan sendirinya. Owner tetap memeriksa izin penggunaan.</p></fieldset><ErrorNotice error={error} /><button className="button primary full" disabled={busy || !file || !uploadBrand || !rights.trim()}>{progress?videoUploadLabel(progress):busy?'Memvalidasi dan menyimpan…':'Unggah dan validasi'}<Icon name="plus" size={17} /></button>{progress?.phase==='uploading'&&<><progress max={100} value={progress.percent} aria-label="Progres unggah video"/><button type="button" className="button quiet" onClick={()=>videoAbort.current?.abort()}>Jeda unggahan</button></>}</form><p className="card-footnote">Tidak menerima URL untuk diambil server atau path file server. Mengganti media membuat aset baru.</p></section>
      <div><SavedNotice message={message} /><div className="section-heading"><h2>Library brand{selected ? ' terpilih' : '-mu'}</h2><span className="muted editorial-help">{assets.length} media</span></div>{loading ? <Loading /> : assets.length ? <div className="asset-grid">{assets.map(asset => <article className="panel-card asset-card" key={asset.id}>{asset.mime==='video/mp4'?<video src={fileUrl(asset.id)} controls playsInline preload="metadata"/>:<img src={fileUrl(asset.id)} alt={asset.filename} loading="lazy" />}<div className="asset-card-body"><BrandLabel brand={brands.find(brand => brand.id === asset.brand_id)} /><h3>{asset.filename}</h3><p>{asset.width}×{asset.height} · {sizeLabel(asset.bytes)} · {asset.mime}</p><Badge tone="success">Siap dipakai</Badge><details><summary>Metadata dan hak pakai</summary><p>{asset.rights_note}</p><dl className="snapshot-details"><dt>Checksum</dt><dd><code>{asset.checksum}</code></dd><dt>Aset ID</dt><dd><code>{asset.id}</code></dd><dt>Disimpan</dt><dd>{timestamp(asset.created_at)} WIB</dd></dl></details></div></article>)}</div> : <Empty title="Belum ada media di library ini."><p>Unggah gambar atau video dengan hak pakai yang jelas. Aset hanya dapat dipilih pada konten brand pemiliknya.</p></Empty>}</div>
    </div>
  </>;
}

export function EditorialPage({ path, ...props }: PageProps & { path: string }) {
  if (path === '/app/media') return <MediaLibrary {...props} />;
  if (path === '/app/content') return <ContentList {...props} />;
  const contentId = path.split('/')[3];
  return <ContentEditor {...props} contentId={contentId && contentId !== 'new' ? contentId : undefined} />;
}
