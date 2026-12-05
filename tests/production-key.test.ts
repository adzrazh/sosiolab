import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,unlink,rmdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {loadProviderVault} from '../packages/security/token-vault.js';
import {privateTextFile} from '../apps/web/server/runtime-config.js';
test('production key CLI creates a private key once and refuses overwrite without disclosing values',async()=>{
 const directory=await mkdtemp(resolve('.local/test-production-key-')),path=join(directory,'keyring.json');
 const run=()=>spawnSync(process.execPath,[resolve('node_modules/tsx/dist/cli.mjs'),'scripts/provider-key-production.ts'],{env:{...process.env,NODE_ENV:'production',SOSIOLAB_PROVIDER_KEYRING_FILE:path},encoding:'utf8',windowsHide:true});
 try{
  const first=run();assert.equal(first.status,0);const bytes=await readFile(path,'utf8'),value=Object.values(JSON.parse(bytes).keys)[0] as string;
  assert.equal(first.stdout.includes(value),false);assert.ok(await loadProviderVault(path));
  const second=run();assert.equal(second.status,1);assert.equal(await readFile(path,'utf8'),bytes);assert.equal((second.stdout+second.stderr).includes(value),false);
  await assert.rejects(privateTextFile(path)); // JSON keyrings are not accepted as a one-line app secret.
 }finally{await unlink(path).catch(()=>undefined);await rmdir(directory);}
});
