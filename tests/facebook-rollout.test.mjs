import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {projectFacebookApp,projectFacebookRuntime,BACKEND,RETAIN} from '../scripts/pack-facebook-connections.mjs';
import {installFacebook,FACEBOOK_PACKAGE_FILES} from '../scripts/install-facebook-owner.mjs';
test('Facebook projection adds connection only; original publication handlers/runtime authority stay unchanged',async()=>{
 const before=await readFile('.local/facebook-baseline/apps/web/server/app.ts','utf8'),after=projectFacebookApp(before);
 for(const method of ['post','patch','put','delete'])assert.equal(after.split('app.'+method+'(').length,before.split('app.'+method+'(').length);
 for(const name of ['registerThreadsPublishing','registerInstagramPublishing','registerF2Routes','registerF3Routes','registerF3ARoutes','registerF4Routes'])assert.equal(after.split(name).length,before.split(name).length);
 assert.ok(after.includes('registerFacebookRoutes'));assert.ok(!after.includes('InstagramRoutineService'));assert.throws(()=>projectFacebookApp(after));assert.throws(()=>projectFacebookApp('bad'));
 const runtime=await readFile('.local/facebook-baseline/apps/web/server/runtime-config.ts','utf8'),projected=projectFacebookRuntime(runtime);
 assert.equal(projected.split('export async function productionAuthGate')[1],runtime.split('export async function productionAuthGate')[1]);assert.ok(projected.includes('SOSIOLAB_FACEBOOK_OAUTH_ENABLED'));assert.throws(()=>projectFacebookRuntime(projected));
});
test('fixed package has no scheduler/worker/IG authority change and rollback retains exactly additive schema/backup support',async()=>{
 const m=JSON.parse(await readFile('.local/facebook-package/facebook-manifest.json','utf8'));
 assert.equal(m.schema,'017_facebook_connections.sql');assert.equal(m.restore_tables,52);assert.deepEqual(m.retain_after_migration,RETAIN);
 const backend=Object.keys(m.new_hashes).filter(n=>!n.startsWith('apps/web/client/')&&!n.startsWith('dist/client/'));
 assert.deepEqual(backend.sort(),[...BACKEND].sort());assert.ok(!BACKEND.some(n=>/worker|scheduler|instagram-routine/.test(n)));assert.equal(BACKEND.filter(n=>n.includes('/migrations/')).length,2);
});
test('owner console sequences prepare → offsite → activate, uses forced TTY and stops on every failure',()=>{
 const hashes=Object.fromEntries(Object.keys(FACEBOOK_PACKAGE_FILES).map(k=>[k,'a'.repeat(64)]));
 for(const fail of [0,1,2,-1]){
  const calls=[];const result=installFacebook((cmd,args)=>{calls.push([cmd,args]);if(cmd==='ssh'){assert.ok(args.includes('-tt'));assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.match(args.at(-1),/apply-facebook-connections\.sh(?: a{64}){5} (prepare|activate)$/);}return calls.length-1===fail?1:0;},hashes);
  assert.equal(result,fail===-1);assert.equal(calls.length,fail===-1?3:fail+1);if(calls.length>1)assert.ok(calls[1][1].some(n=>n.replaceAll('\\','/').endsWith('scripts/offsite-sync.mjs')));
 }
 assert.throws(()=>installFacebook(()=>{throw new Error('must_not_run');},{...hashes,guard_sha256:'invalid'}));
});
