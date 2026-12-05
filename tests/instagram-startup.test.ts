import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
test('boot unit conflicts with static pilot and the real entrypoint refuses an unconfigured boot',async()=>{
 const routine=await readFile('deploy/sosiolab-instagram-routine-worker.service','utf8'),pilot=await readFile('deploy/sosiolab-instagram-worker.service','utf8');
 assert.match(routine,/^Conflicts=sosiolab-instagram-worker.service$/m);assert.match(routine,/^WantedBy=multi-user.target$/m);assert.doesNotMatch(pilot,/^\[Install\]/m);
 assert.ok(routine.match(/^After=(.+)$/m)![1].split(' ').includes('sosiolab-instagram-worker.service'));
 const start=routine.match(/^ExecStart=(.+)$/m)![1].split(' ');assert.deepEqual(start.slice(-1),['apps/worker/instagram-index.ts']);assert.equal(start.length,3);assert.doesNotMatch(routine,/^ExecStartPre=/m);assert.doesNotMatch(start.join(' '),/permit|unpause|db:migrate/);
 const dir=await mkdtemp(resolve('.local','test-ig-startup-'));
 if(!resolve(dir).startsWith(resolve('.local')+sep))throw new Error('Invalid startup fixture');
 try{
  for(const flags of [[],['--once'],['--enable']]){
   const r=spawnSync(process.execPath,[resolve('node_modules/tsx/dist/cli.mjs'),resolve('apps/worker/instagram-index.ts'),...flags],{cwd:dir,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,NODE_ENV:'development',SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED:'false'},encoding:'utf8',windowsHide:true,timeout:20000});
   assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/Worker Instagram belum diaktifkan atau belum siap. Nilai privat tidak dicetak./);assert.doesNotMatch(r.stderr,/DATABASE_URL|password|ciphertext|access_token|Error:|stack/);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
