import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {basename,resolve,sep} from 'node:path';
import {test} from 'node:test';
import sharp from 'sharp';
import {schedulerFixture} from './scheduler-fixture.js';
import {InstagramImageService} from '../packages/domain/instagram-images.js';
import {InstagramMediaFetchService} from '../packages/domain/instagram-media-fetch.js';
import {EditorialService} from '../packages/domain/editorial.js';
import {MediaService} from '../packages/domain/media.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {DomainError,type Principal} from '../packages/domain/index.js';
import {buildServer} from '../apps/web/server/app.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {createPool} from '../packages/database/index.js';
const unavailable=(e:unknown)=>e instanceof DomainError&&e.status===404&&e.code==='not_found';
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
async function fixture(){
 const f=await schedulerFixture(),directory=await mkdtemp(resolve('.local','test-ig-fetch-'));
 const images=new InstagramImageService(f.pool,directory),media=new MediaService(f.pool,directory),editorial=new EditorialService(f.pool,{instagramImages:images});
 const account=await editorial.createMockAccount(f.principal,f.brand,{provider:'instagram',display_name:'IG fetch fixture'},randomUUID());
 const bytes=await sharp({create:{width:400,height:500,channels:3,background:'#aabbcc'}}).png().toBuffer();
 const asset=await media.upload(f.principal,f.brand,{filename:'fixture.png',rights_note:'Fixture only.',bytes},randomUUID());
 const image=await images.prepare(f.principal,asset.id,{expected_checksum:asset.checksum,is_ai_generated:false},randomUUID());
 const content=await editorial.createContent(f.principal,f.brand,{title:'Fetch fixture',brief:'No real provider.',profile_revision_id:f.profile.id,sources:[{url:'https://example.invalid/fixture',note:'Fixture.',checked_at:new Date().toISOString().slice(0,10)}],variants:[{provider:'instagram',format:'image',text:'Fixture.',asset_ids:[asset.id],alt_text:'Fixture image.'}]},randomUUID());
 const approval=await editorial.approve(f.principal,content.id,{expected_version:1,provider:'instagram',account_id:account.id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true,instagram_image_id:image.id},randomUUID());
 const request={expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1};
 await f.scheduler.schedule(f.principal,approval.id,request,randomUUID());await f.enable();f.clock.value=f.at;
 const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);assert.equal(await f.scheduler.savePreparation(claim,'upload'),true);
 const service=new InstagramMediaFetchService(f.pool,images,f.scheduler,'https://sosiolab.example',true);
 const issue=async()=>{const result=await service.issue(claim);return {...result,token:new URL(result.url).pathname.split('/').at(-1)!.slice(0,-4)};};
 return {...f,directory,images,media,image,asset,content,approval,account,claim,service,issue,close:async()=>{await f.close();const target=resolve(directory);if(!target.startsWith(resolve('.local')+sep)||!basename(target).startsWith('test-ig-fetch-'))throw new Error('Invalid cleanup target');await rm(target,{recursive:true,force:true});}};
}

test('capability is default-off; issue binds exact JPEG and stores only hashes, with immutable bindings',async()=>{
 const f=await fixture();try{
  const disabled=new InstagramMediaFetchService(f.pool,f.images,f.scheduler,'https://sosiolab.example');
  await assert.rejects(disabled.issue(f.claim),unavailable);assert.equal((await f.pool.query('SELECT 1 FROM instagram_media_fetches')).rowCount,0);
  const live=new InstagramMediaFetchService(f.pool,f.images,new SchedulerService(f.pool,{mode:'live',enabled:true}),'https://sosiolab.example',true);
  await assert.rejects(live.issue(f.claim),unavailable);
  const cap=await f.issue();assert.match(cap.token,/^[A-Za-z0-9_-]{43}$/);assert.equal(Date.parse(cap.expires_at)-f.at.getTime(),300000);
  assert.deepEqual(await f.service.read(cap.token),(await f.images.read(f.principal,f.image.id)).bytes);
  const row=(await f.pool.query('SELECT * FROM instagram_media_fetches')).rows[0];assert.equal(row.token_hash,sha(cap.token));assert.equal(row.fetch_count,1);assert.equal(row.delivery_id,f.claim.delivery_id);
  const audit=JSON.stringify((await f.pool.query("SELECT metadata FROM audit_events WHERE action='instagram.media_fetch_issued'")).rows);
  assert.equal(audit.includes(cap.token),false);assert.equal(audit.includes('https:'),false);assert.equal(JSON.stringify(row).includes(cap.token),false);
  await assert.rejects(f.pool.query('UPDATE instagram_media_fetches SET image_id=$2 WHERE id=$1',[row.id,randomUUID()]),/immutable/);
  await assert.rejects(f.pool.query('UPDATE instagram_media_fetches SET fetch_count=0 WHERE id=$1',[row.id]),/immutable/);
  await assert.rejects(disabled.read(cap.token),unavailable);await assert.rejects(f.service.read('A'.repeat(43)),unavailable);
  assert.equal((await f.pool.query('SELECT 1 FROM publish_attempts')).rowCount,0);
  await assert.rejects(f.service.issue({...f.claim,token:randomUUID()}),unavailable);
  await assert.rejects(f.service.issue({...f.claim,owner:{...f.claim.owner,workspaceId:randomUUID()}}),unavailable);
  // Caller-provided DTOs cannot swap the JPEG or account; the service reads the locked snapshot.
  const forged=await f.service.issue({...f.claim,snapshot:{instagram_image:{id:randomUUID()}},delivery:{...f.claim.delivery,account_id:randomUUID()}});
  const forgedToken=new URL(forged.url).pathname.split('/').at(-1)!.slice(0,-4);
  assert.deepEqual(await f.service.read(forgedToken),(await f.images.read(f.principal,f.image.id)).bytes);
 }finally{await f.close();}
});

test('parallel fetch budget, replacement and expiry fail closed without extending a capability',async()=>{
 const f=await fixture();try{
  const first=await f.issue(),outcomes=await Promise.allSettled(Array.from({length:20},()=>f.service.read(first.token)));
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,16);assert.equal(outcomes.filter(r=>r.status==='rejected'&&unavailable(r.reason)).length,4);
  const next=await f.issue();await assert.rejects(f.service.read(first.token),unavailable);
  for(const seconds of [119,238]){f.clock.value=new Date(f.at.getTime()+seconds*1000);assert.equal(await f.scheduler.heartbeat(f.claim),true);}
  f.clock.value=new Date(f.at.getTime()+301000);await assert.rejects(f.service.read(next.token),unavailable);
  const rows=(await f.pool.query('SELECT fetch_count,revoked_at FROM instagram_media_fetches ORDER BY created_at,id')).rows;assert.equal(rows.some(r=>r.revoked_at!==null),true);
 }finally{await f.close();}
});

test('pause and emergency gates are checked without changing delivery state; old lease cannot fetch after reclaim',async()=>{
 const f=await fixture();try{
  const cap=await f.issue(),before=await f.scheduler.get(f.principal,f.claim.delivery_id);
  await f.control('account',f.account.id,true);await assert.rejects(f.service.read(cap.token),unavailable);
  assert.equal((await f.scheduler.get(f.principal,f.claim.delivery_id)).version,before.version);
  await f.control('account',f.account.id,false);await f.control('workspace',f.workspace,true,true);await assert.rejects(f.service.read(cap.token),unavailable);
  await f.control('workspace',f.workspace,false,false);assert.ok((await f.service.read(cap.token)).length);
  f.clock.value=new Date(f.at.getTime()+121000);await f.scheduler.recoverExpired();const newer=await f.scheduler.claim(randomUUID());assert.ok(newer);assert.notEqual(newer.token,f.claim.token);await f.scheduler.savePreparation(newer,'upload');
  await assert.rejects(f.service.read(cap.token),unavailable);await assert.rejects(f.service.issue(f.claim),unavailable);
  const newCap=await f.service.issue(newer);assert.ok((await f.service.read(new URL(newCap.url).pathname.split('/').at(-1)!.slice(0,-4))).length);
 }finally{await f.close();}
});

test('invalidated approval, archived brand, disabled owner, cancelled job and corrupt JPEG deny retrieval',async()=>{
 for(const mutation of ['approval','brand','owner','cancel','tamper'] as const){
  const f=await fixture();try{
   const cap=await f.issue();
   if(mutation==='approval')await f.pool.query("UPDATE approvals SET invalidated_at=now(),invalidation_reason='fixture' WHERE id=$1",[f.approval.id]);
   if(mutation==='brand')await f.pool.query('UPDATE brands SET archived_at=now() WHERE id=$1',[f.brand]);
   if(mutation==='owner')await f.pool.query('UPDATE users SET disabled_at=now() WHERE id=$1',[f.owner]);
   if(mutation==='cancel'){const d=await f.scheduler.get(f.principal,f.claim.delivery_id);await f.scheduler.cancel(f.principal,d.id,{expected_version:d.version},randomUUID());}
   if(mutation==='tamper'){const row=(await f.pool.query('SELECT storage_key FROM instagram_images WHERE id=$1',[f.image.id])).rows[0];await writeFile(resolve(f.directory,row.storage_key),'PRIVATE-CORRUPTION');}
   await assert.rejects(f.service.read(cap.token),unavailable);
   assert.equal((await f.pool.query('SELECT fetch_count FROM instagram_media_fetches')).rows[0].fetch_count,0);
   assert.equal((await f.pool.query('SELECT 1 FROM publish_attempts')).rowCount,0);
  }finally{await f.close();}
 }
});

test('scheduled AI grant is independently rechecked before and after JPEG IO',async()=>{
 const f=await fixture();try{
  // Use a separate approved fixture to schedule through the same scoped AI service.
  await f.pool.query('UPDATE jobs SET done=true,lease_until=NULL,claim_token=NULL,worker_id=NULL WHERE id=$1',[f.claim.job_id]);
  // A delivery is immutable; create another target/time rather than rewriting actor attribution.
  const second=await f.editorial.createMockAccount(f.principal,f.brand,{provider:'instagram',display_name:'IG AI fixture'},randomUUID());
  const aiId=randomUUID(),grant=randomUUID(),ai:Principal={type:'ai',principalId:aiId,workspaceId:f.workspace};
  await f.pool.query("INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name,state) VALUES($1,$2,$3,'Fixture AI','active')",[aiId,f.workspace,f.owner]);
  await f.pool.query("INSERT INTO internal_access_grants(id,workspace_id,principal_id,brand_id,capabilities,created_by,enabled_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,now(),clock_timestamp()+interval '15 seconds')",[grant,f.workspace,aiId,f.brand,['schedule:approved','content:read'],f.owner]);
  await f.pool.query('INSERT INTO internal_access_grant_accounts(grant_id,workspace_id,brand_id,principal_id,account_id,provider,provider_account_id,binding_version) SELECT $1,workspace_id,brand_id,$2,id,provider,provider_account_id,binding_version FROM social_accounts WHERE id=$3',[grant,aiId,second.id]);
  const editorial=new EditorialService(f.pool,{instagramImages:f.images});
  const approval=await editorial.approve(f.principal,f.content.id,{expected_version:1,provider:'instagram',account_id:second.id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true,instagram_image_id:f.image.id},randomUUID());
  f.clock.value=new Date(f.at.getTime()-60000);
  await f.scheduler.schedule(ai,approval.id,{expected_approval_version:approval.approval_version,expected_revision:1,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:1},randomUUID());await f.enable();f.clock.value=f.at;
  const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);await f.scheduler.savePreparation(claim,'upload');const issued=await f.service.issue(claim),token=new URL(issued.url).pathname.split('/').at(-1)!.slice(0,-4);
  assert.ok((await f.service.read(token)).length);
  // Expire naturally at the second boundary while the transaction still owns grant locks.
  let changed=false;const original=f.images.readForApproval.bind(f.images);f.images.readForApproval=async(...args)=>{const data=await original(...args);if(!changed){changed=true;await args[0].query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM expires_at-clock_timestamp()))+0.05) FROM internal_access_grants WHERE id=$1",[grant]);}return data;};
  await assert.rejects(f.service.read(token),unavailable);assert.equal(changed,true);
  assert.equal((await f.pool.query('SELECT fetch_count FROM instagram_media_fetches')).rows[0].fetch_count,1);
  await f.pool.query('UPDATE internal_access_grants SET revoked_at=now() WHERE id=$1',[grant]);await assert.rejects(f.service.read(token),unavailable);
 }finally{await f.close();}
});

test('HTTP is opt-in, no-store and closed: GET/HEAD only, no query/range, metadata or session required',async()=>{
 const f=await fixture();const cap=await f.issue(),path=new URL(cap.url).pathname;
 const options={pool:f.pool,origin:'https://sosiolab.example',storageRoot:f.directory};
 const off=await buildServer(options),app=await buildServer({...options,instagramMediaFetch:f.service});
 try{
  assert.equal((await off.inject({url:path})).statusCode,404);
  const response=await app.inject({url:path});assert.equal(response.statusCode,200);assert.equal((await sharp(response.rawPayload).metadata()).format,'jpeg');
  assert.equal(response.headers['cache-control'],'no-store');assert.equal(response.headers['x-robots-tag'],'noindex, nofollow');assert.equal(response.headers['referrer-policy'],'no-referrer');assert.equal(response.headers['x-content-type-options'],'nosniff');assert.equal(response.headers.etag,undefined);assert.equal(response.headers['set-cookie'],undefined);
  const head=await app.inject({method:'HEAD',url:path});assert.equal(head.statusCode,200);assert.equal(head.body,'');
  for(const request of [{url:path+'?x=1'},{url:path,headers:{range:'bytes=0-1'}},{method:'POST' as const,url:path},{url:'/provider-media/instagram/invalid.jpg'},{url:'/provider-media/instagram/'+ 'B'.repeat(43)+'.jpg'}]){
   const result=await app.inject(request);assert.equal(result.statusCode,404);assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.body.includes(cap.token),false);assert.equal(result.body.includes(f.image.id),false);
  }
 }finally{await off.close();await app.close();await f.close();}
});

test('backup55 restores bytes and capability history but revokes capabilities only in scratch',async()=>{
 const f=await fixture();let scratch:ReturnType<typeof createPool>|undefined;
 try{
  const cap=await f.issue(),root=resolve(f.directory,'backup');await createLocalBackup(f.pool,f.connection,process.env.PG_BIN,root,f.directory);
  const target=new URL(f.connection);target.pathname='/sosiolab_restore_check';if(target.hostname!=='127.0.0.1'||target.port!=='55439'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid restore target');
  scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
  const restored=resolve(f.directory,'restored'),report=await verifyLocalRestore(target.toString(),process.env.PG_BIN,root,restored);assert.deepEqual(report,{tables:55,assets:2});
  assert.equal((await scratch.query('SELECT 1 FROM instagram_media_fetches WHERE revoked_at IS NULL')).rowCount,0);assert.equal((await f.pool.query('SELECT 1 FROM instagram_media_fetches WHERE revoked_at IS NULL')).rowCount,1);
  assert.ok((await f.service.read(cap.token)).length);const row=(await scratch.query('SELECT storage_key FROM instagram_images')).rows[0];assert.deepEqual(await readFile(resolve(restored,row.storage_key)),(await f.images.read(f.principal,f.image.id)).bytes);
 }finally{if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();}
});
