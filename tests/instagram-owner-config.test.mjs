import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {configureInstagram} from '../scripts/configure-instagram-owner.mjs';
import process from 'node:process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,basename,sep} from 'node:path';
import {acquireOffsiteLock} from '../scripts/offsite-lock.mjs';
test('IG owner configuration activates only after preparation and successful PC offsite verification',()=>{
 const calls=[];assert.equal(configureInstagram((cmd,args)=>{calls.push({cmd,args});return 0;},'a'.repeat(64),'b'.repeat(64)),0);
 assert.equal(calls.length,3);assert.equal(calls[0].cmd,'ssh');assert.match(calls[0].args.at(-1),/ prepare$/);
 assert.equal(calls[1].cmd,process.execPath);assert.match(calls[1].args[0],/offsite-sync\.mjs$/);assert.equal(calls[1].args[1],'--wait-lock');assert.match(calls[2].args.at(-1),/ activate$/);
 for(const call of [calls[0],calls[2]]){assert.ok(call.args.includes('StrictHostKeyChecking=yes'));assert.ok(call.args.includes('BatchMode=yes'));assert.doesNotMatch(call.args.join(' '),/password|AppSecret|ExecutionPolicy/);}
});
test('IG owner configuration never activates after preparation or offsite failure',()=>{
 for(const failure of [0,1,2]){
  let count=0;assert.equal(configureInstagram(()=>count++===failure?1:0,'a'.repeat(64),'b'.repeat(64)),1);assert.equal(count,failure+1);
 }
 assert.throws(()=>configureInstagram(()=>assert.fail('must not execute'),'invalid','b'.repeat(64)),/invalid/);
});
test('IG configuration check mode performs no SSH, secret input or offsite work',()=>{
 const result=spawnSync(process.execPath,['scripts/configure-instagram-owner.mjs','a'.repeat(64),'b'.repeat(64),'--check'],{encoding:'utf8'});
 assert.equal(result.status,0);assert.match(result.stdout,/Publishing tetap dijeda/);assert.equal(result.stderr,'');
});
test('owner offsite lock prevents simultaneous decrypt/sign operations and releases for the next sync',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sosiolab-offsite-lock-')),path=join(root,'sync.lock');let release;
 try{
  release=await acquireOffsiteLock(path);
  assert.equal(JSON.parse(await readFile(path,'utf8')).pid,process.pid);
  await assert.rejects(acquireOffsiteLock(path),{code:'EEXIST'});
  const next=acquireOffsiteLock(path,2000);await release();release=await next;
  await assert.rejects(acquireOffsiteLock(path),{code:'EEXIST'});
 }finally{if(release)await release();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep)&&basename(root).startsWith('sosiolab-offsite-lock-'));await rm(root,{recursive:true,force:true});}
});
test('stale or invalid offsite lock fails closed and is retained for explicit recovery',async()=>{
 const root=await mkdtemp(join(tmpdir(),'sosiolab-offsite-lock-')),path=join(root,'sync.lock');
 try{
  await writeFile(path,JSON.stringify({pid:-1,nonce:'fixture'}));await assert.rejects(acquireOffsiteLock(path),/offsite_lock_invalid/);
  assert.equal(JSON.parse(await readFile(path,'utf8')).nonce,'fixture');
 }finally{assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep)&&basename(root).startsWith('sosiolab-offsite-lock-'));await rm(root,{recursive:true,force:true});}
});
