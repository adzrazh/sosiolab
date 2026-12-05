import assert from 'node:assert/strict';
import {test} from 'node:test';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {inspectInstagramAccounts} from '../packages/domain/instagram-readiness.js';
test('read-only IG deployment proof checks both IDs and actual quota without granting activation or exposing credentials',async()=>{
 const f=await instagramWorkerFixture();try{
  const r=await inspectInstagramAccounts(f.pool,f.vault,{client:f.oauth,clientId:f.appId},f.client,()=>f.clock.value);assert.equal(r.completed,true);assert.equal(r.accounts.length,1);assert.equal(r.accounts[0].verified,true);assert.equal(r.clearance_persisted,false);assert.equal(JSON.stringify(r).includes('fixture-long'),false);
  assert.equal(f.state.created,0);assert.equal(f.state.published,0);assert.equal((await f.pool.query('SELECT 1 FROM instagram_publish_checks')).rowCount,0);assert.equal((await f.pool.query('SELECT 1 FROM live_activation_evidence')).rowCount,0);
  f.state.profileId='123';const bad=await inspectInstagramAccounts(f.pool,f.vault,{client:f.oauth,clientId:f.appId},f.client,()=>f.clock.value);assert.equal(bad.accounts[0].verified,false);assert.equal('subject_id' in bad.accounts[0],false);
 }finally{await f.close();}
});
