import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {ContentDTO,DraftPlan,DraftPlanInput,MockAccountDTO,Provider} from '../../../packages/domain/editorial-types.js';
import type {DeliveryDTO} from '../../../packages/domain/scheduler-types.js';
import type {Brand,Identity} from './types.js';
import {api,failureMessage} from './api.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import {AccountTarget} from './AccountTarget.js';
import {Icon,Link} from './ui.js';
import {PlatformMark} from './SocialPostPreview.js';
import {channelNames,channelPath} from './channel-paths.js';
import {composerIntent,scheduleComposer,retryComposerSchedule,ComposerPendingError,type PendingComposerSchedule} from './composer-schedule.js';
interface ComposerScheduleProps {
 provider:Provider;brand:Brand;identity:Identity;disabled:boolean;signature:string;recordId?:string;
 onFrozen:(frozen:boolean)=>void;onBusy:(busy:boolean)=>void;
 saveContent:(plan?:DraftPlanInput)=>Promise<ContentDTO|undefined>;onScheduled:(delivery:DeliveryDTO)=>void;
 compact?:boolean;initialTime?:string;initialPlan?:DraftPlan;draftDisabled?:boolean;draftLabel?:string;
 onSaveDraft?:(plan?:DraftPlanInput)=>Promise<void>;
 cancelHref?:string;mediaOptions?:ReactNode;inlineAccount?:boolean;scheduleDisabled?:boolean;
}
export function ComposerSchedule({provider,brand,identity,disabled,signature,onBusy,onFrozen,recordId,saveContent,onScheduled,compact=false,initialTime='',initialPlan,draftDisabled=false,draftLabel='Simpan draf',onSaveDraft,cancelHref,mediaOptions,inlineAccount=false,scheduleDisabled=false}:ComposerScheduleProps){
 const zone=initialPlan?.timezone??brand.timezone;

 const [accounts,setAccounts]=useState<MockAccountDTO[]>([]),[accountId,setAccountId]=useState(''),[available,setAvailable]=useState(false),[automatic,setAutomatic]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[busy,setBusy]=useState(false),[time,setTime]=useState(initialPlan?.local_time??initialTime),[disambiguation,setDisambiguation]=useState<'reject'|'earlier'|'later'>(initialPlan?.disambiguation??'reject'),[ai,setAI]=useState(initialPlan?.instagram?.is_ai_generated??false),[flatten,setFlatten]=useState(Boolean(initialPlan?.instagram?.background)),[background,setBackground]=useState(initialPlan?.instagram?.background??'#ffffff'),[success,setSuccess]=useState<DeliveryDTO|null>(null);
 const [pending,setPending]=useState<PendingComposerSchedule|null>(null);
 const pendingName=(id:string)=>`sosiolab-pending-schedule:${identity.workspace.id}:${identity.user.id}:${brand.id}:${provider}:${id}`;
 const frozenCallback=useRef(onFrozen);frozenCallback.current=onFrozen;
 useEffect(()=>{if(!recordId)return;try{const p=JSON.parse(sessionStorage.getItem(pendingName(recordId))??'null');if(p&&p.brandId===brand.id&&p.contentId===recordId&&p.provider===provider&&/^[a-f0-9-]{36}$/.test(p.approvalId)&&/^[a-f0-9-]{36}-schedule$/.test(p.key)&&p.body?.expected_snapshot_hash?.match(/^[a-f0-9]{64}$/)){setPending(p);setTime(p.time);setAccountId(p.accountId);setAI(Boolean(p.ai));setFlatten(Boolean(p.background));setBackground(p.background??'#ffffff');setDisambiguation(p.disambiguation??'reject');frozenCallback.current(true);}}catch{/* Optional recovery only. */}},[recordId,brand.id,provider]);
 const sequence=useRef(0),inflight=useRef(false),cached=useRef({signature:'',key:''});
 useUnsavedBrandChanges(compact?time!==(initialPlan?.local_time??initialTime)||ai!==(initialPlan?.instagram?.is_ai_generated??false)||flatten!==Boolean(initialPlan?.instagram?.background)||background!==(initialPlan?.instagram?.background??'#ffffff')||disambiguation!==(initialPlan?.disambiguation??'reject'):Boolean(time&&!success),busy);
 async function load(){const request=++sequence.current;setLoading(true);setError('');try{
  const r=await api<{readiness:{available:boolean;automatic_scheduling?:boolean}}>(`/${provider}-publishing/readiness`);if(request!==sequence.current)return;setAvailable(r.readiness.available);setAutomatic(Boolean(r.readiness.automatic_scheduling));
  if(!r.readiness.available){setAccounts([]);return;}
  const result=await api<{accounts:MockAccountDTO[]}>(`/${provider}-publishing/workspace?brand_id=${encodeURIComponent(brand.id)}`);if(request!==sequence.current)return;
  const real=result.accounts.filter(a=>a.brand_id===brand.id&&a.provider===provider&&!a.is_mock);setAccounts(real);if(real.length===1)setAccountId(current=>current||real[0].id);
 }catch(e){if(request===sequence.current){setAvailable(false);setAccounts([]);setError(failureMessage(e));}}finally{if(request===sequence.current)setLoading(false);}}
 useEffect(()=>{void load();return()=>{sequence.current++;};},[brand.id,provider]);
 useEffect(()=>{setSuccess(null);},[signature,accountId,time,disambiguation,ai,flatten,background]);
 async function schedule(){
  if(busy||inflight.current||disabled||scheduleDisabled||success||!time||!accounts.some(a=>a.id===accountId)||!available)return;
  inflight.current=true;setBusy(true);onBusy(true);setError('');const request=sequence.current;
  try{
   const post=<T,>(path:string,body:unknown,key:string)=>{if(request!==sequence.current)throw new Error('Konteks editor sudah berubah.');return api<T>(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':key},body:JSON.stringify(body)});};
   if(pending){const result=await retryComposerSchedule(pending,post);if(request===sequence.current){try{sessionStorage.removeItem(pendingName(pending.contentId));}catch{/* Optional recovery only. */}setPending(null);onFrozen(false);setSuccess(result);onScheduled(result);}return;}
   const record=await saveContent(compact?draftPlan():undefined);if(!record||request!==sequence.current)return;if(record.brand_id!==brand.id)throw new Error('Konten tidak sesuai dengan brand aktif.');
   const value={provider,content:record.id,revision:record.version,account:accountId,binding:accounts.find(a=>a.id===accountId)?.binding_version,time,timezone:zone,disambiguation,ai,background:flatten?background:null};
   const serialized=JSON.stringify(value);if(cached.current.signature!==serialized){let storage:Storage|undefined;try{storage=sessionStorage;}catch{/* Browser preference unavailable. */}cached.current={signature:serialized,key:await composerIntent(`${identity.workspace.id}:${identity.user.id}:${brand.id}:${provider}:${record.id}`,value,storage)};}
   const result=await scheduleComposer({provider,record,accountId,time,timezone:zone,disambiguation,ai,...flatten?{background}:{}},post,cached.current.key);
   if(request===sequence.current){setSuccess(result);onScheduled(result);}
  }catch(e){if(request===sequence.current){if(e instanceof ComposerPendingError){setPending(e.pending);onFrozen(true);try{sessionStorage.setItem(pendingName(e.pending.contentId),JSON.stringify(e.pending));}catch{/* The live editor stays locked. */}}setError(failureMessage(e));}}finally{inflight.current=false;if(request===sequence.current){setBusy(false);onBusy(false);}}
 }
 function draftPlan():DraftPlanInput|undefined{return time?{provider,local_time:time,timezone:zone,disambiguation,...provider==='instagram'?{instagram:{is_ai_generated:ai,...flatten?{background}:{}}}:{}}:undefined;}
 const policies=<>{provider==='instagram'&&<><label className="checkbox-label"><input type="checkbox" checked={ai} onChange={e=>setAI(e.target.checked)}/>Gambar dibuat atau diubah menggunakan AI</label><label className="checkbox-label"><input type="checkbox" checked={flatten} onChange={e=>setFlatten(e.target.checked)}/>Gunakan warna latar untuk gambar transparan</label>{flatten&&<label>Warna latar<input aria-label="Latar gambar Instagram" type="color" value={background} onChange={e=>setBackground(e.target.value)}/></label>}</>}
  {zone!=='Asia/Jakarta'&&<label>Jika jam berulang karena perubahan waktu<select aria-label="Pilihan waktu berulang" value={disambiguation} onChange={e=>setDisambiguation(e.target.value as typeof disambiguation)}><option value="reject">Minta pemeriksaan</option><option value="earlier">Kejadian pertama</option><option value="later">Kejadian kedua</option></select></label>}</>;
 const notice=error?'Akun belum dapat dibaca. Klik Perbarui akun untuk mencoba kembali.':!available?`Penjadwalan ${channelNames[provider]} belum dikonfigurasi di server ini.`:`Brand ${brand.name} belum mempunyai akun ${channelNames[provider]} nyata yang terhubung.`;
 const targetAccount=accounts.find(a=>a.id===accountId);
 const facebookDraftOnly=provider==='facebook'&&!available;
 const accountSummary=loading?'Membaca akun…':facebookDraftOnly?'Draf saja':inlineAccount&&targetAccount
  ? `${targetAccount.display_name}${targetAccount.publishing_paused?' · dijeda':''}` : available&&accounts.length?'Akun terhubung':'Akun belum tersedia';
 if(compact)return <section className="composer-schedule post-composer-footer" id="jadwal-posting" tabIndex={-1} aria-label={`Jadwal ${channelNames[provider]}`}>
  <h2 className="sr-only">Jadwalkan posting</h2>
  <details className="compose-preset" open={inlineAccount&&accounts.length>1?true:undefined}><summary><Icon name="settings" size={16}/><span>{inlineAccount?'Akun tujuan':'Pengaturan umum'}</span><small>{accountSummary}</small><Icon name="chevron" size={12}/></summary><div className="compose-preset-content">
   {facebookDraftOnly?<p className="field-help">Penerbitan Facebook belum tersedia. Kamu bisa menyimpan draf pada tanggal pilihan.</p>:<><fieldset disabled={disabled||busy||Boolean(pending)}>{accounts.length===1?<p className="post-fixed-account">{accounts.find(a=>a.id===accountId)?.display_name??'Target sebelumnya tidak tersedia'}{accounts.find(a=>a.id===accountId)?.publishing_paused?' · dijeda':''}</p>:accounts.length?<AccountTarget accounts={accounts} value={accountId} onChange={setAccountId} label={`Akun ${channelNames[provider]} untuk jadwal`} disabled={disabled||busy}/>:<p className="field-help">Akun tujuan belum tersedia</p>}</fieldset>{!loading&&(!available||!accounts.length)&&<p className="field-help">{notice} Tanggal dan jam tetap bisa dipakai untuk menyimpan draf. <Link href={channelPath(provider,'settings')}>Buka koneksi akun</Link></p>}<button type="button" className="button quiet small" disabled={disabled||busy||loading||Boolean(pending)} onClick={()=>void load()}>Perbarui akun</button></>}
  </div></details>
  <details className="compose-preset post-policies"><summary><PlatformMark provider={provider}/><span>Pengaturan {channelNames[provider]}</span><span className="sr-only"> · Pengaturan lanjutan</span><Icon name="chevron" size={12}/></summary><fieldset className="compose-preset-content" disabled={disabled||busy||Boolean(pending)}>{mediaOptions}{policies}{provider==='threads'&&zone==='Asia/Jakarta'&&<p className="field-help">Teks hingga 500 karakter, satu gambar/video, atau carousel 2–10 media. Video maksimal 300 detik. {automatic?'Format dan media disetujui saat menjadwalkan.':'Izin operasi media terpisah dari izin teks.'} Preview memakai nama brand sebagai contoh.</p>}{provider==='facebook'&&zone==='Asia/Jakarta'&&!mediaOptions&&<p className="field-help">{available?'Pilih satu MP4 vertikal berdurasi 3–90 detik untuk menjadwalkan Reel.':'Simpan teks, gambar, atau Reel sebagai draf.'}</p>}</fieldset></details>
  <div className="compose-bottom-bar">{cancelHref&&<Link className="button compose-cancel" href={cancelHref}>Batal</Link>}<fieldset className="post-time-field" disabled={disabled||busy||Boolean(pending)}><label className="sr-only" htmlFor="composer-date">Tanggal dan jam</label><Icon name="calendar" size={14}/><input id="composer-date" type="datetime-local" value={time} onChange={e=>setTime(e.target.value)}/><small title={`Zona waktu: ${pending?.timezone??zone}`}>{(pending?.timezone??zone)==='Asia/Jakarta'?'WIB':pending?.timezone??zone}</small></fieldset><div className="post-composer-actions">{onSaveDraft&&<button type="button" className="button compose-save" disabled={draftDisabled||busy||Boolean(pending)} onClick={()=>void onSaveDraft(draftPlan())}>{draftLabel}</button>}{!facebookDraftOnly&&<button type="button" className="button compose-schedule" disabled={disabled||scheduleDisabled||busy||loading||!available||Boolean(success)||!time||!accounts.some(a=>a.id===accountId)} onClick={()=>void schedule()}>{busy?'Menyimpan jadwal…':success?'Jadwal tersimpan':pending?'Periksa jadwal':'Jadwalkan'}<Icon name="chevron" size={12}/></button>}</div></div>
  <p className="compose-action-help">{facebookDraftOnly?'Draf tidak membuat antrean kirim.':inlineAccount?(automatic?'Posting terbit otomatis pada waktu yang dipilih.':null):automatic?'Klik Jadwalkan menyetujui konten ini untuk terbit otomatis pada akun dan waktu yang dipilih, tanpa persetujuan tambahan. Jeda manual tetap berlaku.':'Jadwalkan menyetujui isi, media, akun dan waktu ini. Kendali jeda tetap berlaku.'}</p>
  {pending&&<p className="pending-notice">Editor dikunci sementara sampai permintaan jadwal terkonfirmasi. <Link href={channelPath(provider)} target="_blank">Lihat kalender di tab baru</Link></p>}
  {error&&<p className="error-message" role="alert">{error}</p>}{success&&<p className="success-notice" role="status">Jadwal tersimpan untuk {success.local_time?.replace('T',' ')} · {success.timezone??zone}.</p>}
 </section>;
 return <section className={`composer-schedule ${compact?'post-composer-footer':'panel-card'}`} id="jadwal-posting" tabIndex={-1} aria-label={`Jadwal ${channelNames[provider]}`}>
  <h2 className={compact?'sr-only':undefined}>Jadwalkan posting</h2>{!compact&&<p className="muted">Isi dan pratinjau di editor ini akan dipakai untuk akun serta waktu berikut.</p>}
  {loading&&<p role="status">Membaca akun…</p>}
  {facebookDraftOnly?<p className="field-help">Penerbitan Facebook belum tersedia. Kamu bisa menyimpan draf pada tanggal pilihan.</p>:!loading&&(!available||!accounts.length)&&<p className="pending-notice" id="composer-unavailable">{notice} {compact?'Tanggal dan jam tetap bisa dipakai untuk menyimpan draf.':'Kolom tanggal dan jam akan aktif setelah layanan dan akun nyata tersedia.'} <Link href={channelPath(provider,'settings')}>Buka koneksi akun</Link></p>}
  {(compact||!facebookDraftOnly)&&!loading&&<>
   <fieldset disabled={disabled||busy||Boolean(pending)||!compact&&(!available||!accounts.length)} aria-describedby={!facebookDraftOnly&&(!available||!accounts.length)?'composer-unavailable':undefined}>
    {!facebookDraftOnly&&(compact&&accounts.length===1?<p className="post-fixed-account">{accounts.find(a=>a.id===accountId)?.display_name??'Target sebelumnya tidak tersedia'}{accounts.find(a=>a.id===accountId)?.publishing_paused?' · dijeda':''}</p>:compact&&!accounts.length?<p className="field-help">Akun tujuan belum tersedia</p>:<AccountTarget accounts={accounts} value={accountId} onChange={setAccountId} label={`Akun ${channelNames[provider]} untuk jadwal`} disabled={disabled||busy}/>)}
    <div className="post-time-field"><label htmlFor="composer-date">Tanggal dan jam</label><input id="composer-date" type="datetime-local" value={time} onChange={e=>setTime(e.target.value)}/><p className="field-help">Zona waktu: {pending?.timezone??zone}</p></div>
    {compact?(provider==='instagram'||zone!=='Asia/Jakarta')&&<details className="post-policies"><summary>Pengaturan lanjutan</summary>{policies}</details>:policies}
    {!compact&&<p className="composer-target-summary">{accounts.find(a=>a.id===accountId)?.display_name??'Pilih akun'} · {time?time.replace('T',' '):'Pilih tanggal dan jam'} · {pending?.timezone??zone}</p>}
   </fieldset>
   <div className="post-composer-actions">{compact&&onSaveDraft&&<button type="button" className="button secondary" disabled={draftDisabled||busy||Boolean(pending)} onClick={()=>void onSaveDraft(draftPlan())}>{draftLabel}</button>}
    {!facebookDraftOnly&&<button type="button" className={`button primary ${compact?'':'full'}`} disabled={disabled||scheduleDisabled||busy||!available||Boolean(success)||!time||!accounts.some(a=>a.id===accountId)} onClick={()=>void schedule()}>{busy?'Menyimpan jadwal…':success?'Jadwal tersimpan':pending?'Periksa jadwal':'Jadwalkan'}</button>}
   </div><p className="field-help">{facebookDraftOnly?'Draf tidak membuat antrean kirim.':automatic?'Klik Jadwalkan menyetujui konten ini untuk terbit otomatis pada akun dan waktu yang dipilih, tanpa persetujuan tambahan. Jeda manual tetap berlaku.':'Dengan klik Jadwalkan, isi, gambar, akun dan waktu ini disetujui. Jeda dan kendali akun tetap berlaku.'}</p>
  </>}
  {pending&&<p className="pending-notice">Editor dikunci sementara sampai permintaan jadwal terkonfirmasi. <Link href={channelPath(provider)} target="_blank">Lihat kalender di tab baru</Link></p>}
  {error&&<p className="error-message" role="alert">{error}</p>}{success&&<div className="success-notice" role="status">Jadwal tersimpan untuk {success.local_time?.replace('T',' ')} · {success.timezone??zone}. <Link href={channelPath(provider)}>Lihat kalender</Link></div>}
  {!facebookDraftOnly&&<button type="button" className="button quiet small" disabled={disabled||busy||loading||Boolean(pending)} onClick={()=>void load()}>Perbarui akun</button>}
 </section>;
}
