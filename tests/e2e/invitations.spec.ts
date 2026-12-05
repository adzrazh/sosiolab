import {test,expect} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {totpCode} from '../../packages/security/totp.js';

test('administrator invites a separate owner who enrolls MFA and sees only their workspace on desktop and mobile',async({page,browser})=>{
  const owner=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string};
  const email=`relative-${randomUUID()}@example.invalid`,password=`Fixture-${randomUUID()}`;
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(owner.email);await page.getByLabel('Password',{exact:true}).fill(owner.password);
  await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/settings');await expect(page.getByRole('heading',{name:'Undang pengguna',exact:true})).toBeVisible();
  await page.getByLabel('Email penerima',{exact:true}).fill(email);await page.getByRole('button',{name:'Buat undangan',exact:true}).click();
  const link=page.getByLabel('Tautan undangan',{exact:true});await expect(link).toBeVisible();const url=await link.inputValue();
  expect(new URL(url).search).toBe('');expect(new URL(url).hash.length).toBe(65);
  const context=await browser.newContext(),relative=await context.newPage();relative.on('pageerror',e=>errors.push(e.message));
  try{
    await relative.goto(url);await expect(relative.getByLabel('Email undangan',{exact:true})).toHaveValue(email);
    expect(new URL(relative.url()).hash).toBe('');
    await relative.getByLabel('Nama ruang kerja',{exact:true}).fill('Ruang keluarga');await relative.getByLabel('Password baru',{exact:true}).fill(password);await relative.getByLabel('Ulangi password',{exact:true}).fill(password);
    const secret=(await relative.getByLabel('Kunci autentikator',{exact:true}).textContent())!.trim();
    await relative.setViewportSize({width:390,height:844});expect(await relative.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await relative.getByLabel('Kode autentikator',{exact:true}).fill(totpCode(secret,Math.floor(Date.now()/30000)));
    await relative.getByRole('button',{name:'Buat akun dan ruang kerja',exact:true}).click();await expect(relative.getByRole('heading',{name:'Ruang kerjamu siap.',exact:true})).toBeVisible();
    mkdirSync('.local/e2e/invitations',{recursive:true});await relative.screenshot({path:'.local/e2e/invitations/accepted-mobile.png',fullPage:true});
    await relative.getByRole('link',{name:'Masuk ke SosioLab',exact:true}).click();await relative.getByLabel('Email',{exact:true}).fill(email);await relative.getByLabel('Password',{exact:true}).fill(password);await relative.getByLabel('Kode autentikator',{exact:true}).fill(totpCode(secret,Math.floor(Date.now()/30000)+1));
    await relative.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(relative).toHaveURL(/\/app$/);
    const identity=await (await relative.request.get('/api/v1/me')).json();expect(identity.user.email).toBe(email);expect(identity.workspace.name).toBe('Ruang keluarga');expect(identity.canInvite).toBe(false);
    expect((await (await relative.request.get('/api/v1/brands')).json()).brands).toEqual([]);
    await relative.goto('/app/settings');await expect(relative.getByRole('heading',{name:'Pengaturan ruang kerjamu',exact:true})).toBeVisible();await expect(relative.getByRole('heading',{name:'Undang pengguna',exact:true})).toHaveCount(0);
    await relative.setViewportSize({width:1440,height:1000});await relative.screenshot({path:'.local/e2e/invitations/relative-settings-desktop.png',fullPage:true});
    await relative.setViewportSize({width:390,height:844});expect(await relative.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await relative.screenshot({path:'.local/e2e/invitations/relative-settings-mobile.png',fullPage:true});
    await page.reload();await expect(page.getByText('Sudah dipakai',{exact:false})).toBeVisible();
    await page.screenshot({path:'.local/e2e/invitations/admin-settings-desktop.png',fullPage:true});
    expect((await (await page.request.get('/api/v1/me')).json()).user.email).toBe(owner.email);
    expect(errors).toEqual([]);
  }finally{await context.close();}
});

test('invalid invitation explains how to obtain access without a public signup form',async({page})=>{
  await page.goto('/invite');await expect(page.getByRole('alert')).toContainText('Buka tautan undangan lengkap');
  await expect(page.getByLabel('Password baru',{exact:true})).toHaveCount(0);
});
