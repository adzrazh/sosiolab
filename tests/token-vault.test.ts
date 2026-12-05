import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {resolve,join,sep} from 'node:path';
import {test} from 'node:test';
import {TokenVault,TokenVaultError,loadProviderVault,type TokenContext} from '../packages/security/token-vault.js';
const context=():TokenContext=>({workspaceId:randomUUID(),brandId:randomUUID(),connectionId:randomUUID(),purpose:'threads_access_token'});
async function cleanup(root:string){if(!root.startsWith(resolve('.local')+sep)||!root.split(sep).at(-1)?.startsWith('test-vault-'))throw new Error('Invalid test cleanup.');await rm(root,{recursive:true,force:true});}
test('provider vault authenticates actor context, randomizes nonce and keeps key versions independent from DB',()=>{
 const key=randomBytes(32),second=randomBytes(32),vault=new TokenVault(new Map([['v1',key]]),'v1'),c=context(),secret='fixture-provider-token-'+randomUUID();
 const one=vault.seal(c,secret),two=vault.seal(c,secret);assert.notEqual(one,two);assert.equal(one.includes(secret),false);assert.equal(vault.open(c,one),secret);
 const rotated=new TokenVault(new Map([['v1',key],['v2',second]]),'v2');assert.equal(rotated.open(c,one),secret);assert.ok(rotated.seal(c,secret).startsWith('v1.v2.'));
 for(const bad of [{...c,workspaceId:randomUUID()},{...c,brandId:randomUUID()},{...c,connectionId:randomUUID()}])assert.throws(()=>vault.open(bad,one),TokenVaultError);
 assert.throws(()=>new TokenVault(new Map([['v1',second]]),'v1').open(c,one),TokenVaultError);
 assert.throws(()=>new TokenVault(new Map([['v2',second]]),'v2').open(c,one),TokenVaultError);
 const parts=one.split('.');parts[4]=(parts[4][0]==='A'?'B':'A')+parts[4].slice(1);assert.throws(()=>vault.open(c,parts.join('.')),TokenVaultError);
 for(const bad of ['',one+'.extra','v1.v1.bad.bad.bad',one.slice(0,-8)])assert.throws(()=>vault.open(c,bad),TokenVaultError);
 assert.throws(()=>vault.seal(c,'x'.repeat(16385)),TokenVaultError);
});
test('provider key loader fails closed without printing invalid file contents; missing key remains unconfigured',async()=>{
 const root=await mkdtemp(resolve('.local/test-vault-'));
 try{
   assert.equal(await loadProviderVault(join(root,'missing.json')),undefined);
   const path=join(root,'key.json'),key=randomBytes(32).toString('base64url');await writeFile(path,JSON.stringify({active_key_id:'test',keys:{test:key}}),{mode:0o600});
   const vault=await loadProviderVault(path);assert.ok(vault);const c=context();assert.equal(vault.open(c,vault.seal(c,'fixture')), 'fixture');
   await writeFile(path,JSON.stringify({active_key_id:'test',keys:{test:'invalid-private-value'}}));await assert.rejects(()=>loadProviderVault(path),e=>e instanceof TokenVaultError&&!e.message.includes('invalid-private-value'));
 }finally{await cleanup(root);}
});
