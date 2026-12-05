import {test,expect,connectedChannels,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
const output='.local/e2e/ux5';mkdirSync(output,{recursive:true});
async function login(page:Page){await connectedChannels(page);
 const owner=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(owner.email);await page.getByLabel('Password',{exact:true}).fill(owner.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
 const brands=(await (await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];
 return {a:brands.find(b=>b.name==='Brand A')!.id,b:brands.find(b=>b.name==='Brand B')!.id,count:brands.length};
}
test('brand workspace has one context picker; global management is explicit and guarded',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});const {a,b,count}=await login(page);let mutations=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
 const picker=page.getByLabel('Brand aktif',{exact:true});await selectBrand(page,a);await page.goto('/app/brands');await expect(page.getByRole('heading',{level:1})).toHaveText('Brand A');await expect(page.locator('main')).not.toContainText('Brand B');await expect(page.locator('.brand-card')).toHaveCount(0);
 await selectBrand(page,b);await expect(page.getByRole('heading',{level:1})).toHaveText('Brand B');await page.reload();await expect(picker).toHaveAttribute('data-brand-id',b);await page.screenshot({path:`${output}/brand-active-desktop.png`,fullPage:true});
 for(const [path,label] of [['/app/content/new','Brand tujuan'],['/app/media','Brand pemilik media'],['/app/accounts','Brand untuk koneksi'],['/app/accounts/instagram','Brand untuk Instagram'],['/app/threads','Brand Threads'],['/app/instagram','Brand Instagram'],['/app/automation','Brand']]){
  await page.goto(path);await expect(picker).toHaveAttribute('data-brand-id',b);await expect(page.getByLabel(label,{exact:true})).toHaveCount(0);
  expect(await page.locator('main select option').allTextContents()).not.toContain('Brand A');
 }
 await page.goto('/app/brands/manage');await expect(page.getByRole('heading',{name:'Kelola seluruh brand',exact:true})).toBeVisible();await expect(page.locator('.breadcrumb')).toContainText('Seluruh brand');await expect(page.locator('.brand-card')).toHaveCount(count);
 await selectBrand(page,a);await expect(page).toHaveURL(/\/app\/brands$/);await expect(page.getByRole('heading',{level:1})).toHaveText('Brand A');
 await page.goto('/app/content/new');await page.getByLabel('Judul konten',{exact:true}).fill('Draf belum disimpan');await picker.click();await page.getByRole('button',{name:'Tambah brand',exact:true}).click();await expect(page.getByRole('dialog',{name:'Tinggalkan perubahan?'})).toBeVisible();await page.getByRole('button',{name:'Tetap di halaman ini',exact:true}).click();await expect(page.getByLabel('Judul konten',{exact:true})).toHaveValue('Draf belum disimpan');
 await picker.click();await page.getByRole('button',{name:'Tambah brand',exact:true}).click();await page.getByRole('button',{name:'Tinggalkan perubahan dan lanjutkan',exact:true}).click();await expect(page).toHaveURL(/\/app\/brands\/new$/);await selectBrand(page,b);
 await page.setViewportSize({width:390,height:844});await expect(page.getByRole('heading',{level:1})).toHaveText('Brand B');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:`${output}/brand-active-mobile.png`,fullPage:true});expect(mutations).toBe(0);
});
test('single platform account is fixed, multiple accounts stay inside active brand and refresh never rebinds a target',async({page})=>{
 const {a,b}=await login(page);let replaced=false,mutations=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
 for(const provider of ['threads','instagram']){
  await page.route(`**/api/v1/${provider}-publishing/readiness`,r=>r.fulfill({json:{readiness:{available:true,runtime_enabled:false}}}));
  await page.route(`**/api/v1/${provider}-publishing/operations?brand_id=*`,r=>r.fulfill({json:{operations:{checks:provider==='instagram'?[]:{ready:false},accounts:[],alerts:[],routine_permission_available:false,infrastructure_ready:false,runtime_enabled:false}}}));
  await page.route(`**/api/v1/${provider}-publishing/workspace?brand_id=*`,r=>{
   const brand=new URL(r.request().url()).searchParams.get('brand_id');const ids=brand===a?[replaced?'a-new':'a-only']:['b-one','b-two'];
   return r.fulfill({json:{accounts:ids.map(id=>({id,brand_id:brand,provider,display_name:`@${provider}_${id}`,publishing_paused:true})),contents:[],deliveries:[],health:{controls:[],workers:[],counts:{}}}});
  });
 }
 for(const [provider,label] of [['threads','Threads'],['instagram','Instagram']]){
  replaced=false;await selectBrand(page,a);await page.goto(`/app/${provider}/settings/publishing`);const target=page.getByLabel(`Akun ${label} tujuan`,{exact:true});await expect(target).toHaveValue(`@${provider}_a-only · dijeda`);await expect(target).toHaveAttribute('readonly','');
  await selectBrand(page,b);await expect(target).toHaveValue('');await expect(target.locator('option')).toHaveCount(3);expect(await target.locator('option').allTextContents()).not.toContain(`@${provider}_a-only · dijeda`);await target.selectOption('b-two');
  await selectBrand(page,a);await expect(target).toHaveValue(`@${provider}_a-only · dijeda`);replaced=true;await page.getByRole('button',{name:'Muat ulang',exact:true}).click();await expect(target).toHaveValue('Target sebelumnya tidak tersedia');await expect(page.getByRole('button',{name:'Periksa kesiapan snapshot',exact:true})).toBeDisabled();
 }
 expect(mutations).toBe(0);
});
