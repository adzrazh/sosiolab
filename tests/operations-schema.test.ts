import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {operationsTableCount,validOperationsBackup,validVaultScope,backupScopeKey} from '../scripts/operations-schema.mjs';

test('operations backup accepts exact schema011/012/013/014/015 and rejects mixed/unknown migration sets',async()=>{
 const names=(await readdir(new URL('../packages/database/migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort();
 assert.equal(operationsTableCount(names.slice(0,11)),39);assert.equal(operationsTableCount(names.slice(0,12)),41);assert.equal(operationsTableCount(names.slice(0,13)),42);assert.equal(operationsTableCount(names.slice(0,14)),43);assert.equal(operationsTableCount(names.slice(0,15)),46);assert.equal(operationsTableCount(names.slice(0,16)),49);assert.equal(operationsTableCount(names.slice(0,17)),52);assert.equal(operationsTableCount(names.slice(0,18)),53);assert.equal(operationsTableCount(names.slice(0,22)),55);assert.equal(operationsTableCount(names),57);
 for(const bad of [[],names.slice(1),[...names,'013_unknown.sql'],[...names.slice(0,11),'012_other.sql'],[...names].reverse(),null])assert.throws(()=>operationsTableCount(bad),/backup_schema_mismatch/);
});
test('Facebook secret is accepted only with exact schema017 proof and declared file; cached proof changes with archive scope',()=>{
 const report={restore_tables:52,schema:'017_facebook_connections.sql',main_mfa_after_restore:'valid',instagram_secret_included:true,facebook_secret_included:true};
 const names=['sosiolab.env','keys/provider-keyring.json','keys/threads-app-secret','keys/instagram-app-secret','keys/facebook-app-secret'];
 assert.equal(validOperationsBackup(report),true);assert.equal(validVaultScope(names,report),true);
 assert.equal(validVaultScope(names.filter(n=>!n.includes('facebook')),report),false);
 assert.equal(validVaultScope(names,{...report,facebook_secret_included:false}),false);
 assert.equal(validOperationsBackup({...report,restore_tables:49,schema:'016_instagram_routine.sql'}),false);
 assert.equal(validOperationsBackup({...report,facebook_secret_included:'true'}),false);
 assert.notEqual(backupScopeKey(report),backupScopeKey({...report,facebook_secret_included:false}));
 assert.equal(backupScopeKey({...report,facebook_secret_included:false}),backupScopeKey({...report,facebook_secret_included:undefined}));
 assert.throws(()=>backupScopeKey({...report,restore_tables:49}),/backup_scope_invalid/);
});

test('schema023 requires 57 verified backup tables and preserves exact vault declarations',()=>{
 const report={schema:'023_invited_workspaces.sql',restore_tables:57,main_mfa_after_restore:'valid',instagram_secret_included:true,facebook_secret_included:true};
 assert.equal(validOperationsBackup(report),true);
 assert.equal(validOperationsBackup({...report,restore_tables:55}),false);
 assert.equal(validOperationsBackup({...report,schema:'022_resumable_video_upload.sql'}),false);
 assert.equal(validVaultScope(['sosiolab.env','keys/provider-keyring.json','keys/threads-app-secret','keys/instagram-app-secret','keys/facebook-app-secret'],report),true);
});
test('backup metadata preserves legacy39 while schema012 requires explicit41 proof',()=>{
 const old={restore_tables:39,main_mfa_after_restore:'valid'};
 const current={restore_tables:41,main_mfa_after_restore:'valid',schema:'012_instagram_connections.sql'};
 assert.equal(validOperationsBackup(old),true);assert.equal(validOperationsBackup(current),true);
 assert.equal(validOperationsBackup({...current,restore_tables:42,schema:'013_instagram_images.sql'}),true);
 assert.equal(validOperationsBackup({...current,restore_tables:43,schema:'014_instagram_media_fetch.sql'}),true);
 assert.equal(validOperationsBackup({...current,restore_tables:46,schema:'015_instagram_worker.sql'}),true);
 assert.equal(validOperationsBackup({...current,restore_tables:49,schema:'016_instagram_routine.sql'}),true);
 assert.equal(validOperationsBackup({...current,restore_tables:52,schema:'017_facebook_connections.sql'}),true);
 assert.equal(validOperationsBackup({...current,restore_tables:52,schema:'016_instagram_routine.sql'}),false);
 assert.equal(validOperationsBackup({...current,restore_tables:49,schema:'015_instagram_worker.sql'}),false);
 assert.equal(validOperationsBackup({...current,restore_tables:43,schema:'013_instagram_images.sql'}),false);
 assert.equal(validOperationsBackup({...current,restore_tables:42}),false);
 for(const bad of [null,{}, {...old,restore_tables:40},{...old,schema:'012_instagram_connections.sql'},{...current,schema:undefined},{...current,main_mfa_after_restore:'invalid'},{...current,instagram_secret_included:'true'}])assert.equal(validOperationsBackup(bad),false);
});

test('schema020 keeps 55 tables and accepts exact current or previous encrypted backup proof',()=>{
 const report={restore_tables:55,main_mfa_after_restore:'valid',schema:'020_owner_scheduled_publishing.sql'};
 assert.equal(validOperationsBackup(report),true);
 assert.equal(validOperationsBackup({...report,schema:'019_threads_media.sql'}),true);
 assert.equal(validOperationsBackup({...report,schema:'018_instagram_formats.sql'}),false);
 assert.equal(validOperationsBackup({...report,restore_tables:53}),false);
 assert.notEqual(backupScopeKey(report),backupScopeKey({...report,schema:'019_threads_media.sql'}));
});
test('encrypted vault scope adds IG secret only for41 and requires it when declared',()=>{
 const names=['sosiolab.env','keys/provider-keyring.json','keys/threads-app-secret'];
 const old={restore_tables:39,main_mfa_after_restore:'valid'};
 const current={restore_tables:41,main_mfa_after_restore:'valid',schema:'012_instagram_connections.sql',instagram_secret_included:true};
 assert.equal(validVaultScope(names,old),true);assert.equal(validVaultScope([...names,'keys/instagram-app-secret'],old),false);
 assert.equal(validVaultScope(names,current),false);assert.equal(validVaultScope([...names,'keys/instagram-app-secret'],current),true);
 assert.equal(validVaultScope(names,{...current,instagram_secret_included:false}),true);
 assert.equal(validVaultScope([...names,'keys/instagram-app-secret'],{...current,restore_tables:42,schema:'013_instagram_images.sql'}),true);
 assert.equal(validVaultScope([...names,'keys/instagram-app-secret'],{...current,restore_tables:43,schema:'014_instagram_media_fetch.sql'}),true);
 assert.equal(validVaultScope([...names,'keys/instagram-app-secret'],{...current,instagram_secret_included:false}),false);
 assert.equal(validOperationsBackup({...old,instagram_secret_included:true}),false);
 for(const extra of ['../secret','keys/unrelated','/etc/passwd','sosiolab.env'])assert.equal(validVaultScope([...names,'keys/instagram-app-secret',extra],current),false);
});
