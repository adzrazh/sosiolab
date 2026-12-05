import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {basename,resolve,sep} from 'node:path';
import {createPool} from '../packages/database/index.js';
import {FacebookConnectionService} from '../packages/domain/facebook-connections.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {schedulerFixture} from './scheduler-fixture.js';
import {facebookProvider} from './facebook-fixture.js';
async function cleanup(directory:string){const target=resolve(directory);if(!target.startsWith(resolve('.local')+sep)||!basename(target).startsWith('test-facebook-backup-'))throw new Error('Unexpected backup cleanup target');await rm(target,{recursive:true,force:true});}
test('restore57 clears Facebook Page credentials and every candidate only on validated scratch; source remains intact',async()=>{
  const f=await schedulerFixture(),p=facebookProvider(),v=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture'),service=new FacebookConnectionService(f.pool,v,{gateway:p.gateway}),session='a'.repeat(64),directory=resolve('.local','test-facebook-backup-'+randomUUID());let scratch:ReturnType<typeof createPool>|undefined;
  try{
    const s=await service.start(f.principal,session,f.brand,{},randomUUID()),r=await service.complete(f.principal,session,s.attempt.id,s.state,'fixture');await service.mutate(f.principal,r.id,{expected_version:r.version,candidate_id:r.candidates[0].id,reviewed_identity:true},randomUUID(),'confirm');
    const pending=await service.start(f.principal,session,f.otherBrand,{},randomUUID());await service.complete(f.principal,session,pending.attempt.id,pending.state,'fixture');
    await createLocalBackup(f.pool,f.connection,process.env.PG_BIN,directory,resolve('.local/media'));
    const target=new URL(f.connection);target.pathname='/sosiolab_restore_check';if(target.hostname!=='127.0.0.1'||target.port!=='55439'||target.pathname!=='/sosiolab_restore_check'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid Facebook restore fixture target.');
    scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
    assert.equal((await verifyLocalRestore(target.toString(),process.env.PG_BIN,directory,resolve(directory,'restored-media'))).tables,57);
    assert.equal((await scratch.query("SELECT 1 FROM facebook_connections WHERE state<>'disconnected' OR token_ciphertext IS NOT NULL OR active_attempt_id IS NOT NULL")).rowCount,0);assert.equal((await scratch.query("SELECT 1 FROM facebook_oauth_attempts WHERE status<>'superseded'")).rowCount,0);assert.equal((await scratch.query('SELECT 1 FROM facebook_page_candidates WHERE token_ciphertext IS NOT NULL')).rowCount,0);
    assert.equal((await f.pool.query("SELECT 1 FROM facebook_connections WHERE state='connected' AND token_ciphertext IS NOT NULL")).rowCount,1);assert.equal((await f.pool.query('SELECT 1 FROM facebook_page_candidates WHERE token_ciphertext IS NOT NULL')).rowCount,1);assert.equal((await scratch.query('SELECT 1 FROM social_accounts WHERE NOT publishing_paused')).rowCount,0);
  }finally{
    if(scratch){await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}await f.close();await cleanup(directory);
  }
});
