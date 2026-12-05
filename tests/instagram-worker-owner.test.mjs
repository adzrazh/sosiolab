import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import process from 'node:process';
import {installInstagramWorker} from '../scripts/install-instagram-worker-owner.mjs';

const hashes={installer_sha256:'a'.repeat(64),archive_sha256:'b'.repeat(64),helper_sha256:'c'.repeat(64)};

test('owner launcher forces a remote TTY and pins only the intended installer',()=>{
 let calls=0;
 const result=installInstagramWorker((cmd,args)=>{
  calls++;assert.equal(cmd,'ssh');assert.equal(args[0],'-tt');assert.ok(!args.includes('-t'));
  for(const option of ['IdentitiesOnly=yes','BatchMode=yes','StrictHostKeyChecking=yes','ClearAllForwardings=yes','PermitLocalCommand=no','RemoteCommand=none'])assert.ok(args.includes(option));
  assert.deepEqual(args.slice(-2),['botmoni',`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/apply-instagram-worker.sh ${hashes.installer_sha256} ${hashes.archive_sha256} ${hashes.helper_sha256}`]);
  return {status:0};
 },hashes);
 assert.deepEqual(result,{ok:true});assert.equal(calls,1);
});

test('invalid or injectable package hashes never launch SSH',()=>{
 for(const h of [null,{},...Object.keys(hashes).map(key=>({...hashes,[key]:'bad;command'}))]){
  assert.throws(()=>installInstagramWorker(()=>assert.fail('must not execute'),h),/hash/);
 }
});

test('SSH exit failures are safe and never retried',()=>{
 for(const status of [1,255,null]){
  let calls=0;
  assert.deepEqual(installInstagramWorker(()=>{calls++;return {status,stderr:'PRIVATE'};},hashes),{ok:false,reason:'ssh_exit',exitCode:status});
  assert.equal(calls,1);
 }
});

test('SSH spawn errors expose no raw error text',()=>{
 assert.deepEqual(installInstagramWorker(()=>({status:null,error:new Error('PRIVATE')}),hashes),{ok:false,reason:'ssh_start_failed'});
});

test('interrupted SSH is not success even if status is zero',()=>{
 assert.deepEqual(installInstagramWorker(()=>({status:0,signal:'SIGTERM'}),hashes),{ok:false,reason:'ssh_interrupted'});
});

test('launcher check verifies current local package without SSH',()=>{
 const result=spawnSync(process.execPath,['scripts/install-instagram-worker-owner.mjs','--check'],{encoding:'utf8'});
 assert.equal(result.status,0);assert.match(result.stdout,/Tidak ada SSH atau sudo/);
});

test('unsupported launcher flags fail before SSH',()=>{
 const result=spawnSync(process.execPath,['scripts/install-instagram-worker-owner.mjs','--unexpected'],{encoding:'utf8'});
 assert.equal(result.status,1);assert.match(result.stderr,/Tahap belum selesai/);assert.equal(result.stdout,'');
});
