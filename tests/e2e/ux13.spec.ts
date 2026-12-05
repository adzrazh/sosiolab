import {test,expect,connectedChannels,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
const out='.local/e2e/ux13';mkdirSync(out,{recursive:true});
test.use({reducedMotion:'reduce'});
async function login(page:Page){await connectedChannels(page);const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});return (await page.getByLabel('Brand aktif',{exact:true}).getAttribute('data-brand-id'))!;}

test('three full-screen platform previews follow caption/media, device width and date with no content or schedule writes',async({page})=>{
 await page.setViewportSize({width:1366,height:900});const brand=await login(page),asset=randomUUID(),writes:string[]=[];
 const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="#ece5ff"/><rect x="60" y="60" width="680" height="880" rx="40" fill="#6045df"/><text x="400" y="450" text-anchor="middle" fill="white" font-family="Arial" font-weight="bold" font-size="48">SIMULASI ALUR</text><text x="400" y="520" text-anchor="middle" fill="white" font-family="Arial" font-size="25">Media contoh lokal</text><text x="400" y="590" text-anchor="middle" fill="white" font-family="Arial" font-size="25">Tidak dipublikasikan</text></svg>')).png().toBuffer();
 await page.route('**/api/v1/assets?*',r=>r.fulfill({json:{assets:[{id:asset,brand_id:brand,filename:'simulasi-ux13.png',width:800,height:1000,mime:'image/png',state:'ready',checksum:'a'.repeat(64),rights_note:'Fixture lokal',bytes:png.length,created_at:new Date().toISOString()}]}}));
 await page.route(`**/api/v1/assets/${asset}/file`,r=>r.fulfill({contentType:'image/png',body:png}));
 page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes.push(r.url());});
 for(const [provider,label] of [['threads','Threads'],['instagram','Instagram'],['facebook','Facebook']]){
  await page.goto(`/app/${provider}/content/new?brand=${brand}&at=2099-11-01T18%3A00`);
  const preview=page.getByTestId(`${provider}-preview`),caption=`SIMULASI UX — ${label}. Caption, media, dan waktu disiapkan di satu tempat. Ini contoh lokal, tidak untuk dipublikasikan.`;
  await page.getByLabel(`Caption ${label}`,{exact:true}).fill(caption);await expect(preview).toContainText(caption);
  await page.getByRole('button',{name:'Tambah media',exact:true}).click();await expect(page.getByRole('dialog',{name:'Tambahkan media',exact:true})).toBeVisible();await page.getByText('Pilih dari Media brand',{exact:true}).click();await page.getByRole('button',{name:'Gunakan simulasi-ux13.png',exact:true}).click();await expect(preview.locator('img')).toBeVisible();
  await expect(page.getByLabel('Tanggal dan jam',{exact:true})).toHaveValue('2099-11-01T18:00');await expect(page.getByRole('button',{name:'Simpan draf',exact:true})).toBeVisible();
  const phoneWidth=await preview.evaluate(e=>e.getBoundingClientRect().width);await page.getByRole('button',{name:'Pratinjau desktop',exact:true}).click();await expect.poll(()=>preview.evaluate(e=>e.getBoundingClientRect().width)).toBeGreaterThan(phoneWidth);await page.getByRole('button',{name:'Pratinjau ponsel',exact:true}).click();await expect.poll(()=>preview.evaluate(e=>Math.round(e.getBoundingClientRect().width))).toBe(Math.round(phoneWidth));
  await expect(page.getByRole('heading',{level:1})).toBeInViewport();await expect(page.getByRole('button',{name:'Simpan draf',exact:true})).toBeInViewport();await page.screenshot({path:`${out}/${provider}-desktop.png`});
  if(provider==='instagram'){await page.setViewportSize({width:887,height:528});await page.screenshot({path:`${out}/instagram-reference-size.png`});await page.setViewportSize({width:1366,height:900});}
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.getByRole('button',{name:'Simpan draf',exact:true}).scrollIntoViewIfNeeded();await expect(page.getByRole('button',{name:'Simpan draf',exact:true})).toBeInViewport();await page.screenshot({path:`${out}/${provider}-mobile.png`});await preview.scrollIntoViewIfNeeded();await expect(preview).toBeVisible();await page.screenshot({path:`${out}/${provider}-preview-mobile.png`});await page.setViewportSize({width:1366,height:900});
 }
 expect(writes).toEqual([]);
});

test('caption tools insert at the cursor, notes stay outside preview and close/cancel preserve dirty drafts through the dialog',async({page})=>{
 await login(page);await page.goto('/app/threads/content/new');const caption=page.getByLabel('Caption Threads',{exact:true});await caption.fill('Halo dunia');await caption.evaluate((e:HTMLTextAreaElement)=>{e.focus();e.setSelectionRange(5,5);});
 await page.getByRole('button',{name:'Tambah emoji',exact:true}).click();await page.getByRole('button',{name:'Sisipkan 😊',exact:true}).click();await expect(caption).toHaveValue('Halo 😊dunia');await page.getByRole('button',{name:'Sisipkan hashtag',exact:true}).click();await expect(caption).toHaveValue('Halo 😊#dunia');
 await page.getByText('Catatan',{exact:true}).click();await page.getByLabel('Catatan internal',{exact:true}).fill('Catatan pribadi tidak masuk caption');await expect(page.getByTestId('threads-preview')).not.toContainText('Catatan pribadi');await page.getByText('Catatan',{exact:true}).click();
 await page.getByRole('link',{name:'Tutup composer',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Tinggalkan perubahan?',exact:true});await expect(dialog).toBeVisible();await page.getByRole('button',{name:'Tetap di halaman ini',exact:true}).click();await expect(caption).toHaveValue('Halo 😊#dunia');
 await page.getByRole('link',{name:'Batal',exact:true}).click();await expect(dialog).toBeVisible();await page.getByRole('button',{name:'Tinggalkan perubahan dan lanjutkan',exact:true}).click();await expect(page).toHaveURL(/\/app\/threads\?/);expect(await page.evaluate(()=>document.body.style.overflow)).not.toBe('hidden');
});
