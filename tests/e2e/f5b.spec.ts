import {test,expect,fixtureBrandId,type Page,selectBrand} from '../e2e-fixtures.js';
import {mkdirSync,readFileSync} from 'node:fs';
const output='.local/e2e/f5b';mkdirSync(output,{recursive:true});
async function proof(page:Page,name:string){await page.evaluate(()=>{(document.activeElement as HTMLElement|null)?.blur();window.scrollTo(0,0);});await page.screenshot({path:output+'/'+name,fullPage:true});}
async function login(page:Page){const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});}
const id='8901a6ba-dd88-4a71-8e2d-9f9e650155c6';
function record(brand:string,state='awaiting_confirmation'){
 const identity={provider_account_id:'17841405793187219',username:'contoh_ig_demo',account_type:'BUSINESS',granted_scopes:['instagram_business_basic','instagram_business_content_publish'],missing_scopes:[],token_expires_at:'2026-12-20T00:00:00Z'};
 return {id,brand_id:brand,provider:'instagram',state,account_id:state==='connected'?id:null,version:state==='connected'?3:2,publishing_paused:true,checked_at:new Date().toISOString(),reason:null,candidate:state==='awaiting_confirmation'?identity:null,...(state==='connected'?identity:{provider_account_id:null,username:null,account_type:null,granted_scopes:[],missing_scopes:identity.granted_scopes,token_expires_at:null})};
}
test('private IG page is reachable from Accounts, honestly disabled by default and works at 390px',async({page,request})=>{
 const guest=await request.get('/app/accounts/instagram',{maxRedirects:0});expect(guest.status()).toBe(302);expect(guest.headers().location).toBe('/login');
 await login(page);await page.getByRole('navigation',{name:'Ruang konten',exact:true}).getByRole('link',{name:'Instagram',exact:true}).click();await page.getByRole('link',{name:'Pengaturan koneksi',exact:true}).click();
 await expect(page).toHaveURL(/\/app\/instagram\/settings$/);await expect(page.getByRole('heading',{name:'Koneksi Instagram'})).toBeVisible();
 await selectBrand(page,{label:'Brand A'});await expect(page.getByRole('button',{name:'Hubungkan Instagram',exact:true})).toBeDisabled();
 await expect(page.getByText('Instagram belum dikonfigurasi.',{exact:false})).toBeVisible();await expect(page.getByRole('heading',{name:'Hubungkan Instagram'})).toBeVisible();
 await proof(page,'instagram-disabled-desktop.png');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await proof(page,'instagram-disabled-mobile.png');
});
test('IG identity review and confirmation display exact brand, preserve pause and follow brand filters',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});let brand='',confirmed=false,confirmRequests=0;
 await page.route('**/api/v1/instagram/readiness',route=>route.fulfill({json:{readiness:{connection_ready:true,publishing_ready:false,reason:'Data contoh lokal untuk uji review Instagram.'}}}));
 await page.route('**/api/v1/instagram/connections*',async route=>{
  const filtered=new URL(route.request().url()).searchParams.get('brand_id');if(filtered&&!brand)brand=await fixtureBrandId(page);
  return route.fulfill({json:{connections:filtered===brand&&brand?[record(brand,confirmed?'connected':'awaiting_confirmation')]:[]}});
 });
 await page.route(`**/api/v1/instagram/connections/${id}/confirm`,async route=>{
  expect(route.request().postDataJSON()).toEqual({expected_version:2,reviewed_identity:true});expect(route.request().headers()['x-csrf-token']).toBeTruthy();confirmRequests++;confirmed=true;
  await route.fulfill({json:{connection:record(brand,'connected')}});
 });
 await login(page);await page.goto('/app/accounts/instagram');await selectBrand(page,{label:'Brand A'});
 const confirm=page.getByRole('button',{name:'Konfirmasi akun Instagram',exact:true});await expect(confirm).toBeDisabled();await expect(page.getByRole('heading',{name:'@contoh_ig_demo',exact:true})).toBeVisible();
 await page.getByLabel('Saya sudah memeriksa username, tipe akun dan brand ini.').check();await expect(confirm).toBeEnabled();await proof(page,'instagram-review-desktop-fixture.png');
 await confirm.click();await expect(page.getByText('Akun Instagram tersimpan. Penerbitan tetap dijeda.',{exact:true})).toBeVisible();await expect(page.getByText('Terhubung',{exact:true})).toBeVisible();expect(confirmRequests).toBe(1);
 await proof(page,'instagram-connected-desktop-fixture.png');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await proof(page,'instagram-connected-mobile-fixture.png');
 await selectBrand(page,{label:'Brand B'});await expect(page.getByRole('heading',{name:'Hubungkan Instagram'})).toBeVisible();await expect(page.getByRole('heading',{name:'@contoh_ig_demo',exact:true})).toHaveCount(0);
});
test('IG loading failure is recoverable and old responses do not replace a newly selected brand',async({page})=>{
 let fail=true,firstBrand='',release!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/v1/instagram/connections*',async route=>{
  const brand=new URL(route.request().url()).searchParams.get('brand_id');
  if(fail)return route.fulfill({status:503,json:{error:{message:'Koneksi uji belum tersedia.'}}});
  if(brand&&!firstBrand){firstBrand=brand;await wait;return route.fulfill({json:{connections:[record(brand,'connected')]}});}
  return route.fulfill({json:{connections:[]}});
 });
 await login(page);await page.goto('/app/accounts/instagram');await expect(page.getByRole('alert')).toContainText('Koneksi uji belum tersedia.');
 fail=false;await page.getByRole('button',{name:'Muat data terbaru',exact:true}).click();await expect(page.getByText('Membaca koneksi Instagram…',{exact:true})).toBeVisible();
 await selectBrand(page,{label:'Brand B'});await expect(page.getByRole('heading',{name:'Hubungkan Instagram'})).toBeVisible();
 const response=page.waitForResponse(r=>r.url().includes(`brand_id=${firstBrand}`));release();await response;
 await expect(page.getByRole('heading',{name:'@contoh_ig_demo',exact:true})).toHaveCount(0);
});
