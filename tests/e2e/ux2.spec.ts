import {test,expect,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import type {CalendarEntry,PublishingCalendar} from '../../packages/domain/publishing-calendar.js';

const output='.local/e2e/ux2';mkdirSync(output,{recursive:true});
async function login(page:Page){
  const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));
  await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
  const brands=(await (await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];
  return {a:brands.find(b=>b.name==='Brand A')!.id,b:brands.find(b=>b.name==='Brand B')!.id,count:brands.length};
}
function fixture(brand:string):PublishingCalendar{
  const entries:CalendarEntry[]=Array.from({length:36},(_,i)=>{const day=i<7?1:i-5;return {id:randomUUID(),brand_id:brand,content_id:randomUUID(),account_id:brand,account_name:'@akun_demo',provider:i%2?'instagram':'threads',is_mock:false,title:`DEMO · Rencana ${i+1}`,text:'Caption contoh yang panjang untuk memeriksa kartu ringkas. '.repeat(8),asset_id:null,scheduled_at:`2026-11-${String(day).padStart(2,'0')}T${String(2+i%6).padStart(2,'0')}:00:00.000Z`,local_time:`2026-11-${String(day).padStart(2,'0')}T09:00`,timezone:'Asia/Jakarta',delivery_id:randomUUID(),status:i===1?'needs_review':i===2?'published':'scheduled',reason:i===1?'result_unavailable':null,invalidated:false,paused:true,remote_id:i===2?'12345':null};});
  return {entries,truncated:false,timezone:'Asia/Jakarta',from:'2026-10-26',to:'2026-12-06'};
}
async function noOverflow(page:Page){expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);}

test('one active brand persists through reload/navigation; local pickers cannot select another brand; overview is explicit',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewportSize({width:1440,height:1000});const {a,b,count}=await login(page);
  await selectBrand(page,a);
  await expect(page.getByLabel('Brand aktif',{exact:true})).toHaveAttribute('data-brand-id',a);
  await page.getByLabel('Brand aktif',{exact:true}).click();await expect(page.getByRole('dialog',{name:'Pilih brand'})).not.toContainText('Ringkasan seluruh brand');await page.keyboard.press('Escape');
  let mutations=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
  await page.goto('/app/media');await expect(page.getByLabel('Brand pemilik media')).toHaveCount(0);await expect(page.locator('main select')).toHaveCount(0);
  await selectBrand(page,b);await expect(page.getByLabel('Brand aktif',{exact:true})).toHaveAttribute('data-brand-id',b);
  await page.reload();await expect(page.getByLabel('Brand aktif',{exact:true})).toHaveAttribute('data-brand-id',b);await expect(page.getByLabel('Brand pemilik media')).toHaveCount(0);
  await page.goto('/app/content/new');await expect(page.getByLabel('Brand tujuan')).toHaveCount(0);await expect(page.getByTestId('content-editor')).toContainText('Brand B');
  await page.goto('/app/accounts');await expect(page.getByLabel('Brand untuk koneksi',{exact:true})).toHaveCount(0);await expect(page.getByRole('heading',{level:1})).toContainText('Hubungkan');
  await page.goto('/app/overview');await expect(page.getByText('OVERVIEW SEMUA BRAND',{exact:true})).toBeVisible();await expect(page.locator('.brand-row')).toHaveCount(count);await expect(page.getByLabel('Brand aktif',{exact:true})).toHaveAttribute('data-brand-id',b);
  await page.goto('/app');await expect(page.locator('.brand-row')).toHaveCount(1);await expect(page.locator('.brand-row')).toContainText('Brand B');
  expect(mutations).toBe(0);expect(errors).toEqual([]);await noOverflow(page);
});

test('month/week calendar uses compact cards, day overflow, modal details, filters, errors and mobile agenda without mutations',async({page})=>{
  await page.setViewportSize({width:1440,height:1050});const {a}=await login(page);await selectBrand(page,a);
  const data=fixture(a);let fail=false,mutations=0;
  page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
  await page.route('**/api/v1/publishing-calendar?*',route=>route.fulfill(fail?{status:503,json:{error:{message:'Kalender fixture tidak tersedia.'}}}:{json:{calendar:data}}));
  await page.goto('/app/calendar');await page.getByLabel('Mulai tanggal',{exact:true}).fill('2026-11-01');
  await expect(page.getByRole('heading',{name:'November 2026',exact:false})).toBeVisible();
  const cell=page.locator('.calendar-cell').filter({has:page.locator('time[datetime="2026-11-01"]')});
  await expect(cell.locator('.calendar-chip')).toHaveCount(3);await expect(cell.getByRole('button',{name:/\+4 lainnya/})).toBeVisible();
  const opener=cell.locator('.calendar-chip').first();await opener.click();
  await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('dialog')).toContainText('Caption contoh yang panjang');await expect(page.getByRole('dialog')).toContainText('@akun_demo');
  await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(opener).toBeFocused();
  await cell.getByRole('button',{name:/\+4 lainnya/}).click();await expect(page.getByRole('dialog').locator('.calendar-chip')).toHaveCount(7);await page.getByRole('button',{name:'Tutup detail',exact:true}).click();
  await page.getByLabel('Platform',{exact:true}).selectOption('instagram');expect(await page.locator('.calendar-chip [aria-label="Threads"]').count()).toBe(0);
  await page.getByLabel('Status kalender',{exact:true}).selectOption('needs_review');await expect(page.locator('.month-grid .calendar-chip')).toHaveCount(1);await expect(page.locator('.month-grid .calendar-chip')).toContainText('Perlu pemeriksaan');
  await page.getByLabel('Status kalender',{exact:true}).selectOption('');await page.getByLabel('Platform',{exact:true}).selectOption('');
  await noOverflow(page);await page.screenshot({path:output+'/calendar-month-desktop.png',fullPage:true});
  await page.getByLabel('Tampilan',{exact:true}).selectOption('week');await expect(page.locator('.calendar-cell')).toHaveCount(7);
  await page.getByLabel('Tampilan',{exact:true}).selectOption('month');
  await page.getByRole('button',{name:'Gunakan tema terang'}).click();await page.screenshot({path:output+'/calendar-month-light.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});await noOverflow(page);await expect(page.locator('.month-grid')).not.toBeVisible();await expect(page.locator('.calendar-mobile-agenda')).toBeVisible();expect(await page.locator('.calendar-mobile-agenda .calendar-chip').count()).toBeLessThanOrEqual(21);await expect(page.getByRole('button',{name:'Pekan agenda berikutnya',exact:true})).toBeVisible();await page.screenshot({path:output+'/calendar-mobile-agenda.png',fullPage:true});
  await page.getByLabel('Cari konten',{exact:true}).fill('tidakada');await expect(page.getByText('Belum ada snapshot pada rentang ini.',{exact:true})).toBeVisible();
  fail=true;await page.getByRole('button',{name:'Muat ulang kalender'}).click();await expect(page.getByRole('alert')).toContainText('Kalender fixture tidak tersedia.');await expect(page.locator('.calendar-chip')).toHaveCount(0);
  fail=false;await page.getByRole('button',{name:'Coba lagi kalender'}).click();await page.getByLabel('Cari konten',{exact:true}).fill('');await expect(page.locator('.calendar-mobile-agenda .calendar-chip').first()).toBeVisible();expect(mutations).toBe(0);
});

test('switching brand discards stale calendar responses, protects unsaved forms and rejects foreign detail context',async({page})=>{
  const {a,b}=await login(page);await selectBrand(page,a);
  let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});let delayed=false;
  await page.route('**/api/v1/publishing-calendar?*',async route=>{const brand=new URL(route.request().url()).searchParams.get('brand_id')!;if(brand===a){delayed=true;await hold;}await route.fulfill({json:{calendar:brand===a?fixture(a):{...fixture(b),entries:[]}}});});
  await page.goto('/app/calendar');await expect.poll(()=>delayed).toBe(true);await selectBrand(page,b);await expect(page.getByText('Belum ada snapshot pada rentang ini.',{exact:true})).toBeVisible();release();await expect(page.locator('.calendar-chip')).toHaveCount(0);
  await page.goto('/app/content/new');await page.getByLabel('Judul konten',{exact:true}).fill('Perubahan yang belum disimpan');await selectBrand(page,a);await expect(page.getByRole('dialog')).toContainText('Perubahan formulir belum disimpan');await page.getByRole('button',{name:'Tetap di brand ini',exact:true}).click();await expect(page.getByLabel('Judul konten',{exact:true})).toHaveValue('Perubahan yang belum disimpan');await expect(page.getByLabel('Brand aktif',{exact:true})).toHaveAttribute('data-brand-id',b);
  await selectBrand(page,a);await page.getByRole('button',{name:'Tinggalkan perubahan dan pindah',exact:true}).click();await expect(page).toHaveURL(/\/app\/content$/);await expect(page.getByLabel('Brand aktif',{exact:true})).toHaveAttribute('data-brand-id',a);
  const csrf=(await (await page.request.get('/api/v1/me')).json()).csrfToken;
  const created=await page.request.post('/api/v1/brands/'+b+'/content',{headers:{origin:'http://127.0.0.1:4312','x-csrf-token':csrf,'idempotency-key':randomUUID()},data:{title:'FOREIGN TITLE MUST NOT RENDER',brief:'',profile_revision_id:null,sources:[],variants:[{provider:'threads',format:'text',text:'Private brand B',asset_ids:[],alt_text:''}]}});expect(created.status()).toBe(201);
  await page.goto('/app/content/'+(await created.json()).content.id);await expect(page.getByRole('heading',{name:'Konten ini berada di brand lain.',exact:true})).toBeVisible();await expect(page.getByText('FOREIGN TITLE MUST NOT RENDER',{exact:true})).toHaveCount(0);
});

test('brand preference falls back safely and switching waits for an in-flight save',async({page})=>{
  const {a,b}=await login(page);
  await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.startsWith('sosiolab-brand:'))localStorage.setItem(key,'00000000-0000-4000-8000-000000000000');});
  await page.reload();const chosen=page.getByLabel('Brand aktif',{exact:true});
  await expect(chosen).not.toHaveAttribute('data-brand-id','00000000-0000-4000-8000-000000000000');await expect(chosen).not.toHaveAttribute('data-brand-id','');
  await selectBrand(page,a);await page.goto('/app/media');
  let release!:()=>void,entered!:()=>void;const hold=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{entered=r;});
  await page.route(`**/api/v1/brands/${a}/assets`,async route=>{entered();await hold;await route.fulfill({status:503,json:{error:{message:'Penyimpanan fixture dihentikan.'}}});});
  await page.getByLabel('File gambar').setInputFiles({name:'demo.png',mimeType:'image/png',buffer:Buffer.from('fixture-only')});await page.getByLabel('Hak penggunaan dan sumber aset').fill('Fixture test; request ditahan dan tidak disimpan.');
  await page.getByRole('button',{name:'Unggah dan validasi',exact:true}).click();await ready;
  await selectBrand(page,b);await expect(chosen).toHaveAttribute('data-brand-id',a);await expect(page.getByRole('status')).toContainText('Tunggu penyimpanan');
  release();await expect(page.getByRole('alert')).toContainText('Penyimpanan fixture dihentikan.');
  await selectBrand(page,b);await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('button',{name:'Tetap di brand ini',exact:true}).click();await expect(chosen).toHaveAttribute('data-brand-id',a);
});
