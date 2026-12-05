import {test,expect,connectedChannels,type Page,selectBrand} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
const out='.local/e2e/f5n';mkdirSync(out,{recursive:true});const require=createRequire(import.meta.url),exec=promisify(execFile);
async function login(page:Page){await connectedChannels(page);const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand A'});return (await page.getByLabel('Brand aktif',{exact:true}).getAttribute('data-brand-id'))!;}
async function upload(page:Page,kind:'image'|'video',name:string,bytes:Buffer){await page.getByRole('button',{name:'Tambah media',exact:true}).click();await page.getByLabel('Sumber dan hak penggunaan',{exact:true}).fill('Media fixture lokal; tidak dipublikasikan.');await page.getByLabel('File media',{exact:true}).setInputFiles({name,mimeType:kind==='video'?'video/mp4':'image/png',buffer:bytes});await page.getByRole('button',{name:'Unggah dan gunakan',exact:true}).click();await expect(page.getByRole('dialog',{name:'Tambahkan media',exact:true})).toHaveCount(0);}

test('MP4 upload replays lost and unreadable responses and creates one usable asset',async({page})=>{
 const brand=await login(page);
 const path=resolve(out,'resumable-video.mp4');
 await exec(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i','testsrc2=s=540x960:r=30','-t','5','-c:v','libx264','-preset','ultrafast','-crf','12','-pix_fmt','yuv420p','-movflags','+faststart','-use_editlist','0','-an','-y',path],{timeout:20000,windowsHide:true});
 const bytes=readFileSync(path);
 expect(bytes.length).toBeGreaterThan(1024*1024+256*1024);
 const offsets:number[]=[];
 const chunkSizes:number[]=[];
 const prepareKeys:string[]=[],finalizeKeys:string[]=[];
 await page.route('**/api/v1/brands/*/video-uploads',async route=>{
  prepareKeys.push(route.request().headers()['idempotency-key']);
  if(prepareKeys.length===1){
   expect((await route.fetch()).ok()).toBe(true);
   await route.fulfill({status:200,contentType:'text/html',body:'<html>Temporary response</html>'});
  }else await route.continue();
 });
 await page.route('**/api/v1/video-uploads/*/chunk',async route=>{
  offsets.push(Number(route.request().headers()['upload-offset']));
  chunkSizes.push(route.request().postDataBuffer()?.length??0);
  if(offsets.length===1){
   const committed=await route.fetch();
   expect(committed.ok()).toBe(true);
   await route.abort('failed');
  }else if(offsets.length===2){
   expect((await route.fetch()).ok()).toBe(true);
   await route.fulfill({status:200,contentType:'application/json',body:'{"upload":'});
  }else await route.continue();
 });
 await page.route('**/api/v1/video-uploads/*/finalize',async route=>{
  finalizeKeys.push(route.request().headers()['idempotency-key']);
  if(finalizeKeys.length===1){
   expect((await route.fetch()).ok()).toBe(true);
   await route.fulfill({status:200,contentType:'application/json',body:'{}'});
  }else await route.continue();
 });
 await page.goto('/app/instagram/content/new');
 await upload(page,'video','resumable-video.mp4',bytes);
 expect(offsets.slice(0,4)).toEqual([0,0,0,1024*1024]);
 expect(chunkSizes.slice(0,4)).toEqual([1024*1024,256*1024,256*1024,256*1024]);
 expect(prepareKeys).toEqual([prepareKeys[0],prepareKeys[0]]);
 expect(finalizeKeys).toEqual([finalizeKeys[0],finalizeKeys[0]]);
 await expect(page.getByTestId('instagram-preview').getByLabel('Pratinjau video')).toBeVisible();
 const report=await (await page.request.get(`/api/v1/assets?brand_id=${brand}`)).json();
 expect(report.assets.filter((asset:{filename:string})=>asset.filename==='resumable-video.mp4')).toHaveLength(1);
});

test('Facebook Reel opens the same playable draft for direct scheduling when the worker is ready', async ({page}) => {
 const brand = await login(page);
 const path = resolve(out, 'facebook-reel-fixture.mp4');
 await exec(require('ffmpeg-static') as string, ['-v','error','-f','lavfi','-i','color=c=blue:s=540x960:r=30','-f','lavfi','-i','anoisesrc=sample_rate=48000:seed=42','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-ac','2','-b:a','192k','-movflags','+faststart','-use_editlist','0','-y',path], {windowsHide:true,timeout:20000});
 const caption = `Reel Facebook ${randomUUID()}`;
 const time = '2099-11-04T18:30';
 await page.goto(`/app/facebook/content/new?brand=${brand}&at=${encodeURIComponent(time)}`);
 await page.getByLabel('Caption Facebook').fill(caption);
 await upload(page, 'video', 'facebook-reel.mp4', readFileSync(path));
 await expect(page.locator('.compose-format')).toHaveText('REEL · Video');
 const preview = page.getByTestId('facebook-preview').getByLabel('Pratinjau video');
 await expect(preview).toBeVisible();
 await expect.poll(() => preview.evaluate(element => (element as HTMLVideoElement).videoWidth)).toBe(540);
 await expect(page.getByRole('button',{name:'Jadwalkan',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Simpan draf',exact:true}).click();
 await expect(page).toHaveURL(/saved=draft/);
 await page.locator('.calendar-chip[data-status=draft]:visible').filter({hasText:caption}).click();
 await expect(page.getByLabel('Caption Facebook')).toHaveValue(caption);
 await expect(page.getByLabel('Tanggal dan jam')).toHaveValue(time);
 await expect(preview).toBeVisible();
 const id = new URL(page.url()).searchParams.get('compose');
 const response = await page.request.get(`/api/v1/content/${id}`);
 expect(response.ok()).toBe(true);
 const {content} = await response.json();
 expect(content.revision.draft_plan).toMatchObject({provider:'facebook',local_time:time,timezone:'Asia/Jakarta'});
 expect(content.revision.variants).toEqual([expect.objectContaining({provider:'facebook',format:'video',text:caption,assets:[expect.objectContaining({mime:'video/mp4'})]})]);
 expect(content.revision.variants[0].assets[0].video.audio_bitrate).toBeGreaterThanOrEqual(128_000);
 expect(content.approvals).toEqual([]);

 const assetId = content.revision.variants[0].assets[0].id;
 await page.goto(`/app/facebook/content/new?brand=${brand}`);
 await page.getByRole('button',{name:'Tambah media',exact:true}).click();
 await page.getByText('Pilih dari Media brand',{exact:true}).click();
 await page.getByRole('button',{name:'Gunakan facebook-reel.mp4',exact:true}).click();
 await expect(preview).toHaveAttribute('src', `/api/v1/assets/${assetId}/file`);

 const account=randomUUID(),approval=randomUUID();
 await page.route('**/api/v1/facebook-publishing/readiness',route=>route.fulfill({json:{readiness:{available:true,automatic_scheduling:true}}}));
 await page.route('**/api/v1/facebook-publishing/workspace?*',route=>route.fulfill({json:{accounts:[{id:account,brand_id:brand,provider:'facebook',display_name:'Page fixture',is_mock:false,binding_version:1,publishing_paused:false}]}}));
 await page.route(`**/api/v1/facebook-publishing/content/${id}/preflight`,route=>{
  expect(route.request().postDataJSON()).toMatchObject({provider:'facebook',account_id:account,local_time:time,timezone:'Asia/Jakarta'});
  return route.fulfill({json:{preflight:{ready:true,issues:[]}}});
 });
 await page.route(`**/api/v1/facebook-publishing/content/${id}/approve`,route=>route.fulfill({json:{approval:{id:approval,content_id:id,brand_id:brand,account_id:account,provider:'facebook',approval_version:1,snapshot_hash:'a'.repeat(64),snapshot:{revision_no:content.version,binding_version:1}}}}));
 await page.route(`**/api/v1/facebook-publishing/approvals/${approval}/schedule`,route=>route.fulfill({json:{delivery:{id:randomUUID(),approval_id:approval,content_id:id,brand_id:brand,account_id:account,provider:'facebook',local_time:time,timezone:'Asia/Jakarta'}}}));
 await page.goto(`/app/facebook/content/${id}?brand=${brand}`);
 await expect(page.getByLabel('Caption Facebook')).toHaveValue(caption);
 await page.getByRole('button',{name:'Jadwalkan',exact:true}).click();
 await expect(page).toHaveURL(/saved=scheduled/);

 const scheduledAt='2099-11-04T11:30:00.000Z';
 await page.route('**/api/v1/publishing-calendar?*',route=>route.fulfill({json:{calendar:{timezone:'Asia/Jakarta',truncated:false,entries:[{
  id:approval,brand_id:brand,content_id:id,account_id:account,account_name:'Page fixture',provider:'facebook',is_mock:false,title:caption,text:caption,
  asset_id:assetId,asset_mime:'video/mp4',scheduled_at:scheduledAt,local_time:time,timezone:'Asia/Jakarta',delivery_id:randomUUID(),
  status:'failed',reason:'preparation_retry_exhausted',invalidated:false,paused:false,remote_id:null,
 }]}}}));
 await page.goto(`/app/facebook/list?brand=${brand}&date=2099-11-04`);
 await page.getByRole('button',{name:`Buka detail ${caption}`,exact:true}).click();
 const snapshot=page.getByLabel('Video pada snapshot');
 await expect(snapshot).toHaveAttribute('src',`/api/v1/assets/${assetId}/file`);
 await expect.poll(()=>snapshot.evaluate(element=>(element as HTMLVideoElement).videoWidth)).toBe(540);
});
test('Reel upload persists exact placement with feed off by default; preview is vertical and schedule never calls image preparation',async({page})=>{
 await page.setViewportSize({width:1366,height:900});const brand=await login(page),path=resolve(out,'reel-fixture.mp4');await exec(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i','color=c=purple:s=360x640:r=30','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-use_editlist','0','-an','-y',path],{windowsHide:true,timeout:20000});
 await page.goto(`/app/instagram/content/new?brand=${brand}&at=2099-11-01T18%3A00`);const picker=page.getByLabel('Jenis posting Instagram',{exact:true});await expect(picker).toHaveValue('post');await expect(picker.locator('option[value=trial]')).toHaveAttribute('disabled','');await page.getByLabel('Caption Instagram',{exact:true}).fill('REEL fixture — bukan posting gambar feed.');await upload(page,'video','reel.mp4',readFileSync(path));await expect(picker).toHaveValue('reel');await expect(page.getByRole('checkbox',{name:'Bagikan Reel juga ke feed',exact:false})).not.toBeChecked();await expect(page.getByTestId('instagram-preview').getByLabel('Pratinjau video',{exact:true})).toBeVisible();await page.screenshot({path:out+'/reel-desktop.png'});await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await expect(page).toHaveURL(/saved=draft/);await page.locator('.calendar-chip[data-status=draft]:visible').filter({hasText:'REEL fixture'}).first().click();await expect(picker).toHaveValue('reel');await expect(page.getByRole('checkbox',{name:'Bagikan Reel juga ke feed',exact:false})).not.toBeChecked();
 const id=new URL(page.url()).searchParams.get('compose'),record=(await(await page.request.get(`/api/v1/content/${id}`)).json()).content;expect(record.revision.variants[0]).toMatchObject({format:'video',instagram:{type:'reel',share_to_feed:false}});
 const account=randomUUID(),approval=randomUUID(),delivery=randomUUID();let imageCalls=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/instagram-images'))imageCalls++;});await page.route('**/api/v1/instagram-publishing/readiness',r=>r.fulfill({json:{readiness:{available:true}}}));await page.route('**/api/v1/instagram-publishing/workspace?*',r=>r.fulfill({json:{accounts:[{id:account,brand_id:brand,provider:'instagram',display_name:'@fixture',is_mock:false,binding_version:1,publishing_paused:true}]}}));
 await page.route('**/api/v1/instagram-publishing/content/*/preflight',r=>{expect(r.request().postDataJSON()).toMatchObject({instagram_image_ids:[],instagram_ai_generated:false});return r.fulfill({json:{preflight:{ready:true,issues:[]}}});});await page.route('**/api/v1/instagram-publishing/content/*/approve',r=>r.fulfill({json:{approval:{id:approval,content_id:id,brand_id:brand,account_id:account,provider:'instagram',approval_version:1,snapshot_hash:'a'.repeat(64),snapshot:{revision_no:record.version,binding_version:1}}}}));await page.route(`**/api/v1/instagram-publishing/approvals/${approval}/schedule`,r=>r.fulfill({json:{delivery:{id:delivery,approval_id:approval,content_id:id,brand_id:brand,account_id:account,provider:'instagram',local_time:'2099-11-01T18:00',timezone:'Asia/Jakarta'}}}));await page.reload();await expect(page.getByRole('button',{name:'Jadwalkan',exact:true})).toBeEnabled();const previewVideo=page.getByTestId('instagram-preview').getByLabel('Pratinjau video',{exact:true});await previewVideo.evaluate(async e=>{const v=e as HTMLVideoElement;v.muted=true;await v.play();});await expect.poll(()=>previewVideo.evaluate(e=>(e as HTMLVideoElement).currentTime)).toBeGreaterThan(.2);await previewVideo.evaluate(e=>(e as HTMLVideoElement).pause());await page.screenshot({path:out+'/reel-ready-desktop.png'});await page.getByRole('button',{name:'Jadwalkan',exact:true}).click();await expect(page).toHaveURL(/saved=scheduled/);expect(imageCalls).toBe(0);
});
test('Post supports ordered carousel previews and saved drafts; Story keeps its own format and does not hide invalid caption',async({page})=>{
 await page.setViewportSize({width:1366,height:900});await login(page);await page.goto('/app/instagram/content/new');const png=await sharp({create:{width:400,height:500,channels:3,background:'#6644dd'}}).png().toBuffer();await page.getByLabel('Caption Instagram',{exact:true}).fill('Carousel fixture '+randomUUID());await upload(page,'image','first.png',png);await upload(page,'image','second.png',await sharp(png).tint('#dd4466').png().toBuffer());await expect(page.getByTestId('instagram-preview')).toContainText('1 / 2');await page.getByRole('button',{name:'Media berikutnya',exact:true}).click();await expect(page.getByTestId('instagram-preview')).toContainText('2 / 2');await page.getByRole('button',{name:'Pindahkan media 2 ke kiri',exact:true}).click();await expect(page.locator('.post-attached').first()).toHaveAttribute('title','second.png');await page.screenshot({path:out+'/carousel-desktop.png'});await page.getByLabel('Tanggal dan jam',{exact:true}).fill('2099-11-02T18:00');await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await expect(page).toHaveURL(/saved=draft/);
 await page.goto('/app/instagram/content/new');await page.getByLabel('Caption Instagram',{exact:true}).fill('Caption tidak boleh dibuang diam-diam.');await page.getByLabel('Jenis posting Instagram',{exact:true}).selectOption('story');await expect(page.getByLabel('Caption Instagram',{exact:true})).toHaveValue('Caption tidak boleh dibuang diam-diam.');await expect(page.getByText('Story untuk akun Business.',{exact:false})).toBeVisible();await page.getByLabel('Caption Instagram',{exact:true}).fill('');const story=await sharp({create:{width:360,height:640,channels:3,background:'#779955'}}).png().toBuffer();await page.getByRole('button',{name:'Tambah media',exact:true}).click();await page.getByLabel('Sumber dan hak penggunaan',{exact:true}).fill('Fixture');await page.getByLabel('File media',{exact:true}).setInputFiles({name:'story.png',mimeType:'image/png',buffer:story});await page.getByRole('button',{name:'Unggah dan gunakan',exact:true}).click();await expect(page.getByTestId('instagram-preview').locator('.instagram-placement-name')).toHaveText('Story');await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:out+'/story-mobile.png'});await page.getByRole('button',{name:'Simpan draf',exact:true}).click();await expect(page).toHaveURL(/saved=draft/);
});


test('Media library accepts real MP4 and the Instagram picker keeps an existing image when a video is selected',async({page})=>{
 await login(page);const path=resolve(out,'library-video-fixture.mp4');await exec(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i','color=c=teal:s=360x640:r=30','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart','-use_editlist','0','-an','-y',path],{windowsHide:true,timeout:20000});
 await page.goto('/app/media');const input=page.getByLabel('File gambar atau video',{exact:true});await expect(input).toHaveAttribute('accept',/video\/mp4/);await input.setInputFiles({name:'library-video.mp4',mimeType:'video/mp4',buffer:readFileSync(path)});await page.getByLabel('Hak penggunaan dan sumber aset',{exact:true}).fill('Video fixture lokal; bukan posting nyata.');await page.getByRole('button',{name:'Unggah dan validasi',exact:true}).click();await expect(page.getByRole('heading',{name:'library-video.mp4',exact:true})).toBeVisible();await expect(page.locator('.asset-card').filter({hasText:'library-video.mp4'}).locator('video')).toBeVisible();
 await page.goto('/app/instagram/content/new');const png=await sharp({create:{width:400,height:500,channels:3,background:'#445566'}}).png().toBuffer();await upload(page,'image','keep-image.png',png);await page.getByRole('button',{name:'Tambah media',exact:true}).click();await page.getByText('Pilih dari Media brand',{exact:true}).click();await expect(page.getByRole('button',{name:'Gunakan library-video.mp4',exact:true}).locator('video')).toHaveAttribute('preload','none');await page.getByRole('button',{name:'Gunakan library-video.mp4',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Lepaskan gambar');await expect(page.locator('.post-attached')).toHaveAttribute('title','keep-image.png');await expect(page.getByLabel('Jenis posting Instagram',{exact:true})).toHaveValue('post');
 await page.getByRole('button',{name:'Lepaskan gambar dari posting',exact:true}).click();await page.getByRole('button',{name:'Tambah media',exact:true}).click();await page.getByText('Pilih dari Media brand',{exact:true}).click();await page.getByRole('button',{name:'Gunakan library-video.mp4',exact:true}).click();await expect(page.getByLabel('Jenis posting Instagram',{exact:true})).toHaveValue('reel');await expect(page.getByTestId('instagram-preview').getByLabel('Pratinjau video',{exact:true})).toBeVisible();await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:out+'/video-library-to-reel-mobile.png'});
});
