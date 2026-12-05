import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runScheduledRelease} from '../scripts/install-scheduled-owner.mjs';

test('owner rollout serializes both offsite proofs before migration and activation',()=>{
 const calls=[];
 assert.equal(runScheduledRelease((cmd,args)=>{calls.push([cmd,args]);return 0;},{command:'frozen-owner-command'},'node','C:/fixture'),true);
 assert.deepEqual(calls.map(([cmd,args])=>cmd==='ssh'?args.at(-1):'offsite'),['frozen-owner-command prepare','offsite','frozen-owner-command migrate','offsite','frozen-owner-command activate']);
 for(const [cmd,args] of calls)if(cmd==='ssh'){assert.ok(args.includes('-tt'));assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.ok(args.includes('BatchMode=yes'));}
});
test('each failed phase or offsite stops without a blind retry or later activation',()=>{
 for(let stop=0;stop<5;stop++){
  let calls=0;
  assert.equal(runScheduledRelease(()=>calls++===stop?1:0,{command:'frozen-owner-command'},'node','C:/fixture'),false);
  assert.equal(calls,stop+1);
 }
});
