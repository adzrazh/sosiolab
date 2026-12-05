import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {projectApp} from '../scripts/pack-ui-workspace.mjs';
import {stableDelivery} from '../deploy/ui-workspace-guard.mjs';
import {installUI} from '../scripts/install-ui-workspace-owner.mjs';
test('UI projection adds owner read routes only, retaining existing publication handlers',async()=>{
 const before=await readFile('.local/ui-workspace-baseline/apps/web/server/app.ts','utf8'),after=projectApp(before);
 for(const method of ['post','patch','put','delete'])assert.equal(after.split(`app.${method}(`).length,before.split(`app.${method}(`).length);
 for(const name of ['registerThreadsPublishing','registerInstagramPublishing','registerF2Routes','registerF3Routes','registerF3ARoutes','registerF4Routes'])assert.equal(after.split(name).length,before.split(name).length);
 assert.ok(after.includes('/api/v1/publishing-calendar'));assert.ok(after.includes('/api/v1/dashboard/overview'));assert.ok(after.includes('/app/brands/manage'));
 assert.ok(!after.includes('InstagramRoutineService'));assert.ok(!after.includes('migrate('));assert.throws(()=>projectApp(after));assert.throws(()=>projectApp('invalid base'));
});
test('guard preserves approved identity/content/time and ignores natural worker progress only',()=>{
 const row={id:'d',content_id:'c',account_id:'a',snapshot_hash:'hash',snapshot:{text:'fixture'},scheduled_at:'2026-11-01T00:00:00Z',status:'scheduled',stage:'ready',remote_id:null,version:1};
 const stable=stableDelivery(row);assert.deepEqual(stableDelivery({...row,status:'published',stage:'processing',remote_id:'remote',version:5}),stable);
 for(const patch of [{account_id:'other'},{snapshot_hash:'changed'},{snapshot:{text:'changed'}},{scheduled_at:'2026-11-02T00:00:00Z'}])assert.notDeepEqual(stableDelivery({...row,...patch}),stable);
});
test('payload cannot alter scheduler, publisher, runtime config, migration, unit, env or dependencies',async()=>{
 const m=JSON.parse(await readFile('.local/ui-workspace-package/ui-workspace-manifest.json','utf8'));
 const backend=Object.keys(m.new_hashes).filter(n=>!n.startsWith('apps/web/client/')&&!n.startsWith('dist/client/'));
 assert.deepEqual(backend.sort(),['apps/web/server/app.ts','packages/domain/dashboard.ts','packages/domain/instagram-operations.ts','packages/domain/publishing-calendar.ts']);assert.equal(m.schema,'015_instagram_worker.sql');
 const source=await readFile('.local/ui-workspace-package/packages/domain/instagram-operations.ts','utf8');assert.ok(source.includes('routine_permission_available:false'));assert.ok(!source.includes('instagram_operating_permits'));
});
test('owner launcher forces TTY, binds four hashes and never retries a failed installation',()=>{
 const hashes=Object.fromEntries(['installer_sha256','archive_sha256','helper_sha256','guard_sha256'].map(k=>[k,'a'.repeat(64)]));let calls=0;
 assert.equal(installUI((cmd,args)=>{calls++;assert.equal(cmd,'ssh');assert.ok(args.includes('-tt'));assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.match(args.at(-1),/^sudo -- \/bin\/bash \/home\/moni\/sosiolab-stage-20261023-142739\/apply-ui-workspace.sh(?: a{64}){4}$/);return {status:1};},hashes),false);assert.equal(calls,1);
 assert.throws(()=>installUI(()=>{throw new Error('must_not_run');},{...hashes,guard_sha256:'bad'}));assert.equal(installUI(()=>({status:0}),hashes),true);assert.equal(installUI(()=>({status:0,signal:'SIGINT'}),hashes),false);
});
