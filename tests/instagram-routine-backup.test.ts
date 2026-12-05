import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {createPool} from '../packages/database/index.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {InstagramRoutineService} from '../packages/domain/instagram-routine.js';
test('restore57 keeps routine send authority/history and two media files, revoking only scratch access',async()=>{
 const f=await instagramWorkerFixture();let scratch:ReturnType<typeof createPool>|undefined;
 try{
  const ops=new InstagramRoutineService(f.pool,{appId:f.appId,vault:f.vault,identity:f.oauth,publishing:f.client,now:()=>f.clock.value});await f.ready();await ops.check(f.principal,f.connection.account_id!);
  await ops.permit(f.principal,f.connection.account_id!,{expected_binding_version:1,expected_operation_version:0,reviewed_account:true,no_other_publisher:true,duration_days:7},randomUUID());
  const item=await f.delivery();for(const scope of ['workspace','brand','account'] as const)await f.control(scope,false);
  f.clock.value=new Date(item.delivery.scheduled_at);await f.ready();await f.worker().runOnce();assert.equal((await f.get(item.delivery.id)).status,'published');
  const dir=resolve(f.directory,'backup');await createLocalBackup(f.pool,sourceConnection(),process.env.PG_BIN,dir,f.directory);
  function sourceConnection(){const url=new URL(process.env.TEST_DATABASE_URL!);url.searchParams.set('options',`-c search_path=${f.schema}`);return url.toString();}
  const target=new URL(sourceConnection());target.pathname='/sosiolab_restore_check';if(target.hostname!=='127.0.0.1'||target.port!=='55439'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid scratch target');
  scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
  assert.deepEqual(await verifyLocalRestore(target.toString(),process.env.PG_BIN,dir,resolve(f.directory,'restored')),{tables:57,assets:2});
  assert.equal((await scratch.query('SELECT 1 FROM instagram_send_authorizations')).rowCount,1);assert.equal((await scratch.query("SELECT 1 FROM deliveries WHERE status='published'")).rowCount,1);
  assert.equal((await scratch.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,0);assert.equal((await scratch.query('SELECT 1 FROM instagram_publish_checks WHERE revoked_at IS NULL')).rowCount,0);
  assert.equal((await scratch.query('SELECT 1 FROM owner_mfa')).rowCount,0);assert.equal((await scratch.query('SELECT 1 FROM social_accounts WHERE NOT publishing_paused')).rowCount,0);
  assert.equal((await f.pool.query('SELECT 1 FROM instagram_operating_permits WHERE revoked_at IS NULL')).rowCount,1);assert.equal((await f.pool.query('SELECT 1 FROM owner_mfa')).rowCount,1);
 }finally{if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();}
});
