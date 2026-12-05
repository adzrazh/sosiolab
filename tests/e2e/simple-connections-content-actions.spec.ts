import {test,expect,connectedChannels,fixtureBrandId,selectBrand,type Page} from '../e2e-fixtures.js';
import {readFile,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createPool} from '../../packages/database/index.js';
import {EditorialService} from '../../packages/domain/editorial.js';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import type {Principal} from '../../packages/domain/index.js';
const out='.local/e2e/simple-content';await mkdir(out,{recursive:true});
async function login(page:Page){await connectedChannels(page);const c=JSON.parse(await readFile('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});return fixtureBrandId(page);}
async function seed(brand:string){
 const meta=JSON.parse(await readFile('.local/e2e-auth.json','utf8')),url=new URL(process.env.TEST_DATABASE_URL!);
 if(!/^test_e2e_[a-f0-9]{32}$/.test(meta.schema)||url.hostname!=='127.0.0.1'||url.port!=='55439'||url.pathname!=='/sosiolab_test')throw Error('isolated fixture required');
 url.searchParams.set('options',`-c search_path=${meta.schema}`);const pool=createPool(url.toString());
 const owner=(await pool.query('SELECT user_id,workspace_id FROM memberships LIMIT 1')).rows[0],p:Principal={type:'owner',userId:owner.user_id,workspaceId:owner.workspace_id},editorial=new EditorialService(pool);
 const content=await editorial.createContent(p,brand,{editorial_mode:'direct',title:'Fixture cancel from calendar',brief:'',profile_revision_id:null,sources:[],variants:[{provider:'threads',format:'text',text:'Fixture cancel from calendar',asset_ids:[],alt_text:''}]},randomUUID());
 const account=await editorial.createMockAccount(p,brand,{provider:'threads',display_name:'Fixture cancellation target'},randomUUID());
 const at=new Date(Date.now()+60*60*1000).toISOString().slice(0,16),approval=await editorial.approve(p,content.id,{expected_version:1,provider:'threads',account_id:account.id,local_time:at,timezone:'UTC',reviewed_snapshot:true},randomUUID());
 const delivery=await new SchedulerService(pool).schedule(p,approval.id,{expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1},randomUUID());
 return {pool,content,delivery};
}

test('connected Instagram is one clear card; unused login and technical metadata stay collapsed',async({page})=>{
 const brand=await login(page),at=new Date().toISOString();
 const connected={id:randomUUID(),brand_id:brand,provider:'instagram',state:'connected',account_id:randomUUID(),provider_account_id:'17841412345',version:1,candidate:null,reason:null,username:'botmoni_fixture',account_type:'MEDIA_CREATOR',publishing_paused:false,checked_at:at,token_expires_at:'2099-01-01T00:00:00Z',granted_scopes:['instagram_business_basic','instagram_business_content_publish'],missing_scopes:[],created_at:at,updated_at:at};
 await page.route('**/api/v1/instagram/readiness',r=>r.fulfill({json:{readiness:{connection_ready:true,publishing_ready:true,automatic_scheduling:true,reason:'Fixture'}}}));
 await page.route('**/api/v1/instagram/connections?*',r=>r.fulfill({json:{connections:[connected,{...connected,id:randomUUID(),state:'authorization_pending',account_id:null,username:null,publishing_paused:true,granted_scopes:[],missing_scopes:['instagram_business_basic']}]}}));
 await page.getByRole('button',{name:'Gunakan tema terang',exact:true}).click();await page.goto('/app/instagram/settings');await expect(page.getByRole('heading',{name:'Koneksi Instagram',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'@botmoni_fixture',exact:true})).toBeVisible();
 await expect(page.getByRole('navigation',{name:'Ruang Instagram',exact:true}).getByRole('link',{name:'Kalender',exact:true})).toBeVisible();
 await expect(page.getByText('Posting yang kamu jadwalkan akan terbit otomatis.',{exact:true})).toBeVisible();await expect(page.getByText('Penerbitan dijeda',{exact:true})).toHaveCount(0);await expect(page.getByRole('heading',{name:'Login belum diselesaikan',exact:true})).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Kendali akun',exact:true})).toHaveCount(0);await expect(page.getByText('Akses berlaku sampai',{exact:true}).first()).not.toBeVisible();await page.screenshot({path:out+'/connection-desktop.png'});
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:out+'/connection-mobile.png'});
 await page.getByText('Kelola akun',{exact:true}).click();await expect(page.getByText('Akses berlaku sampai',{exact:true})).toBeVisible();
 await page.getByText('Tambah akun dan opsi lain',{exact:true}).click();await expect(page.getByRole('button',{name:'Hubungkan akun lain',exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:'Jeda posting dan periksa hasil',exact:true})).toHaveAttribute('href','/app/instagram/settings/controls');
 await page.getByText('Riwayat login (1)',{exact:true}).click();await expect(page.getByText('Menunggu login',{exact:true})).toBeVisible();
});

test('calendar exposes cancellation and content removal; unrelated saved schedules are untouched',async({page})=>{
 const brand=await login(page),f=await seed(brand);try{
  await page.goto('/app/threads');await page.getByRole('button',{name:/Fixture cancel from calendar.*Dijadwalkan/}).click();await page.getByRole('button',{name:'Batalkan jadwal',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Hapus atau batalkan jadwal',exact:true});await expect(dialog.getByRole('button',{name:'Hapus konten',exact:true})).toBeDisabled();
  await dialog.getByRole('button',{name:'Batalkan jadwal',exact:true}).click();await dialog.getByRole('button',{name:'Ya, batalkan jadwal',exact:true}).click();await expect(dialog.getByText('Jadwal dibatalkan. Konten tetap tersimpan.',{exact:true})).toBeVisible();
  expect((await f.pool.query('SELECT status FROM deliveries WHERE id=$1',[f.delivery.id])).rows[0].status).toBe('cancelled');
  await page.screenshot({path:out+'/cancel-from-calendar.png'});
  await dialog.getByRole('button',{name:'Hapus konten',exact:true}).click();await dialog.getByRole('button',{name:'Ya, hapus konten',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:/Fixture cancel from calendar/})).toHaveCount(0);
  expect((await f.pool.query('SELECT archived_at FROM content_items WHERE id=$1',[f.content.id])).rows[0].archived_at).toBeTruthy();expect((await f.pool.query('SELECT status FROM deliveries WHERE id=$1',[f.delivery.id])).rows[0].status).toBe('cancelled');
 }finally{await f.pool.end();}
});

test('committed removal with lost response is resolved by reading status, without another delete',async({page})=>{
 const brand=await login(page),f=await seed(brand);try{
  await new SchedulerService(f.pool).cancel({type:'owner',userId:(await f.pool.query('SELECT user_id FROM memberships LIMIT 1')).rows[0].user_id,workspaceId:(await f.pool.query('SELECT workspace_id FROM memberships LIMIT 1')).rows[0].workspace_id},f.delivery.id,{expected_version:f.delivery.version},randomUUID());
  let deletes=0;await page.route(`**/api/v1/content/${f.content.id}/archive`,async r=>{deletes++;await r.fetch();await r.abort('failed');});
  await page.setViewportSize({width:390,height:844});await page.goto(`/app/threads/content/${f.content.id}`);await expect(page.getByRole('button',{name:'Hapus / batal jadwal',exact:true})).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:out+'/saved-composer-mobile.png'});await page.getByRole('button',{name:'Hapus / batal jadwal',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Hapus atau batalkan jadwal',exact:true});await dialog.getByRole('button',{name:'Hapus konten',exact:true}).click();await dialog.getByRole('button',{name:'Ya, hapus konten',exact:true}).click();await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('button',{name:'Muat ulang status',exact:true}).click();await expect(dialog).toHaveCount(0);await expect(page).toHaveURL(/\/app\/threads\?/);expect(deletes).toBe(1);
 }finally{await f.pool.end();}
});
