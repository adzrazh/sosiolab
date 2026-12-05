import {test,expect,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import type {InstagramOperationsDTO} from '../../packages/domain/instagram-operations.js';
mkdirSync('.local/e2e/f5m',{recursive:true});
async function setup(page:Page){
 const owner=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(owner.email);await page.getByLabel('Password',{exact:true}).fill(owner.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
 const brands=(await (await page.request.get('/api/v1/brands')).json()).brands as {id:string;name:string}[];
 await page.route('**/api/v1/instagram-publishing/readiness',r=>r.fulfill({json:{readiness:{available:true,runtime_enabled:true,format:'image',activation_required:true}}}));
 await page.route('**/api/v1/instagram-publishing/workspace?*',r=>r.fulfill({json:{accounts:[],contents:[],deliveries:[],health:{controls:[],workers:[],counts:{}}}}));
 const a=brands.find(b=>b.name==='Brand A')!.id,b=brands.find(b=>b.name==='Brand B')!.id;await selectBrand(page,a);return {a,b};
}
function fixture(brand:string):InstagramOperationsDTO {
 const at='2026-10-27T02:00:00.000Z';return {brand_id:brand,checked_at:at,configured:true,runtime_enabled:true,infrastructure_ready:true,routine_permission_available:true,boot_status:'unverified',quota_status:'not_checked',checks:['maintenance','backup','offsite','notification','disk','worker'].map(code=>({code:code as InstagramOperationsDTO['checks'][number]['code'],ok:true,checked_at:at})),accounts:[{id:'11111111-1111-4111-8111-111111111111',display_name:'@demo_ig',binding_version:1,paused:true,connection_ready:true,connection_state:'connected',connection_checked_at:at,token_expires_at:'2026-12-24T05:40:00.000Z',missing_scopes:[],identity_check:{checked_at:at,valid_until:at,current:true},quota:{usage:1,total:100,duration_seconds:86400,checked_at:at},pilot_gate_ready:false,pilot_valid_until:null,needs_review:0,routine:{operation_version:0,permit:null,gate_ready:false}}]};
}

test('automatic Instagram scheduling shows approval once and keeps backup warnings separate from publishing consent',async({page})=>{
 const {a}=await setup(page),data=fixture(a);data.automatic_scheduling=true;data.accounts[0].paused=false;
 data.infrastructure_ready=false;data.checks.find(c=>c.code==='offsite')!.ok=false;
 await page.route('**/api/v1/instagram-publishing/operations?*',r=>r.fulfill({json:{operations:data}}));
 await page.goto('/app/instagram/settings/publishing');const panel=page.getByRole('region',{name:'Kesiapan operasi Instagram'});
 await expect(panel.getByText('Jadwalkan = setujui posting otomatis',{exact:true})).toBeVisible();
 await expect(panel.getByText(/Tidak perlu izin rutin 30 hari atau persetujuan kedua/)).toBeVisible();
 await expect(panel.getByText(/Perlu perhatian: Salinan luar VPS/)).toBeVisible();
 await expect(panel.getByRole('button',{name:/Simpan izin/})).toHaveCount(0);
 await expect(panel.getByText('Beri izin rutin',{exact:true})).toHaveCount(0);
 await expect(panel.getByText(/Tidak dijeda ·/)).toBeVisible();
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await panel.screenshot({path:'.local/e2e/f5m/instagram-automatic-scheduling.png'});
});
test('owner explicitly checks, grants a chosen duration and revokes IG; grant never changes pause',async({page})=>{
 const {a}=await setup(page),data=fixture(a),seen:{action:string;body:Record<string,unknown>}[]=[];
 await page.route('**/api/v1/instagram-publishing/operations?*',r=>r.fulfill({json:{operations:data}}));
 await page.route('**/api/v1/instagram-publishing/accounts/*/*',async r=>{
  const action=r.request().url().split('/').at(-1)!,body=r.request().postDataJSON();seen.push({action,body});expect(r.request().headers()['x-csrf-token']).toBeTruthy();
  if(action==='permit'){data.accounts[0].routine={operation_version:1,permit:{id:'permit-fixture',valid_until:'2026-11-03T02:00:00.000Z'},gate_ready:true};}
  if(action==='revoke-permit'){data.accounts[0].routine={operation_version:2,permit:null,gate_ready:false};data.accounts[0].paused=true;}
  await r.fulfill({json:{ok:true}});
 });
 await page.goto('/app/instagram/settings/publishing');const panel=page.getByRole('region',{name:'Kesiapan operasi Instagram'});
 await panel.getByRole('button',{name:'Periksa identitas dan kuota',exact:true}).click();await expect.poll(()=>seen.length).toBe(1);
 await panel.getByText('Beri izin rutin',{exact:true}).click();const grant=panel.getByRole('button',{name:/Simpan izin/});await expect(grant).toBeDisabled();
 await panel.getByLabel('Masa berlaku (hari)').selectOption('7');await panel.getByRole('checkbox',{name:/Saya telah memeriksa akun/}).check();await expect(grant).toBeEnabled();
 await panel.screenshot({path:'.local/e2e/f5m/instagram-routine-review.png'});
 await grant.click();await expect(panel.getByText(/Berlaku sampai/)).toBeVisible();await expect(panel.getByText(/Dijeda ·/)).toBeVisible();
 expect(seen[1]).toEqual({action:'permit',body:{expected_binding_version:1,expected_operation_version:0,reviewed_account:true,no_other_publisher:true,duration_days:7}});
 await page.setViewportSize({width:390,height:844});await panel.getByText('Ganti masa berlaku izin',{exact:true}).click();await panel.getByRole('heading',{name:'Kesiapan operasi Instagram',exact:true}).click();await panel.screenshot({path:'.local/e2e/f5m/instagram-routine-mobile.png'});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 await panel.getByRole('button',{name:'Cabut izin dan jeda akun Instagram',exact:true}).click();await expect(panel.getByText(/Izin rutin:.*Belum diberikan/)).toBeVisible();expect(seen.map(r=>r.action)).toEqual(['check','permit','revoke-permit']);
});
test('failed grant retries the same idempotency key and a brand switch never carries a reviewed declaration',async({page})=>{
 const {a,b}=await setup(page);let failure=true;const keys:string[]=[];
 await page.route('**/api/v1/instagram-publishing/operations?*',r=>{const id=new URL(r.request().url()).searchParams.get('brand_id')!;const d=fixture(id);d.accounts[0].display_name=id===a?'@demo_a':'@demo_b';return r.fulfill({json:{operations:d}});});
 await page.route('**/api/v1/instagram-publishing/accounts/*/permit',r=>{keys.push(r.request().headers()['idempotency-key']);return r.fulfill(failure?{status:409,json:{error:{message:'Versi izin berubah. Muat status ulang.'}}}:{json:{ok:true}});});
 await page.goto('/app/instagram/settings/publishing');const panel=page.getByRole('region',{name:'Kesiapan operasi Instagram'});await panel.getByText('Beri izin rutin',{exact:true}).click();await panel.getByRole('checkbox',{name:/Saya telah memeriksa akun/}).check();await panel.getByRole('button',{name:/Simpan izin/}).click();await expect(panel.getByRole('alert')).toContainText('Versi izin berubah');
 failure=false;await panel.getByRole('button',{name:/Simpan izin/}).click();await expect.poll(()=>keys.length).toBe(2);expect(keys[0]).toBe(keys[1]);await expect(panel.getByRole('button',{name:'Periksa identitas dan kuota',exact:true})).toBeEnabled();
 await selectBrand(page,b);await expect(panel.getByText('@demo_b',{exact:true})).toBeVisible();await panel.getByText('Beri izin rutin',{exact:true}).click();await expect(panel.getByRole('checkbox',{name:/Saya telah memeriksa akun/})).not.toBeChecked();await expect(panel.getByRole('button',{name:/Simpan izin/})).toBeDisabled();
});

test('additional Instagram formats require a separate explicit review and never inherit JPEG consent',async({page})=>{
 const {a}=await setup(page),data=fixture(a),bodies:Record<string,unknown>[]=[];
 await page.route('**/api/v1/instagram-publishing/operations?*',r=>r.fulfill({json:{operations:data}}));
 await page.route('**/api/v1/instagram-publishing/accounts/*/permit',r=>{bodies.push(r.request().postDataJSON());data.accounts[0].routine={operation_version:1,permit:{id:'format-permit',valid_until:'2026-11-03T02:00:00.000Z',format_version:2},gate_ready:true};return r.fulfill({json:{ok:true}});});
 await page.goto('/app/instagram/settings/publishing');const panel=page.getByRole('region',{name:'Kesiapan operasi Instagram'});await panel.getByText('Beri izin rutin',{exact:true}).click();
 const review=panel.getByRole('checkbox',{name:/Saya telah memeriksa akun/}),formats=panel.getByRole('checkbox',{name:/Izinkan juga Carousel/}),grant=panel.getByRole('button',{name:/Simpan izin/});
 await expect(formats).not.toBeChecked();await review.check();await formats.check();await expect(review).not.toBeChecked();await expect(grant).toBeDisabled();await review.check();await grant.click();
 expect(bodies).toHaveLength(1);expect(bodies[0].reviewed_formats).toBe(true);await expect(panel.getByText(/Carousel, Reel, Story/)).toBeVisible();await expect(panel.getByText(/Dijeda ·/)).toBeVisible();
});
