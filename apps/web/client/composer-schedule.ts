import type {ApprovalDTO,ContentDTO,PreflightDTO,Provider} from '../../../packages/domain/editorial-types.js';
import type {InstagramImageDTO} from '../../../packages/domain/instagram-images.js';
import type {DeliveryDTO} from '../../../packages/domain/scheduler-types.js';
export type ComposerPost=<T>(path:string,body:unknown,key:string)=>Promise<T>;
export interface ComposerScheduleInput{provider:Provider;record:ContentDTO;accountId:string;time:string;timezone:string;disambiguation:'reject'|'earlier'|'later';ai:boolean;background?:string}
export interface PendingComposerSchedule{provider:Provider;contentId:string;brandId:string;approvalId:string;key:string;time:string;accountId:string;timezone:string;ai:boolean;background?:string;disambiguation:'reject'|'earlier'|'later';body:{expected_approval_version:number;expected_revision:unknown;expected_snapshot_hash:string;expected_binding_version:unknown}}
export class ComposerPendingError extends Error{constructor(public pending:PendingComposerSchedule){super('Hasil penyimpanan jadwal belum terkonfirmasi. Periksa permintaan yang sama sebelum mengubah konten atau waktu.');}}
export async function retryComposerSchedule(pending:PendingComposerSchedule,post:ComposerPost){
 try{
  const result=await post<{delivery:DeliveryDTO}>(`/${pending.provider}-publishing/approvals/${pending.approvalId}/schedule`,pending.body,pending.key);
  if(!result.delivery.id||result.delivery.approval_id!==pending.approvalId||result.delivery.content_id!==pending.contentId||result.delivery.brand_id!==pending.brandId||result.delivery.account_id!==pending.accountId||result.delivery.provider!==pending.provider)throw new Error('unconfirmed');
  return result.delivery;
 }catch(e){if(e instanceof Error&&'status' in e&&typeof e.status==='number'&&e.status>=400&&e.status<500)throw e;throw new ComposerPendingError(pending);}
}
export const composerIssue=(issue:string)=>({profile_changed:'Pilih profil editorial brand yang terbaru.',profile_incomplete:'Lengkapi deskripsi produk, audiens, dan suara pada profil brand.',sources_incomplete:'Lengkapi sumber konten beserta catatan dan tanggal pemeriksaannya.',variant_incomplete:'Periksa caption, jenis posting, dan media sesuai kanal.',media_incomplete:'Lengkapi alt text dan hak penggunaan media.',schedule_in_past:'Pilih tanggal dan jam yang masih akan datang.',instagram_caption_invalid:'Periksa panjang caption dan alt text Instagram.',instagram_story_business_required:'Story memerlukan akun Instagram Business.',instagram_story_caption:'Story tidak memakai caption terpisah. Kosongkan caption dan tambahkan teks pada media.'}[issue]??'Periksa kelengkapan konten dan akses akun tujuan.');

/** Stable across partial failures/reloads; contains hashes and random keys, never credentials or caption. */
export async function composerIntent(scope:string,value:unknown,storage?:Pick<Storage,'getItem'|'setItem'>){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
 const fingerprint=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join(''),name='sosiolab-composer:'+scope;
 try{const previous=JSON.parse(storage?.getItem(name)??'null');if(previous?.fingerprint===fingerprint&&/^[a-f0-9-]{36}$/.test(previous.key))return previous.key as string;}catch{/* Optional local recovery only. */}
 const key=crypto.randomUUID();try{storage?.setItem(name,JSON.stringify({fingerprint,key}));}catch{/* In-memory caller retains this key. */}return key;
}

/** Only the existing approval/scheduler services: no provider publish, permit, pause or retry loop. */
export async function scheduleComposer(input:ComposerScheduleInput,post:ComposerPost,key:string){
 const {provider,record}=input,body={expected_version:record.version,provider,account_id:input.accountId,local_time:input.time,timezone:input.timezone,disambiguation:input.disambiguation};
 let image:InstagramImageDTO|undefined;const ids:string[]=[];
 const variant=record.revision.variants.find(v=>v.provider===provider),typed=provider==='instagram'&&Boolean(variant?.instagram||variant?.format==='carousel'||variant?.format==='video');
 if(provider==='instagram'){
  if(!variant?.assets.length)throw new Error('Pilih media Instagram terlebih dahulu.');
  for(const [position,asset] of variant.assets.entries()){
   if(asset.mime==='video/mp4')continue;
   const prepared=(await post<{image:InstagramImageDTO}>(`/assets/${asset.id}/instagram-images`,{expected_checksum:asset.checksum,is_ai_generated:input.ai,...input.background?{background:input.background}:{},...variant.instagram?.type==='story'?{placement:'story'}:{}},key+(typed?'-image-'+position:'-image'))).image;
   if(prepared.source_asset_id!==asset.id||prepared.brand_id!==record.brand_id||prepared.is_ai_generated!==input.ai)throw new Error('Gambar final belum cocok dengan konten.');
   ids.push(prepared.id);image=prepared;
  }
 }
 const proposal={...body,...typed?{instagram_image_ids:ids,instagram_ai_generated:input.ai}:image?{instagram_image_id:image.id}:{}};
 const check=await post<{preflight:PreflightDTO}>(`/${provider}-publishing/content/${record.id}/preflight`,proposal,key+'-check');
 if(!check.preflight.ready)throw new Error([...new Set(check.preflight.issues.map(composerIssue))].join(' ')||'Konten belum siap dijadwalkan.');
 const approval=(await post<{approval:ApprovalDTO}>(`/${provider}-publishing/content/${record.id}/approve`,{...proposal,reviewed_snapshot:true},key+'-approve')).approval;
 if(approval.content_id!==record.id||approval.brand_id!==record.brand_id||approval.provider!==provider||approval.account_id!==input.accountId||approval.snapshot.revision_no!==record.version)throw new Error('Persetujuan tidak cocok dengan konten atau akun. Muat ulang sebelum melanjutkan.');
 return retryComposerSchedule({provider,contentId:record.id,brandId:record.brand_id,approvalId:approval.id,key:key+'-schedule',time:input.time,accountId:input.accountId,timezone:input.timezone,ai:input.ai,background:input.background,disambiguation:input.disambiguation,body:{expected_approval_version:approval.approval_version,expected_revision:approval.snapshot.revision_no,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:approval.snapshot.binding_version}},post);
}
