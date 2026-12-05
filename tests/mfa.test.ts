import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {totpCode,matchTotp,newTotpSecret} from '../packages/security/totp.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {buildServer} from '../apps/web/server/app.js';
import {schedulerFixture} from './scheduler-fixture.js';
test('RFC6238 SHA1 vectors and bounded windows/replay rejection',()=>{
 const secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
 for(const [time,expected] of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037'],[20000000000,'65353130']] as const)assert.equal(totpCode(secret,Math.floor(time/30),8),expected);
 const now=new Date(1234567890000),step=Math.floor(now.getTime()/30000),code=totpCode(secret,step);
 assert.equal(matchTotp(secret,code,now),step);assert.equal(matchTotp(secret,code,now,step),null);
 assert.equal(matchTotp(secret,totpCode(secret,step-2),now),null);assert.equal(matchTotp(secret,'123',now),null);
 assert.match(newTotpSecret(),/^[A-Z2-7]{32}$/);
});
test('MFA login on PostgreSQL rejects missing/wrong/replayed factors; enrollment fences old sessions and concurrent replay',async()=>{
 const f=await schedulerFixture(),origin='https://mfa.sosiolab.invalid',vault=new TokenVault(new Map([['test',randomBytes(32)]]),'test');
 const password=`Test-${randomUUID()}`,email=(await f.pool.query('SELECT email FROM users WHERE id=$1',[f.owner])).rows[0].email;
 await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
 const app=await buildServer({pool:f.pool,origin,providerVault:vault,requireMfa:true});
 let address=1;
 async function login(code?:string){
  const pre=await app.inject({url:'/api/v1/auth/csrf'}),csrf=pre.json().csrfToken;
  return app.inject({method:'POST',url:'/api/v1/auth/login',remoteAddress:`127.0.2.${address++}`,headers:{origin,'x-csrf-token':csrf,cookie:`sosiolab_csrf=${csrf}`},payload:{email,password,...(code?{totp:code}:{})}});
 }
 try{
  assert.equal((await login()).statusCode,401);
  const now=new Date(),step=Math.floor(now.getTime()/30000),secret=newTotpSecret();
  await enrollOwnerMfa(f.pool,vault,f.owner,f.workspace,secret,totpCode(secret,step-1),new Date(now.getTime()-30000));
  const row=(await f.pool.query('SELECT * FROM owner_mfa')).rows[0];assert.equal(JSON.stringify(row).includes(secret),false);
  assert.equal((await login()).statusCode,401);assert.equal((await login('999999')).statusCode,401);
  const results=await Promise.all([login(totpCode(secret,step)),login(totpCode(secret,step))]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,401]);
  const cookie=results.find(r=>r.statusCode===200)!.cookies.find(c=>c.name==='sosiolab_session')!;
  assert.ok(cookie.secure);assert.ok(cookie.httpOnly);
  assert.equal((await app.inject({url:'/api/v1/me',headers:{cookie:`sosiolab_session=${cookie.value}`}})).statusCode,200);
  const replacement=newTotpSecret();await enrollOwnerMfa(f.pool,vault,f.owner,f.workspace,replacement,totpCode(replacement,step-1),new Date(now.getTime()-30000));
  assert.equal((await app.inject({url:'/api/v1/me',headers:{cookie:`sosiolab_session=${cookie.value}`}})).statusCode,401);
  assert.equal((await f.pool.query('SELECT token_hash FROM sessions')).rowCount,0);
  assert.equal(JSON.stringify((await f.pool.query('SELECT metadata FROM audit_events')).rows).includes(secret),false);
 }finally{await app.close();await f.close();}
});
