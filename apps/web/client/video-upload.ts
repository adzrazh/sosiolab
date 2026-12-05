import {api,ApiError} from './api.js';

const chunkBytes=1024*1024;
const smallChunkBytes=256*1024;
const keyFormat=/^[a-f0-9-]{36}$/;
type Upload={id:string;brand_id:string;mime_type:string;sha256:string;byte_length:number;received_bytes:number;state:'prepared'|'received'|'finalized'|'expired'};
export type VideoUploadProgress={phase:'reading'|'uploading'|'validating';percent:number};

function retryable(error:unknown){return error instanceof ApiError&&(error.status===0||error.status===408||error.status>=500);}

export async function uploadVideo<Asset extends {id:string;brand_id:string;checksum:string}>({file,brandId,scope,rights,csrfToken,signal,onProgress,facebookReel=false}:{
 file:File;brandId:string;scope:string;rights:string;csrfToken:string;signal:AbortSignal;onProgress:(progress:VideoUploadProgress)=>void;facebookReel?:boolean;
}):Promise<Asset>{
 const digest=async(data:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');
 const paused=()=>new Error('Unggahan dijeda. Klik unggah lagi untuk melanjutkan dari bagian yang sudah diterima.');
 function active(){if(signal.aborted)throw paused();}
 onProgress({phase:'reading',percent:0});
 const checksum=await digest(await file.arrayBuffer());
 const fingerprint=await digest(new TextEncoder().encode(JSON.stringify([scope,brandId,file.name,file.size,rights.trim(),checksum,...facebookReel?['facebook_reel']:[]])).buffer);
 const storageKey='sosiolab-video-upload:'+fingerprint;
 function store(key:string){try{sessionStorage.setItem(storageKey,key);}catch{/* The upload can still finish in this tab. */}}
 let idempotencyKey=crypto.randomUUID() as string;
 try{const saved=sessionStorage.getItem(storageKey);if(saved&&keyFormat.test(saved))idempotencyKey=saved;}catch{/* Browser storage is optional. */}
 store(idempotencyKey);

 async function request<T>(path:string,options:RequestInit,field:'upload'|'asset',timeout=20000,retry=true):Promise<T>{
  for(let attempt=0;;attempt++){
   active();
   try{
    const response=await api<Partial<Record<'upload'|'asset',unknown>>|null>(path,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)])});
    const value=response?.[field];
    if(!value||typeof value!=='object'||!('id' in value)||typeof value.id!=='string'){
     throw new ApiError(0,'upload_response_unreadable','Respons unggahan belum dapat dibaca.');
    }
    return value as T;
   }
   catch(error){
    active();
    if(!retry||!retryable(error))throw error;
    if(attempt===2)throw new Error('Koneksi unggah terputus. Klik unggah lagi untuk melanjutkan dari bagian yang sudah diterima.',{cause:error});
   }
  }
 }
 const metadata=JSON.stringify({filename:file.name,mime_type:'video/mp4',byte_length:file.size,sha256:checksum,rights_note:rights});
 const prepare=(key:string)=>request<Upload>(`/brands/${brandId}/video-uploads`,{
  method:'POST',headers:{'X-CSRF-Token':csrfToken,'Idempotency-Key':key},body:metadata,
 },'upload');
 let upload=await prepare(idempotencyKey);
 if(upload.state==='expired'){
  idempotencyKey=crypto.randomUUID();
  store(idempotencyKey);
  upload=await prepare(idempotencyKey);
 }
 const uploadId=upload.id;
 function validate(value:Upload){
  if(value.id!==uploadId||!keyFormat.test(value.id)||value.brand_id!==brandId||value.mime_type!=='video/mp4'
    ||!['prepared','received','finalized','expired'].includes(value.state)
    ||value.sha256!==checksum||value.byte_length!==file.size||!Number.isSafeInteger(value.received_bytes)
    ||value.received_bytes<0||value.received_bytes>file.size||value.received_bytes<file.size&&value.received_bytes%smallChunkBytes!==0){
   throw new Error('Sesi unggah tidak sesuai dengan file dan brand aktif.');
  }
 }
 function progress(value:number){onProgress({phase:'uploading',percent:Math.floor(value*100/file.size)});}
 validate(upload);
 progress(upload.received_bytes);
 let size=upload.received_bytes%chunkBytes===0?chunkBytes:smallChunkBytes;
 while(upload.received_bytes<file.size){
  const start=upload.received_bytes,end=Math.min(file.size,start+size);
  const canSplit=end-start>smallChunkBytes;
  try{
   upload=await request<Upload>(`/video-uploads/${uploadId}/chunk`,{
    method:'PUT',headers:{'Content-Type':'application/octet-stream','Upload-Offset':String(start),'X-CSRF-Token':csrfToken},
    body:file.slice(start,end,'application/octet-stream'),
   },'upload',20000,!canSplit);
  }catch(error){
   if(!canSplit||!retryable(error))throw error;
   // The larger request may already be committed. A smaller replay reads the confirmed offset.
   size=smallChunkBytes;
   continue;
  }
  validate(upload);
  if(upload.received_bytes<end)throw new Error('Server belum mengonfirmasi potongan yang dikirim. Klik unggah untuk melanjutkan.');
  progress(upload.received_bytes);
 }
 onProgress({phase:'validating',percent:100});
 const asset=await request<Asset>(`/video-uploads/${uploadId}/finalize`,{
  method:'POST',headers:{'X-CSRF-Token':csrfToken,'Idempotency-Key':idempotencyKey+'-finalize'},body:JSON.stringify(facebookReel?{profile:'facebook_reel'}:{}),
 },'asset',35000);
 if(!keyFormat.test(asset.id)||asset.brand_id!==brandId||asset.checksum!==checksum)throw new Error('Aset video yang diterima tidak sesuai dengan file dan brand aktif.');
 return asset;
}

export function videoUploadLabel(progress:VideoUploadProgress){
 return progress.phase==='reading'?'Menyiapkan video…':progress.phase==='validating'?'Memvalidasi video…':`Mengunggah video · ${progress.percent}%`;
}
