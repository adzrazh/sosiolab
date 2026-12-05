import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import sharp from 'sharp';
import type {InjectOptions} from 'fastify';
import {createPool,migrate} from '../packages/database/index.js';
import {DelegationService,MCP_AUDIENCE,UPLOAD_AUDIENCE} from '../packages/domain/delegation.js';
import {MediaService} from '../packages/domain/media.js';
import {UploadService} from '../packages/domain/uploads.js';
import {BrandService,type Principal} from '../packages/domain/index.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';

test('F3A owner delegation HTTP and native byte transfer enforce distinct auth, safe metadata and revocation',async t=>{
  const connection=process.env.TEST_DATABASE_URL;if(!connection)throw new Error('TEST_DATABASE_URL wajib.');
  const admin=createPool(connection),schema=`test_f3ahttp_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection);url.searchParams.set('options',`-c search_path=${schema}`);
  const pool=createPool(url.toString());await migrate(pool);
  const root=await mkdtemp(join(tmpdir(),'sosiolab-http-')),storageRoot=join(root,'media'),stagingRoot=join(root,'staging');
  const owner=randomUUID(),workspace=randomUUID(),brand=randomUUID(),email=`${randomUUID()}@example.invalid`,password=randomUUID()+randomUUID();
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)',[owner,email,await hashPassword(password)]);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)',[workspace,'F3A HTTP']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[owner,workspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)',[brand,workspace,'Brand A','a']);
  const actor:Principal={type:'owner',userId:owner,workspaceId:workspace},delegation=new DelegationService(pool);
  const origin='http://127.0.0.1:4310',app=await buildServer({pool,origin,storageRoot,stagingRoot});
  const jar:Record<string,string>={};let csrf='';
  async function request(options:InjectOptions){
    const r=await app.inject({...options,remoteAddress:options.remoteAddress??'127.0.0.1',headers:{host:'127.0.0.1:4310',cookie:Object.entries(jar).map(([k,v])=>`${k}=${v}`).join('; '),...options.headers}});
    for(const c of r.cookies)if(c.value)jar[c.name]=c.value;else delete jar[c.name];return r;
  }
  const headers=()=>({origin,'x-csrf-token':csrf});
  let aiId='',grantId='',credentialId='',credentialVersion=0,token='';
  try {
    await t.test('management requires owner browser session and CSRF; defaults inactive',async()=>{
      assert.equal((await request({method:'GET',url:'/api/v1/ai/principals'})).statusCode,401);
      csrf=(await request({method:'GET',url:'/api/v1/auth/csrf'})).json().csrfToken;
      const login=await request({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
      assert.equal((await request({method:'POST',url:'/api/v1/ai/principals',headers:{origin},payload:{display_name:'AI'}})).statusCode,403);
      assert.equal((await request({method:'POST',url:'/api/v1/ai/principals',headers:{...headers(),origin:'https://foreign.invalid'},payload:{display_name:'AI'}})).statusCode,403);
      const created=await request({method:'POST',url:'/api/v1/ai/principals',headers:headers(),payload:{display_name:'Asisten mock'}});assert.equal(created.statusCode,201);aiId=created.json().principal.id;assert.equal(created.json().principal.state,'inactive');
      const input={principal_id:aiId,brand_id:brand,capabilities:['brand:read','media:read','media:write'],account_ids:[],expires_at:new Date(Date.now()+3600000).toISOString()};
      const grant=await request({method:'POST',url:'/api/v1/ai/grants',headers:headers(),payload:input});assert.equal(grant.statusCode,201);grantId=grant.json().grant.id;assert.equal(grant.json().grant.enabled_at,null);assert.deepEqual(grant.json().grant.accounts,[]);
      assert.equal((await request({method:'POST',url:`/api/v1/ai/grants/${grantId}/enabled`,headers:headers(),payload:{expected_version:1,enabled:true}})).statusCode,422);
      assert.equal((await request({method:'POST',url:`/api/v1/ai/principals/${aiId}/state`,headers:headers(),payload:{expected_version:1,state:'active'}})).statusCode,200);
      assert.equal((await request({method:'POST',url:`/api/v1/ai/principals/${aiId}/state`,headers:headers(),payload:{expected_version:1,state:'inactive'}})).statusCode,409);
      assert.equal((await request({method:'POST',url:`/api/v1/ai/grants/${grantId}/enabled`,headers:headers(),payload:{expected_version:1,enabled:true}})).statusCode,200);
      const issued=await delegation.issueCredential(actor,aiId,{expires_at:input.expires_at});token=issued.token;credentialId=issued.id;credentialVersion=issued.version;
      const metadata=await request({method:'GET',url:'/api/v1/ai/credentials'});assert.equal(metadata.statusCode,200);assert.equal(metadata.headers['cache-control'],'no-store');assert.equal(metadata.body.includes(token),false);assert.equal(metadata.body.includes('token_hash'),false);
      assert.equal((await request({method:'POST',url:'/api/v1/ai/credentials',headers:headers(),payload:{principal_id:aiId}})).statusCode,404);
    });
    await t.test('upload bytes require native loopback host and bearer, never owner cookie; tampering is rejected',async()=>{
      const ai=await delegation.authenticateCredential(token,MCP_AUDIENCE);
      const uploads=new UploadService(pool,new MediaService(pool,storageRoot),stagingRoot);
      const bytes=await sharp({create:{width:8,height:8,channels:3,background:'#7c6be8'}}).png().toBuffer();
      const session=await uploads.prepare(ai,brand,{filename:'fixture.png',mime_type:'image/png',byte_length:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),rights_note:'Gambar uji buatan sendiri.'},randomUUID());
      const endpoint=`/internal/ai/uploads/${session.id}/bytes`,native={'content-type':'application/octet-stream',authorization:`Bearer ${token}`};
      assert.equal((await request({method:'PUT',url:endpoint,headers:{'content-type':'application/octet-stream'},payload:bytes})).statusCode,401);
      assert.equal((await request({method:'PUT',url:endpoint,headers:{...native,origin},payload:bytes})).statusCode,403);
      assert.equal((await request({method:'PUT',url:endpoint,headers:{...native,host:'foreign.invalid'},payload:bytes})).statusCode,403);
      assert.equal((await request({method:'PUT',url:endpoint,remoteAddress:'192.0.2.3',headers:native,payload:bytes})).statusCode,403);
      const limited=await delegation.issueCredential(actor,aiId,{expires_at:new Date(Date.now()+3600000).toISOString(),audiences:[MCP_AUDIENCE]});
      assert.equal((await request({method:'PUT',url:endpoint,headers:{...native,authorization:`Bearer ${limited.token}`},payload:bytes})).statusCode,401);
      assert.equal((await request({method:'PUT',url:endpoint,headers:native,payload:Buffer.alloc(bytes.length)})).statusCode,422);
      const receive=await request({method:'PUT',url:endpoint,headers:native,payload:bytes});assert.equal(receive.statusCode,200);assert.equal(receive.json().upload.state,'received');assert.equal(receive.headers['cache-control'],'no-store');
      assert.equal((await request({method:'PUT',url:endpoint,headers:native,payload:bytes})).statusCode,200);
      const asset=await uploads.finalize(ai,session.id,randomUUID());assert.equal(asset.brand_id,brand);
      assert.equal((await pool.query('SELECT created_by_type,created_by_principal_id,created_by FROM assets')).rows[0].created_by,null);
      assert.equal((await delegation.authenticateCredential(token,UPLOAD_AUDIENCE)).principalId,aiId);
    });
    await t.test('credential revoke immediately fences native transfer and even previously authenticated brand reader',async()=>{
      const ai=await delegation.authenticateCredential(token,MCP_AUDIENCE);assert.equal((await new BrandService(pool).list(ai)).length,1);
      const revoke=await request({method:'POST',url:`/api/v1/ai/credentials/${credentialId}/revoke`,headers:headers(),payload:{expected_version:credentialVersion}});assert.equal(revoke.statusCode,200);assert.equal(revoke.body.includes(token),false);
      await assert.rejects(()=>new BrandService(pool).list(ai),{code:'forbidden'});
      assert.equal((await request({method:'PUT',url:`/internal/ai/uploads/${randomUUID()}/bytes`,headers:{'content-type':'application/octet-stream',authorization:`Bearer ${token}`},payload:Buffer.from('none')})).statusCode,401);
      assert.equal((await request({method:'POST',url:`/api/v1/ai/grants/${grantId}/revoke`,headers:headers(),payload:{expected_version:2}})).statusCode,200);
      assert.equal((await pool.query('SELECT id FROM workspaces WHERE NOT publishing_paused UNION ALL SELECT id FROM brands WHERE NOT publishing_paused')).rowCount,0);
    });
  } finally {await app.close();await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();await rm(root,{recursive:true,force:true});}
});
