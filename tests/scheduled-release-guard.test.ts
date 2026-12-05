import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {createPool} from '../packages/database/index.js';
import {snapshot,migrateScheduled,schemaState,receiptReady,freshWorkers,effectiveAccounts} from '../deploy/scheduled-release-guard.mjs';
import {InstagramConnectionService} from '../packages/domain/instagram-connections.js';

test('actual schema019 to020 preserves 80 approved Instagram schedules, jobs, targets and raw pause controls',async()=>{
 const f=await instagramWorkerFixture({schemaVersion:19});let readonly:ReturnType<typeof createPool>|undefined;
 try{
  const items=[];for(let i=0;i<80;i++)items.push(await f.delivery(i*1440));
  const url=new URL(process.env.TEST_DATABASE_URL!);url.searchParams.set('options',`-c search_path=${f.schema} -c default_transaction_read_only=on`);readonly=createPool(url.toString());
  const before=await snapshot(readonly,resolve('.'));assert.equal(before.schema,19);assert.equal(before.states.find(r=>r.provider==='instagram'&&r.status==='scheduled')?.count,80);
  const calls=f.calls.length;assert.deepEqual(await migrateScheduled(f.pool,resolve('.')),{schema:20,migrated:true});
  const after=await snapshot(readonly,resolve('.'));assert.equal(after.schema,20);assert.equal(after.immutable_sha256,before.immutable_sha256);assert.equal(after.deliveries,80);assert.equal(f.calls.length,calls);assert.equal(f.state.published,0);
  for(const item of items){const d=await f.get(item.delivery.id);assert.equal(d.status,'scheduled');assert.equal(d.account_id,f.connection.account_id);}
  await assert.rejects(migrateScheduled(f.pool,resolve('.')),/schema019_required/);await assert.rejects(snapshot(f.pool,resolve('.')),/readonly_required/);
  await f.pool.query("UPDATE deliveries SET status='needs_review',reason='schedule_too_late',version=version+1 WHERE id=$1",[items[0].delivery.id]);
  assert.equal((await snapshot(readonly,resolve('.'))).immutable_sha256,after.immutable_sha256);
  const reader=new InstagramConnectionService(f.pool,f.vault,{automaticScheduling:true});
  assert.equal((await reader.get(f.principal,f.connection.id)).publishing_paused,false);
  const effective=await effectiveAccounts(readonly,{workspace_id:f.workspace,brand_id:f.brand});assert.equal(effective[0].legacy_paused,true);assert.equal(effective[0].manually_paused,false);assert.equal(effective[0].owner_schedule_authorized,true);
  const control={scope:'account',resource_id:f.connection.account_id,expected_version:0,paused:true};
  await f.scheduler.setControl(f.principal,control,randomUUID());assert.equal((await reader.get(f.principal,f.connection.id)).publishing_paused,true);
  assert.notEqual((await snapshot(readonly,resolve('.'))).immutable_sha256,after.immutable_sha256);
 }finally{await readonly?.end();await f.close();}
});

test('offsite receipt and per-provider worker proof are exact; corrupt schema history is rejected',async()=>{
 const f=await instagramWorkerFixture();try{
  await f.ready();const now=(await f.pool.query('SELECT backup_at FROM threads_operations_status WHERE workspace_id=$1',[f.workspace])).rows[0].backup_at.toISOString();
  const report={created_at:now,encrypted_files:{'sosiolab-data-20261108.tar.age':'a'.repeat(64)}};
  assert.deepEqual(await receiptReady(f.pool,report),{receipt:true});await assert.rejects(receiptReady(f.pool,{...report,created_at:'2000-01-01T00:00:00Z'}),/offsite_receipt_required/);
  assert.equal((await freshWorkers(f.pool,'2000-01-01T00:00:00Z')).ready,false);
  await f.pool.query("INSERT INTO worker_heartbeats(workspace_id,worker_id,state,is_mock,provider,last_heartbeat_at) VALUES($1,$2,'idle',false,'threads',clock_timestamp())",[f.workspace,randomUUID()]);
  assert.equal((await freshWorkers(f.pool,'2000-01-01T00:00:00Z')).ready,true);
  await f.pool.query("UPDATE schema_migrations SET checksum=$1 WHERE name='019_threads_media.sql'",['0'.repeat(64)]);await assert.rejects(schemaState(f.pool,resolve('.')),/schema_checksum/);
 }finally{await f.close();}
});
