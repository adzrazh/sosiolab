import {useEffect,useRef,useState} from 'react';
import {api,failureMessage} from './api.js';
import type {Identity} from './types.js';
import type {InstagramImageDTO} from '../../../packages/domain/instagram-images.js';

export function InstagramImageReview({asset,identity,disabled,retainPreparedWhenDisabled=false,onPrepared}:{asset:{id:string;checksum:string};identity:Identity;disabled:boolean;retainPreparedWhenDisabled?:boolean;onPrepared:(image:InstagramImageDTO|null)=>void}){
 const [flatten,setFlatten]=useState(false),[background,setBackground]=useState('#ffffff'),[ai,setAI]=useState(false);
 const [image,setImage]=useState<InstagramImageDTO|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const sequence=useRef(0),intent=useRef({body:'',key:''}),callback=useRef(onPrepared);callback.current=onPrepared;
 useEffect(()=>{sequence.current++;setImage(null);setError('');setBusy(false);callback.current(null);return()=>{sequence.current++;};},[asset.id,asset.checksum,retainPreparedWhenDisabled?false:disabled]);
 function reset(){sequence.current++;setImage(null);setBusy(false);setError('');callback.current(null);}
 async function prepare(){
  if(busy||disabled)return;const request=++sequence.current;
  const body={expected_checksum:asset.checksum,is_ai_generated:ai,...(flatten?{background}:{})},serialized=JSON.stringify(body);
  if(intent.current.body!==serialized)intent.current={body:serialized,key:crypto.randomUUID()};
  setBusy(true);setError('');setImage(null);callback.current(null);
  try{const result=await api<{image:InstagramImageDTO}>(`/assets/${asset.id}/instagram-images`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':intent.current.key},body:serialized});if(request===sequence.current){setImage(result.image);callback.current(result.image);}}
  catch(cause){if(request===sequence.current)setError(failureMessage(cause));}
  finally{if(request===sequence.current)setBusy(false);}
 }
 return <section className="instagram-image-review" aria-label="Review JPEG Instagram">
  <h3>Gambar final Instagram</h3><p className="field-help">Siapkan JPEG privat sebelum menyetujui snapshot. Gambar asli tetap tersimpan. Tidak ada unggahan ke Instagram.</p>
  <fieldset disabled={disabled||busy}>
   <label className="review-checkbox"><input type="checkbox" checked={flatten} onChange={e=>{reset();setFlatten(e.target.checked);}}/><span>Pilih latar untuk transparansi</span></label>
   {flatten&&<label>Warna latar JPEG<input aria-label="Warna latar JPEG" type="color" value={background} onChange={e=>{reset();setBackground(e.target.value);}}/></label>}
   <label className="review-checkbox"><input type="checkbox" checked={ai} onChange={e=>{reset();setAI(e.target.checked);}}/><span>Media ini menggunakan AI; sertakan pengungkapan AI saat diterbitkan.</span></label>
   <button className="button secondary" type="button" disabled={disabled||busy} onClick={()=>void prepare()}>{busy?'Menyiapkan JPEG…':'Siapkan JPEG untuk review'}</button>
  </fieldset>
  {error&&<p role="alert" className="error-notice">{error}</p>}
  {image&&<div><img className="channel-preview-image" src={`/api/v1/instagram/images/${image.id}/file`} alt="JPEG final untuk snapshot Instagram"/><p className="field-help">JPEG · {image.descriptor.width}×{image.descriptor.height} · {image.descriptor.bytes.toLocaleString('id-ID')} byte · latar {image.descriptor.background??'tanpa transparansi'} · pengungkapan AI {image.is_ai_generated?'ya':'tidak'}</p></div>}
 </section>;
}
