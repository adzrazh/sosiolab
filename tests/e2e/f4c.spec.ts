import {test,expect,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
mkdirSync('.local/e2e/f4c',{recursive:true});
test('Threads pilot panel previews exact account/text/time, saves paused queue and keeps activation closed',async({page})=>{
 const owner=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};
 await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(owner.email);await page.getByLabel('Password',{exact:true}).fill(owner.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
 const accountId='11111111-1111-4111-8111-111111111111',contentId='22222222-2222-4222-8222-222222222222',approvalId='33333333-3333-4333-8333-333333333333';
 const deliveries:unknown[]=[];let schedules=0,stopped=false;
 await page.route('**/api/v1/threads-publishing/readiness',r=>r.fulfill({json:{readiness:{available:true,runtime_enabled:false,format:'text',activation_required:true}}}));
 await page.route('**/api/v1/threads-publishing/operations?brand_id=*',r=>r.fulfill({json:{operations:{checks:{ready:false},accounts:[],alerts:[]}}}));
 await page.route('**/api/v1/threads-publishing/workspace?brand_id=*',r=>{
  const brandId=new URL(r.request().url()).searchParams.get('brand_id');
  return r.fulfill({json:{accounts:[{id:accountId,brand_id:brandId,provider:'threads',display_name:'@fixture_threads',binding_version:1,is_mock:false,publishing_paused:true}],contents:[{id:contentId,brand_id:brandId,version:1,archived_at:null,revision:{id:'revision-fixture',title:'Konten fixture · belum terbit',brief:'Pengujian.',sources:[{url:'https://example.invalid/source',note:'Sumber fiktif.',checked_at:'2026-10-24'}],variants:[{provider:'threads',format:'text',text:'Teks fixture yang ditinjau sebelum dijadwalkan.',assets:[]}]}}],deliveries,health:{is_mock:false,live_publishing_paused:true,counts:{},workers:[],controls:[{scope:'workspace',resource_id:'workspace-fixture',brand_id:null,name:'Workspace fixture',paused:true,emergency_stop:stopped,version:1},{scope:'brand',resource_id:brandId,brand_id:brandId,name:'Brand C',paused:true,emergency_stop:false,version:1},{scope:'account',resource_id:accountId,brand_id:brandId,name:'@fixture_threads',paused:true,emergency_stop:false,version:1}]}}});
 });
 await page.route('**/api/v1/threads-publishing/content/*/preflight',r=>r.fulfill({json:{preflight:{ready:true,issues:[]}}}));
 await page.route('**/api/v1/threads-publishing/content/*/approve',r=>{expect(r.request().postDataJSON()).toMatchObject({account_id:accountId,reviewed_snapshot:true,provider:'threads'});return r.fulfill({json:{approval:{id:approvalId,approval_version:1,snapshot_hash:'a'.repeat(64),snapshot:{revision_no:1,binding_version:1}}}});});
 await page.route('**/api/v1/threads-publishing/approvals/*/schedule',r=>{
  schedules++;expect(r.request().postDataJSON()).toMatchObject({expected_approval_version:1,expected_revision:1,expected_binding_version:1});
  deliveries.push({id:'delivery-fixture',title:'Konten fixture · belum terbit',status:'scheduled',account_display_name:'@fixture_threads',local_time:'2026-11-01T10:00',timezone:'Asia/Jakarta',version:1,remote_id:null});return r.fulfill({json:{delivery:deliveries[0]}});
 });
 await page.route('**/api/v1/threads-publishing/controls',r=>{expect(r.request().postDataJSON()).toMatchObject({paused:true,emergency_stop:true});stopped=true;return r.fulfill({json:{control:{paused:true,emergency_stop:true}}});});
 await page.goto('/app/threads/settings/publishing');await selectBrand(page,{label:'Brand C'});
 await page.getByLabel('Konten Threads',{exact:true}).selectOption(contentId);await expect(page.getByLabel('Akun Threads tujuan',{exact:true})).toHaveValue('@fixture_threads · dijeda');await expect(page.getByRole('combobox',{name:'Akun Threads tujuan',exact:true})).toHaveCount(0);await page.getByLabel('Waktu Threads',{exact:true}).fill('2026-11-01T10:00');
 await expect(page.getByText('Teks fixture yang ditinjau sebelum dijadwalkan.',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Setujui snapshot dan simpan jadwal',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Periksa kesiapan snapshot',exact:true}).click();await page.getByRole('checkbox',{name:'Saya sudah memeriksa teks, sumber, akun dan waktu snapshot ini.',exact:true}).check();
 await page.getByRole('button',{name:'Setujui snapshot dan simpan jadwal',exact:true}).click();await expect(page.getByText('Dijadwalkan',{exact:true})).toBeVisible();expect(schedules).toBe(1);
 for(const button of await page.getByRole('button',{name:'Lanjutkan penerbitan',exact:true}).all())await expect(button).toBeDisabled();
 await page.getByRole('button',{name:'Hentikan semua penerbitan SosioLab',exact:true}).click();await expect(page.getByText('workspace · Dijeda · Emergency stop',{exact:true})).toBeVisible();
 await page.setViewportSize({width:1440,height:1050});await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur();window.scrollTo(0,0);});await page.screenshot({path:'.local/e2e/f4c/threads-preview-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});await page.evaluate(()=>window.scrollTo(0,0));expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:'.local/e2e/f4c/threads-preview-mobile.png',fullPage:true});
});
