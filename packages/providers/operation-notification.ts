import type {OperationAlert,AlertSender} from '../../apps/worker/threads-maintenance.js';
import {lstat,readFile} from 'node:fs/promises';
const labels:Record<string,string>={instagram_identity_attention:'Identitas Instagram perlu diperiksa sebelum pengiriman rutin',instagram_worker_stale:'Worker Instagram tidak memberi heartbeat',instagram_connection_attention:'Koneksi Instagram memerlukan pemeriksaan',instagram_token_attention:'Perpanjangan akses Instagram perlu diperiksa',notification_test:'Uji notifikasi berhasil',backup_stale:'Backup perlu diperiksa',offsite_pending:'Salinan offsite belum terbaru',disk_low:'Ruang penyimpanan rendah',worker_stale:'Worker penerbitan tidak memberi heartbeat',connection_attention:'Koneksi akun memerlukan pemeriksaan',token_attention:'Perpanjangan akses perlu diperiksa',delivery_needs_review:'Hasil posting perlu diperiksa; jangan kirim ulang',delivery_blocked:'Jadwal terblokir',delivery_failed:'Jadwal gagal',delivery_overdue:'Jadwal melewati batas keterlambatan',legacy_fence_stale:'Pengunci publisher lama perlu diperiksa'};
export function operationMessage(alert:OperationAlert){
 if(!labels[alert.code]||!/^[a-f0-9-]{36}$/.test(alert.resource_id))throw new Error('notification_invalid');
 return `SosioLab · ${alert.active?'Perhatian':'Pulih'}\n${labels[alert.code]}\nReferensi: ${alert.resource_id}\nBuka panel SosioLab untuk detail.`;
}
export function telegramAlertSender(config:{token:string;chatId:string},transport:typeof fetch=fetch):AlertSender{
 if(!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(config.token)||! /^-?\d{1,20}$/.test(config.chatId))throw new Error('notification_configuration_invalid');
 return async alert=>{
  try{
   const response=await transport(`https://api.telegram.org/bot${config.token}/sendMessage`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:config.chatId,text:operationMessage(alert),link_preview_options:{is_disabled:true}})});
   if(!response.ok){await response.body?.cancel();return false;}
   const reader=response.body?.getReader();if(!reader)return false;const chunks:Uint8Array[]=[];let size=0;
   try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>65536){await reader.cancel();return false;}chunks.push(part.value);}}finally{reader.releaseLock();}
   const text=Buffer.concat(chunks).toString('utf8');
   const result=JSON.parse(text) as {ok?:unknown};return result.ok===true;
  }catch{return false;}
 };
}
export async function loadOperationSender(path:string):Promise<AlertSender|null>{
 try{
  const st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||st.size>4096||process.platform!=='win32'&&(st.mode&0o077)!==0)throw new Error('notification_configuration_invalid');
  const value=JSON.parse(await readFile(path,'utf8'));if(value.kind!=='telegram')throw new Error('notification_configuration_invalid');return telegramAlertSender(value);
 }catch{return null;}
}
