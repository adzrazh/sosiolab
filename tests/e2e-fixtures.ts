import {test as base,expect,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createPool} from '../packages/database/index.js';
export {expect,type Page} from '@playwright/test';

export async function fixtureBrandId(page:Page,name='Brand A'){
 const result=await(await page.request.get('/api/v1/brands')).json() as {brands:{id:string;name:string}[]};const brand=result.brands.find(b=>b.name===name);expect(brand).toBeTruthy();return brand!.id;
}

/** Existing workspace tests explicitly assume confirmed channels. This only mocks the read model,
 * never creates credentials, accounts, permits or provider requests. Onboarding tests do not use it. */
export async function connectedChannels(page:Page){
 await page.route(/\/api\/v1\/(?:connections|instagram\/connections|facebook\/connections)\?brand_id=/,r=>{
  const url=new URL(r.request().url()),provider=url.pathname.includes('/instagram/')?'instagram':url.pathname.includes('/facebook/')?'facebook':'threads',id=provider==='threads'?'11111111-1111-4111-8111-111111111111':provider==='instagram'?'22222222-2222-4222-8222-222222222222':'33333333-3333-4333-8333-333333333333';
  return r.fulfill({json:{connections:[{id,brand_id:url.searchParams.get('brand_id'),provider,state:'connected',account_id:id,provider_account_id:'123456789',version:1,candidate:null,reason:null,active_attempt_id:null,refresh:null,created_at:'2026-10-29T00:00:00Z',updated_at:'2026-10-29T00:00:00Z',checked_at:'2026-10-29T00:00:00Z',granted_scopes:[],token_expires_at:'2099-01-01T00:00:00Z',...provider==='facebook'?{page_name:'Page fixture',candidates:[],tasks:[],access_valid_until:'2099-01-01T00:00:00Z',review_expires_at:null}:{username:'workspace_fixture',display_name:'Workspace fixture',account_type:'BUSINESS'},mode:'live',is_mock:false,publishing_paused:true,missing_scopes:[]}]}});
 });
}

export async function selectBrand(page:Page,value:string|{label:string}){
 const trigger=page.getByLabel('Brand aktif',{exact:true});await expect(trigger).toBeEnabled();
 if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
 const option=typeof value==='string'?page.getByRole('listbox',{name:'Brand terdaftar'}).locator(`[role="option"][data-brand-id="${value}"]`):page.getByRole('option',{name:value.label,exact:true});
 await option.click();
}

/** Each browser test gets a fresh login-rate window in its disposable schema only.
 * The application limits and the production/local application databases are untouched. */
export const test=base.extend<{isolatedLoginBucket:void}>({
 isolatedLoginBucket:[async({baseURL},use)=>{
  if(baseURL!=='http://127.0.0.1:4312')throw new Error('Login fixture requires the isolated E2E server.');
  const metadata=JSON.parse(await readFile('.local/e2e-auth.json','utf8')) as {schema:string};
  if(!/^test_e2e_[a-f0-9]{32}$/.test(metadata.schema))throw new Error('Invalid E2E schema.');
  const url=new URL(process.env.TEST_DATABASE_URL!);
  if(url.hostname!=='127.0.0.1'||url.port!=='55439'||url.pathname!=='/sosiolab_test')throw new Error('Login fixture requires the local test database.');
  url.searchParams.set('options',`-c search_path=${metadata.schema}`);const pool=createPool(url.toString());
  try{
   if((await pool.query('SELECT current_schema() AS name')).rows[0].name!==metadata.schema)throw new Error('Unexpected E2E schema.');
   await pool.query('DELETE FROM login_attempts');
  }finally{await pool.end();}
  await use();
 },{auto:true}]
});
