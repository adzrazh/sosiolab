import {test,expect,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
const output='.local/e2e/f4i';mkdirSync(output,{recursive:true});
async function login(page:Page){
 const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};
 await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
}
const sample=(connected:number,published:number)=>({overview:{checked_at:new Date().toISOString(),brand_id:null,period_days:30,timezone:'Asia/Jakarta',from:'2026-09-28',to:'2026-10-27',totals:{connected,published,queued:0,attention:0},platforms:[{provider:'threads',connected,published,queued:0,attention:0},{provider:'instagram',connected:0,published:0,queued:0,attention:0}],accounts:[],activity:[],priorities:[],upcoming:[]}});
const allBrands=(url:string)=>{const u=new URL(url);return u.pathname==='/api/v1/dashboard/overview'&&!u.searchParams.has('brand_id');};
test('summary scopes actual metadata, ignores late response, preserves error/zero distinction and recovers',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});
 let fail=false,delay=false;let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/v1/dashboard/overview?*',async route=>{
  const filtered=new URL(route.request().url()).searchParams.has('brand_id');
  if(delay&&!filtered)await wait;
  if(fail)await route.fulfill({status:503,json:{error:{message:'Ringkasan uji tidak tersedia.'}}});
  else await route.fulfill({json:filtered?sample(0,0):sample(2,1)});
 });
 await login(page);await page.goto('/app/overview');
 const cards=page.getByLabel('Ringkasan penerbitan asli');
 await expect(cards.locator('article').nth(0).locator('strong')).toHaveText('2');
 await expect(cards.locator('article').nth(1).locator('strong')).toHaveText('1');
 await page.screenshot({path:output+'/summary-desktop-fixture.png',fullPage:true});
 delay=true;
 const pending=page.waitForRequest(r=>allBrands(r.url()));
 await page.getByRole('button',{name:'Muat ulang ringkasan',exact:true}).click();await pending;
 await expect(cards.locator('article').nth(0).locator('strong')).toHaveText('—');
 await selectBrand(page,{label:'Brand C'});await page.getByRole('link',{name:'Ringkasan',exact:true}).click();
 await expect(cards.locator('article').nth(0).locator('strong')).toHaveText('0');
 const oldResponse=page.waitForResponse(r=>allBrands(r.url()));release();await oldResponse;
 await expect(cards.locator('article').nth(0).locator('strong')).toHaveText('0');
 await expect(page.locator('.brand-row')).toHaveCount(1);
 delay=false;fail=true;
 await page.getByRole('button',{name:'Muat ulang ringkasan',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Ringkasan uji tidak tersedia.');
 await expect(cards.locator('article').nth(0).locator('strong')).toHaveText('—');
 fail=false;await page.getByRole('button',{name:'Coba lagi ringkasan'}).click();
 await expect(cards.locator('article').nth(0).locator('strong')).toHaveText('0');
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.screenshot({path:output+'/summary-mobile-fixture.png',fullPage:true});
});
test('private owner guide loads directly and from summary, supports desktop/mobile without mutations',async({page,request})=>{
 await page.setViewportSize({width:1440,height:1000});
 const guest=await request.get('/app/threads/guide',{maxRedirects:0});expect(guest.status()).toBe(302);expect(guest.headers().location).toBe('/login');
 await login(page);let mutations=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
 await page.goto('/app/threads/settings/guide');
 await expect(page).toHaveURL(/\/app\/threads\/settings\/guide$/);await page.reload();
 await expect(page.getByRole('heading',{name:'Dari draf ke posting yang terpantau.'})).toBeVisible();
 await expect(page.getByText('Posting terbit otomatis tanpa persetujuan tambahan.',{exact:false})).toBeVisible();
 await expect(page.getByRole('heading',{name:'4. Batalkan atau hapus konten',exact:true})).toBeVisible();
 await page.screenshot({path:output+'/guide-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.screenshot({path:output+'/guide-mobile.png',fullPage:true});
 expect(mutations).toBe(0);
});
