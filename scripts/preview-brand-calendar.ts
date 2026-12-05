/** Isolated UI fixture viewer: no database, session, credentials, workers or provider network. Never used by production entrypoints. */
import Fastify from 'fastify';
import staticPlugin from '@fastify/static';
import {Temporal} from '@js-temporal/polyfill';
import {resolve} from 'node:path';
import type {Brand,Identity} from '../apps/web/client/types.js';
import type {CalendarEntry} from '../packages/domain/publishing-calendar.js';
import type {InstagramOperationsDTO} from '../packages/domain/instagram-operations.js';
import type {WorkspaceDashboard} from '../packages/domain/dashboard.js';

const app=Fastify({logger:false}), workspace='00000000-0000-4000-8000-000000000001';
const now=new Date().toISOString();
const demoExpiry=new Date(Date.now()+60*86400000).toISOString();
const brands:Brand[]=['Demo BotMoni','Demo Terbit'].map((name,i)=>({id:`00000000-0000-4000-8000-00000000001${i}`,workspace_id:workspace,name,slug:i?'demo-terbit':'demo-botmoni',description:'Data contoh tampilan lokal, tanpa akun atau jadwal produksi.',timezone:'Asia/Jakarta',color:i?'#df9c5c':'#a497ee',is_demo:true,publishing_paused:true,archived_at:null,version:1,created_at:now,updated_at:now}));
const first=Temporal.Now.plainDateISO('Asia/Jakarta').with({day:1});
const topics=['Kenali kebiasaan kecil','Cerita di balik produk','Satu ide untuk hari ini','Mulai dengan langkah sederhana','Catatan proses kreatif','Pertanyaan untuk komunitas'];
function entries(brand:Brand):CalendarEntry[]{return Array.from({length:36},(_,i)=>{
  const index=i<7?0:i-6,date=first.add({days:index}),provider=i%3===0?'instagram':'threads';
  return {id:`entry-${brand.slug}-${i}`,brand_id:brand.id,content_id:`content-${i}`,account_id:`account-${provider}`,account_name:brand.slug==='demo-botmoni'?'@botmoniai · contoh':'@terbitwebid · contoh',provider,is_mock:false,title:`${topics[i%topics.length]} · ${i+1}`,text:'Ini caption contoh untuk melihat kepadatan kalender SosioLab. Isi lengkap tetap terbaca ketika kamu memilih kartu.\n\nData ini tidak tersambung ke akun sosial atau jadwal produksi.',asset_id:provider==='instagram'?'preview-artwork':null,scheduled_at:date.toZonedDateTime({timeZone:brand.timezone,plainTime:`${String(9+i%5).padStart(2,'0')}:00`}).toInstant().toString(),local_time:`${date}T09:00`,timezone:brand.timezone,delivery_id:`delivery-${i}`,status:i===1?'needs_review':i===2?'published':'scheduled',reason:i===1?'result_unavailable':null,invalidated:false,paused:true,remote_id:i===2?'demo-result':null};
});}
const identity:Identity={user:{id:'00000000-0000-4000-8000-000000000002',email:'demo@example.invalid'},workspace:{id:workspace,name:'Preview UI · data contoh',timezone:'Asia/Jakarta'},csrfToken:'not-a-credential-preview-read-only',publishingPaused:true};
app.addHook('onRequest',async(_req,reply)=>{reply.header('Cache-Control','no-store');reply.header('X-SosioLab-Preview','fixture-only');});
await app.register(staticPlugin,{root:resolve('dist/client'),wildcard:true});
app.get('/health',()=>({ok:true,preview:true}));
app.get('/api/v1/me',()=>identity);
app.get('/api/v1/brands',()=>({brands}));
app.get<{Querystring:{brand_id?:string;days?:string}}>('/api/v1/dashboard/overview',(request,reply)=>{
 const q=request.query,days=Number(q.days??30),selected=brands.filter(b=>!q.brand_id||b.id===q.brand_id);
 if(!selected.length||![7,30,90].includes(days))return reply.code(404).send({error:{message:'Konteks demo tidak ditemukan.'}});
 const today=Temporal.Now.plainDateISO('Asia/Jakarta'),from=today.subtract({days:days-1}),all=selected.flatMap(entries);
 const published=(list:CalendarEntry[])=>list.filter(e=>e.status==='published'&&Temporal.Instant.from(e.scheduled_at).toZonedDateTimeISO('Asia/Jakarta').toPlainDate().toString()>=from.toString()&&Temporal.Instant.from(e.scheduled_at).toZonedDateTimeISO('Asia/Jakarta').toPlainDate().toString()<=today.toString()).length;
 const platforms=(['threads','instagram'] as const).map(provider=>{const list=all.filter(e=>e.provider===provider);return {provider,connected:selected.length,published:published(list),queued:list.filter(e=>e.status==='scheduled').length,attention:list.filter(e=>e.status==='needs_review').length};});
 const rows=(list:CalendarEntry[])=>list.slice(0,6).map(e=>({id:e.id,title:e.title,account_name:e.account_name,provider:e.provider as 'threads'|'instagram',status:e.status,scheduled_at:e.scheduled_at,reason:e.reason}));
 const overview:WorkspaceDashboard={checked_at:now,brand_id:q.brand_id??null,period_days:days,timezone:'Asia/Jakarta',from:from.toString(),to:today.toString(),
  totals:platforms.reduce((v,p)=>({connected:v.connected+p.connected,published:v.published+p.published,queued:v.queued+p.queued,attention:v.attention+p.attention}),{connected:0,published:0,queued:0,attention:0}),platforms,accounts:[],
  activity:Array.from({length:days},(_,i)=>{const day=from.add({days:i}).toString(),list=all.filter(e=>Temporal.Instant.from(e.scheduled_at).toZonedDateTimeISO('Asia/Jakarta').toPlainDate().toString()===day);return {day,scheduled:list.length,published:list.filter(e=>e.status==='published').length,attention:list.filter(e=>e.status==='needs_review').length};}),
  priorities:rows(all.filter(e=>e.status==='needs_review')),upcoming:rows(all.filter(e=>e.status==='scheduled'))};
 return {overview};
});
app.get('/api/v1/instagram-publishing/readiness',()=>({readiness:{available:true,runtime_enabled:false,format:'image',activation_required:true}}));
app.get('/api/v1/instagram-publishing/workspace',()=>({accounts:[],contents:[],deliveries:[],health:{controls:[],workers:[],counts:{}}}));
app.get<{Querystring:{brand_id:string}}>('/api/v1/instagram-publishing/operations',(request,reply)=>{
 const brand=brands.find(b=>b.id===request.query.brand_id);if(!brand)return reply.code(404).send({error:{message:'Brand demo tidak ditemukan.'}});
 const operations:InstagramOperationsDTO={brand_id:brand.id,checked_at:now,configured:true,runtime_enabled:false,infrastructure_ready:false,routine_permission_available:false,boot_status:'unverified',quota_status:'not_checked',
  checks:(['maintenance','backup','offsite','notification','disk','worker'] as const).map(code=>({code,ok:code!=='worker',checked_at:code==='worker'?null:now})),
  accounts:[{id:'preview-ig-'+brand.slug,display_name:(brand.slug==='demo-botmoni'?'@botmoniai':'@terbitwebid')+' · contoh',binding_version:1,paused:true,connection_ready:true,connection_state:'connected',connection_checked_at:now,token_expires_at:demoExpiry,missing_scopes:[],identity_check:null,quota:{usage:1,total:100,duration_seconds:86400,checked_at:now},pilot_gate_ready:false,pilot_valid_until:null,needs_review:0}]};
 return {operations};
});
app.get<{Querystring:{brand_id?:string}}>('/api/v1/dashboard',request=>{const selected=brands.filter(b=>!request.query.brand_id||b.id===request.query.brand_id);return {summary:{checked_at:now,connected_accounts:selected.length,published_deliveries:selected.length,queued_deliveries:selected.length*34,attention_deliveries:selected.length}};});
app.get<{Querystring:{brand_id:string;from:string;to:string;timezone:string}}>('/api/v1/publishing-calendar',(request,reply)=>{
  const q=request.query,brand=brands.find(b=>b.id===q.brand_id);if(!brand)return reply.code(404).send({error:{message:'Brand demo tidak ditemukan.'}});
  const visible=entries(brand).filter(e=>{const date=Temporal.Instant.from(e.scheduled_at).toZonedDateTimeISO(q.timezone||brand.timezone).toPlainDate().toString();return date>=q.from&&date<=q.to;});
  return {calendar:{entries:visible,truncated:false,timezone:q.timezone,from:q.from,to:q.to}};
});
app.get('/api/v1/assets/preview-artwork/file',(_request,reply)=>reply.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500" viewBox="0 0 400 500"><rect width="400" height="500" rx="25" fill="#eee9fb"/><circle cx="300" cy="110" r="90" fill="#ab9bf0"/><rect x="40" y="260" width="320" height="160" rx="20" fill="#29233d"/><text x="65" y="315" fill="white" font-size="24" font-family="sans-serif">Satu ide kecil.</text><text x="65" y="357" fill="#c8baef" font-size="16" font-family="sans-serif">Contoh tampilan media</text><text x="40" y="465" fill="#51446d" font-size="14" font-family="sans-serif">DEMO SOSIOLAB</text></svg>'));
app.get('/api/v1/assets',()=>({assets:[]}));app.get('/api/v1/content',()=>({contents:[]}));
app.all('/api/*',(_request,reply)=>reply.code(405).send({error:{message:'Preview tampilan saja. Penyimpanan, koneksi akun dan penerbitan tidak dijalankan.'}}));
app.get('/app',(_request,reply)=>reply.sendFile('index.html'));
app.get('/app/*',(_request,reply)=>reply.sendFile('index.html'));
await app.listen({host:'127.0.0.1',port:4315});
process.stdout.write('Preview fixture UI: http://127.0.0.1:4315/app/calendar (tanpa DB/provider/mutasi)\n');
for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>{void app.close().then(()=>process.exit(0));});
