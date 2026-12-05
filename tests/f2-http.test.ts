import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import sharp from 'sharp';
import { createPool, migrate } from '../packages/database/index.js';
import { buildServer } from '../apps/web/server/app.js';
import { hashPassword } from '../apps/web/server/auth.js';
import type { InjectOptions } from 'fastify';

const connection=process.env.TEST_DATABASE_URL;
if(!connection)throw new Error('TEST_DATABASE_URL wajib.');
const origin='http://127.0.0.1:4310';

function multipartBody(file:Buffer,filename='test.png',mime='image/png',rights='Karya fixture milik sendiri.') {
  const boundary=`test-boundary-${randomUUID()}`;
  const payload=Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="rights_note"\r\n\r\n${rights}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
    file,Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return {payload,contentType:`multipart/form-data; boundary=${boundary}`};
}
async function cleanupFixture(storageRoot:string) {
  const absolute=resolve(storageRoot);
  if(!absolute.startsWith(resolve('.local')+sep)||!basename(absolute).startsWith('test-f2http-'))throw new Error('Unexpected HTTP fixture cleanup target.');
  await rm(absolute,{recursive:true,force:true});
}

test('F2 HTTP editor/media/approval reuse owner auth, CSRF, brand scope and safe file handling',async(t)=>{
  const admin=createPool(connection);const schema=`test_f2http_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection);url.searchParams.set('options',`-c search_path=${schema}`);
  const pool=createPool(url.toString());await migrate(pool);
  const userId=randomUUID();const workspace=randomUUID();const foreignWorkspace=randomUUID();const brand=randomUUID();const otherBrand=randomUUID();const foreignBrand=randomUUID();
  const email=`f2http-${randomUUID()}@example.invalid`;const password=`Fixture-${randomUUID()}`;
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)',[userId,email,await hashPassword(password)]);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2),($3,$4)',[workspace,'F2 HTTP',foreignWorkspace,'Foreign HTTP']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[userId,workspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4),($5,$2,$6,$7),($8,$9,$10,$11)',[brand,workspace,'Brand A','a',otherBrand,'Brand B','b',foreignBrand,foreignWorkspace,'Foreign Brand','foreign']);
  const storageRoot=await mkdtemp(resolve('.local','test-f2http-'));
  const app=await buildServer({pool,origin,storageRoot});const jar:Record<string,string>={};let csrf='';
  async function request(options:InjectOptions) {
    const result=await app.inject({...options,remoteAddress:'127.22.33.44',headers:{cookie:Object.entries(jar).map(([key,value])=>`${key}=${value}`).join('; '),...options.headers}});
    for(const entry of result.cookies)if(entry.value)jar[entry.name]=entry.value;else delete jar[entry.name];
    return result;
  }
  const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
  const png=await sharp({create:{width:12,height:15,channels:4,background:'#7766dd'}}).png().toBuffer();
  let assetId='';let contentId='';let profileId='';
  try {
    await t.test('new editor/media/calendar endpoints require owner session',async()=>{
      for(const path of ['/api/v1/content','/api/v1/calendar','/api/v1/assets',`/api/v1/brands/${brand}/profile-revisions`,`/api/v1/brands/${brand}/mock-accounts`]) {
        assert.equal((await request({method:'GET',url:path})).statusCode,401);
      }
      const pre=await request({method:'GET',url:'/api/v1/auth/csrf'});csrf=pre.json().csrfToken;
      const login=await request({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
    });
    await t.test('multipart upload is CSRF protected, persists safe asset DTO and authenticated no-store bytes',async()=>{
      const body=multipartBody(png);const url=`/api/v1/brands/${brand}/assets`;
      const blocked=await request({method:'POST',url,headers:{origin,'content-type':body.contentType,'idempotency-key':randomUUID()},payload:body.payload});assert.equal(blocked.statusCode,403);
      const uploadHeaders={...headers(),'content-type':body.contentType};
      const result=await request({method:'POST',url,headers:uploadHeaders,payload:body.payload});
      assert.equal(result.statusCode,201);assetId=result.json().asset.id;
      assert.equal(result.json().asset.mime,'image/webp');assert.equal(result.body.includes('storage_key'),false);
      const replay=await request({method:'POST',url,headers:uploadHeaders,payload:body.payload});assert.equal(replay.statusCode,201);assert.equal(replay.json().asset.id,assetId);
      const changed=multipartBody(png,'test.png','image/png','Hak berubah.');
      const conflict=await request({method:'POST',url,headers:{...uploadHeaders,'content-type':changed.contentType},payload:changed.payload});assert.equal(conflict.statusCode,409);
      const bytes=await request({method:'GET',url:`/api/v1/assets/${assetId}/file`});
      assert.equal(bytes.statusCode,200);assert.equal(bytes.headers['content-type'],'image/webp');assert.equal(bytes.headers['cache-control'],'no-store');assert.equal(bytes.headers['x-content-type-options'],'nosniff');
      assert.equal((await sharp(bytes.rawPayload).metadata()).width,12);
      const anon=await app.inject({method:'GET',url:`/api/v1/assets/${assetId}/file`});assert.equal(anon.statusCode,401);
      assert.equal((await request({method:'GET',url:'/media/../../.env'})).statusCode,404);
    });
    await t.test('false MIME, missing rights and >5MiB uploads fail without widening JSON body limit',async()=>{
      const url=`/api/v1/brands/${brand}/assets`;
      const fake=multipartBody(Buffer.from('<script>not an image</script>'));
      assert.equal((await request({method:'POST',url,headers:{...headers(),'content-type':fake.contentType},payload:fake.payload})).statusCode,422);
      const wrong=multipartBody(png,'wrong.jpg','image/jpeg');
      assert.equal((await request({method:'POST',url,headers:{...headers(),'content-type':wrong.contentType},payload:wrong.payload})).statusCode,422);
      const rights=multipartBody(png,'rights.png','image/png','');
      assert.equal((await request({method:'POST',url,headers:{...headers(),'content-type':rights.contentType},payload:rights.payload})).statusCode,422);
      const traversal=multipartBody(png,'../../outside.png');
      const traversalResult=await request({method:'POST',url,headers:{...headers(),'content-type':traversal.contentType},payload:traversal.payload});assert.equal(traversalResult.statusCode,422);
      assert.equal(traversalResult.body.includes(storageRoot),false);
      const big=multipartBody(Buffer.alloc(5*1024*1024+1));
      assert.equal((await request({method:'POST',url,headers:{...headers(),'content-type':big.contentType},payload:big.payload})).statusCode,413);
      assert.equal((await request({method:'POST',url:'/api/v1/brands',headers:headers(),payload:{name:'x'.repeat(18000)}})).statusCode,413);
    });
    await t.test('profile and revision API persist versions, target snapshot and calendar; editing invalidates approval',async()=>{
      const scheduleDay=new Date(Date.now()+2*86400000).toISOString().slice(0,10),calendarEnd=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
      const profile=await request({method:'POST',url:`/api/v1/brands/${brand}/profile-revisions`,headers:headers(),payload:{expected_version:0,data:{product_description:'Produk fixture.',audience:'Operator lokal.',objectives:'Edukasi.',voice:'Jelas.',preferred_words:'',forbidden_words:'',visual_rules:'Aset sendiri.',cta:'Pelajari.',language:'id',pillars:['Edukasi'],claim_sources:['https://example.invalid/product'],official_domains:['example.invalid']}}});
      assert.equal(profile.statusCode,201);profileId=profile.json().profile.id;
      const input={title:'Konten uji HTTP',brief:'Konteks editorial.',sources:[{url:'https://example.invalid/product',note:'Keterangan fixture, bukan klaim nyata.',checked_at:'2026-10-23'}],profile_revision_id:profileId,variants:[{provider:'instagram',format:'image',text:'Caption fixture.',asset_ids:[assetId],alt_text:'Bidang warna fixture.'}]};
      const content=await request({method:'POST',url:`/api/v1/brands/${brand}/content`,headers:headers(),payload:input});
      assert.equal(content.statusCode,201);contentId=content.json().content.id;
      const account=await request({method:'POST',url:`/api/v1/brands/${brand}/mock-accounts`,headers:headers(),payload:{provider:'instagram',display_name:'Instagram simulasi A'}});
      assert.equal(account.statusCode,201);assert.equal(account.json().account.is_mock,true);assert.equal(account.json().account.publishing_paused,true);
      const approval=await request({method:'POST',url:`/api/v1/content/${contentId}/approvals`,headers:headers(),payload:{expected_version:1,provider:'instagram',account_id:account.json().account.id,local_time:`${scheduleDay}T08:00`,timezone:'Asia/Jakarta',reviewed_snapshot:true}});
      assert.equal(approval.statusCode,201);assert.equal(approval.json().approval.approved_by_type,'operator');assert.equal(approval.json().approval.scheduled_at,`${scheduleDay}T01:00:00.000Z`);
      const calendar=await request({method:'GET',url:`/api/v1/calendar?brand_id=${brand}&from=${scheduleDay}&to=${calendarEnd}`});
      assert.equal(calendar.statusCode,200);assert.equal(calendar.json().events.length,1);
      const revised=await request({method:'POST',url:`/api/v1/content/${contentId}/revisions`,headers:headers(),payload:{...input,expected_version:1,title:'Judul direvisi'}});
      assert.equal(revised.statusCode,201);assert.equal(revised.json().content.version,2);assert.ok(revised.json().content.approvals[0].invalidated_at);
      const revisions=await request({method:'GET',url:`/api/v1/content/${contentId}/revisions`});assert.equal(revisions.json().revisions.length,2);
    });
    await t.test('client IDs cannot cross brand/workspace, forge principal or switch publishing on',async()=>{
      const input={title:'Cross brand',brief:'',sources:[],profile_revision_id:null,variants:[{provider:'instagram',format:'image',text:'Fixture',asset_ids:[assetId],alt_text:'Fixture'}]};
      const cross=await request({method:'POST',url:`/api/v1/brands/${otherBrand}/content`,headers:headers(),payload:input});assert.equal(cross.statusCode,404);
      assert.equal((await request({method:'GET',url:`/api/v1/brands/${foreignBrand}/profile-revisions`})).statusCode,404);
      const forged=await request({method:'POST',url:`/api/v1/brands/${brand}/mock-accounts`,headers:headers(),payload:{provider:'threads',display_name:'Fake',is_mock:false,publishing_paused:false}});assert.equal(forged.statusCode,422);
      assert.equal((await request({method:'GET',url:`/api/v1/assets?brand_id=${foreignBrand}`})).statusCode,404);
      const unknown=await request({method:'POST',url:'/api/v1/operations/enable-publishing',headers:headers(),payload:{role:'owner'}});assert.equal(unknown.statusCode,404);
    });
  } finally {
    await app.close();await pool.end();await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end();
    await cleanupFixture(storageRoot);
  }
});
