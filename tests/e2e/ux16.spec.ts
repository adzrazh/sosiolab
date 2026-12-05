import {test,expect,selectBrand,type Page} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const out='.local/e2e/ux16';mkdirSync(out,{recursive:true});
async function login(page:Page){const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});const a=(await page.getByLabel('Brand aktif',{exact:true}).getAttribute('data-brand-id'))!,brands=(await(await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];return {a,b:brands.find(b=>b.name==='Brand B')!.id};}
const id='11111111-1111-4111-8111-111111111111';
function record(brand:string,state='connected'){return {id,brand_id:brand,provider:'instagram',state,account_id:state==='connected'?id:null,provider_account_id:state==='connected'?'17841405793187219':null,username:state==='connected'?'actual_fixture_ig':null,account_type:state==='connected'?'BUSINESS':null,granted_scopes:[],missing_scopes:[],token_expires_at:'2099-01-01T00:00:00Z',version:2,publishing_paused:true,checked_at:new Date().toISOString(),reason:null,candidate:state==='awaiting_confirmation'?{username:'actual_fixture_ig',account_type:'BUSINESS',granted_scopes:[],missing_scopes:[],provider_account_id:'17841405793187219',token_expires_at:'2099-01-01T00:00:00Z'}:null};}

test('real empty local channels show examples and connect invitation, never calendar/list/composer; no writes',async({page})=>{
 await login(page);let writes=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes++;});
 for(const [provider,label] of [['threads','Threads'],['instagram','Instagram'],['facebook','Facebook']]){await page.goto(`/app/${provider}`);await expect(page.getByRole('region',{name:`Mulai dengan ${label}`})).toBeVisible();await expect(page.getByRole('heading',{name:'Kalender penerbitan',exact:true})).toHaveCount(0);await expect(page.getByRole('navigation',{name:`Ruang ${label}`,exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Hubungkan '+label,exact:true})).toBeDisabled();await expect(page.locator(`.sidebar-nav a[href="/app/${provider}"] .channel-sidebar-status`)).toHaveAttribute('data-state','empty');}
 await expect(page.getByText('Penjadwalan otomatis Facebook belum tersedia.',{exact:false})).toBeVisible();await page.setViewportSize({width:1366,height:900});await page.screenshot({path:out+'/facebook-disconnected-desktop.png',fullPage:true});
 for(const suffix of ['list','content','content/new',`content/${randomUUID()}`]){await page.goto('/app/instagram/'+suffix);await expect(page.getByRole('region',{name:'Mulai dengan Instagram'})).toBeVisible();await expect(page.getByLabel('Caption Instagram',{exact:true})).toHaveCount(0);}
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:out+'/instagram-disconnected-mobile.png',fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);expect(writes).toBe(0);
});

test('paused real account opens management and shows identity; simulations and wrong-brand records never unlock a channel',async({page})=>{
 const {a,b}=await login(page);let brand=a;await page.route('**/api/v1/instagram/connections?*',r=>{const q=new URL(r.request().url()).searchParams.get('brand_id')!;brand||=q;return r.fulfill({json:{connections:[record(brand)]}});});await page.route('**/api/v1/connections?*',r=>r.fulfill({json:{connections:[{...record(new URL(r.request().url()).searchParams.get('brand_id')!),provider:'threads',mode:'simulation',is_mock:true}]}}));
 await page.goto('/app/instagram');await expect(page.getByRole('heading',{name:'Kalender penerbitan',exact:true})).toBeVisible();const nav=page.getByRole('navigation',{name:'Ruang konten',exact:true});await expect(nav.getByRole('link',{name:'Instagram',exact:true})).toContainText('@actual_fixture_ig');await expect(page.locator('.channel-workspace-heading')).toContainText('@actual_fixture_ig');await page.screenshot({path:out+'/instagram-connected-desktop.png',fullPage:true});
 await page.goto('/app/threads');await expect(page.getByRole('region',{name:'Mulai dengan Threads'})).toBeVisible();await page.goto('/app/instagram');await selectBrand(page,b);await expect(page.getByRole('region',{name:'Mulai dengan Instagram'})).toBeVisible();await expect(nav).not.toContainText('@actual_fixture_ig');
});

test('delayed previous-brand identity cannot replace empty new brand; read failure is distinct and retry recovers',async({page})=>{
 const {a,b}=await login(page);let first=a,release:(()=>void)|undefined,fail=false;await page.route('**/api/v1/instagram/connections?*',async r=>{const q=new URL(r.request().url()).searchParams.get('brand_id')!;first||=q;if(q===first)await new Promise<void>(resolve=>{release=resolve;});if(fail)return r.fulfill({status:503,json:{error:{message:'Fixture read unavailable'}}});await r.fulfill({json:{connections:q===first?[record(first)]:[]}});});await page.goto('/app/instagram');await expect(page.getByRole('heading',{name:'Memeriksa koneksi Instagram…'})).toBeVisible();await selectBrand(page,b);await expect(page.getByRole('region',{name:'Mulai dengan Instagram'})).toBeVisible();release?.();await expect(page.getByRole('navigation',{name:'Ruang konten',exact:true})).not.toContainText('@actual_fixture_ig');
 fail=true;await page.reload();await expect(page.getByRole('heading',{name:'Koneksi Instagram belum dapat diperiksa.'})).toBeVisible();await expect(page.locator('.sidebar-nav a[href="/app/instagram"] .channel-sidebar-status')).toHaveAttribute('data-state','error');fail=false;await page.getByRole('button',{name:'Periksa koneksi lagi',exact:true}).click();await expect(page.getByRole('region',{name:'Mulai dengan Instagram'})).toBeVisible();
});

test('connect invitation uses exact brand, CSRF and stable key, blocks brand switch while pending and only follows validated local OAuth',async({page})=>{
 await page.route('**/api/v1/instagram/readiness',r=>r.fulfill({json:{readiness:{connection_ready:true}}}));const {a,b}=await login(page);let release:(()=>void)|undefined,invalid=true;const keys:string[]=[];const flow=randomUUID();await page.route(`**/api/v1/brands/${a}/connections/instagram/oauth`,async r=>{expect(r.request().headers()['x-csrf-token']).toBeTruthy();expect(r.request().postDataJSON()).toEqual({});keys.push(r.request().headers()['idempotency-key']);await new Promise<void>(done=>{release=done;});await r.fulfill({json:{redirect_path:invalid?'https://example.invalid/':'/oauth/instagram/authorize/'+flow}});});await page.route('**/oauth/instagram/authorize/'+flow,r=>r.fulfill({contentType:'text/html',body:'<h1>Fixture OAuth handoff</h1>'}));
 await page.goto('/app/instagram');await page.getByRole('button',{name:'Hubungkan Instagram',exact:true}).click();await expect.poll(()=>Boolean(release)).toBe(true);await selectBrand(page,b);await expect(page.getByRole('status').filter({hasText:'Tunggu'})).toBeVisible();release?.();await expect(page.getByRole('alert')).toContainText('Arah login belum dapat diverifikasi');invalid=false;await page.getByRole('button',{name:'Hubungkan Instagram',exact:true}).click();await expect.poll(()=>keys.length).toBe(2);release?.();await expect(page.getByRole('heading',{name:'Fixture OAuth handoff'})).toBeVisible();expect(keys).toHaveLength(2);expect(keys[0]).toBe(keys[1]);
});

test('confirmation and disconnect refresh sidebar and channel gate immediately without changing publishing pause',async({page})=>{
 let brand='',state='awaiting_confirmation';await page.route('**/api/v1/instagram/readiness',r=>r.fulfill({json:{readiness:{connection_ready:true}}}));await page.route('**/api/v1/instagram/connections?*',r=>{brand=new URL(r.request().url()).searchParams.get('brand_id')!;return r.fulfill({json:{connections:[record(brand,state)]}});});await page.route(`**/api/v1/instagram/connections/${id}/*`,r=>{state=r.request().url().endsWith('/confirm')?'connected':'disconnected';return r.fulfill({json:{connection:record(brand,state)}});});await login(page);await page.goto('/app/instagram');await expect(page.getByRole('link',{name:'Lanjutkan pemeriksaan akun',exact:true})).toBeVisible();await page.getByRole('link',{name:'Lanjutkan pemeriksaan akun',exact:true}).click();await page.getByRole('checkbox',{name:'Saya sudah memeriksa username, tipe akun dan brand ini.'}).check();await page.getByRole('button',{name:'Konfirmasi akun Instagram',exact:true}).click();await expect(page.locator('.sidebar-nav a[href="/app/instagram"] .channel-sidebar-status')).toHaveAttribute('data-state','connected');await expect(page.getByText('Akun Instagram tersimpan. Penerbitan tetap dijeda.',{exact:true})).toBeVisible();await page.getByText('Kelola akun',{exact:true}).click();await page.getByRole('button',{name:'Putuskan Instagram',exact:true}).click();await page.getByRole('button',{name:'Ya, putuskan Instagram',exact:true}).click();await expect(page.locator('.sidebar-nav a[href="/app/instagram"] .channel-sidebar-status')).toHaveAttribute('data-state','empty');await page.getByRole('navigation',{name:'Ruang Instagram',exact:true}).getByRole('link',{name:'Ringkasan',exact:true}).click();await expect(page.getByRole('region',{name:'Mulai dengan Instagram'})).toBeVisible();
});

test('expired or incomplete access is reconnect, not disconnected or a connected workspace',async({page})=>{
 let invalid:'expiry'|'scope'='expiry';await page.route('**/api/v1/instagram/connections?*',r=>r.fulfill({json:{connections:[{...record(new URL(r.request().url()).searchParams.get('brand_id')!),...invalid==='expiry'?{token_expires_at:'2000-01-01T00:00:00Z'}:{missing_scopes:['instagram_business_content_publish']}}]}}));await login(page);await page.goto('/app/instagram');await expect(page.getByRole('link',{name:'Sambungkan ulang Instagram',exact:true})).toBeVisible();await expect(page.locator('.sidebar-nav a[href="/app/instagram"] .channel-sidebar-status')).toHaveAttribute('data-state','reconnect');invalid='scope';await page.reload();await expect(page.getByRole('link',{name:'Sambungkan ulang Instagram',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Kalender penerbitan',exact:true})).toHaveCount(0);
});

test('operator host hides simulator routes, controls and calendar entries while keeping real posts',async({page,baseURL})=>{
 const {a}=await login(page);
 const operatorOrigin='https://operator.sosiolab.test';
 await page.route(operatorOrigin+'/**',async route=>{
  const url=new URL(route.request().url());
  expect(route.request().method()).toBe('GET');
  if(url.pathname==='/api/v1/connections')return route.fulfill({json:{connections:[{...record(a),provider:'threads',username:'operator_fixture',is_mock:false,mode:'live'}]}});
  if(url.pathname==='/api/v1/connections/readiness')return route.fulfill({json:{readiness:{live_ready:true,simulation_ready:true}}});
  if(url.pathname==='/api/v1/publishing-calendar'){
   const from=url.searchParams.get('from')!,to=url.searchParams.get('to')!;
   const post={id:randomUUID(),brand_id:a,content_id:randomUUID(),account_id:id,account_name:'@operator_fixture',
    provider:'threads',is_mock:false,title:'Posting nyata fixture',text:'Caption fixture',asset_id:null,scheduled_at:from+'T02:00:00Z',
    local_time:from+'T09:00',timezone:'Asia/Jakarta',delivery_id:randomUUID(),status:'scheduled',reason:null,invalidated:false,paused:false,remote_id:null};
   return route.fulfill({json:{calendar:{entries:[post,{...post,id:randomUUID(),is_mock:true,title:'Posting simulasi fixture'}],from,to,timezone:'Asia/Jakarta',truncated:false}}});
  }
  const fixture=await page.request.get(new URL(url.pathname+url.search,baseURL).href);
  await route.fulfill({response:fixture});
 });
 await page.goto(operatorOrigin+'/app/threads/settings');
 await expect(page.getByRole('heading',{name:'@operator_fixture',exact:true})).toBeVisible();
 await page.getByText('Tambah akun dan opsi lain',{exact:true}).click();
 await expect(page.getByRole('link',{name:'Jeda posting dan periksa hasil',exact:true})).toBeVisible();
 await expect(page.getByText('Simulasi koneksi Threads',{exact:true})).toHaveCount(0);
 await page.goto(operatorOrigin+'/app/threads/list');
 await expect(page.getByRole('button',{name:'Buka detail Posting nyata fixture',exact:true})).toBeVisible();
 await expect(page.getByText('Posting simulasi fixture',{exact:true})).toHaveCount(0);
 for(const path of ['/app/operations','/app/publications','/app/publications/'+id]){
  await page.goto(operatorOrigin+path);
  await expect(page).toHaveURL(operatorOrigin+'/app');
 }
});
