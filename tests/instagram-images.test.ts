import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {basename,resolve,sep} from 'node:path';
import {test} from 'node:test';
import type {InjectOptions} from 'fastify';
import type {Pool} from 'pg';
import sharp from 'sharp';
import {schedulerFixture} from './scheduler-fixture.js';
import {MediaService} from '../packages/domain/media.js';
import {InstagramImageService} from '../packages/domain/instagram-images.js';
import {EditorialService} from '../packages/domain/editorial.js';
import {DomainError,type Principal} from '../packages/domain/index.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {createPool} from '../packages/database/index.js';
const code=(value:string)=>(e:unknown)=>e instanceof DomainError&&e.code===value;
async function fixture(){
 const f=await schedulerFixture(),directory=await mkdtemp(resolve('.local','test-ig-images-'));
 const media=new MediaService(f.pool,directory),images=new InstagramImageService(f.pool,directory);
 const png=await sharp({create:{width:400,height:500,channels:3,background:'#7955ba'}}).png().toBuffer();
 const asset=await media.upload(f.principal,f.brand,{filename:'fixture.png',rights_note:'Karya fixture lokal.',bytes:png},randomUUID());
 return {...f,directory,media,images,asset,input:{expected_checksum:asset.checksum,is_ai_generated:false},close:async()=>{await f.close();const target=resolve(directory);if(!target.startsWith(resolve('.local')+sep)||!basename(target).startsWith('test-ig-images-'))throw new Error('Fixture cleanup outside workspace');await rm(target,{recursive:true,force:true});}};
}

test('JPEG persistence is concurrent-idempotent, checksum-verified after JSONB ordering and immutable',async()=>{
 const f=await fixture();try{
  const key=randomUUID(),before=(await f.media.read(f.principal,f.asset.id)).bytes;
  const results=await Promise.all([1,2,3].map(()=>f.images.prepare(f.principal,f.asset.id,f.input,key)));
  assert.equal(new Set(results.map(r=>r.id)).size,1);const image=results[0],stored=await f.images.read(f.principal,image.id);
  assert.equal((await sharp(stored.bytes).metadata()).format,'jpeg');assert.equal(createHash('sha256').update(stored.bytes).digest('hex'),image.descriptor.checksum);
  assert.deepEqual((await f.media.read(f.principal,f.asset.id)).bytes,before);assert.equal((await f.pool.query('SELECT 1 FROM instagram_images')).rowCount,1);
  assert.equal((await f.pool.query("SELECT 1 FROM audit_events WHERE action='instagram.image_prepared'")).rowCount,1);
  assert.equal('storage_key' in image,false);assert.equal('workspace_id' in image,false);
  await assert.rejects(f.images.prepare(f.principal,f.asset.id,{...f.input,is_ai_generated:true},key),code('idempotency_conflict'));
  await assert.rejects(f.pool.query('UPDATE instagram_images SET is_ai_generated=true WHERE id=$1',[image.id]),/immutable/);await assert.rejects(f.pool.query('DELETE FROM instagram_images WHERE id=$1',[image.id]),/immutable/);
  assert.equal((await f.pool.query('SELECT 1 FROM jobs')).rowCount,0);
 }finally{await f.close();}
});

test('a lost COMMIT response preserves referenced JPEG bytes and replay returns the same image',async()=>{
 const f=await fixture();try{
  let failCommit=true;
  const pool={query:f.pool.query.bind(f.pool),connect:async()=>{
   const client=await f.pool.connect(),query=client.query.bind(client);
   client.query=(async(...args:unknown[])=>{const result=await Reflect.apply(query,client,args);if(args[0]==='COMMIT'&&failCommit){failCommit=false;throw new Error('PRIVATE fixture commit-response failure');}return result;}) as typeof client.query;
   return client;
  }} as Pool;
  const images=new InstagramImageService(pool,f.directory),key=randomUUID();await assert.rejects(images.prepare(f.principal,f.asset.id,f.input,key),code('storage_unavailable'));
  const row=(await f.pool.query('SELECT id FROM instagram_images')).rows[0];assert.ok(row);
  assert.equal((await images.prepare(f.principal,f.asset.id,f.input,key)).id,row.id);assert.equal((await f.pool.query('SELECT 1 FROM instagram_images')).rowCount,1);assert.ok((await images.read(f.principal,row.id)).bytes.length>0);
  assert.equal((await f.pool.query("SELECT 1 FROM audit_events WHERE action='instagram.image_prepared'")).rowCount,1);
 }finally{await f.close();}
});

test('transparent JPEG requires an explicit background; unsupported or forged input never creates derivatives',async()=>{
 const f=await fixture();try{
  for(const input of [{...f.input,image_url:'https://foreign.invalid/a.jpg'},{...f.input,storage_key:'../secret'},{...f.input,is_ai_generated:'false'},{...f.input,background:'white'},{...f.input,expected_checksum:'x'}])await assert.rejects(f.images.prepare(f.principal,f.asset.id,input,randomUUID()),code('payload_invalid'));
  const bytes=await sharp({create:{width:400,height:500,channels:4,background:{r:1,g:2,b:3,alpha:0.3}}}).png().toBuffer();
  const asset=await f.media.upload(f.principal,f.brand,{filename:'transparent.png',rights_note:'Fixture.',bytes},randomUUID()),input={expected_checksum:asset.checksum,is_ai_generated:true};
  await assert.rejects(f.images.prepare(f.principal,asset.id,input,randomUUID()),code('instagram_background_required'));
  const image=await f.images.prepare(f.principal,asset.id,{...input,background:'#FFCCAA'},randomUUID());assert.equal(image.descriptor.background,'#ffccaa');assert.equal(image.is_ai_generated,true);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_images')).rowCount,1);
 }finally{await f.close();}
});

test('owner/AI/workspace/brand isolation is rechecked; a media read grant alone cannot persist a derivative',async()=>{
 const f=await fixture();try{
  const aiId=randomUUID(),grant=randomUUID(),ai:Principal={type:'ai',workspaceId:f.workspace,principalId:aiId};
  await f.pool.query("INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name,state) VALUES($1,$2,$3,'Fixture','active')",[aiId,f.workspace,f.owner]);
  await f.pool.query("INSERT INTO internal_access_grants(id,workspace_id,principal_id,brand_id,capabilities,created_by,enabled_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,now(),now()+interval '1 day')",[grant,f.workspace,aiId,f.brand,['media:read'],f.owner]);
  await assert.rejects(f.images.prepare(ai,f.asset.id,f.input,randomUUID()),code('delegation_denied'));
  await f.pool.query('UPDATE internal_access_grants SET capabilities=$2 WHERE id=$1',[grant,['media:read','media:write']]);
  const image=await f.images.prepare(ai,f.asset.id,f.input,randomUUID());assert.equal(image.brand_id,f.brand);
  await f.pool.query('UPDATE internal_access_grants SET revoked_at=now() WHERE id=$1',[grant]);await assert.rejects(f.images.read(ai,image.id),code('delegation_denied'));
  await assert.rejects(f.images.read({...f.principal,workspaceId:randomUUID()},image.id),code('not_found'));
  await f.pool.query('UPDATE brands SET archived_at=now() WHERE id=$1',[f.brand]);await assert.rejects(f.images.read(f.principal,image.id),code('not_found'));
 }finally{await f.close();}
});

test('grant expiry before persistence rolls the new JPEG, audit and idempotency back together',async()=>{
 const f=await fixture();try{
  const aiId=randomUUID(),grant=randomUUID(),ai:Principal={type:'ai',workspaceId:f.workspace,principalId:aiId};
  await f.pool.query("INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name,state) VALUES($1,$2,$3,'Expiry fixture','active')",[aiId,f.workspace,f.owner]);
  await f.pool.query("INSERT INTO internal_access_grants(id,workspace_id,principal_id,brand_id,capabilities,created_by,enabled_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,now(),now()+interval '1 day')",[grant,f.workspace,aiId,f.brand,['media:read','media:write'],f.owner]);
  let expired=false;
  const pool={query:f.pool.query.bind(f.pool),connect:async()=>{
   const client=await f.pool.connect(),query=client.query.bind(client);
   client.query=(async(...args:unknown[])=>{
    const result=await Reflect.apply(query,client,args);
    if(!expired&&typeof args[0]==='string'&&args[0].includes('pg_advisory_xact_lock')){expired=true;await query("UPDATE internal_access_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[grant]);}
    return result;
   }) as typeof client.query;
   return client;
  }} as Pool;
  await assert.rejects(new InstagramImageService(pool,f.directory).prepare(ai,f.asset.id,f.input,randomUUID()),code('delegation_denied'));
  assert.equal(expired,true);assert.equal((await f.pool.query('SELECT 1 FROM instagram_images')).rowCount,0);assert.equal((await f.pool.query("SELECT 1 FROM audit_events WHERE action='instagram.image_prepared'")).rowCount,0);
  assert.equal((await f.pool.query("SELECT 1 FROM idempotency_records WHERE operation='instagram.image'")).rowCount,0);
  const files=await readdir(f.directory,{recursive:true});assert.equal(files.some(p=>p.endsWith('.jpg')),false);
 }finally{await f.close();}
});

test('approval binds the final JPEG, source and AI disclosure; replacing it invalidates an old snapshot at the same target/time',async()=>{
 const f=await fixture();try{
  const editorial=new EditorialService(f.pool,{instagramImages:f.images}),account=await editorial.createMockAccount(f.principal,f.brand,{provider:'instagram',display_name:'IG fixture'},randomUUID());
  const content=await editorial.createContent(f.principal,f.brand,{title:'JPEG fixture',brief:'Fixture.',profile_revision_id:f.profile.id,sources:[{url:'https://example.invalid/fixture',note:'Fixture.',checked_at:new Date().toISOString().slice(0,10)}],variants:[{provider:'instagram',format:'image',text:'Caption fixture.',asset_ids:[f.asset.id],alt_text:'Kotak ungu.'}]},randomUUID());
  const image=await f.images.prepare(f.principal,f.asset.id,f.input,randomUUID()),base={expected_version:1,provider:'instagram',account_id:account.id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true};
  const first=await editorial.approve(f.principal,content.id,{...base,instagram_image_id:image.id},randomUUID());assert.deepEqual(first.snapshot.instagram_image,await f.images.get(f.principal,image.id));
  assert.equal((await editorial.approve(f.principal,content.id,{...base,instagram_image_id:image.id},randomUUID())).id,first.id);
  const replacement=await f.images.prepare(f.principal,f.asset.id,{...f.input,is_ai_generated:true},randomUUID());
  const next=await editorial.approve(f.principal,content.id,{...base,instagram_image_id:replacement.id},randomUUID());assert.notEqual(next.snapshot_hash,first.snapshot_hash);assert.notEqual(next.id,first.id);
  assert.ok((await f.pool.query('SELECT invalidated_at FROM approvals WHERE id=$1',[first.id])).rows[0].invalidated_at);
  const bytes=await sharp({create:{width:400,height:500,channels:3,background:'#fff'}}).png().toBuffer(),other=await f.media.upload(f.principal,f.brand,{filename:'other.png',rights_note:'Fixture.',bytes},randomUUID());
  const wrong=await f.images.prepare(f.principal,other.id,{expected_checksum:other.checksum,is_ai_generated:false},randomUUID());await assert.rejects(editorial.approve(f.principal,content.id,{...base,instagram_image_id:wrong.id},randomUUID()),code('instagram_image_changed'));
  assert.equal((await f.pool.query('SELECT 1 FROM deliveries')).rowCount,0);
 }finally{await f.close();}
});

test('tampered and symlink JPEGs are not returned; symlink parents are rejected before an escaped write',async()=>{
 const f=await fixture();try{
  const image=await f.images.prepare(f.principal,f.asset.id,f.input,randomUUID()),row=(await f.pool.query('SELECT storage_key FROM instagram_images WHERE id=$1',[image.id])).rows[0],path=resolve(f.directory,row.storage_key);
  await writeFile(path,Buffer.from('PRIVATE-FILE-CORRUPTION'));await assert.rejects(f.images.read(f.principal,image.id),code('storage_unavailable'));
  const empty=await fixture();try{
   const escape=resolve(empty.directory,'escape');await mkdir(escape);const link=resolve(empty.directory,empty.workspace,empty.brand,'instagram');await symlink(escape,link,process.platform==='win32'?'junction':'dir');
   await assert.rejects(empty.images.prepare(empty.principal,empty.asset.id,empty.input,randomUUID()),code('storage_unavailable'));assert.deepEqual(await readdir(escape),[]);assert.equal((await empty.pool.query('SELECT 1 FROM instagram_images')).rowCount,0);
  }finally{await empty.close();}
 }finally{await f.close();}
});

test('JPEG HTTP preview is private and creation requires session, CSRF, Origin and correct payload',async()=>{
 const f=await fixture(),origin='http://127.0.0.1:4312',password=`Fixture-${randomUUID()}`;
 const email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,storageRoot:f.directory}),jar:Record<string,string>={};let csrf='';
 const req=async(options:InjectOptions)=>{const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>`${k}=${v}`).join('; '),...options.headers}});for(const c of r.cookies){if(c.value)jar[c.name]=c.value;else delete jar[c.name];}return r;};
 const headers=()=>({origin,'x-csrf-token':csrf,'idempotency-key':randomUUID()});
 try{
  assert.equal((await app.inject({method:'POST',url:`/api/v1/assets/${f.asset.id}/instagram-images`,headers:{origin},payload:f.input})).statusCode,401);
  csrf=(await req({url:'/api/v1/auth/csrf'})).json().csrfToken;const login=await req({method:'POST',url:'/api/v1/auth/login',headers:headers(),payload:{email,password}});assert.equal(login.statusCode,200);csrf=login.json().csrfToken;
  for(const extra of [{origin:'https://foreign.invalid'},{'x-csrf-token':'wrong'}])assert.equal((await req({method:'POST',url:`/api/v1/assets/${f.asset.id}/instagram-images`,headers:{...headers(),...extra},payload:f.input})).statusCode,403);
  const prepared=await req({method:'POST',url:`/api/v1/assets/${f.asset.id}/instagram-images`,headers:headers(),payload:f.input});assert.equal(prepared.statusCode,201);const image=prepared.json().image;
  assert.equal((await app.inject({url:`/api/v1/instagram/images/${image.id}/file`})).statusCode,401);
  const preview=await req({url:`/api/v1/instagram/images/${image.id}/file`});assert.equal(preview.statusCode,200);assert.match(String(preview.headers['content-type']),/^image\/jpeg/);assert.equal(preview.headers['cache-control'],'no-store');assert.equal((await sharp(preview.rawPayload).metadata()).format,'jpeg');
  assert.equal(prepared.body.includes('storage_key'),false);assert.equal((await app.inject({url:'/provider-media/instagram/'+ 'a'.repeat(43)+'.jpg'})).statusCode,404);
 }finally{await app.close();await f.close();}
});

test('backup/restore55 includes canonical and immutable JPEG bytes, while only scratch auth is revoked',async()=>{
 const f=await fixture();let scratch:ReturnType<typeof createPool>|undefined;
 try{
  const image=await f.images.prepare(f.principal,f.asset.id,f.input,randomUUID()),row=(await f.pool.query('SELECT storage_key FROM instagram_images WHERE id=$1',[image.id])).rows[0];
  const draft=await f.editorial.createContent(f.principal,f.brand,{editorial_mode:'direct',title:'',brief:'',sources:[],profile_revision_id:null,draft_plan:{provider:'instagram',local_time:'2099-11-02T11:00',timezone:'Asia/Jakarta',instagram:{is_ai_generated:true}},variants:[{provider:'instagram',format:'image',text:'Backup fixture direct draft.',asset_ids:[f.asset.id],alt_text:'Fixture image.'}]},randomUUID());
  const backups=resolve(f.directory,'backup');await createLocalBackup(f.pool,f.connection,process.env.PG_BIN,backups,f.directory);
  const target=new URL(f.connection);target.pathname='/sosiolab_restore_check';if(target.hostname!=='127.0.0.1'||target.port!=='55439'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid restore target');
  scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
  const restored=resolve(f.directory,'restored'),report=await verifyLocalRestore(target.toString(),process.env.PG_BIN,backups,restored);assert.deepEqual(report,{tables:55,assets:2});
  assert.deepEqual(await readFile(resolve(restored,row.storage_key)),(await f.images.read(f.principal,image.id)).bytes);assert.equal((await scratch.query('SELECT 1 FROM instagram_images')).rowCount,1);assert.equal((await f.pool.query('SELECT 1 FROM instagram_images')).rowCount,1);
  assert.equal((await scratch.query('SELECT 1 FROM workspaces WHERE NOT publishing_paused')).rowCount,0);
  const restoredDraft=(await scratch.query('SELECT payload FROM content_revisions WHERE id=$1',[draft.revision.id])).rows[0].payload;assert.equal(restoredDraft.editorial_mode,'direct');assert.deepEqual(restoredDraft.draft_plan,draft.revision.draft_plan);
 }finally{if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();}
});
