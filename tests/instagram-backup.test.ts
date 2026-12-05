import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir,rm} from 'node:fs/promises';
import {basename,resolve,sep} from 'node:path';
import {createPool} from '../packages/database/index.js';
import {InstagramConnectionService} from '../packages/domain/instagram-connections.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {INSTAGRAM_SCOPES,type InstagramGateway} from '../packages/providers/instagram-oauth.js';
import {createLocalBackup,verifyLocalRestore} from '../scripts/backup.js';
import {schedulerFixture} from './scheduler-fixture.js';
async function cleanup(directory:string){const target=resolve(directory);if(!target.startsWith(resolve('.local')+sep)||!basename(target).startsWith('test-instagram-backup-'))throw new Error('Unexpected Instagram backup cleanup target.');await rm(target,{recursive:true,force:true});}

test('Instagram backup restores all 57 tables and clears credentials/candidates only in validated scratch',async()=>{
 const f=await schedulerFixture(),vault=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture');
 const gateway:InstagramGateway={exchange:async()=>({providerId:'17841405793187219',subjectId:'29205364892481529',username:'fixture_ig',accountType:'BUSINESS',scopes:[...INSTAGRAM_SCOPES],credential:'fixture-backup-credential',expiresAt:new Date(Date.now()+5184000000)}),refresh:async()=>{throw new Error('refresh forbidden in backup fixture');}};
 const service=new InstagramConnectionService(f.pool,vault,{gateway}),session='a'.repeat(64),directory=resolve('.local','test-instagram-backup-'+randomUUID());let scratch:ReturnType<typeof createPool>|undefined;
 try{
  const start=await service.start(f.principal,session,f.brand,{},randomUUID()),candidate=await service.complete(f.principal,session,start.attempt.id,start.state,'fixture');
  const connected=await service.mutate(f.principal,candidate.id,{expected_version:candidate.version,reviewed_identity:true},randomUUID(),'confirm');
  const pending=await service.start(f.principal,session,f.brand,{},randomUUID());await service.complete(f.principal,session,pending.attempt.id,pending.state,'fixture');
  const states=await f.pool.query('SELECT state,token_ciphertext IS NOT NULL AS sealed FROM instagram_connections ORDER BY created_at');assert.equal(states.rows.filter(r=>r.sealed).length,1);
  await mkdir(directory,{recursive:true});await createLocalBackup(f.pool,f.connection,process.env.PG_BIN,directory,resolve('.local/media'));
  const target=new URL(f.connection);target.pathname='/sosiolab_restore_check';
  if(target.hostname!=='127.0.0.1'||target.port!=='55439'||target.pathname!=='/sosiolab_restore_check'||!/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))throw new Error('Invalid Instagram restore fixture target.');
  scratch=createPool(target.toString());await scratch.query('DROP SCHEMA public CASCADE');await scratch.query('CREATE SCHEMA public');
  const report=await verifyLocalRestore(target.toString(),process.env.PG_BIN,directory,resolve(directory,'restored-media'));assert.equal(report.tables,57);
  assert.equal((await scratch.query("SELECT 1 FROM instagram_connections WHERE state<>'disconnected' OR token_ciphertext IS NOT NULL OR active_attempt_id IS NOT NULL")).rowCount,0);
  assert.equal((await scratch.query("SELECT 1 FROM instagram_oauth_attempts WHERE status<>'superseded' OR candidate_token_ciphertext IS NOT NULL")).rowCount,0);
  assert.equal((await scratch.query('SELECT 1 FROM social_accounts WHERE NOT publishing_paused')).rowCount,0);
  assert.equal((await service.get(f.principal,connected.id)).state,'connected');assert.equal((await f.pool.query('SELECT 1 FROM instagram_oauth_attempts WHERE candidate_token_ciphertext IS NOT NULL')).rowCount,1);
  assert.equal((await f.pool.query('SELECT 1 FROM jobs')).rowCount,0);
 }finally{
  if(scratch){if(/^test_scheduler_[a-f0-9]{32}$/.test(f.schema))await scratch.query(`DROP SCHEMA IF EXISTS ${f.schema} CASCADE`);await scratch.end();}
  await f.close();await cleanup(directory);
 }
});
