import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {livePilotFixture} from './live-pilot-fixture.js';
import {schemaState,snapshot,quiet} from '../deploy/invitations-guard.mjs';

test('deployment guard pins migration checksums, hashes data without outputting rows and refuses active leases/nearby jobs',async()=>{
 const f=await livePilotFixture();try{
  assert.equal(await schemaState(f.pool,process.cwd()),23);
  const first=await snapshot(f.pool);assert.match(first.immutable_sha256,/^[a-f0-9]{64}$/);assert.deepEqual(Object.keys(first).sort(),['immutable_sha256','tables']);
  assert.equal((await quiet(f.pool)).ready,true);
  const d=await f.delivery(60);
  assert.notEqual((await snapshot(f.pool)).immutable_sha256,first.immutable_sha256);
  await f.pool.query("UPDATE jobs SET lease_until=clock_timestamp()+interval '1 minute',claim_token=$2,worker_id=$3 WHERE delivery_id=$1",[d.delivery.id,randomUUID(),randomUUID()]);
  assert.equal((await quiet(f.pool)).leased,1);assert.equal((await quiet(f.pool)).ready,false);
  await f.pool.query('UPDATE jobs SET lease_until=NULL,claim_token=NULL,worker_id=NULL WHERE delivery_id=$1',[d.delivery.id]);
  await f.delivery();assert.ok((await quiet(f.pool)).due10>0);assert.equal(f.state.published,0);
  await f.pool.query("UPDATE schema_migrations SET checksum=$1 WHERE name='023_invited_workspaces.sql'",['f'.repeat(64)]);
  await assert.rejects(schemaState(f.pool,process.cwd()),/invitation_migration_checksum/);
 }finally{await f.close();}
});
