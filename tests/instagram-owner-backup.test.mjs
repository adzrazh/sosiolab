import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInstagramFinalBackup} from '../scripts/run-instagram-owner-backup.mjs';
test('final backup owner helper has one forced-TTY backup then offsite, with no replay after failure',()=>{
 for(const failed of [-1,0,1]){const calls=[];assert.equal(runInstagramFinalBackup((cmd,args)=>{calls.push({cmd,args});return calls.length-1===failed?1:0;},{shell_sha256:'a'.repeat(64)}),failed<0?0:1);assert.equal(calls.length,failed===0?1:2);assert.equal(calls[0].args[0],'-tt');assert.match(calls[0].args.at(-1),/finish-instagram-owner-proof\.sh a{64}$/);if(calls.length>1)assert.ok(calls[1].args[0].endsWith('offsite-sync.mjs'));}
});
test('final backup launcher rejects missing/injectable hashes without SSH',()=>{
 for(const h of [null,{}, {shell_sha256:'bad;command'}])assert.throws(()=>runInstagramFinalBackup(()=>assert.fail('no SSH'),h));
});
