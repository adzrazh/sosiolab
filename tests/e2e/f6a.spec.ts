import {test,expect,fixtureBrandId,type Page,selectBrand} from '../e2e-fixtures.js';
import {mkdirSync,readFileSync} from 'node:fs';
const output='.local/e2e/f6a';mkdirSync(output,{recursive:true});
async function proof(page:Page,name:string){await page.evaluate(()=>{(document.activeElement as HTMLElement|null)?.blur();window.scrollTo(0,0);});await page.screenshot({path:output+'/'+name,fullPage:true});}
async function login(page:Page){const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});}
const id='8901a6ba-dd88-4a71-8e2d-9f9e650155c6',candidateId='8901a6ba-dd88-4a71-8e2d-9f9e650155c7';
function record(brand:string,connected=false){const scopes=['pages_show_list','pages_read_engagement','pages_manage_posts'];return {id,brand_id:brand,provider:'facebook',state:connected?'connected':'awaiting_confirmation',account_id:connected?id:null,provider_account_id:connected?'10234567891234567':null,page_name:connected?'Page Contoh A · Demo':null,granted_scopes:connected?scopes:[],tasks:connected?['CREATE_CONTENT']:[],version:connected?3:2,publishing_paused:true,checked_at:connected?'2026-10-27T08:00:00Z':null,access_valid_until:connected?'2026-12-20T00:00:00Z':null,review_expires_at:connected?null:'2026-10-27T09:00:00Z',reason:null,candidates:connected?[]:[{id:candidateId,provider_account_id:'10234567891234567',page_name:'Page Contoh A · Demo',granted_scopes:scopes,missing_scopes:[],tasks:['CREATE_CONTENT'],can_create_content:true,access_valid_until:'2026-12-20T00:00:00Z'},{id:'8901a6ba-dd88-4a71-8e2d-9f9e650155c8',provider_account_id:'10234567891234568',page_name:'Page Tanpa Akses · Demo',granted_scopes:scopes,missing_scopes:[],tasks:['ANALYZE'],can_create_content:false,access_valid_until:'2026-12-20T00:00:00Z'}]};}
test('Facebook connection page is private, reachable from Accounts and honestly disabled by default',async({page,request})=>{
  const guest=await request.get('/app/accounts/facebook',{maxRedirects:0});expect(guest.status()).toBe(302);expect(guest.headers().location).toBe('/login');
  await login(page);await page.getByRole('navigation',{name:'Ruang konten',exact:true}).getByRole('link',{name:'Facebook',exact:true}).click();await page.getByRole('link',{name:'Pengaturan koneksi',exact:true}).click();await expect(page).toHaveURL(/\/app\/facebook\/settings$/);
  await expect(page.getByRole('heading',{name:'Hubungkan Facebook Page.',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Hubungkan Facebook Page',exact:true})).toBeDisabled();await expect(page.getByText('Koneksi Facebook belum dikonfigurasi.',{exact:false})).toBeVisible();await expect(page.getByRole('heading',{name:'Belum ada Facebook Page.',exact:true})).toBeVisible();
  await proof(page,'facebook-disabled-desktop.png');await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await proof(page,'facebook-disabled-mobile.png');
});
test('Page selection and review target only active brand; missing task disabled, dirty switch guarded, confirm paused',async({page})=>{
  await page.setViewportSize({width:1440,height:1000});let brand='',confirmed=false,requests=0;
  await page.route('**/api/v1/facebook/readiness',route=>route.fulfill({json:{readiness:{connection_ready:true,publishing_ready:false,reason:'Data contoh lokal untuk review Facebook Page.'}}}));
  await page.route('**/api/v1/facebook/connections*',async route=>{
    const filter=new URL(route.request().url()).searchParams.get('brand_id');
    if(filter&&!brand)brand=await fixtureBrandId(page);
    const item=record(brand,confirmed);
    if(!confirmed)item.candidates.push(...['Ruang Belajar','Kabar Komunitas','Cerita Harian','Studio Kreatif'].map((page_name,index)=>({
      ...item.candidates[0], id:`8901a6ba-dd88-4a71-8e2d-9f9e65015d0${index}`, provider_account_id:`1023456789123460${index}`,page_name,
    })));
    return route.fulfill({json:{connections:filter===brand&&brand?[item]:[]}});
  });
  await page.route(`**/api/v1/facebook/connections/${id}/confirm`,route=>{expect(route.request().postDataJSON()).toEqual({expected_version:2,candidate_id:candidateId,reviewed_identity:true});expect(route.request().headers()['x-csrf-token']).toBeTruthy();expect(route.request().headers()['idempotency-key']).toBeTruthy();requests++;confirmed=true;return route.fulfill({json:{connection:record(brand,true)}});});
  await login(page);await page.getByRole('button',{name:'Gunakan tema terang'}).click();await page.goto('/app/accounts/facebook');
  const radio=page.getByRole('radio',{name:/Page Contoh A/});await expect(radio).toBeVisible();await expect(page.getByRole('radio',{name:/Page Tanpa Akses/})).toBeDisabled();await expect(page.getByRole('button',{name:'Konfirmasi Facebook Page'})).toHaveCount(0);
  const search=page.getByRole('searchbox',{name:'Cari Facebook Page'});
  await expect(search).toHaveCSS('border-top-width','0px');
  await search.fill('Ruang Belajar');await expect(page.getByRole('radio',{name:/Ruang Belajar/})).toBeVisible();await expect(radio).toHaveCount(0);
  await search.fill('10234567891234567');await expect(radio).toBeVisible();await expect(page.getByRole('radio')).toHaveCount(1);
  await search.clear();await expect(page.getByRole('radio')).toHaveCount(6);
  await radio.check();expect((await radio.boundingBox())!.width).toBeLessThan(30);expect((await radio.locator('..').boundingBox())!.height).toBeLessThan(220);const confirm=page.getByRole('button',{name:'Konfirmasi Facebook Page',exact:true});await expect(confirm).toBeDisabled();await page.getByLabel('Saya sudah memeriksa nama, ID Page, dan brand tujuan.').check();await expect(confirm).toBeEnabled();
  await selectBrand(page,{label:'Brand B'});await expect(page.getByRole('dialog',{name:'Pindah brand?'})).toBeVisible();await page.getByRole('button',{name:'Tetap di brand ini',exact:true}).click();await expect(radio).toBeChecked();await proof(page,'facebook-review-desktop-fixture.png');
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);expect((await radio.boundingBox())!.width).toBeLessThan(30);expect((await radio.locator('..').boundingBox())!.height).toBeLessThan(220);await proof(page,'facebook-review-mobile-fixture.png');await confirm.click();await expect(page.getByText('Page dipasangkan ke brand ini. Penerbitan otomatis belum tersedia.',{exact:true})).toBeVisible();await expect(page.getByText('Terhubung',{exact:true})).toBeVisible();expect(requests).toBe(1);
  await expect(page.getByRole('heading',{name:'Page Contoh A · Demo',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Hubungkan Facebook Page',exact:true})).not.toBeVisible();
  await expect(page.getByText('10234567891234567',{exact:true})).not.toBeVisible();
  await proof(page,'facebook-connected-mobile-fixture.png');
  await page.setViewportSize({width:1440,height:1000});await proof(page,'facebook-connected-desktop-fixture.png');
  await expect(page.getByRole('button',{name:'Periksa akses Page',exact:true})).not.toBeVisible();
  await page.getByText('Kelola Page',{exact:true}).click();
  await expect(page.getByRole('button',{name:'Periksa akses Page',exact:true})).toBeVisible();
  await expect(page.getByText('10234567891234567',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Putuskan Facebook Page',exact:true})).toBeVisible();
  await selectBrand(page,{label:'Brand B'});await expect(page.getByRole('heading',{name:'Belum ada Facebook Page.',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Page Contoh A · Demo',exact:true})).toHaveCount(0);
});

test('portfolio setup is explicit and retries the latest failed login without treating failures as Pages',async({page})=>{
  await login(page);
  const brand=await fixtureBrandId(page),old='8901a6ba-dd88-4a71-8e2d-9f9e650155c9';
  const failed={...record(brand),state:'failed',reason:'no_pages',candidates:[],review_expires_at:null};
  await page.route('**/api/v1/facebook/readiness',r=>r.fulfill({json:{readiness:{connection_ready:true,publishing_ready:false,reason:'Login fixture tersedia.'}}}));
  await page.route('**/api/v1/facebook/connections?*',r=>r.fulfill({json:{connections:[failed,{...failed,id:old,reason:'authorization_denied'}]}}));
  const routePath=`/oauth/facebook/authorize/${old}`;
  await page.route(`**/api/v1/brands/${brand}/connections/facebook/oauth`,r=>{
    expect(r.request().postDataJSON()).toEqual({connection_id:id,business_portfolio:true});
    expect(r.request().headers()['x-csrf-token']).toBeTruthy();
    return r.fulfill({status:201,json:{redirect_path:routePath}});
  });
  await page.route(`**${routePath}`,r=>r.fulfill({contentType:'text/plain',body:'Meta login fixture'}));
  await page.goto('/app/facebook/settings');
  await expect(page.getByRole('heading',{name:'Belum ada Facebook Page.',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Pilih Facebook Page',exact:true})).toHaveCount(0);
  await expect(page.getByText('Riwayat login (2)',{exact:true})).toBeVisible();
  await expect(page.getByText('Login dibatalkan.',{exact:false})).not.toBeVisible();
  await page.getByRole('button',{name:'Hubungkan dari portofolio bisnis',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(routePath+'$'));
});
test('Facebook errors allow retry; late response cannot leak a previous brand Page',async({page})=>{
  let fail=true,firstBrand='',release!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/v1/facebook/connections*',async route=>{const brand=new URL(route.request().url()).searchParams.get('brand_id');if(fail)return route.fulfill({status:503,json:{error:{message:'Daftar Page uji belum tersedia.'}}});if(brand&&!firstBrand){firstBrand=brand;await wait;return route.fulfill({json:{connections:[record(brand,true)]}});}return route.fulfill({json:{connections:[]}});});
  await login(page);await page.goto('/app/accounts/facebook');await expect(page.getByRole('alert')).toContainText('Daftar Page uji belum tersedia.');fail=false;await page.getByRole('button',{name:'Muat data terbaru',exact:true}).click();await expect(page.getByText('Membaca koneksi Facebook…',{exact:true})).toBeVisible();await selectBrand(page,{label:'Brand B'});await expect(page.getByRole('heading',{name:'Belum ada Facebook Page.',exact:true})).toBeVisible();const response=page.waitForResponse(r=>r.url().includes(`brand_id=${firstBrand}`));release();await response;await expect(page.getByRole('heading',{name:'Page Contoh A · Demo',exact:true})).toHaveCount(0);
});
