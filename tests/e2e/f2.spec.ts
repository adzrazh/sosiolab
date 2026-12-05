import {test, expect, type Page,selectBrand} from '../e2e-fixtures.js';
import { readFileSync, mkdirSync } from 'node:fs';
import sharp from 'sharp';
import { Temporal } from '@js-temporal/polyfill';

mkdirSync('.local/e2e/f2',{recursive:true});
const day=Temporal.Now.plainDateISO('Asia/Jakarta');
const planDay=day.add({days:1}).toString();
async function login(page:Page){
  const user=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};
  await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(user.email);await page.getByLabel('Password',{exact:true}).fill(user.password);
  await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});
}
async function brandA(page:Page){
  const result=await page.request.get('/api/v1/brands');
  const brands=(await result.json()).brands as {id:string;name:string}[];
  return brands.find(brand=>brand.name==='Brand A')!.id;
}
async function noOverflow(page:Page){expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);}
async function capture(page:Page,path:string){
  await page.evaluate(()=>{(document.activeElement as HTMLElement|null)?.blur();window.scrollTo(0,0);});
  await page.screenshot({path,fullPage:true});
}
async function createTarget(page:Page,name:string){
  await page.getByText('Tambahkan target simulasi',{exact:true}).click();
  await page.getByLabel('Nama target simulasi').fill(name);
  await page.getByRole('button',{name:'Buat target simulasi',exact:true}).click();
  await expect(page.getByLabel('Target akun simulasi')).not.toHaveValue('');
}
async function approve(page:Page,time:string){
  const jpeg=page.getByRole('button',{name:'Siapkan JPEG untuk review',exact:true});
  if(await jpeg.isVisible()){
    await page.getByRole('checkbox',{name:'Pilih latar untuk transparansi',exact:true}).check();
    await jpeg.click();await expect(page.getByRole('img',{name:'JPEG final untuk snapshot Instagram',exact:true})).toBeVisible();
  }
  await page.getByLabel('Waktu rencana lokal').fill(`${planDay}T${time}`);
  await page.getByLabel('Zona waktu rencana').fill('Asia/Jakarta');
  await page.getByRole('checkbox',{name:/Saya meninjau revisi/}).check();
  await page.getByRole('button',{name:'Setujui snapshot simulasi',exact:true}).click();
  await expect(page.getByText('Snapshot disetujui dan tersimpan.',{exact:false})).toBeVisible();
}

test('profile, private image, variant preview, owner snapshot and calendar work end-to-end',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:1440,height:1100});await login(page);
  const brand=await brandA(page);
  await page.goto(`/app/brands/${brand}/profile`);
  await expect(page.getByTestId('profile-editor')).toBeVisible();
  await page.getByLabel('Deskripsi produk',{exact:true}).fill('Brand fiktif untuk pengujian editorial lokal.');
  await page.getByLabel('Audiens utama',{exact:true}).fill('Operator kreatif yang mengatur banyak brand.');
  await page.getByLabel('Suara dan gaya bahasa',{exact:true}).fill('Hangat, ringkas dan konkret.');
  await page.getByLabel('Pilar konten',{exact:true}).fill('Ide kreatif\nCerita proses');
  await page.getByRole('button',{name:'Simpan versi profil',exact:true}).click();
  await expect(page.getByText('Profil versi 1 tersimpan.',{exact:false})).toBeVisible();
  await page.reload();await expect(page.getByLabel('Audiens utama')).toHaveValue('Operator kreatif yang mengatur banyak brand.');
  await capture(page,'.local/e2e/f2/profile-desktop-dark.png');
  await page.goto('/app/media');
  await selectBrand(page,brand);
  const image=await sharp({create:{width:960,height:720,channels:4,background:'#d7ccff'}}).png().toBuffer();
  await page.getByLabel('File gambar').setInputFiles({name:'editorial-ui-demo.png',mimeType:'image/png',buffer:image});
  await page.getByLabel('Hak penggunaan dan sumber aset').fill('Fixture gambar dibuat lokal untuk uji; tidak ada foto atau aset pihak ketiga.');
  await page.getByRole('button',{name:'Unggah dan validasi',exact:true}).click();
  await expect(page.getByRole('heading',{name:'editorial-ui-demo.png',exact:true})).toBeVisible();
  await expect(page.getByRole('img',{name:'editorial-ui-demo.png',exact:true})).toBeVisible();
  await capture(page,'.local/e2e/f2/media-desktop-dark.png');
  await page.goto('/app/content/new');
  await selectBrand(page,brand);
  await expect(page.getByLabel('Versi profil yang dipakai')).not.toHaveValue('');
  await page.getByLabel('Judul konten',{exact:true}).fill('DEMO UI · Cerita di balik ide');
  await page.getByLabel('Brief dan tujuan').fill('Menguji alur editorial dengan sumber, varian dan approval lokal.');
  await page.getByRole('button',{name:'Tambah sumber',exact:true}).click();
  await page.getByLabel('URL sumber 1').fill('https://example.org/');
  await page.getByLabel('Catatan bukti 1').fill('Referensi fiktif pengujian; konten tidak memuat klaim produk nyata.');
  await page.getByLabel('Diperiksa pada 1').fill(day.toString());
  await page.getByLabel('Teks Threads',{exact:true}).fill('Mulai dari satu ide kecil. Catat, kembangkan, lalu tinjau sebelum dibagikan.');
  await page.locator('.provider-choices').getByRole('checkbox',{name:'Instagram',exact:true}).check();
  await page.getByRole('tab',{name:'Instagram',exact:true}).click();
  await page.getByLabel('Teks Instagram',{exact:true}).fill('Cerita kecil yang berarti.\n\nData contoh alur lokal SosioLab.');
  await page.getByRole('radio').check();
  await page.getByLabel('Alt text gambar').fill('Bidang warna ungu muda sebagai gambar contoh pengujian.');
  await page.getByRole('button',{name:'Simpan draf',exact:true}).click();
  await expect(page).toHaveURL(/\/app\/content\/[0-9a-f-]+$/);
  await expect(page.getByRole('heading',{level:1})).toHaveText('DEMO UI · Cerita di balik ide');
  await page.getByLabel('Kanal yang ditinjau').selectOption('instagram');
  await createTarget(page,'Brand A Instagram · mock UI');
  await approve(page,'08:00');
  await page.getByRole('tab',{name:'Instagram',exact:true}).click();
  await capture(page,'.local/e2e/f2/editor-desktop-dark.png');
  const contentUrl=page.url();
  await page.goto('/app/calendar');
  await expect(page.locator('.month-grid .calendar-chip').filter({hasText:'DEMO UI · Cerita di balik ide'})).toHaveCount(1);
  await expect(page.locator('.month-grid .calendar-chip').filter({hasText:'Disetujui · belum dijadwalkan'})).toHaveCount(1);
  await capture(page,'.local/e2e/f2/calendar-desktop-dark.png');
  // A text edit creates another immutable revision and invalidates the prior owner snapshot.
  await page.goto(contentUrl);
  await page.getByLabel('Teks Threads',{exact:true}).fill('Versi baru: ide kecil tetap perlu konteks brand yang tepat.');
  await page.getByRole('button',{name:'Simpan revisi baru',exact:true}).click();
  await expect(page.getByText('Perlu review ulang',{exact:true})).toBeVisible();
  await page.reload();await expect(page.getByLabel('Teks Threads')).toHaveValue('Versi baru: ide kecil tetap perlu konteks brand yang tepat.');
  await page.goto('/app/calendar');await expect(page.locator('.month-grid .calendar-chip').filter({hasText:'Perlu review ulang'})).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('F2 mobile preserves brand scope, protects image bytes and retains validation input',async({page,request})=>{
  await page.setViewportSize({width:390,height:844});await login(page);
  const brand=await brandA(page);
  await page.goto('/app/content');await noOverflow(page);
  await page.getByRole('link',{name:'DEMO UI · Cerita di balik ide',exact:true}).click();
  await page.getByRole('tab',{name:'Instagram',exact:true}).click();await noOverflow(page);
  await capture(page,'.local/e2e/f2/editor-mobile-dark.png');
  await page.goto('/app/media');await noOverflow(page);
  await capture(page,'.local/e2e/f2/media-mobile-dark.png');
  const assets=(await (await page.request.get(`/api/v1/assets?brand_id=${brand}`)).json()).assets as {id:string}[];
  const hidden=await request.get(`/api/v1/assets/${assets[0].id}/file`);expect(hidden.status()).toBe(401);
  const brands=(await (await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];
  await selectBrand(page,brands.find(b=>b.name==='Brand B')!.id);
  await expect(page.getByRole('heading',{name:'Belum ada media di library ini.'})).toBeVisible();
  await selectBrand(page,{label:'Brand A'});
  await page.goto('/app/content/new');await selectBrand(page,brand);
  await page.getByLabel('Judul konten').fill('Input sumber salah tetap dipertahankan');
  await page.getByLabel('Teks Threads').fill('Teks contoh lokal.');
  await page.getByRole('button',{name:'Tambah sumber',exact:true}).click();
  await page.getByLabel('URL sumber 1').fill('https://example.org/?access_token=forbidden-fixture');
  await page.getByRole('button',{name:'Simpan draf',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('credential');
  await expect(page.getByLabel('Judul konten')).toHaveValue('Input sumber salah tetap dipertahankan');
  await page.goto(`/app/brands/${brand}/profile`);await noOverflow(page);
  await page.goto('/app/calendar');await noOverflow(page);
  await capture(page,'.local/e2e/f2/calendar-mobile-dark.png');
});

test('editor navigation resets new draft and delayed brand response cannot replace current filter',async({page})=>{
  await login(page);const brand=await brandA(page);
  await page.goto('/app/content/new');await selectBrand(page,brand);
  await page.getByLabel('Judul konten').fill('DEMO UI · Isolasi editor baru');
  await page.getByRole('button',{name:'Simpan draf',exact:true}).click();
  await expect(page).toHaveURL(/\/app\/content\/[0-9a-f-]+$/);
  await page.getByRole('checkbox',{name:'Simpan otomatis',exact:true}).check();
  await page.getByLabel('Teks Threads',{exact:true}).fill('Perubahan autosave dikonfirmasi oleh server, bukan hanya memori browser.');
  await expect(page.getByTestId('autosave-status')).toContainText(/Tersimpan otomatis.*revisi 2.*server/);
  await page.reload();
  await expect(page.getByLabel('Teks Threads',{exact:true})).toHaveValue('Perubahan autosave dikonfirmasi oleh server, bukan hanya memori browser.');
  await page.goBack();await expect(page).toHaveURL(/\/app\/content\/new$/);
  await expect(page.getByLabel('Judul konten')).toHaveValue('');
  await expect(page.getByRole('button',{name:'Simpan draf',exact:true})).toBeVisible();
  const brands=(await(await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];
  const other=brands.find(b=>b.name==='Brand B')!.id;
  const data=await(await page.request.get(`/api/v1/assets?brand_id=${brand}`)).json();
  let release:()=>void=()=>{};let signal:()=>void=()=>{};
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const intercepted=new Promise<void>(resolve=>{signal=resolve;});
  await page.route(`**/api/v1/assets?brand_id=${brand}`,async route=>{signal();await gate;await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)}).catch(()=>undefined);});
  await page.goto('/app/media');
  await selectBrand(page,brand);await intercepted;
  await selectBrand(page,other);
  await expect(page.getByRole('heading',{name:'Belum ada media di library ini.'})).toBeVisible();
  const response=page.waitForResponse(response=>response.url().endsWith(`/api/v1/assets?brand_id=${brand}`));
  release();await response;
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(page.getByRole('heading',{name:'Belum ada media di library ini.'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'editorial-ui-demo.png',exact:true})).toHaveCount(0);
});
