import {test,expect,connectedChannels,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const out='.local/e2e/ux12';mkdirSync(out,{recursive:true});
async function login(page:Page){await connectedChannels(page);const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});return (await page.getByLabel('Brand aktif',{exact:true}).getAttribute('data-brand-id'))!;}

test('click calendar date, write caption, save dated draft and return to highlighted card in same week; reload and edit use real backend',async({page})=>{
 await page.setViewportSize({width:1440,height:1050});const brand=await login(page),writes:string[]=[];
 page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes.push(new URL(r.url()).pathname);});
 await page.goto(`/app/threads?brand=${brand}&date=2099-11-01&view=week`);const calendarUrl=page.url();
 await page.getByRole('button',{name:'Buat posting pada 1 November 2099',exact:true}).filter({visible:true}).click();
 await expect(page.getByRole('dialog',{name:'Buat posting Threads'})).toBeVisible();await expect(page).toHaveURL(calendarUrl);
 await expect(page.getByLabel('Tanggal dan jam',{exact:true})).toHaveValue('2099-11-01T09:00');expect(writes).toHaveLength(0);
 await expect(page.getByLabel('Judul konten',{exact:true})).toHaveCount(0);await expect(page.getByLabel('Brief dan tujuan',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Jadwalkan',exact:true})).toBeDisabled();
 const caption='UX12 · Draf langsung '+randomUUID();await page.getByLabel('Caption Threads',{exact:true}).fill(caption);await page.getByLabel('Tanggal dan jam',{exact:true}).fill('2099-11-01T17:30');await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await expect(page).toHaveURL(/\/app\/threads\?.*date=2099-11-01&view=week.*saved=draft/);
 const card=page.locator('.calendar-chip[data-status=draft]:visible').filter({hasText:caption});await expect(card).toHaveCount(1);await expect(card).toHaveAttribute('data-highlighted','true');await expect(card).toContainText('17:30');await expect(page.getByLabel('Akun kalender',{exact:true}).getByRole('option')).toHaveCount(1);await expect(page.getByRole('status').filter({hasText:'Belum ada antrean kirim'})).toBeVisible();expect(writes).toEqual([`/api/v1/brands/${brand}/content`]);
 await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:out+'/dated-draft-calendar-desktop.png',fullPage:true});await page.reload();await card.click();await expect(page.getByLabel('Caption Threads',{exact:true})).toHaveValue(caption);await expect(page.getByLabel('Tanggal dan jam',{exact:true})).toHaveValue('2099-11-01T17:30');
 const id=new URL(page.url()).searchParams.get('compose'),record=(await (await page.request.get(`/api/v1/content/${id}`)).json()).content;expect(record.revision).toMatchObject({editorial_mode:'direct',profile_revision_id:null,sources:[],draft_plan:{provider:'threads',local_time:'2099-11-01T17:30'}});expect(record.approvals).toEqual([]);
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:out+'/threads-composer-mobile.png',fullPage:true});await page.getByLabel('Caption Threads',{exact:true}).fill(caption+' revisi');await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await expect(page).toHaveURL(/saved=draft/);await expect(page.locator('.calendar-chip[data-status=draft]:visible').filter({hasText:caption})).toHaveCount(1);const revised=(await (await page.request.get(`/api/v1/content/${id}`)).json()).content;expect(revised.version).toBe(2);expect(revised.revision.title).toBe(caption+' revisi');
});

test('lost draft response freezes edits and retries the same create key, leaving exactly one draft and no approval',async({page})=>{
 const brand=await login(page),caption='UX12 · Réponse perdue '+randomUUID(),keys:string[]=[];let lose=true;
 await page.route(`**/api/v1/brands/${brand}/content`,async r=>{keys.push(r.request().headers()['idempotency-key']);const actual=await r.fetch();if(lose){lose=false;return r.fulfill({status:503,json:{error:{message:'Fixture response lost after commit'}}});}return r.fulfill({response:actual});});
 await page.goto('/app/threads/content/new');await page.getByLabel('Caption Threads',{exact:true}).fill(caption);await page.getByLabel('Tanggal dan jam',{exact:true}).fill('2099-11-05T12:00');await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await expect(page.getByText('Hasil simpan draf belum terkonfirmasi.',{exact:false})).toBeVisible();await expect(page.getByLabel('Caption Threads',{exact:true})).toBeDisabled();await page.getByRole('button',{name:'Periksa draf',exact:true}).click();await expect(page).toHaveURL(/saved=draft/);expect(keys).toHaveLength(2);expect(new Set(keys).size).toBe(1);
 const results=(await (await page.request.get(`/api/v1/content?brand_id=${brand}&provider=threads`)).json()).contents.filter((c:{revision:{title:string}})=>c.revision.title===caption);expect(results).toHaveLength(1);expect(results[0].approvals).toEqual([]);
});

test('untrusted navigation metadata and wrong-brand/mock accounts cannot activate scheduling; time still works for drafts',async({page})=>{
 const brand=await login(page);
 await page.route('**/api/v1/threads-publishing/readiness',r=>r.fulfill({json:{readiness:{available:true,runtime_enabled:false}}}));
 await page.route('**/api/v1/threads-publishing/workspace?*',r=>r.fulfill({json:{accounts:[{id:randomUUID(),brand_id:brand,provider:'threads',is_mock:true,display_name:'@mock',binding_version:1},{id:randomUUID(),brand_id:randomUUID(),provider:'threads',is_mock:false,display_name:'@wrong_brand',binding_version:1}]}}));
 await page.goto(`/app/threads/content/new?brand=${randomUUID()}&at=2099-11-05T12:00&return_date=2099-11-05&return_view=wrong`);await expect(page.getByLabel('Tanggal dan jam',{exact:true})).not.toHaveValue('2099-11-05T12:00');await expect(page.getByLabel('Tanggal dan jam',{exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Jadwalkan',exact:true})).toBeDisabled();await expect(page.getByRole('region',{name:'Jadwal Threads',exact:true})).toContainText('Tanggal dan jam tetap bisa dipakai untuk menyimpan draf.');
 await page.goto(`/app/threads/content/new?brand=${brand}&at=not-a-date&return_date=2026-02-30&return_view=wrong`);await expect(page.getByRole('heading',{level:1})).toHaveText('Buat posting Threads');await expect(page.getByLabel('Tanggal dan jam',{exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Jadwalkan',exact:true})).toBeDisabled();
});

test('idempotent save replay of a revision changed in another tab requires a fresh owner review before scheduling',async({page})=>{
 const brand=await login(page),csrf=(await (await page.request.get('/api/v1/me')).json()).csrfToken;let lose=true,approvals=0;
 page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/approve'))approvals++;});
 await page.route(`**/api/v1/brands/${brand}/content`,async r=>{
  const response=await r.fetch();
  if(lose){lose=false;const content=(await response.json()).content,body=r.request().postDataJSON();
   const revised=await page.request.post(`/api/v1/content/${content.id}/revisions`,{headers:{'X-CSRF-Token':csrf,'Idempotency-Key':randomUUID(),origin:'http://127.0.0.1:4312'},data:{...body,expected_version:1,variants:body.variants.map((v:Record<string,unknown>)=>({...v,text:'Caption berbeda dari tab lain.'}))}});expect(revised.ok()).toBe(true);
   return r.fulfill({status:503,json:{error:{message:'Fixture save response lost'}}});
  }
  return r.fulfill({response});
 });
 await page.goto('/app/threads/content/new');await page.getByLabel('Caption Threads',{exact:true}).fill('Caption yang saya tinjau di tab ini.');await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await page.getByRole('button',{name:'Periksa draf',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Konten berubah di tab lain');await expect(page.getByLabel('Caption Threads',{exact:true})).toHaveValue('Caption yang saya tinjau di tab ini.');await expect(page.getByLabel('Caption Threads',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Jadwalkan',exact:true})).toBeDisabled();expect(approvals).toBe(0);
 await page.getByRole('button',{name:'Muat versi server',exact:true}).click();await expect(page.getByLabel('Caption Threads',{exact:true})).toHaveValue('Caption berbeda dari tab lain.');await expect(page.getByLabel('Caption Threads',{exact:true})).toBeEnabled();expect(approvals).toBe(0);
});
