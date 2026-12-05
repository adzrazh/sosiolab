import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {schedulerFixture} from './scheduler-fixture.js';
import {PublishingCalendarService} from '../packages/domain/publishing-calendar.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {resolve} from 'node:path';
import type {InjectOptions} from 'fastify';

test('channel reads filter snapshots and latest content before limits, retain brand authorization and never mutate schedules',async()=>{
 const f=await schedulerFixture();
 try{
  const thread=await f.delivery(),facebook=await f.editorial.createMockAccount(f.principal,f.brand,{provider:'facebook',display_name:'Facebook fixture'},randomUUID());
  const input={...thread.input,title:'Facebook only',variants:[{provider:'facebook' as const,format:'text' as const,text:'Facebook fixture',asset_ids:[],alt_text:''}]};
  const fb=await f.editorial.createContent(f.principal,f.brand,input,randomUUID());
  await f.editorial.approve(f.principal,fb.id,{expected_version:1,provider:'facebook',account_id:facebook.id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true},randomUUID());
  const shared=await f.editorial.createContent(f.principal,f.brand,{...input,title:'Shared',variants:[...thread.input.variants,...input.variants]},randomUUID());
  const before=(await f.pool.query('SELECT to_jsonb(d) AS row FROM deliveries d ORDER BY id')).rows;
  const calendar=new PublishingCalendarService(f.pool),day=f.at.toISOString().slice(0,10),query={brand_id:f.brand,from:day,to:day,timezone:'UTC'};
  assert.deepEqual((await calendar.read(f.principal,{...query,provider:'threads'})).entries.map(e=>e.content_id),[thread.content.id]);
  assert.deepEqual((await calendar.read(f.principal,{...query,provider:'facebook'})).entries.map(e=>e.content_id),[fb.id]);
  assert.equal((await calendar.read(f.principal,{...query,provider:'instagram'})).entries.length,0);
  assert.equal((await calendar.read(f.principal,{...query,brand_id:f.otherBrand,provider:'facebook'})).entries.length,0);
  assert.deepEqual(new Set((await f.editorial.listContent(f.principal,f.brand,'facebook')).map(c=>c.id)),new Set([fb.id,shared.id]));
  await f.editorial.reviseContent(f.principal,shared.id,{...thread.input,title:'Shared now Threads only',expected_version:1},randomUUID());
  assert.deepEqual((await f.editorial.listContent(f.principal,f.brand,'facebook')).map(c=>c.id),[fb.id]);
  // 500 newer Threads records must not hide the older Facebook draft under a post-query filter.
  const client=await f.pool.connect();
  try{await client.query('BEGIN');const ids=Array.from({length:500},()=>randomUUID());
   await client.query('INSERT INTO content_items(id,workspace_id,brand_id,updated_at) SELECT unnest($1::uuid[]),$2,$3,clock_timestamp()',[ids,f.workspace,f.brand]);
   await client.query('INSERT INTO content_revisions(id,workspace_id,brand_id,content_item_id,revision_no,profile_revision_id,payload,created_by) SELECT gen_random_uuid(),$2,$3,unnest($1::uuid[]),1,$4,(SELECT payload FROM content_revisions WHERE id=$5),$6',[ids,f.workspace,f.brand,f.profile.id,thread.content.revision.id,f.owner]);
   await client.query('COMMIT');}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  assert.deepEqual((await f.editorial.listContent(f.principal,f.brand,'facebook')).map(c=>c.id),[fb.id]);
  for(const provider of ['tiktok','',"threads' OR true --"]){
   await assert.rejects(calendar.read(f.principal,{...query,provider}),e=>e instanceof Error&&'status' in e&&e.status===422);
   await assert.rejects(f.editorial.listContent(f.principal,f.brand,provider),e=>e instanceof Error&&'status' in e&&e.status===422);
  }
  await assert.rejects(calendar.read({...f.principal,workspaceId:randomUUID()},{...query,provider:'threads'}));
  await assert.rejects(f.editorial.listContent({...f.principal,workspaceId:randomUUID()},f.brand,'facebook'));
  assert.deepEqual((await f.pool.query('SELECT to_jsonb(d) AS row FROM deliveries d ORDER BY id')).rows,before);
 }finally{await f.close();}
});

test('HTTP channel filters reject arrays and unsupported providers; nested workspace URLs require owner login',async()=>{
 const f=await schedulerFixture(),origin='http://127.0.0.1:4310',password='Fixture-'+randomUUID();
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,staticRoot:resolve('dist/client')}),jar:Record<string,string>={};
 async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;return r;}
 try{
  for(const provider of ['threads','instagram','facebook'])for(const section of ['','/list','/content','/content/new','/settings','/settings/publishing'])assert.equal((await req({url:`/app/${provider}${section}`})).statusCode,302);
  const csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;
  assert.equal((await req({method:'POST',url:'/api/v1/auth/login',headers:{origin,'x-csrf-token':csrf},payload:{email:f.owner+'@example.invalid',password}})).statusCode,200);
  const day=f.at.toISOString().slice(0,10),calendar=`/api/v1/publishing-calendar?brand_id=${f.brand}&from=${day}&to=${day}`;
  for(const suffix of ['&provider=tiktok','&provider=threads&provider=facebook']){
   assert.equal((await req({url:calendar+suffix})).statusCode,422);
   assert.equal((await req({url:`/api/v1/content?brand_id=${f.brand}`+suffix})).statusCode,422);
  }
  const r=await req({url:calendar+'&provider=facebook'});assert.equal(r.statusCode,200);assert.equal(r.headers['cache-control'],'no-store');
  assert.deepEqual((await req({url:`/api/v1/content?brand_id=${f.brand}&provider=facebook`})).json().contents,[]);
  for(const path of ['/app/threads/content/new','/app/instagram/list','/app/facebook/settings','/app/threads/settings/publishing'])assert.equal((await req({url:path})).statusCode,200);
 }finally{await app.close();await f.close();}
});
