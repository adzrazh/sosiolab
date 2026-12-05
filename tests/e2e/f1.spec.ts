import {test, expect, type Page,selectBrand} from '../e2e-fixtures.js';
import { readFileSync, mkdirSync } from 'node:fs';

// Preserve the committed F1 baseline; regression captures belong to this local run.
const output='.local/e2e/f1';
mkdirSync(output,{recursive:true});
async function login(page:Page) {
  const credentials=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};
  await page.goto('/login');
  await page.getByLabel('Email',{exact:true}).fill(credentials.email);
  await page.getByLabel('Password',{exact:true}).fill(credentials.password);
  await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('heading',{name:'Ringkasan brand',exact:true})).toBeVisible();
}
async function noOverflow(page:Page) {
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
}

test('public pages stay public, mark planned capabilities, render desktop/mobile and both themes',async({page,request})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:1440,height:1000});
  await page.goto('/');
  await expect(page.getByRole('heading',{level:1})).toContainText('Semua brand');
  await expect(page.getByText('Data fiktif untuk ilustrasi.')).toBeVisible();
  await page.getByRole('button',{name:'Instagram',exact:true}).click();
  await expect(page.getByText('Cerita kecil, perspektif yang baru.')).toBeVisible();
  await page.getByRole('button',{name:'Threads',exact:true}).click();
  await page.screenshot({path:`${output}/public-desktop-dark.png`,fullPage:true});
  await page.getByRole('button',{name:'Gunakan tema terang'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await page.screenshot({path:`${output}/public-desktop-light.png`,fullPage:true});
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await page.setViewportSize({width:390,height:844});
  await noOverflow(page);
  await page.screenshot({path:`${output}/public-mobile-light.png`,fullPage:true});
  for(const path of ['/features','/help','/privacy','/terms','/data-deletion','/contact','/login']) {
    await page.goto(path); await expect(page.locator('main')).toBeVisible(); await noOverflow(page);
  }
  const panel=await request.get('/app/brands',{maxRedirects:0});
  expect(panel.status()).toBe(302);expect(panel.headers().location).toBe('/login');
  const api=await request.get('/api/v1/brands');expect(api.status()).toBe(401);
  expect(await (await request.get('/')).text()).not.toContain('browser-test@example.invalid');
  expect(errors).toEqual([]);
});

test('owner CRUD persists, conflict preserves input, archive/restore and logout work',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:1440,height:1000});await login(page);
  await page.goto('/app/overview');await expect(page.locator('.brand-row')).toHaveCount(5);
  await page.screenshot({path:`${output}/admin-desktop-dark.png`,fullPage:true});
  await page.getByRole('button',{name:'Gunakan tema terang'}).click();
  await page.screenshot({path:`${output}/admin-desktop-light.png`,fullPage:true});
  await page.getByRole('link',{name:'Tambah brand',exact:true}).click();
  await page.reload();await expect(page.getByLabel('Nama brand')).toBeVisible();
  await page.getByLabel('Nama brand').fill('Brand uji UI');
  await page.getByLabel('Deskripsi',{exact:true}).fill('<img src=x onerror=alert(1)> Konteks uji UI.');
  await page.getByLabel('Zona waktu').fill('WIB');
  await page.getByRole('button',{name:'Simpan brand',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('IANA');
  await expect(page.getByLabel('Nama brand')).toHaveValue('Brand uji UI');
  await page.getByLabel('Zona waktu').fill('Asia/Makassar');
  await page.getByRole('button',{name:'Simpan brand',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Brand baru tersimpan');
  await page.getByRole('link',{name:'Ubah identitas',exact:true}).click();
  const editUrl=page.url();await page.reload();
  await expect(page.getByLabel('Zona waktu')).toHaveValue('Asia/Makassar');
  expect(await page.locator('img').count()).toBe(0);
  await page.getByLabel('Deskripsi',{exact:true}).fill('Deskripsi hasil edit yang tersimpan.');
  await page.getByRole('button',{name:'Simpan perubahan',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Perubahan brand tersimpan');
  await page.goto(editUrl);
  await page.getByRole('button',{name:'Arsipkan brand',exact:true}).click();
  await page.getByRole('button',{name:'Ya, arsipkan brand',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Brand diarsipkan');
  await expect(page.getByRole('link',{name:'Brand uji UI',exact:true})).toHaveCount(0);
  await page.getByLabel('Tampilkan arsip').check();
  await page.getByRole('link',{name:'Brand uji UI',exact:true}).click();
  await page.getByRole('button',{name:'Pulihkan brand',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Brand dipulihkan');
  // A second tab changes the same revision; this tab must retain its unsaved input.
  await page.goto(editUrl);
  const second=await page.context().newPage();await second.goto(editUrl);
  await second.getByLabel('Deskripsi',{exact:true}).fill('Perubahan dari tab kedua.');
  await second.getByRole('button',{name:'Simpan perubahan',exact:true}).click();
  await expect(second.getByRole('status')).toContainText('Perubahan brand tersimpan');
  await page.getByLabel('Deskripsi',{exact:true}).fill('Input lokal tetap ada saat konflik.');
  await page.getByRole('button',{name:'Simpan perubahan',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('berubah');
  await expect(page.getByLabel('Deskripsi',{exact:true})).toHaveValue('Input lokal tetap ada saat konflik.');
  await second.close();
  await page.goto('/app/accounts');await expect(page.getByText('Simulasi tersedia',{exact:true}).first()).toBeVisible();await page.reload();
  await page.goto('/app/automation');await expect(page.getByRole('heading',{name:'Autonomous bounded'})).toBeVisible();await page.reload();
  await page.getByRole('button',{name:'Keluar dari ruang kerja'}).click();
  await expect(page).toHaveURL(/\/login$/);await page.goto('/app');await expect(page).toHaveURL(/\/login$/);
  expect(errors).toEqual([]);
});

test('390px navigation, keyboard, filtering, loading/error recovery and empty state',async({page})=>{
  await page.setViewportSize({width:390,height:844});await login(page);await noOverflow(page);
  await page.screenshot({path:`${output}/admin-mobile-dark.png`,fullPage:true});
  await selectBrand(page,{label:'Brand C'});
  await expect(page.locator('.brand-row')).toHaveCount(1);
  await page.getByRole('button',{name:'Buka navigasi'}).click();
  await expect(page.getByRole('link',{name:'Profil brand',exact:true})).toBeVisible();
  const dialog=page.getByRole('dialog',{name:'Navigasi ruang kerja'});
  await dialog.getByRole('button',{name:'Keluar dari ruang kerja'}).focus();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('link',{name:'SosioLab ringkasan'})).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button',{name:'Keluar dari ruang kerja'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'Buka navigasi'})).toBeFocused();
  await page.getByRole('button',{name:'Buka navigasi'}).click();
  await page.getByRole('link',{name:'Profil brand',exact:true}).click();
  await expect(page.getByRole('heading',{level:1})).toHaveText('Brand C');
  await expect(page.locator('.brand-card')).toHaveCount(0);
  await noOverflow(page);
  await selectBrand(page,{label:'Brand A'});
  await page.goto('/app/brands/manage');
  await expect(page.getByRole('heading',{level:1})).toHaveText('Kelola seluruh brand');
  await page.getByLabel('Cari brand').fill('tidak-ada-brand-ini');
  await expect(page.getByRole('heading',{name:'Tidak ada brand yang cocok.'})).toBeVisible();
  await page.getByLabel('Cari brand').fill('');
  await page.screenshot({path:`${output}/brands-mobile-dark.png`,fullPage:true});
  await page.route('**/api/v1/brands?include_archived=true',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'test_unavailable',message:'Data lokal sedang tidak tersedia.'}})}));
  await page.reload();await expect(page.getByRole('alert')).toContainText('Data lokal sedang tidak tersedia');
  await page.unroute('**/api/v1/brands?include_archived=true');
  await page.getByRole('button',{name:'Coba lagi'}).click();await expect(page.locator('.brand-card')).toHaveCount(6);
  await page.route('**/api/v1/brands?include_archived=true',route=>route.fulfill({status:200,contentType:'application/json',body:'{"brands":[]}'}));
  await page.reload();await expect(page.getByRole('heading',{name:'Brand pertamamu dimulai di sini.'})).toBeVisible();
  await noOverflow(page);
  await page.unroute('**/api/v1/brands?include_archived=true');
});
