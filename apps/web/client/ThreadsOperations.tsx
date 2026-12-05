import {useUnsavedBrandChanges} from './BrandContext.js';
import {useEffect,useState} from 'react';
import {api,failureMessage} from './api.js';
import type {Identity} from './types.js';
import type {ThreadsOperations as OperationsService} from '../../../packages/domain/threads-operations.js';
type Operations=Awaited<ReturnType<OperationsService['status']>>;
export function ThreadsOperations({brandId,identity,runtimeEnabled}:{brandId:string;identity:Identity;runtimeEnabled:boolean}){
 const [data,setData]=useState<Operations|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[review,setReview]=useState(''),[alone,setAlone]=useState(false),[media,setMedia]=useState(false);
 useUnsavedBrandChanges(false,busy);
 async function load(){try{setError('');const r=await api<{operations:Operations}>(`/threads-publishing/operations?brand_id=${encodeURIComponent(brandId)}`);setData(r.operations);}catch(e){setError(failureMessage(e));}}
 useEffect(()=>{let active=true;setData(null);setReview('');setAlone(false);setMedia(false);setError('');api<{operations:Operations}>(`/threads-publishing/operations?brand_id=${encodeURIComponent(brandId)}`).then(r=>{if(active)setData(r.operations);}).catch(e=>{if(active)setError(failureMessage(e));});return()=>{active=false;};},[brandId]);
 async function operate(account:Operations['accounts'][number],revoke=false){if(busy)return;setBusy(true);setError('');try{
  await api(`/threads-publishing/accounts/${account.id}/${revoke?'revoke-permit':'permit'}`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(revoke?{}:{expected_binding_version:account.binding_version,expected_operation_version:account.operation_version,reviewed_account:true,reviewed_media:media,...(account.disposition!=='fenced'?{no_other_publisher:alone}:{})})});
  setReview('');setAlone(false);setMedia(false);await load();
 }catch(e){setError(failureMessage(e));}finally{setBusy(false);}}
 async function testNotification(){if(busy)return;setBusy(true);setError('');try{await api('/threads-publishing/notifications/test',{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken},body:'{}'});await load();}catch(e){setError(failureMessage(e));}finally{setBusy(false);}}
 const format=(value:string|null|undefined)=>value?new Date(value).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'})+' WIB':'Belum terverifikasi';
 return <section className="panel-card" aria-label="Kesiapan operasi Threads"><h2>Operasi rutin Threads</h2><p>{data?.automatic_scheduling?'Konten yang dijadwalkan owner sudah disetujui untuk terbit otomatis. Tidak perlu memperbarui izin 30 hari. Jeda manual, koneksi akun dan pengunci publisher lama tetap berlaku.':'Izinkan akun selama 30 hari setelah pemeriksaan operasional lulus. Setiap posting tetap memakai snapshot isi dan jadwal yang disetujui. Izin ini tidak melepas jeda penerbitan.'}</p>
  {error&&<p role="alert" className="error-message">{error}</p>}<button className="button secondary small" disabled={busy} onClick={()=>void load()}>Periksa operasi</button> <button className="button quiet small" disabled={busy} onClick={()=>void testNotification()}>Kirim uji notifikasi ke kanal tersimpan</button>
  {data?<><p role="status">{data.checks.ready?'Pemeriksaan operasional lulus.':data.automatic_scheduling?'Pemeliharaan perlu perhatian. Backup dan notifikasi tidak menahan posting yang sudah dijadwalkan owner.':'Operasi belum siap. Penerbitan ditahan sampai pemeriksaan lulus.'}</p><dl>
   <dt>Maintenance</dt><dd>{format(data.checks.maintenance_at)}</dd><dt>Backup dan restore</dt><dd>{format(data.checks.backup_at)}</dd><dt>Salinan offsite</dt><dd>{format(data.checks.offsite_at)}</dd><dt>Uji notifikasi</dt><dd>{format(data.checks.alert_tested_at)}</dd>
  </dl><p>{data.automatic_scheduling?'Backup dan notifikasi tetap dipantau dan memberi peringatan. Pemeriksaan koneksi, jeda manual dan pengunci publisher lama tetap berlaku pada setiap pengiriman.':'Worker harus memberi heartbeat dalam dua menit; maintenance dan pengunci publisher lama dalam 15 menit. Backup/offsite harus terbaru (maksimal 26 jam), ruang disk minimal 1 GiB, serta kanal notifikasi sehat.'}</p>
   {data.accounts.map(a=><article className="connection-review" key={a.id}><h3>{a.display_name}</h3><p>ID Threads: {a.provider_account_id}</p><p>{data.automatic_scheduling?'Posting mengikuti persetujuan pada jadwal':a.permit?`Izin operasi berlaku sampai ${format(a.permit.valid_until)}`:'Izin operasi belum diberikan.'} · {a.publishing_paused?'Akun dijeda':'Kendali akun berlaku'}</p>
    {a.disposition==='fenced'&&<p>Publisher lama harus tetap terkunci; bukti terakhir {format(a.clearance_checked_at)}.</p>}
    {!data.automatic_scheduling&&a.permit&&<button className="button quiet small" disabled={busy} onClick={()=>void operate(a,true)}>Cabut izin operasi dan jeda akun</button>}{!data.automatic_scheduling&&(!a.permit||!a.permit.media_enabled)&&<>
     <label className="checkbox-label"><input type="checkbox" checked={review===a.id} onChange={e=>{setReview(e.target.checked?a.id:'');setAlone(false);setMedia(false);}} disabled={busy}/>Saya mengizinkan operasi rutin untuk akun dan brand ini selama 30 hari, dengan approval per posting.</label>
     <label className="checkbox-label"><input type="checkbox" checked={review===a.id&&media} disabled={busy||review!==a.id} onChange={e=>setMedia(e.target.checked)}/>Izinkan juga gambar, video dan carousel Threads. Izin teks lama tidak mencakup media.</label>
     {a.disposition!=='fenced'&&<label className="checkbox-label"><input type="checkbox" checked={review===a.id&&alone} onChange={e=>setAlone(e.target.checked)} disabled={busy||review!==a.id}/>Saya memastikan tidak ada publisher lain yang mengirim ke akun ini.</label>}
     <button className="button primary small" disabled={busy||Boolean(a.permit)&&!media||!runtimeEnabled||!data.checks.ready||review!==a.id||a.disposition!=='fenced'&&!alone} onClick={()=>void operate(a)}>{a.permit?'Tambahkan izin media selama 30 hari':'Izinkan operasi akun selama 30 hari'}</button>
    </>}
   </article>)}
   {data.alerts.length>0&&<><h3>Perlu diperiksa</h3><ul>{data.alerts.map(a=><li key={a.code+':'+a.resource_id}>{a.code} · {a.notified?'Notifikasi terkirim':'Notifikasi belum terkirim'}</li>)}</ul></>}
  </>:<p>Memeriksa status operasi…</p>}
 </section>;
}
