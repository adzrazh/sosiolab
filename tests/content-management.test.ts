import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {schedulerFixture} from './scheduler-fixture.js';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {PublishingCalendarService} from '../packages/domain/publishing-calendar.js';
import {Temporal} from '@js-temporal/polyfill';

test('owner cancels a real Instagram schedule then removes content without deleting delivery history or other schedules',async()=>{
 const f=await instagramWorkerFixture({automaticScheduling:true});try{
  const first=await f.delivery(),other=await f.delivery(5),before=await f.get(other.delivery.id);
  assert.equal((await f.editorial.contentManagement(f.principal,first.content.id)).can_delete,false);
  await assert.rejects(f.editorial.archiveContent(f.principal,first.content.id,{expected_version:1},randomUUID()),e=>e instanceof Error&&'code'in e&&e.code==='content_has_active_delivery');
  await f.scheduler.cancel(f.principal,first.delivery.id,{expected_version:first.delivery.version},randomUUID());
  const management=await f.editorial.contentManagement(f.principal,first.content.id);assert.equal(management.can_delete,true);assert.equal(management.deliveries[0].status,'cancelled');
  const key=randomUUID();await f.editorial.archiveContent(f.principal,first.content.id,{expected_version:1},key);await f.editorial.archiveContent(f.principal,first.content.id,{expected_version:1},key);
  assert.equal((await f.editorial.contentManagement(f.principal,first.content.id)).archived,true);
  assert.equal((await f.editorial.listContent(f.principal,f.brand)).some(c=>c.id===first.content.id),false);
  assert.equal((await f.get(first.delivery.id)).status,'cancelled');assert.deepEqual(await f.get(other.delivery.id),before);
  const day=Temporal.Instant.from(first.delivery.scheduled_at).toZonedDateTimeISO('UTC').toPlainDate().toString();
  const calendar=await new PublishingCalendarService(f.pool,{automaticScheduling:true}).read(f.principal,{brand_id:f.brand,from:day,to:day,timezone:'UTC'});
  assert.equal(calendar.entries.some(c=>c.content_id===first.content.id),false);assert.ok(calendar.entries.some(c=>c.content_id===other.content.id));
  assert.equal(f.state.created,0);assert.equal(f.state.published,0);
 }finally{await f.close();}
});

test('content removal is owner scoped, versioned, idempotent and rechecks newly scheduled deliveries',async t=>{
 const f=await schedulerFixture();try{
  const item=await f.approve();
  await t.test('authorization and payload checks',async()=>{
   await assert.rejects(f.editorial.contentManagement({type:'ai',workspaceId:f.workspace,principalId:randomUUID()},item.content.id));
   await assert.rejects(f.editorial.archiveContent({...f.principal,workspaceId:randomUUID()},item.content.id,{expected_version:1},randomUUID()));
   await assert.rejects(f.editorial.archiveContent(f.principal,item.content.id,{expected_version:2},randomUUID()));
   await assert.rejects(f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1,force:true},randomUUID()));
   await assert.rejects(f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1},''));
  });
  await t.test('a newly scheduled delivery closes the removal race',async()=>{
   assert.equal((await f.editorial.contentManagement(f.principal,item.content.id)).can_delete,true);
   const d=await f.scheduler.schedule(f.principal,item.approval.id,item.request,randomUUID());
   await assert.rejects(f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1},randomUUID()));
   await f.scheduler.cancel(f.principal,d.id,{expected_version:d.version},randomUUID());
  });
  await t.test('archived content cannot be revised or reapproved and replay creates one audit event',async()=>{
   const key=randomUUID();await f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1},key);
   await f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1},key);
   await assert.rejects(f.editorial.archiveContent(f.principal,item.content.id,{expected_version:2},key));
   await assert.rejects(f.editorial.reviseContent(f.principal,item.content.id,{...item.input,expected_version:1},randomUUID()));
   const approval=item.approval;
   await assert.rejects(f.editorial.approve(f.principal,item.content.id,{expected_version:1,provider:approval.provider,account_id:approval.account_id,local_time:approval.local_time,timezone:approval.timezone,reviewed_snapshot:true},randomUUID()));
   assert.equal((await f.pool.query("SELECT 1 FROM audit_events WHERE action='content.archived' AND target_id=$1",[item.content.id])).rowCount,1);
  });
 }finally{await f.close();}
});

test('removal never hides an uncertain send, but an unsent overdue schedule can be removed',async()=>{
 const f=await schedulerFixture();try{
  const item=await f.delivery();
  await f.pool.query("UPDATE deliveries SET status='needs_review',reason='worker_interrupted' WHERE id=$1",[item.delivery.id]);
  assert.equal((await f.editorial.contentManagement(f.principal,item.content.id)).can_delete,false);
  await assert.rejects(f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1},randomUUID()));
  await f.pool.query("UPDATE deliveries SET reason='schedule_too_late' WHERE id=$1",[item.delivery.id]);
  assert.equal((await f.editorial.contentManagement(f.principal,item.content.id)).can_delete,true);
  await f.editorial.archiveContent(f.principal,item.content.id,{expected_version:1},randomUUID());
  assert.equal((await f.scheduler.get(f.principal,item.delivery.id)).status,'needs_review');
 }finally{await f.close();}
});
