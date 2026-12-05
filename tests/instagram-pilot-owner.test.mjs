import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInstagramPilot} from '../scripts/run-instagram-pilot-owner.mjs';
const h={shell_sha256:'a'.repeat(64),helper_sha256:'b'.repeat(64),archive_sha256:'c'.repeat(64)};
test('IG owner helper runs prepare, PC offsite, then activation with forced TTY and pinned hashes',()=>{
 const calls=[];assert.equal(runInstagramPilot((cmd,args)=>{calls.push({cmd,args});return 0;},h),0);
 assert.equal(calls.length,3);assert.equal(calls[0].cmd,'ssh');assert.equal(calls[2].cmd,'ssh');
 for(const index of [0,2]){const args=calls[index].args;assert.equal(args[0],'-tt');assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.ok(args.includes('IdentitiesOnly=yes'));assert.match(args.at(-1),/instagram-pilot-owner\.sh (prepare|activate) a{64} b{64} c{64}$/);}
 assert.ok(calls[1].args[0].endsWith('offsite-sync.mjs'));assert.equal(calls[1].args[1],'--wait-lock');
});
test('IG owner helper never retries or activates after any failed preparation or offsite',()=>{
 for(const failed of [0,1,2]){let calls=0;assert.equal(runInstagramPilot(()=>calls++===failed?1:0,h),1);assert.equal(calls,failed+1);}
});
test('IG owner helper rejects injectable or missing hashes without SSH',()=>{
 for(const value of [null,{},...Object.keys(h).map(k=>({...h,[k]:'invalid;command'}))])assert.throws(()=>runInstagramPilot(()=>assert.fail('must not execute'),value));
});
