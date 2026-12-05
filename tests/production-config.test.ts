import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runtimeConfig,productionAuthGate} from '../apps/web/server/runtime-config.js';
import {buildServer} from '../apps/web/server/app.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {schedulerFixture} from './scheduler-fixture.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {newTotpSecret,totpCode} from '../packages/security/totp.js';
test('production configuration rejects missing policy, public DB, bad OAuth redirect and non-private paths',()=>{
 const fixture={NODE_ENV:'production',APP_ORIGIN:'https://sosial.botmoni.com',DATABASE_URL:'postgresql://sosiolab_app:fixture@127.0.0.1:55439/sosiolab',SOSIOLAB_PROVIDER_KEYRING_FILE:resolve('.local/fixture/keyring.json'),SOSIOLAB_MEDIA_ROOT:resolve('.local/fixture/media'),SOSIOLAB_STAGING_ROOT:resolve('.local/fixture/staging'),PUBLIC_POLICY_APPROVED:'true',PUBLIC_OPERATOR_NAME:'Fixture operator',PUBLIC_CONTACT_EMAIL:'fixture@botmoni.com',PUBLIC_AUDIT_RETENTION_DAYS:'180',PUBLIC_BACKUP_RETENTION_DAYS:'14'};
 const valid=runtimeConfig(fixture);assert.equal(valid.production,true);assert.equal(valid.threads,undefined);assert.equal(valid.threadsPublishingEnabled,undefined);
 for(const patch of [{SOSIOLAB_THREADS_PUBLISHING_ENABLED:'yes'},{SOSIOLAB_THREADS_PUBLISHING_ENABLED:'true'},{NODE_ENV:'development',SOSIOLAB_THREADS_PUBLISHING_ENABLED:'true'}])assert.throws(()=>runtimeConfig({...fixture,...patch}));
 for(const patch of [{APP_ORIGIN:'http://sosial.botmoni.com'},{DATABASE_URL:'postgresql://sosiolab_app:fixture@203.0.113.1/sosiolab'},{PUBLIC_POLICY_APPROVED:'false'},{PUBLIC_CONTACT_EMAIL:''},{PUBLIC_CONTACT_EMAIL:'owner@example.invalid'},{PUBLIC_OPERATOR_NAME:'Contoh Pengelola SosioLab'},{SOSIOLAB_PROVIDER_KEYRING_FILE:'relative.json'},{SOSIOLAB_THREADS_OAUTH_ENABLED:'true',THREADS_APP_ID:'1165943799343413',THREADS_APP_SECRET_FILE:'C:/private/secret',THREADS_REDIRECT_URI:'https://elsewhere.invalid/callback'}])assert.throws(()=>runtimeConfig({...fixture,...patch}));
 assert.equal(runtimeConfig({...fixture,SOSIOLAB_THREADS_OAUTH_ENABLED:'true',THREADS_APP_ID:'1165943799343413',THREADS_APP_SECRET_FILE:resolve('.local/fixture/secret'),THREADS_REDIRECT_URI:'https://sosial.botmoni.com/oauth/threads/callback'}).threads?.clientId,'1165943799343413');
 assert.equal(runtimeConfig({...fixture,SOSIOLAB_THREADS_OAUTH_ENABLED:'true',THREADS_APP_ID:'1165943799343413',THREADS_APP_SECRET_FILE:resolve('.local/fixture/secret'),THREADS_REDIRECT_URI:'https://sosial.botmoni.com/oauth/threads/callback',SOSIOLAB_THREADS_PUBLISHING_ENABLED:'true'}).threadsPublishingEnabled,true);
});
test('startup gate requires enrolled owner and a key that can decrypt the second factor',async()=>{
 const f=await schedulerFixture(),vault=new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture');
 try{
  await assert.rejects(productionAuthGate(f.pool,vault));
  const secret=newTotpSecret(),now=new Date();await enrollOwnerMfa(f.pool,vault,f.owner,f.workspace,secret,totpCode(secret,Math.floor(now.getTime()/30000)),now);
  await productionAuthGate(f.pool,vault);
  await assert.rejects(productionAuthGate(f.pool,new TokenVault(new Map([['fixture',randomBytes(32)]]),'fixture')));
  await assert.rejects(productionAuthGate(f.pool,undefined));
 }finally{await f.close();}
});
test('production host and proxy boundary denies spoofed hosts and untrusted forwarded IPs',async()=>{
 const f=await schedulerFixture();const app=await buildServer({pool:f.pool,origin:'https://sosial.botmoni.com',providerVault:new TokenVault(new Map([['test',randomBytes(32)]]),'test'),requireMfa:true,trustLoopbackProxy:true});
 app.get('/_fixture/ip',async request=>({ip:request.ip}));
 try{
  assert.equal((await app.inject({url:'/health',headers:{host:'foreign.invalid'}})).statusCode,421);
  assert.equal((await app.inject({url:'/health',headers:{host:'sosial.botmoni.com'}})).statusCode,200);
  assert.equal((await app.inject({url:'/_fixture/ip',remoteAddress:'198.51.100.10',headers:{host:'sosial.botmoni.com','x-forwarded-for':'203.0.113.5'}})).json().ip,'198.51.100.10');
  assert.equal((await app.inject({url:'/_fixture/ip',remoteAddress:'127.0.0.1',headers:{host:'sosial.botmoni.com','x-forwarded-for':'203.0.113.5'}})).json().ip,'203.0.113.5');
  assert.equal((await app.inject({url:'/oauth/threads/callback?code=fixture&state=fixture',headers:{host:'sosial.botmoni.com'}})).headers['cache-control'],'no-store');
  assert.equal((await app.inject({url:'/api/v1/public/info',headers:{host:'sosial.botmoni.com'}})).json().information,null);
 }finally{await app.close();await f.close();}
});
