import {test,expect,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import sharp from 'sharp';
mkdirSync('.local/e2e/f5e',{recursive:true});
async function setup(page:Page){
 const user=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));
 await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(user.email);await page.getByLabel('Password',{exact:true}).fill(user.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
 const me=await(await page.request.get('/api/v1/me')).json(),headers=()=>({Origin:'http://127.0.0.1:4312','X-CSRF-Token':me.csrfToken,'Idempotency-Key':crypto.randomUUID()});
 async function post(path:string,data:unknown){const r=await page.request.post('/api/v1'+path,{headers:headers(),data});expect(r.ok()).toBe(true);return r.json();}
 const brand=(await post('/brands',{name:'DEMO · Review JPEG',slug:'jpeg-'+crypto.randomUUID().slice(0,8),description:'Fixture browser lokal.',timezone:'Asia/Jakarta',color:'#7165e8'})).brand;
 const profile=(await post(`/brands/${brand.id}/profile-revisions`,{expected_version:0,data:{product_description:'Produk demo.',audience:'Operator fixture.',voice:'Jelas.'}})).profile;
 const png=await sharp({create:{width:800,height:1000,channels:4,background:{r:124,g:98,b:189,alpha:.4}}}).png().toBuffer();
 const uploaded=await page.request.post(`/api/v1/brands/${brand.id}/assets`,{headers:headers(),multipart:{rights_note:'Fixture lokal, tidak untuk posting nyata.',file:{name:'jpeg-alpha-fixture.png',mimeType:'image/png',buffer:png}}});expect(uploaded.ok()).toBe(true);const asset=(await uploaded.json()).asset;
 const content=(await post(`/brands/${brand.id}/content`,{title:'DEMO · Gambar IG yang ditinjau',brief:'Fixture private JPEG.',profile_revision_id:profile.id,sources:[{url:'https://example.invalid/fixture',note:'Fixture, bukan klaim publik.',checked_at:new Date().toISOString().slice(0,10)}],variants:[{provider:'instagram',format:'image',text:'Caption contoh untuk pengujian lokal.',asset_ids:[asset.id],alt_text:'Bidang warna ungu transparan.'},{provider:'threads',format:'text',text:'Fixture Threads tetap terpisah.',asset_ids:[],alt_text:''}]})).content;
 const account=(await post(`/brands/${brand.id}/mock-accounts`,{provider:'instagram',display_name:'DEMO IG · hanya mock'})).account;
 await page.goto('/app');await selectBrand(page,brand.id);await page.goto(`/app/content/${content.id}`);await page.getByLabel('Kanal yang ditinjau').selectOption('instagram');
 return {asset,content,account,headers};
}
test('JPEG owner review, transparency choice, disclosure and immutable snapshot work on desktop/mobile',async({page,request})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewportSize({width:1440,height:1100});
 const f=await setup(page);await page.getByLabel('Target akun simulasi').selectOption(f.account.id);
 const button=page.getByRole('button',{name:'Siapkan JPEG untuk review',exact:true});await button.click();await expect(page.getByRole('alert')).toContainText('warna latar');
 await page.getByRole('checkbox',{name:'Pilih latar untuk transparansi',exact:true}).check();await page.getByLabel('Warna latar JPEG').fill('#f7eee0');await page.getByRole('checkbox',{name:/Media ini menggunakan AI/}).check();
 await button.click();await expect(page.getByRole('img',{name:'JPEG final untuk snapshot Instagram',exact:true})).toBeVisible();
 await page.getByLabel('Waktu rencana lokal').fill(new Date(Date.now()+2*86400000).toISOString().slice(0,16));await page.getByLabel('Zona waktu rencana').fill('UTC');await page.getByRole('checkbox',{name:/Saya meninjau revisi/}).check();
 await page.getByRole('region',{name:'Review JPEG Instagram'}).screenshot({path:'.local/e2e/f5e/jpeg-review-desktop.png'});
 await page.getByRole('button',{name:'Setujui snapshot simulasi',exact:true}).click();await expect(page.getByText('Snapshot disetujui dan tersimpan.',{exact:false})).toBeVisible();
 const current=(await(await page.request.get(`/api/v1/content/${f.content.id}`)).json()).content,approval=current.approvals.find((a:{invalidated_at:string|null})=>!a.invalidated_at),image=approval.snapshot.instagram_image;
 expect(image.descriptor.background).toBe('#f7eee0');expect(image.is_ai_generated).toBe(true);expect(image.source_asset_id).toBe(f.asset.id);expect(approval.snapshot.is_mock).toBe(true);
 expect((await request.get(`/api/v1/instagram/images/${image.id}/file`)).status()).toBe(401);
 const assets=(await(await page.request.get(`/api/v1/assets?brand_id=${f.asset.brand_id}`)).json()).assets;expect(assets.find((a:{id:string})=>a.id===f.asset.id).checksum).toBe(f.asset.checksum);
 expect((await(await page.request.get(`/api/v1/deliveries?brand_id=${f.asset.brand_id}`)).json()).deliveries).toHaveLength(0);
 await page.reload();await expect(page.getByRole('img',{name:'JPEG snapshot Instagram yang disetujui',exact:true})).toBeVisible();
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await page.getByRole('img',{name:'JPEG snapshot Instagram yang disetujui',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:'.local/e2e/f5e/jpeg-snapshot-mobile.png'});expect(errors).toEqual([]);
});

test('a delayed JPEG response cannot select a snapshot after the operator changes channel',async({page})=>{
 const f=await setup(page);await page.getByRole('checkbox',{name:'Pilih latar untuk transparansi',exact:true}).check();
 let release!:()=>void,finished!:()=>void,entered=false;const gate=new Promise<void>(r=>{release=r;}),done=new Promise<void>(r=>{finished=r;});
 await page.route(`**/api/v1/assets/${f.asset.id}/instagram-images`,async route=>{const response=await route.fetch();expect(response.ok()).toBe(true);entered=true;await gate;try{await route.fulfill({response});}catch{/* Unmount may cancel the browser request. */}finally{finished();}});
 await page.getByRole('button',{name:'Siapkan JPEG untuk review',exact:true}).click();await expect.poll(()=>entered).toBe(true);await page.getByLabel('Kanal yang ditinjau').selectOption('threads');
 release();await done;
 await page.getByLabel('Kanal yang ditinjau').selectOption('instagram');await expect(page.getByRole('img',{name:'JPEG final untuk snapshot Instagram',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Setujui snapshot simulasi',exact:true})).toBeDisabled();
});
