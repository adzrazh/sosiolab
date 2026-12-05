import {useEffect,useRef,useState} from 'react';
import {api,failureMessage} from './api.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import type {Identity} from './types.js';
import {uploadVideo,videoUploadLabel,type VideoUploadProgress} from './video-upload.js';
export interface ComposerAsset{id:string;brand_id:string;filename:string;mime:string;bytes:number;width:number;height:number;checksum:string;rights_note:string;state:'ready';created_at:string}
export function InlineMediaUpload({brandId,identity,disabled,onBusy,onUploaded,mediaKind='image',facebookReel=false}:{brandId:string;identity:Identity;disabled:boolean;onBusy:(value:boolean)=>void;onUploaded:(asset:ComposerAsset)=>void;mediaKind?:'image'|'video'|'any';facebookReel?:boolean}){
 const [file,setFile]=useState<File|null>(null),[rights,setRights]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [progress,setProgress]=useState<VideoUploadProgress|null>(null);
 useUnsavedBrandChanges(Boolean(file||rights),busy);
 const input=useRef<HTMLInputElement>(null),sequence=useRef(0),intent=useRef({signature:'',key:''}),inflight=useRef(false);
 const videoAbort=useRef<AbortController|null>(null);
 useEffect(()=>{sequence.current++;return()=>{sequence.current++;videoAbort.current?.abort();};},[brandId]);
 async function upload(){
  if(!file||!rights.trim()||busy||disabled||inflight.current)return;
  const video=file.name.toLowerCase().endsWith('.mp4');if(mediaKind==='video'&&!video||mediaKind==='image'&&video){setError('Jenis media tidak sesuai posting ini.');return;}if(file.size>(video?50:5)*1024*1024){setError(video?'Video maksimal 50 MiB.':'Gambar maksimal 5 MiB.');return;}
  const request=sequence.current,signature=JSON.stringify([brandId,file.name,file.size,file.lastModified,rights]);if(intent.current.signature!==signature)intent.current={signature,key:crypto.randomUUID()};
  inflight.current=true;setBusy(true);onBusy(true);setError('');
  try{
   let asset:ComposerAsset;
   if(video){
    const controller=new AbortController();videoAbort.current=controller;
    asset=await uploadVideo<ComposerAsset>({file,brandId,scope:`${identity.workspace.id}:${identity.user.id}`,rights,csrfToken:identity.csrfToken,signal:controller.signal,facebookReel,onProgress:value=>{if(sequence.current===request)setProgress(value);}});
   }else{
    const body=new FormData();body.append('file',file);body.append('rights_note',rights);
    asset=(await api<{asset:ComposerAsset}>(`/brands/${brandId}/assets`,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':intent.current.key},body})).asset;
   }
   if(sequence.current!==request)return;
   if(asset.brand_id!==brandId)throw new Error('Media tidak sesuai dengan brand aktif.');
   onUploaded(asset);setFile(null);setRights('');if(input.current)input.current.value='';
  }catch(e){if(sequence.current===request)setError(failureMessage(e));}
  finally{inflight.current=false;videoAbort.current=null;if(sequence.current===request){setProgress(null);setBusy(false);onBusy(false);}}
 }
 return <div className="inline-media-upload"><h3>Unggah {mediaKind==='image'?'gambar':'media'} baru</h3><p className="field-help">Media langsung dipilih untuk konten ini dan tersimpan di Media brand agar bisa dipakai lagi.</p><label htmlFor="composer-media-file">{mediaKind==='image'?'File gambar':'File media'}</label><input ref={input} id="composer-media-file" type="file" accept={mediaKind==='video'?'video/mp4':mediaKind==='any'?'image/png,image/jpeg,image/webp,video/mp4':'image/png,image/jpeg,image/webp'} disabled={disabled||busy} onChange={e=>{setFile(e.target.files?.[0]??null);setError('');}}/><label htmlFor="composer-media-rights">Sumber dan hak penggunaan</label><input id="composer-media-rights" value={rights} maxLength={2000} disabled={disabled||busy} onChange={e=>setRights(e.target.value)} placeholder="Misalnya: foto produk milik brand"/>{mediaKind!=='image'&&<p className="field-help">{facebookReel?'MP4 fast start, H.264 vertikal 9:16, maksimal 50 MiB. Jika ada audio, gunakan AAC-LC stereo 48 kHz minimal 128 kbps. Jadwal Reel mendukung 3–90 detik.':'MP4 fast start, H.264, audio AAC 48 kHz maksimal 128 kbps (opsional), 9:16, 23–60 fps, 3–900 detik, maksimal 50 MiB. Story video maksimal 60 detik.'}</p>}<button type="button" className="button secondary" disabled={disabled||busy||!file||!rights.trim()} onClick={()=>void upload()}>{progress?videoUploadLabel(progress):busy?'Mengunggah media…':'Unggah dan gunakan'}</button>{progress?.phase==='uploading'&&<><progress max={100} value={progress.percent} aria-label="Progres unggah video"/><button type="button" className="button quiet" onClick={()=>videoAbort.current?.abort()}>Jeda unggahan</button></>}{error&&<p role="alert" className="error-message">{error}</p>}</div>;
}
