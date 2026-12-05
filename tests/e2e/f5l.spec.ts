import {test,expect,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import type {InstagramOperationsDTO} from '../../packages/domain/instagram-operations.js';
mkdirSync('.local/e2e/f5l',{recursive:true});
async function setup(page:Page){
 const owner=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(owner.email);await page.getByLabel('Password',{exact:true}).fill(owner.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
 const brands=(await (await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];
 await page.route('**/api/v1/instagram-publishing/readiness',r=>r.fulfill({json:{readiness:{available:true,runtime_enabled:true,format:'image',activation_required:true}}}));
 await page.route('**/api/v1/instagram-publishing/workspace?*',r=>r.fulfill({json:{accounts:[],contents:[],deliveries:[],health:{controls:[],workers:[],counts:{}}}}));
 return {a:brands.find(b=>b.name==='Brand A')!.id,b:brands.find(b=>b.name==='Brand B')!.id};
}
function fixture(brandId:string,name='@demo_ig'):InstagramOperationsDTO{
 const at='2026-10-26T05:40:00.000Z';return {brand_id:brandId,checked_at:at,configured:true,runtime_enabled:true,infrastructure_ready:false,routine_permission_available:false,boot_status:'unverified',quota_status:'not_checked',checks:['maintenance','backup','offsite','notification','disk','worker'].map(code=>({code:code as InstagramOperationsDTO['checks'][number]['code'],ok:code!=='worker',checked_at:at})),accounts:[{id:'11111111-1111-4111-8111-111111111111',display_name:name,binding_version:1,paused:true,connection_ready:true,connection_state:'connected',connection_checked_at:at,token_expires_at:'2026-12-24T05:40:00.000Z',missing_scopes:[],identity_check:{checked_at:at,valid_until:at,current:false},quota:{usage:1,total:100,duration_seconds:86400,checked_at:at},pilot_gate_ready:false,pilot_valid_until:at,needs_review:1}]};
}
test('IG operations separates connection, infrastructure, expired pilot and pending routine permission without mutations',async({page})=>{
 await page.setViewportSize({width:1440,height:1050});const {a,b}=await setup(page);await selectBrand(page,a);let mutations=0;
 page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
 await page.route('**/api/v1/instagram-publishing/operations?*',r=>{const id=new URL(r.request().url()).searchParams.get('brand_id')!;return r.fulfill({json:{operations:fixture(id,id===a?'@demo_botmoni':'@demo_terbit')}});});
 await page.goto('/app/instagram/settings/publishing');const panel=page.getByRole('region',{name:'Kesiapan operasi Instagram'});
 await expect(panel.getByText('@demo_botmoni',{exact:true})).toBeVisible();await expect(panel.getByText('Koneksi siap',{exact:true})).toBeVisible();await expect(panel.getByText('Operasi rutin belum tersedia',{exact:true})).toBeVisible();await expect(panel.getByText(/Kedaluwarsa ·/)).toBeVisible();await expect(panel.getByText(/Kuota terakhir: 1\/100/)).toBeVisible();await expect(panel.getByText(/1 hasil pengiriman perlu diperiksa/)).toBeVisible();await expect(panel.locator('li').filter({hasText:'Worker Instagram'})).toContainText('Perlu pemeriksaan');
 await panel.getByText('Rincian enam pemeriksaan layanan',{exact:true}).click();await expect(panel.locator('li').filter({hasText:'Worker Instagram'})).toBeVisible();await panel.getByText('Rincian enam pemeriksaan layanan',{exact:true}).click();
 await panel.screenshot({path:'.local/e2e/f5l/instagram-readiness-card.png'});
 await page.screenshot({path:'.local/e2e/f5l/instagram-operations-desktop.png',fullPage:true});
 await selectBrand(page,b);await expect(panel.getByText('@demo_terbit',{exact:true})).toBeVisible();await expect(panel.getByText('@demo_botmoni',{exact:true})).toHaveCount(0);
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:'.local/e2e/f5l/instagram-operations-mobile.png',fullPage:true});expect(mutations).toBe(0);
});
test('IG operations retry/empty states and delayed responses remain within the active brand',async({page})=>{
 const {a,b}=await setup(page);await selectBrand(page,a);let failed=true,block=false,waiting=false,release:(()=>void)|undefined;
 await page.route('**/api/v1/instagram-publishing/operations?*',async r=>{
  const id=new URL(r.request().url()).searchParams.get('brand_id')!;
  if(failed)return r.fulfill({status:503,json:{error:{message:'Status fixture tidak tersedia.'}}});
  if(block&&id===a){waiting=true;await new Promise<void>(resolve=>{release=resolve;});}
  const data=fixture(id,id===a?'@old_brand':'@new_brand');if(!block)data.accounts=[];return r.fulfill({json:{operations:data}});
 });
 await page.goto('/app/instagram/settings/publishing');const panel=page.getByRole('region',{name:'Kesiapan operasi Instagram'});await expect(panel.getByRole('alert')).toContainText('Status fixture tidak tersedia.');
 failed=false;await panel.getByRole('button',{name:'Muat status operasi',exact:true}).click();await expect(panel.getByText(/Belum ada akun Instagram asli/)).toBeVisible();
 block=true;await panel.getByRole('button',{name:'Muat status operasi',exact:true}).click();await expect.poll(()=>waiting).toBe(true);
 await selectBrand(page,b);await expect(panel.getByText('@new_brand',{exact:true})).toBeVisible();release?.();await expect(panel.getByText('@old_brand',{exact:true})).toHaveCount(0);
});
