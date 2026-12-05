import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir,rm} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import {schedulerFixture} from './scheduler-fixture.js';
import {createPool,migrate} from '../packages/database/index.js';
import {InvitationService} from '../packages/domain/invitations.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';

test('upgrade preserves existing content and assigns invitation authority only to the original owner',async()=>{
  const f=await schedulerFixture(19);try{
    const before=(await f.pool.query('SELECT count(*)::int AS n FROM brands')).rows[0].n;
    await migrate(f.pool);
    assert.deepEqual((await f.pool.query('SELECT user_id,workspace_id FROM installation_administrators')).rows,[{user_id:f.owner,workspace_id:f.workspace}]);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM brands')).rows[0].n,before);
    // Backup verifies 57 persistent tables; sessions/login buckets are separately revoked.
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE'")).rows[0].n,59);
    await migrate(f.pool);
  }finally{await f.close();}
});

test('restore retains invitation history and administrator identity but revokes pending links and clears enrollment only in scratch',async()=>{
  const f=await schedulerFixture(),vault=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture');
  const service=new InvitationService(f.pool,vault),directory=resolve('.local',`invitation-backup-${randomUUID()}`);
  let scratch:ReturnType<typeof createPool>|undefined;
  try{
    const invite=await service.create(f.principal,{email:'pending-backup@example.invalid'},randomUUID());await service.prepare(invite.token);
    await mkdir(resolve(directory,'media'),{recursive:true});
    await createLocalBackup(f.pool,f.connection,process.env.PG_BIN,resolve(directory,'backup'),resolve(directory,'media'));
    const target=new URL(f.connection);target.pathname='/sosiolab_restore_check';
    if(target.hostname!=='127.0.0.1'||target.port!=='55439'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw Error('isolated_restore_required');
    scratch=createPool(target.toString());
    assert.deepEqual(await verifyLocalRestore(target.toString(),process.env.PG_BIN,resolve(directory,'backup'),resolve(directory,'restored')),{tables:57,assets:0});
    const restored=(await scratch.query('SELECT revoked_at,mfa_ciphertext,enrollment_expires_at FROM workspace_invitations WHERE id=$1',[invite.invitation.id])).rows[0];
    assert.ok(restored.revoked_at);assert.equal(restored.mfa_ciphertext,null);assert.equal(restored.enrollment_expires_at,null);
    assert.equal((await scratch.query('SELECT user_id FROM installation_administrators')).rows[0].user_id,f.owner);
    const original=(await f.pool.query('SELECT revoked_at,mfa_ciphertext FROM workspace_invitations WHERE id=$1',[invite.invitation.id])).rows[0];
    assert.equal(original.revoked_at,null);assert.ok(original.mfa_ciphertext);
  }finally{
    if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}
    await f.close();assert.ok(directory.startsWith(resolve('.local')+sep));await rm(directory,{recursive:true,force:true});
  }
});
