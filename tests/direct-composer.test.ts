import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {livePilotFixture} from './live-pilot-fixture.js';
import {PublishingCalendarService} from '../packages/domain/publishing-calendar.js';
import {DomainError,type Principal} from '../packages/domain/index.js';
import type {ContentInput} from '../packages/domain/editorial-types.js';

const direct=(time:string):ContentInput=>({title:'',brief:'',sources:[],profile_revision_id:null,editorial_mode:'direct',draft_plan:{provider:'threads',local_time:time,timezone:'UTC'},variants:[{provider:'threads',format:'text',text:'Posting langsung dari owner.',asset_ids:[],alt_text:''}]});
const code=(value:string)=>(e:unknown)=>e instanceof DomainError&&e.code===value;

test('dated direct draft is scoped, latest revision only and never a job; owner can approve/schedule without profile or invented sources',async()=>{
 const f=await livePilotFixture();try{
  const time=f.at.toISOString().slice(0,16),input=direct(time),calls=f.calls.length,controls=await f.scheduler.getControls(f.principal),key=randomUUID();
  const content=await f.editorial.createContent(f.principal,f.brand,input,key);
  assert.equal(content.revision.title,'Posting langsung dari owner.');assert.equal(content.revision.editorial_mode,'direct');assert.equal(content.revision.profile_revision_id,null);assert.deepEqual(content.revision.sources,[]);
  assert.equal((await f.editorial.createContent(f.principal,f.brand,input,key)).id,content.id);
  const calendar=new PublishingCalendarService(f.pool),query={brand_id:f.brand,from:time.slice(0,10),to:time.slice(0,10),timezone:'UTC',provider:'threads'};
  const draft=(await calendar.read(f.principal,query)).entries[0];assert.equal(draft.status,'draft');assert.equal(draft.content_id,content.id);assert.equal(draft.delivery_id,null);assert.equal(draft.account_id,'');
  assert.equal((await calendar.read(f.principal,{...query,provider:'instagram'})).entries.length,0);assert.equal((await calendar.read(f.principal,{...query,brand_id:f.otherBrand})).entries.length,0);
  const moved=new Date(f.at.getTime()+60000).toISOString().slice(0,16),updated=await f.editorial.reviseContent(f.principal,content.id,{...direct(moved),expected_version:1},randomUUID());
  assert.equal((await calendar.read(f.principal,query)).entries.length,1);assert.equal((await calendar.read(f.principal,query)).entries[0].local_time,moved);
  for(const table of ['approvals','deliveries','publish_attempts'])assert.equal((await f.pool.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0);
  const proposal={expected_version:updated.version,provider:'threads',account_id:f.connection.account_id,local_time:moved,timezone:'UTC'};
  assert.equal((await f.editorial.preflight(f.principal,content.id,proposal)).ready,true);
  const approval=await f.editorial.approve(f.principal,content.id,{...proposal,reviewed_snapshot:true},randomUUID());assert.equal(approval.snapshot.profile,null);assert.equal(approval.snapshot.editorial_mode,'direct');
  await f.editorial.saveProfile(f.principal,f.brand,{expected_version:1,data:{product_description:'Profil baru.',audience:'Owner.',voice:'Jelas.'}},randomUUID());
  assert.equal((await f.editorial.getContent(f.principal,content.id)).approvals[0].invalidated_at,null);
  const delivery=await f.scheduler.schedule(f.principal,approval.id,{expected_approval_version:approval.approval_version,expected_revision:updated.version,expected_snapshot_hash:approval.snapshot_hash,expected_binding_version:approval.snapshot.binding_version},randomUUID());
  assert.equal(delivery.status,'scheduled');const result=await calendar.read(f.principal,query);assert.equal(result.entries.length,1);assert.equal(result.entries[0].status,'scheduled');
  assert.equal((await f.pool.query('SELECT count(*)::int n FROM publish_attempts')).rows[0].n,0);assert.equal(f.calls.length,calls);assert.deepEqual(await f.scheduler.getControls(f.principal),controls);
  await assert.rejects(calendar.read({...f.principal,workspaceId:randomUUID()},query),e=>e instanceof DomainError&&e.status===403);
 }finally{await f.close();}
});

test('direct mode and draft plans cannot be written by delegated AI; guided rules, metadata validation and revision invalidation remain',async()=>{
 const f=await livePilotFixture();try{
  const aiId=randomUUID(),grant=randomUUID(),ai:Principal={type:'ai',workspaceId:f.workspace,principalId:aiId};
  await f.pool.query("INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name,state) VALUES($1,$2,$3,'Composer fixture','active')",[aiId,f.workspace,f.owner]);
  await f.pool.query("INSERT INTO internal_access_grants(id,workspace_id,principal_id,brand_id,capabilities,created_by,enabled_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,now(),now()+interval '1 day')",[grant,f.workspace,aiId,f.brand,['brand:read','content:read','content:write','account:read'],f.owner]);
  const time=f.at.toISOString().slice(0,16),input=direct(time);
  await assert.rejects(f.editorial.createContent(ai,f.brand,input,randomUUID()),code('owner_required'));
  await assert.rejects(f.editorial.createContent(ai,f.brand,{...input,editorial_mode:'guided',title:'AI draft'},randomUUID()),code('owner_required'));
  const invalid=[{...input,editorial_mode:'other'},{...input,profile_revision_id:f.profile.id},{...input,draft_plan:{provider:'facebook',local_time:time,timezone:'UTC'}},{...input,draft_plan:{provider:'threads',local_time:'2026-02-30T12:00',timezone:'UTC'}},{...input,draft_plan:{provider:'threads',local_time:'2026-11-01T01:30',timezone:'America/New_York'}},{...input,draft_plan:{provider:'threads',local_time:time,timezone:'not-a-zone'}}];
  for(const value of invalid)await assert.rejects(f.editorial.createContent(f.principal,f.brand,value,randomUUID()),e=>e instanceof DomainError&&e.status===422);
  const content=await f.editorial.createContent(f.principal,f.brand,input,randomUUID());
  await assert.rejects(f.editorial.reviseContent(ai,content.id,{...input,expected_version:1},randomUUID()),code('owner_required'));
  const proposal={expected_version:1,provider:'threads',account_id:f.connection.account_id,local_time:time,timezone:'UTC'};
  await f.editorial.approve(f.principal,content.id,{...proposal,reviewed_snapshot:true},randomUUID());
  const {editorial_mode:_mode,draft_plan:_plan,...guided}=input;
  const revised=await f.editorial.reviseContent(ai,content.id,{...guided,title:'AI editorial',expected_version:1},randomUUID());
  assert.equal(revised.revision.created_by_type,'ai');assert.equal(revised.revision.editorial_mode,undefined);assert.ok((await f.editorial.getContent(f.principal,content.id)).approvals[0].invalidated_at);
  await f.pool.query('INSERT INTO internal_access_grant_accounts(workspace_id,brand_id,principal_id,grant_id,account_id,provider,provider_account_id,binding_version) SELECT workspace_id,brand_id,$1,$2,id,provider,provider_account_id,binding_version FROM social_accounts WHERE id=$3',[aiId,grant,f.connection.account_id]);
  const check=await f.editorial.preflight(f.principal,content.id,{...proposal,expected_version:2});assert.equal(check.ready,false);assert.ok(check.issues.includes('profile_changed'));assert.ok(check.issues.includes('sources_incomplete'));
 }finally{await f.close();}
});

test('immutable snapshots cannot be relabelled direct; forged hash requests never schedule a guided approval',async()=>{
 const f=await livePilotFixture();try{
  const content=await f.editorial.createContent(f.principal,f.brand,{title:'Guided fixture',brief:'',sources:[{url:'https://fixture.invalid/source',note:'Fixture.',checked_at:new Date().toISOString().slice(0,10)}],profile_revision_id:f.profile.id,variants:direct(f.at.toISOString().slice(0,16)).variants},randomUUID());
  const approval=await f.editorial.approve(f.principal,content.id,{expected_version:1,provider:'threads',account_id:f.connection.account_id,local_time:f.at.toISOString().slice(0,16),timezone:'UTC',reviewed_snapshot:true},randomUUID()),item={approval};
  const snapshot={...item.approval.snapshot,editorial_mode:'direct',profile:null},hash=createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  await assert.rejects(f.pool.query('UPDATE approvals SET snapshot=$2,snapshot_hash=$3 WHERE id=$1',[item.approval.id,JSON.stringify(snapshot),hash]),/snapshot is immutable/);
  await assert.rejects(f.scheduler.schedule(f.principal,item.approval.id,{expected_approval_version:item.approval.approval_version,expected_revision:1,expected_snapshot_hash:hash,expected_binding_version:1},randomUUID()),code('snapshot_changed'));
  assert.equal((await f.pool.query('SELECT count(*)::int n FROM deliveries')).rows[0].n,0);
 }finally{await f.close();}
});
