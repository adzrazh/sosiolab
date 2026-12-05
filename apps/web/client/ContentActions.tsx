import {useRef,useState} from 'react';
import {api,failureMessage} from './api.js';
import {Dialog} from './Dialog.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import type {Identity} from './types.js';
import type {ContentManagementDTO} from '../../../packages/domain/editorial.js';

const status:Record<string,string>={scheduled:'Dijadwalkan',preparing:'Disiapkan',retry_wait:'Menunggu persiapan',publishing:'Sedang dikirim',published:'Terbit',cancelled:'Dibatalkan',blocked:'Terblokir',failed:'Gagal',needs_review:'Perlu pemeriksaan'};
export function ContentActions({contentId,brandId,identity,label='Hapus / batal jadwal',disabled=false,onChanged,onDeleted}:{contentId:string;brandId:string;identity:Identity;label?:string;disabled?:boolean;onChanged:()=>void;onDeleted?:()=>void}){
 const [open,setOpen]=useState(false),[data,setData]=useState<ContentManagementDTO|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState(''),[notice,setNotice]=useState('');
 const inflight=useRef(false),intent=useRef({body:'',key:''});useUnsavedBrandChanges(false,busy);
 async function load(){const r=await api<{management:ContentManagementDTO}>(`/content/${contentId}/management`);if(r.management.brand_id!==brandId)throw Error('Konten bukan milik brand aktif.');setData(r.management);return r.management;}
 async function show(){if(disabled||inflight.current)return;setOpen(true);setError('');setNotice('');setConfirm('');setData(null);try{await load();}catch(e){setError(failureMessage(e));}}
 async function mutate(delivery?:ContentManagementDTO['deliveries'][number]){
  if(inflight.current||!data)return;inflight.current=true;setBusy(true);setError('');setNotice('');
  const path=delivery?`${delivery.is_mock?'':`/${delivery.provider}-publishing`}/deliveries/${delivery.id}/cancel`:`/content/${contentId}/archive`,body={expected_version:delivery?.version??data.version};
  const signature=JSON.stringify([path,body]);if(intent.current.body!==signature)intent.current={body:signature,key:crypto.randomUUID()};
  try{
   await api(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':intent.current.key},body:JSON.stringify(body)});
   setConfirm('');const latest=await load();
   if(latest.archived){setOpen(false);onDeleted?.();}else setNotice(delivery?.status==='publishing'?'Permintaan pembatalan dicatat. Pengiriman yang sudah dimulai masih perlu diperiksa.':'Jadwal dibatalkan. Konten tetap tersimpan.');
   onChanged();
  }catch(e){setError(failureMessage(e));}finally{inflight.current=false;setBusy(false);}
 }
 return <><button type="button" className="button quiet small" disabled={disabled||busy} onClick={()=>void show()}>{label}</button>{open&&<Dialog title="Hapus atau batalkan jadwal" onClose={()=>{if(!busy)setOpen(false);}}>
  {error&&<p role="alert" className="error-message">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {!data&&!error&&<p role="status">Membaca konten dan jadwal…</p>}
  {data&&<><h3>{data.title}</h3>{data.deliveries.map(d=><section className="connection-review" key={d.id}><strong>{d.provider==='instagram'?'Instagram':d.provider==='threads'?'Threads':'Facebook'} · {status[d.status]??d.status}</strong><p>{d.local_time.replace('T',' ')} · {d.timezone}</p>{d.can_cancel&&(confirm===d.id?<><p>Batalkan jadwal ini? Kontennya tetap tersimpan.</p><button className="button danger small" disabled={busy} onClick={()=>void mutate(d)}>Ya, batalkan jadwal</button><button className="button secondary small" disabled={busy} onClick={()=>setConfirm('')}>Kembali</button></>:<button className="button secondary small" disabled={busy} onClick={()=>setConfirm(d.id)}>{d.status==='publishing'?'Minta pembatalan':'Batalkan jadwal'}</button>)}</section>)}
   {!data.archived&&<section><p>Hapus konten dari kalender dan bank konten. Posting yang sudah terbit di Instagram atau Threads tetap ada.</p>{!data.can_delete&&<p>Batalkan jadwal aktif terlebih dahulu. Pengiriman dengan hasil belum pasti harus diperiksa sebelum kontennya dihapus.</p>}{confirm==='delete'?<><p>Hapus konten ini?</p><button className="button danger" disabled={busy||!data.can_delete} onClick={()=>void mutate()}>Ya, hapus konten</button><button className="button secondary" disabled={busy} onClick={()=>setConfirm('')}>Kembali</button></>:<button className="button danger small" disabled={busy||!data.can_delete} onClick={()=>setConfirm('delete')}>Hapus konten</button>}</section>}
  </>}
  <button className="button secondary small" disabled={busy} onClick={()=>{setError('');void load().then(latest=>{if(latest.archived){setOpen(false);onDeleted?.();}onChanged();}).catch(e=>setError(failureMessage(e)));}}>Muat ulang status</button>
 </Dialog>}</>;
}
