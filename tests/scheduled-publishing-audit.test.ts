import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {createPool} from '../packages/database/index.js';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {auditScheduledPublishing} from '../scripts/audit-scheduled-publishing.mjs';

test('production diagnostic emits scoped controls and counts with no mutation or provider calls',async()=>{
 const f=await instagramWorkerFixture();let readonly:ReturnType<typeof createPool>|undefined;
 try{
  await f.pool.query("UPDATE brands SET name='BotMoni' WHERE id=$1",[f.brand]);await f.delivery();
  const url=new URL(process.env.TEST_DATABASE_URL!);url.searchParams.set('options',`-c search_path=${f.schema} -c default_transaction_read_only=on`);readonly=createPool(url.toString());
  const before=(await f.pool.query('SELECT count(*)::int AS n FROM audit_events')).rows[0].n,calls=f.calls.length;
  const report=await auditScheduledPublishing(readonly,resolve('.'),{instagram:{clientId:f.appId},instagramPublishingEnabled:true});
  assert.equal(report.read_only,true);assert.equal(report.provider_requests,0);assert.equal(report.brand_id,f.brand);
  assert.equal(report.accounts.length,1);assert.equal(report.accounts[0].publishing_paused,true);assert.equal(report.controls.account.length,0);
  assert.equal(report.deliveries[0].count,1);assert.equal(report.deliveries[0].status,'scheduled');assert.equal(f.calls.length,calls);
  assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM audit_events')).rows[0].n,before);
  const json=JSON.stringify(report);for(const value of ['token_ciphertext','fixture-long','fixture-secret','password_hash','JPEG fixture only.','snapshot_hash'])assert.equal(json.includes(value),false,value);
  await assert.rejects(auditScheduledPublishing(f.pool,resolve('.'),{}),/readonly_required/);
 }finally{await readonly?.end();await f.close();}
});
