import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {livePilotFixture} from './live-pilot-fixture.js';
import {composerIntent,scheduleComposer,retryComposerSchedule,ComposerPendingError,type ComposerPost} from '../apps/web/client/composer-schedule.js';
import type {DeliveryDTO} from '../packages/domain/scheduler-types.js';
import type {ContentDTO} from '../packages/domain/editorial-types.js';

test('one composer action uses existing real services; lost schedule response retries same approval/job without publish or control changes',async()=>{
 const f=await livePilotFixture();
 try{
  const record=await f.editorial.createContent(f.principal,f.brand,{title:'Unified fixture',brief:'Fixture only.',profile_revision_id:f.profile.id,sources:[{url:'https://fixture.invalid/source',note:'Fixture.',checked_at:new Date().toISOString().slice(0,10)}],variants:[{provider:'threads',format:'text',text:'Teks fixture yang telah disetujui.',asset_ids:[],alt_text:''}]},randomUUID());
  const input={provider:'threads' as const,record,accountId:f.connection.account_id!,time:f.at.toISOString().slice(0,16),timezone:'UTC',disambiguation:'reject' as const,ai:false};
  const saved=new Map<string,string>(),storage={getItem:(k:string)=>saved.get(k)??null,setItem:(k:string,v:string)=>{saved.set(k,v);}},signature={record:record.id,revision:record.version,account:input.accountId,time:input.time},key=await composerIntent('fixture',signature,storage);
  const calls=f.calls.length,controls=await f.scheduler.getControls(f.principal),requests:{path:string;key:string}[]=[];let lose=true;
  const transport:ComposerPost=async<T>(path:string,body:unknown,k:string)=>{
   requests.push({path,key:k});let result:unknown;
   if(path.endsWith('/preflight'))result={preflight:await f.editorial.preflight(f.principal,record.id,body)};
   else if(path.endsWith('/approve'))result={approval:await f.editorial.approve(f.principal,record.id,body,k)};
   else{const id=path.split('/').at(-2)!;result={delivery:await f.scheduler.schedule(f.principal,id,body,k)};if(lose){lose=false;throw new Error('fixture response lost after commit');}}
   return result as T;
  };
  let pending:ComposerPendingError|undefined;try{await scheduleComposer(input,transport,key);}catch(e){assert.ok(e instanceof ComposerPendingError);pending=e;}assert.ok(pending);
  const again=await composerIntent('fixture',signature,storage);assert.equal(again,key);
  const delivery=await retryComposerSchedule(pending.pending,transport);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM deliveries')).rows[0].n,1);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM approvals')).rows[0].n,1);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM publish_attempts')).rows[0].n,0);
  assert.equal(delivery.account_id,input.accountId);assert.equal(delivery.content_id,record.id);assert.equal(delivery.is_mock,false);assert.equal(delivery.status,'scheduled');
  assert.equal(requests.length,4);assert.deepEqual(requests[2],requests[3]);assert.deepEqual(await f.scheduler.getControls(f.principal),controls);assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);
  assert.notEqual(await composerIntent('fixture',{...signature,time:'2099-01-01T10:00'},storage),key);
  assert.ok([...saved.values()].every(v=>!v.includes('Unified fixture')&&!v.includes(input.time)));
 }finally{await f.close();}
});

test('Instagram composer derives the selected asset with explicit AI/background, then schedules its exact image and snapshot; incomplete preflight stops approval',async()=>{
 const record={id:randomUUID(),brand_id:randomUUID(),version:4,revision:{variants:[{provider:'instagram',assets:[{id:randomUUID(),checksum:'a'.repeat(64)}]}]}} as unknown as ContentDTO;
 const accountId=randomUUID(),imageId=randomUUID(),approvalId=randomUUID(),requests:{path:string;body:unknown;key:string}[]=[];
 const input={provider:'instagram' as const,record,accountId,time:'2099-11-01T10:00',timezone:'Asia/Jakarta',disambiguation:'reject' as const,ai:true,background:'#f5f1eb'};
 let ready=false;
 const transport:ComposerPost=async<T>(path:string,body:unknown,key:string)=>{
  requests.push({path,body,key});
  if(path.endsWith('/instagram-images'))return {image:{id:imageId,brand_id:record.brand_id,source_asset_id:record.revision.variants[0].assets[0].id,is_ai_generated:true}} as T;
  if(path.endsWith('/preflight'))return {preflight:{ready,issues:ready?[]:['profile_incomplete','sources_incomplete']}} as T;
  if(path.endsWith('/approve'))return {approval:{id:approvalId,content_id:record.id,brand_id:record.brand_id,account_id:accountId,provider:'instagram',approval_version:2,snapshot_hash:'b'.repeat(64),snapshot:{revision_no:4,binding_version:3}}} as T;
  return {delivery:{id:randomUUID(),approval_id:approvalId,content_id:record.id,brand_id:record.brand_id,account_id:accountId,provider:'instagram'} as DeliveryDTO} as T;
 };
 await assert.rejects(scheduleComposer(input,transport,'intent'),/Lengkapi deskripsi produk/);assert.equal(requests.length,2);
 ready=true;requests.length=0;await scheduleComposer(input,transport,'intent');assert.equal(requests.length,4);
 assert.deepEqual(requests[0].body,{expected_checksum:'a'.repeat(64),is_ai_generated:true,background:'#f5f1eb'});
 assert.deepEqual(requests[2].body,{expected_version:4,provider:'instagram',account_id:accountId,local_time:input.time,timezone:input.timezone,disambiguation:'reject',instagram_image_id:imageId,reviewed_snapshot:true});
 assert.deepEqual(requests[3].body,{expected_approval_version:2,expected_revision:4,expected_snapshot_hash:'b'.repeat(64),expected_binding_version:3});
 assert.equal(requests.some(r=>r.path.includes('permit')||r.path.includes('controls')||r.path.includes('publish/')),false);
});

test('composer refuses mismatched image, approval or final delivery instead of claiming a successful schedule',async()=>{
 const record={id:randomUUID(),brand_id:randomUUID(),version:1,revision:{variants:[{provider:'instagram',assets:[{id:randomUUID(),checksum:'a'.repeat(64)}]}]}} as unknown as ContentDTO;
 const input={provider:'instagram' as const,record,accountId:randomUUID(),time:'2099-11-01T10:00',timezone:'UTC',disambiguation:'reject' as const,ai:false};
 let phase='image',writes=0;const id=randomUUID();
 const transport:ComposerPost=async<T>(path:string)=>{
  if(path.endsWith('/instagram-images'))return {image:{id,brand_id:record.brand_id,source_asset_id:phase==='image'?randomUUID():record.revision.variants[0].assets[0].id,is_ai_generated:false}} as T;
  if(path.endsWith('/preflight'))return {preflight:{ready:true,issues:[]}} as T;
  if(path.endsWith('/approve'))return {approval:{id,content_id:record.id,brand_id:record.brand_id,provider:'instagram',account_id:phase==='approval'?randomUUID():input.accountId,snapshot:{revision_no:1,binding_version:1}}} as T;
  writes++;return {delivery:{id,approval_id:randomUUID()}} as T;
 };
 await assert.rejects(scheduleComposer(input,transport,'intent'),/Gambar final/);assert.equal(writes,0);
 phase='approval';await assert.rejects(scheduleComposer(input,transport,'intent'),/Persetujuan tidak cocok/);assert.equal(writes,0);
 phase='delivery';await assert.rejects(scheduleComposer(input,transport,'intent'),/Hasil penyimpanan jadwal belum/);assert.equal(writes,1);
});
