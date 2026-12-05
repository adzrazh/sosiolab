import {test,expect} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
import {createPool} from '../../packages/database/index.js';
import {TokenVault} from '../../packages/security/token-vault.js';
import {enrollOwnerMfa} from '../../packages/security/owner-mfa.js';
import {newTotpSecret,totpCode} from '../../packages/security/totp.js';
test('owner MFA UI accepts a new code and rejects replay without exposing provisioning secrets',async({page})=>{
 const fixture=JSON.parse(readFileSync('.local/e2e-auth.json','utf8')) as {email:string;password:string;schema:string};
 if(!/^test_e2e_[a-f0-9]{32}$/.test(fixture.schema))throw new Error('Invalid isolated schema');
 const connection=new URL(process.env.TEST_DATABASE_URL!);connection.searchParams.set('options',`-c search_path=${fixture.schema}`);const pool=createPool(connection.toString());
 const key=JSON.parse(readFileSync('.local/e2e-vault.json','utf8')).key as string,vault=new TokenVault(new Map([['fixture',Buffer.from(key,'base64url')]]),'fixture');
 const owner=(await pool.query('SELECT u.id,m.workspace_id FROM users u JOIN memberships m ON m.user_id=u.id WHERE email=$1',[fixture.email])).rows[0],secret=newTotpSecret(),now=new Date(),step=Math.floor(now.getTime()/30000);
 mkdirSync('.local/e2e/f4prep',{recursive:true});
 try{
  await page.goto('/contact');await expect(page.locator('main')).toContainText('Ramlan Hamdani');await expect(page.locator('main')).toContainText('ramlannhamdani@gmail.com');await expect(page.locator('main')).not.toContainText('MOCKUP');await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'.local/e2e/f4prep/contact-real.png',fullPage:true});
  await enrollOwnerMfa(pool,vault,owner.id,owner.workspace_id,secret,totpCode(secret,step-1),new Date(now.getTime()-30000));
  await page.goto('/login');await expect(page.getByLabel('Kode autentikator',{exact:true})).toBeVisible();
  await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'.local/e2e/f4prep/login-desktop.png',fullPage:true});
  await page.getByLabel('Email',{exact:true}).fill(fixture.email);await page.getByLabel('Password',{exact:true}).fill(fixture.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page.getByRole('alert')).toContainText('kode autentikator');
  await page.getByLabel('Kode autentikator',{exact:true}).fill(totpCode(secret,step));await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
  await page.context().clearCookies();await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(fixture.email);await page.getByLabel('Password',{exact:true}).fill(fixture.password);await page.getByLabel('Kode autentikator',{exact:true}).fill(totpCode(secret,step));await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page.getByRole('alert')).toContainText('kode autentikator');
  await page.getByLabel('Email',{exact:true}).clear();await page.getByLabel('Password',{exact:true}).clear();await page.setViewportSize({width:390,height:844});await page.screenshot({path:'.local/e2e/f4prep/login-mobile.png',fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
 }finally{await pool.query('DELETE FROM owner_mfa WHERE user_id=$1',[owner.id]);await pool.query('DELETE FROM sessions WHERE user_id=$1',[owner.id]);await pool.end();}
});
