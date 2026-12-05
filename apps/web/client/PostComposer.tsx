import {ContentActions} from './ContentActions.js';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {ContentDTO,ContentInput,DraftPlanInput,Provider} from '../../../packages/domain/editorial-types.js';
import type {DeliveryDTO} from '../../../packages/domain/scheduler-types.js';
import type {Brand,Identity} from './types.js';
import {api,ApiError,failureMessage} from './api.js';
import {useUnsavedBrandChanges} from './BrandContext.js';
import {Icon,Link} from './ui.js';
import {Dialog} from './Dialog.js';
import {PlatformMark,SocialPostPreview} from './SocialPostPreview.js';
import {ComposerSchedule} from './ComposerSchedule.js';
import {InlineMediaUpload,type ComposerAsset} from './InlineMediaUpload.js';
import {channelNames,channelPath} from './channel-paths.js';
import {calendarReturnUrl,composerLocation} from './composer-location.js';
import {Temporal} from '@js-temporal/polyfill';

const canonical=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
function contentInput(record:ContentDTO):ContentInput{
 const r=record.revision;
  const draftPlan=r.draft_plan?(({scheduled_at:_instant,...value})=>value)(r.draft_plan):r.draft_plan;
 return {title:r.title,brief:r.brief,sources:r.sources,profile_revision_id:r.profile_revision_id,...r.editorial_mode?{editorial_mode:r.editorial_mode}:{},...r.draft_plan!==undefined?{draft_plan:draftPlan}:{},variants:r.variants.map(v=>({provider:v.provider,format:v.format,text:v.text,asset_ids:v.asset_ids,alt_text:v.alt_text,...v.instagram?{instagram:v.instagram}:{}}))};
}
export type ComposerResult = {id:string;date:string;kind:'draft'|'scheduled'};
interface ComposerPopup {
  date:string;
  view:string;
  time:string;
  onPersist(id:string):void;
  onChanged():void;
  onClose(result?:ComposerResult):void;
}

export function PostComposer({provider,brand,identity,contentId,popup}:{provider:Provider;brand:Brand;identity:Identity;contentId?:string;popup?:ComposerPopup}){
 const [entry]=useState(()=>popup??composerLocation(brand.id,brand.timezone));
 const [form,setForm]=useState<ContentInput>({title:'',brief:'',sources:[],profile_revision_id:null,editorial_mode:'direct',variants:[{provider,format:provider==='instagram'?'image':'text',text:'',asset_ids:[],alt_text:''}]});
 const [record,setRecord]=useState<ContentDTO|null>(null),[assets,setAssets]=useState<ComposerAsset[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [busy,setBusy]=useState(false),[scheduleBusy,setScheduleBusy]=useState(false),[uploadBusy,setUploadBusy]=useState(false),[frozen,setFrozen]=useState(false),[mediaOpen,setMediaOpen]=useState(false),[finish,setFinish]=useState(''),[conflict,setConflict]=useState(false);
 const [pendingSave,setPendingSave]=useState<{path:string;body:unknown;key:string}|null>(null);
 const [askDiscard,setAskDiscard]=useState(false);
 const [popupResult,setPopupResult]=useState<{saved?:ComposerResult}|null>(null);
 const [emojiOpen,setEmojiOpen]=useState(false);
 const captionInput=useRef<HTMLTextAreaElement>(null);
 const composerRoot=useRef<HTMLDivElement>(null);
 const clean=useRef(''),sequence=useRef(0),saved=useRef<ContentDTO|null>(null),inflight=useRef(false),intent=useRef({signature:'',key:''});
 const active=form.variants.find(v=>v.provider===provider),locked=busy||scheduleBusy||uploadBusy||frozen||conflict||Boolean(pendingSave);
 const dirty=JSON.stringify(form)!==clean.current&&Boolean(record||form.brief||active?.text||active?.asset_ids.length);
 useUnsavedBrandChanges(dirty,locked);
 useEffect(()=>{const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=previous;};},[]);
 const isPopup=Boolean(popup);
 useEffect(()=>{if(isPopup||loading||!composerRoot.current)return;const hidden:{element:HTMLElement;inert:boolean}[]=[];let current:HTMLElement=composerRoot.current;while(current.parentElement){for(const sibling of current.parentElement.children){if(sibling!==current&&sibling instanceof HTMLElement&&!['SCRIPT','STYLE'].includes(sibling.tagName)){hidden.push({element:sibling,inert:sibling.inert});sibling.inert=true;}}current=current.parentElement;if(current===document.body)break;}return()=>{for(const item of hidden)item.element.inert=item.inert;};},[loading,isPopup]);
 useEffect(()=>{
  const request=++sequence.current;setLoading(true);setError('');
  void (async()=>{try{
   const media=await api<{assets:ComposerAsset[]}>(`/assets?brand_id=${brand.id}`);if(request!==sequence.current)return;setAssets(media.assets.filter(a=>a.brand_id===brand.id));
   if(contentId){const result=await api<{content:ContentDTO}>(`/content/${encodeURIComponent(contentId)}`);if(request!==sequence.current)return;
    if(result.content.brand_id!==brand.id||!result.content.revision.variants.some(v=>v.provider===provider))throw new Error('Posting tidak berada di brand dan kanal aktif.');
    const value=contentInput(result.content);saved.current=result.content;setRecord(result.content);setForm(value);clean.current=JSON.stringify(value);
   }
  }catch(e){if(request===sequence.current)setError(failureMessage(e));}finally{if(request===sequence.current)setLoading(false);}})();
  return()=>{sequence.current++;};
 },[brand.id,provider,contentId]);
 useEffect(()=>{if(finish&&!busy&&!scheduleBusy&&!uploadBusy){window.history.pushState({},'',finish);window.dispatchEvent(new PopStateEvent('popstate'));window.scrollTo({top:0});}},[finish,busy,scheduleBusy,uploadBusy]);
 useEffect(()=>{if(popupResult&&!busy&&!scheduleBusy&&!uploadBusy)popup?.onClose(popupResult.saved);},[popupResult,busy,scheduleBusy,uploadBusy]);
 const update=(value:Partial<NonNullable<typeof active>>)=>setForm(current=>({...current,variants:current.variants.map(v=>v.provider===provider?{...v,...value}:v)}));
 function insert(value:string){const input=captionInput.current;if(!input||locked)return;const start=input.selectionStart,end=input.selectionEnd;update({text:(active?.text??'').slice(0,start)+value+(active?.text??'').slice(end)});setEmojiOpen(false);requestAnimationFrame(()=>{input.focus();input.setSelectionRange(start+value.length,start+value.length);});}
 async function persist(plan?:DraftPlanInput):Promise<ContentDTO|undefined>{
  if(inflight.current||frozen||conflict)return;inflight.current=true;setBusy(true);setError('');const request=sequence.current;
  try{
   const value={...form,...plan?{draft_plan:plan}:{}};
   if(value.editorial_mode==='direct')value.title=Array.from(value.variants[0]?.text.trim().replace(/\s+/g,' ')||`Draf ${provider}`).slice(0,100).join('');
   if(!pendingSave&&saved.current&&canonical(value)===canonical(JSON.parse(clean.current||'null')))return saved.current;
   const previous=saved.current,body=previous?{...value,expected_version:previous.version}:value;
   const signature=JSON.stringify(body);if(intent.current.signature!==signature)intent.current={signature,key:crypto.randomUUID()};
   const send=pendingSave??{path:previous?`/content/${previous.id}/revisions`:`/brands/${brand.id}/content`,body,key:intent.current.key};
   let result:{content:ContentDTO};try{result=await api(send.path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken,'Idempotency-Key':send.key},body:JSON.stringify(send.body)});}catch(e){if(!(e instanceof ApiError)||e.status>=500){setPendingSave(send);}throw e;}
   if(request!==sequence.current)return;
   if(result.content.brand_id!==brand.id)throw new Error('Hasil simpan tidak sesuai brand aktif.');
   const submitted=send.body as ContentInput&{expected_version?:number};
   if(result.content.version!==(submitted.expected_version===undefined?1:submitted.expected_version+1)||previous&&result.content.id!==previous.id){
    setPendingSave(null);setConflict(true);
    if(popup)popup.onPersist(result.content.id);
    else window.history.replaceState({},'',channelPath(provider,`content/${result.content.id}`)+window.location.search);
    throw new Error('Konten berubah di tab lain. Muat versi server dan tinjau kembali sebelum menyimpan atau menjadwalkan.');
   }
   const next=contentInput(result.content);saved.current=result.content;setRecord(result.content);setForm(next);clean.current=JSON.stringify(next);setPendingSave(null);
   if(popup)popup.onPersist(result.content.id);
   else if(!contentId)window.history.replaceState({},'',channelPath(provider,`content/${result.content.id}`)+window.location.search);
   return result.content;
  }catch(e){if(request===sequence.current)setError(failureMessage(e));return undefined;}finally{inflight.current=false;if(request===sequence.current)setBusy(false);}
 }
 function returnToCalendar(id:string,local:string,zone:string,kind:ComposerResult['kind']){
  let date=local.slice(0,10)||entry.date;
  try{date=Temporal.PlainDateTime.from(local).toZonedDateTime(zone,{disambiguation:'compatible'}).withTimeZone(brand.timezone).toPlainDate().toString();}catch{/* Validated save already supplies a canonical date. */}
  if(popup)setPopupResult({saved:{id,date,kind}});
  else setFinish(calendarReturnUrl(provider,brand.id,date,entry.view,id,kind));
 }
 async function saveDraft(plan?:DraftPlanInput){const result=await persist(plan);if(result)returnToCalendar(result.id,result.revision.draft_plan?.local_time??entry.date+'T09:00',result.revision.draft_plan?.timezone??brand.timezone,'draft');}
 function scheduled(delivery:DeliveryDTO){setFrozen(false);returnToCalendar(delivery.content_id,delivery.local_time,delivery.timezone,'scheduled');}
 const closeBlocked=busy||scheduleBusy||uploadBusy||frozen||Boolean(pendingSave);
 function closePopup(){
  if(closeBlocked)return;
  if(dirty&&!conflict)setAskDiscard(true);
  else popup?.onClose();
 }
 function wrap(content:ReactNode){
  if(!popup)return content;
  return <Dialog title={`${contentId?'Edit':'Buat'} posting ${channelNames[provider]}`} onClose={closePopup}
    closeLabel="Tutup composer" closeDisabled={closeBlocked} className="post-composer-dialog">
    {content}
    {askDiscard&&<Dialog title="Tinggalkan perubahan?" onClose={()=>setAskDiscard(false)}>
      <p>Perubahan posting belum disimpan.</p>
      <div className="brand-switch-dialog-actions">
        <button type="button" className="button secondary" onClick={()=>setAskDiscard(false)}>Lanjut menulis</button>
        <button type="button" className="button primary" onClick={()=>popup.onClose()}>Tinggalkan perubahan</button>
      </div>
    </Dialog>}
  </Dialog>;
 }
 if(loading)return wrap(<p className={isPopup?'composer-dialog-message':undefined} role="status">Membuka composer…</p>);
 if(contentId&&!record)return wrap(<section className={isPopup?'composer-dialog-message':'panel-card'}><p role="alert">{error||'Posting tidak ditemukan.'}</p>{!popup&&<Link href={channelPath(provider,'list')}>Kembali ke daftar</Link>}</section>);
 const selected=(active?.asset_ids??[]).map(id=>assets.find(a=>a.id===id)).filter((a):a is ComposerAsset=>Boolean(a)),postType=active?.instagram?.type??'post';
 function selectMedia(asset:ComposerAsset){if(!active)return;if(provider==='instagram'&&postType==='post'&&asset.mime==='video/mp4'){if(active.asset_ids.length){setError('Reel menggunakan satu video. Lepaskan gambar pada posting ini sebelum memilih video, atau buat posting Reel baru.');setMediaOpen(false);return;}update({asset_ids:[asset.id],format:'video',instagram:{type:'reel',share_to_feed:false}});setError('');setMediaOpen(false);return;}const ids=(provider==='threads'||provider==='instagram'&&postType==='post')?[...active.asset_ids.filter(id=>id!==asset.id),asset.id]:[asset.id];if(ids.length>10){setError('Carousel maksimal 10 gambar.');return;}update({asset_ids:ids,format:ids.length>1?'carousel':asset.mime==='video/mp4'?'video':'image',...(provider==='instagram'&&ids.length>1?{instagram:{type:'post',share_to_feed:false}}:{})});setError('');setMediaOpen(false);}
 function changeType(type:'post'|'reel'|'story'){update({instagram:{type,share_to_feed:false},asset_ids:[],format:type==='reel'?'video':'image'});}
 return wrap(<div ref={composerRoot} className="post-composer" data-testid="post-composer">
  <header className="post-composer-heading">
    {!popup&&<h1>{record?'Edit posting':'Buat posting'}<span className="sr-only"> {channelNames[provider]}</span></h1>}
    <span className="compose-brand-pill"><span>{Array.from(brand.name)[0]}</span>{brand.name}</span>
    {!popup&&<span className="compose-draft-status"><i/>{record?'Tersimpan':'Draf'}</span>}
    {record&&<ContentActions contentId={record.id} brandId={brand.id} identity={identity} disabled={locked} onChanged={()=>popup?.onChanged()} onDeleted={()=>{
      setFrozen(false);
      if(popup)setPopupResult({});
      else setFinish(calendarReturnUrl(provider,brand.id,entry.date,entry.view));
    }}/>}
    {!popup&&<Link className="button quiet" href={calendarReturnUrl(provider,brand.id,entry.date,entry.view)} aria-label="Tutup composer"><Icon name="close" size={13}/>Tutup</Link>}
  </header>
  {error&&<p role="alert" className="error-message">{error}</p>}{conflict&&<button type="button" className="button secondary" onClick={()=>window.location.reload()}>Muat versi server</button>}
  {pendingSave&&<p className="pending-notice">Hasil simpan draf belum terkonfirmasi. Editor dikunci; klik Periksa draf untuk memeriksa permintaan yang sama. Jangan muat ulang sebelum selesai.</p>}
  {record?.approvals.some(a=>!a.invalidated_at)&&<p className="pending-notice">Perubahan isi bisa memengaruhi jadwal yang sudah ada. Periksa jadwal kanal terkait setelah menyimpan.</p>}
  {form.variants.length>1&&<p className="pending-notice">Revisi ini dipakai beberapa kanal. Isi pada kanal lain tetap tersimpan.</p>}
  <div className="post-composer-layout"><div className="post-composer-main">
   <div className="post-channel-label"><PlatformMark provider={provider}/>{provider==='instagram'?<label className="compose-type-picker"><span className="sr-only">Jenis posting Instagram</span><select aria-label="Jenis posting Instagram" value={postType} disabled={locked} onChange={e=>changeType(e.target.value as typeof postType)}><option value="post">Post · Gambar / Carousel</option><option value="reel">Video · Reel</option><option value="story">Story · Gambar / Video</option><option value="trial" disabled>Trial Reel · belum tersedia</option></select></label>:<span className="compose-format">{provider==='facebook'&&active?.format==='video'?'REEL':'POST'} <span>· {active?.format==='video'?'Video':active?.format==='image'?'Gambar':'Teks'}</span></span>}<details className="compose-notes"><summary><Icon name="edit" size={12}/>Catatan</summary><label>Catatan internal<textarea aria-label="Catatan internal" disabled={locked} value={form.brief} onChange={e=>setForm(f=>({...f,brief:e.target.value}))} placeholder="Catatan untuk posting ini, tidak masuk caption" maxLength={10000}/></label></details></div>
   {provider==='instagram'&&postType==='post'&&<p className="compose-format-help">Jadwalkan gambar atau carousel sebagai Post. Untuk video, pilih Video · Reel atau tambahkan MP4 pada posting kosong.</p>}{provider==='instagram'&&postType==='reel'&&<label className="compose-placement"><input type="checkbox" disabled={locked} checked={active?.instagram?.share_to_feed??false} onChange={e=>update({instagram:{type:'reel',share_to_feed:e.target.checked}})}/>Bagikan Reel juga ke feed<span>{active?.instagram?.share_to_feed?'Reel + feed':'Reel · tidak ikut dibagikan ke feed'}</span></label>}{provider==='instagram'&&postType==='story'&&<p className="compose-format-help">Story untuk akun Business. Caption terpisah tidak dikirim; tambahkan teks langsung pada media. Kosongkan kolom caption sebelum menjadwalkan.</p>}<section className="post-compose-box">
    <label className="sr-only" htmlFor="post-caption">Caption {channelNames[provider]}</label><textarea ref={captionInput} id="post-caption" aria-label={`Caption ${channelNames[provider]}`} disabled={locked} value={active?.text??''} onChange={e=>update({text:e.target.value})} placeholder="Tulis caption postingmu…" maxLength={10000}/>
    <div className="post-attachments">{selected.map((image,index)=><div key={image.id} className="post-attached" title={image.filename}>{image.mime==='video/mp4'?<video src={`/api/v1/assets/${image.id}/file`} preload="metadata" muted aria-label={image.filename}/>:<img src={`/api/v1/assets/${image.id}/file`} alt={active?.alt_text||image.filename}/>}<button className="icon-button" aria-label={image.mime==='video/mp4'?'Lepaskan video dari posting':'Lepaskan gambar dari posting'} disabled={locked} onClick={()=>{const ids=active!.asset_ids.filter(id=>id!==image.id);update({asset_ids:ids,...(provider==='threads'?{format:ids.length>1?'carousel':ids.length?selected.find(a=>a.id===ids[0])?.mime==='video/mp4'?'video':'image':'text'}:provider==='facebook'?{format:'text'}:postType==='post'?{format:ids.length>1?'carousel':'image'}:{})});}}><Icon name="close" size={11}/></button>{selected.length>1&&<button type="button" className="attachment-move" disabled={locked||index===0} aria-label={`Pindahkan media ${index+1} ke kiri`} onClick={()=>{const ids=[...active!.asset_ids];[ids[index-1],ids[index]]=[ids[index],ids[index-1]];update({asset_ids:ids});}}><Icon name="back" size={12}/> {index+1}</button>}</div>)}</div>
    <div className="post-compose-toolbar"><div className="compose-tools">{<button type="button" disabled={locked} aria-label="Tambah media" title="Tambah media" aria-expanded={mediaOpen} onClick={()=>setMediaOpen(true)}><Icon name="image" size={17}/></button>}<div className="emoji-tool"><button type="button" disabled={locked} aria-label="Tambah emoji" title="Emoji" aria-expanded={emojiOpen} onClick={()=>setEmojiOpen(v=>!v)}><Icon name="smile" size={18}/></button>{emojiOpen&&<div className="emoji-picker" role="group" aria-label="Pilihan emoji">{['😊','✨','❤️','🙌','🔥','🎉','💡','📌'].map(emoji=><button type="button" key={emoji} aria-label={`Sisipkan ${emoji}`} onClick={()=>insert(emoji)}>{emoji}</button>)}</div>}</div><button type="button" disabled={locked} aria-label="Sisipkan hashtag" title="Hashtag" onClick={()=>insert('#')}><Icon name="hashtag" size={17}/></button><button type="button" disabled={locked} aria-label="Sisipkan tautan" title="Tautan" onClick={()=>insert('https://')}><Icon name="link" size={17}/></button></div><span className="caption-count">{Array.from(active?.text??'').length} / {provider==='threads'?500:provider==='instagram'?2200:5000}<PlatformMark provider={provider}/></span></div>
   </section>
   {mediaOpen&&<Dialog title="Tambahkan media" className="compose-media-dialog" onClose={()=>{if(!uploadBusy)setMediaOpen(false);}}><section className="post-media-panel">{provider==='instagram'&&postType==='post'&&<p className="field-help">MP4 pada posting kosong otomatis menjadi Reel. Gambar yang sudah dipilih tetap dipertahankan; Reel memakai satu video.</p>}<InlineMediaUpload brandId={brand.id} identity={identity} disabled={locked} onBusy={setUploadBusy} facebookReel={provider==='facebook'} mediaKind={postType==='reel'?'video':'any'} onUploaded={asset=>{setAssets(a=>[asset,...a.filter(x=>x.id!==asset.id)]);selectMedia(asset);}}/><details><summary>Pilih dari Media brand</summary><div className="post-media-library">{assets.filter(asset=>postType!=='reel'||asset.mime==='video/mp4').map(asset=><button key={asset.id} type="button" disabled={locked} aria-label={`Gunakan ${asset.filename}`} aria-pressed={active?.asset_ids.includes(asset.id)} onClick={()=>selectMedia(asset)}>{asset.mime==='video/mp4'?<video src={`/api/v1/assets/${asset.id}/file`} preload="none" muted onPointerEnter={event=>{event.currentTarget.preload='metadata';}}/>:<img src={`/api/v1/assets/${asset.id}/file`} alt=""/>}<span>{asset.filename}</span></button>)}{!assets.length&&<p>Belum ada media tersimpan.</p>}</div></details></section></Dialog>}
   {form.editorial_mode!=='direct'&&<details className="post-editorial-details"><summary>Detail editorial</summary><p>{form.title}</p><p>{form.brief}</p><p>{form.sources.length} sumber tersimpan. Profil dan sumber tetap dipakai pada konten editorial ini.</p>{!popup&&<Link href={`/app/content/${record?.id}`}>Buka editor editorial lengkap</Link>}</details>}
   <ComposerSchedule compact inlineAccount={isPopup} provider={provider} brand={brand} identity={identity}
    cancelHref={popup?undefined:calendarReturnUrl(provider,brand.id,entry.date,entry.view)}
    mediaOptions={(active?.format==='image'||active?.format==='carousel')&&active.asset_ids.length>0?<label className="post-alt-label">Deskripsi gambar (alt text)<input aria-label="Alt text gambar" disabled={locked} value={active.alt_text} maxLength={1000} onChange={e=>update({alt_text:e.target.value})} placeholder="Jelaskan isi gambar untuk pembaca…"/></label>:undefined}
    scheduleDisabled={!frozen&&(provider==='facebook'?active?.format!=='video'||!active.asset_ids.length:isPopup&&!active?.text.trim()&&!active?.asset_ids.length)}
    disabled={conflict||busy||uploadBusy||Boolean(pendingSave)} draftDisabled={conflict||frozen||busy||uploadBusy||scheduleBusy||!active?.text.trim()&&!active?.asset_ids.length}
    draftLabel={pendingSave?'Periksa draf':'Simpan draf'} signature={JSON.stringify(form)} recordId={record?.id}
    initialPlan={record?.revision.draft_plan?.provider===provider?record.revision.draft_plan:undefined}
    initialTime={record?.approvals.find(a=>a.provider===provider&&!a.invalidated_at)?.local_time??(entry.time||entry.date+'T09:00')}
    onFrozen={setFrozen} onBusy={setScheduleBusy} saveContent={persist} onSaveDraft={saveDraft} onScheduled={scheduled}/>
  </div><SocialPostPreview instagramType={provider==='instagram'?postType:undefined} media={selected.map(a=>({url:`/api/v1/assets/${a.id}/file`,video:a.mime==='video/mp4'}))} provider={provider} name={brand.name} text={active?.text??''} alt={active?.alt_text??''}/></div>
 </div>);
}
