import {test,expect,selectBrand,type Page} from '../e2e-fixtures.js';
import {readFileSync,mkdirSync} from 'node:fs';
mkdirSync('.local/e2e/ux7',{recursive:true});
async function login(page:Page){
 const c=JSON.parse(readFileSync('.local/e2e-auth.json','utf8'));await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill(c.email);await page.getByLabel('Password',{exact:true}).fill(c.password);await page.getByRole('button',{name:'Masuk ke ruang kerja',exact:true}).click();await expect(page).toHaveURL(/\/app$/);
}
test('brand popover contains registered brands plus add only, supports keyboard, outside close and mobile',async({page})=>{
 await page.setViewportSize({width:1440,height:1000});await login(page);await selectBrand(page,{label:'Brand A'});let mutations=0;page.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')mutations++;});
 const picker=page.getByLabel('Brand aktif',{exact:true}),popup=page.getByRole('dialog',{name:'Pilih brand'});await picker.focus();await page.keyboard.press('ArrowDown');await expect(popup).toBeVisible();
 await expect(page.getByRole('option',{name:'Brand A',exact:true})).toBeFocused();await expect(page.getByRole('option',{name:'Brand A',exact:true})).toHaveAttribute('aria-selected','true');
 await expect(popup.getByRole('button',{name:'Tambah brand',exact:true})).toBeVisible();await expect(popup).not.toContainText('Kelola seluruh brand');await expect(popup).not.toContainText('Ringkasan seluruh brand');
 await page.keyboard.press('ArrowDown');await expect(page.getByRole('option',{name:'Brand B',exact:true})).toBeFocused();await page.keyboard.press('Home');await expect(page.getByRole('option',{name:'Brand A',exact:true})).toBeFocused();await page.keyboard.press('End');await expect(popup.getByRole('option').last()).toBeFocused();await page.keyboard.press('Escape');await expect(popup).toHaveCount(0);await expect(picker).toBeFocused();
 await picker.click();await page.getByRole('heading',{name:'Ringkasan brand',exact:true}).click();await expect(popup).toHaveCount(0);
 await picker.click();await page.keyboard.press('Shift+Tab');await expect(popup.getByRole('button',{name:'Tambah brand',exact:true})).toBeFocused();await page.keyboard.press('Tab');await expect(page.getByRole('option',{name:'Brand A',exact:true})).toBeFocused();await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Gunakan tema terang'}).click();await picker.click();await page.screenshot({path:'.local/e2e/ux7/brand-picker-desktop.png'});
 await page.keyboard.press('Escape');await page.setViewportSize({width:390,height:844});await picker.click();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);await page.screenshot({path:'.local/e2e/ux7/brand-picker-mobile.png'});
 await page.getByRole('option',{name:'Brand B',exact:true}).click();await expect(picker).toContainText('Brand B');await expect(popup).toHaveCount(0);await page.reload();await expect(picker).toContainText('Brand B');expect(mutations).toBe(0);
});
test('empty workspace keeps only add action in the picker and opens new brand without saving',async({page})=>{
 await login(page);await page.route('**/api/v1/brands?include_archived=true',r=>r.fulfill({json:{brands:[]}}));await page.reload();const picker=page.getByLabel('Brand aktif',{exact:true});await expect(picker).toBeEnabled();await picker.click();const popup=page.getByRole('dialog',{name:'Pilih brand'});await expect(popup.getByRole('option')).toHaveCount(0);await expect(popup.getByRole('button')).toHaveCount(1);await popup.getByRole('button',{name:'Tambah brand',exact:true}).click();await expect(page).toHaveURL(/\/app\/brands\/new$/);await expect(page.getByLabel('Nama brand')).toBeVisible();
});
