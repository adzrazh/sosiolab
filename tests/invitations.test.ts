import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {schedulerFixture} from './scheduler-fixture.js';
import {InvitationService} from '../packages/domain/invitations.js';
import {TokenVault} from '../packages/security/token-vault.js';
import {totpCode,newTotpSecret} from '../packages/security/totp.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {productionAuthGate} from '../apps/web/server/runtime-config.js';
import {buildServer} from '../apps/web/server/app.js';
import {verifyPassword} from '../packages/security/password.js';
import {provisionOwner} from '../scripts/owner-service.js';
import type {Principal} from '../packages/domain/index.js';

const digest=(v:string)=>createHash('sha256').update(v).digest('hex');
async function fixture(){
  const f=await schedulerFixture(),vault=new TokenVault(new Map([['invitation-test',randomBytes(32)]]),'invitation-test');
  return {...f,vault,invitations:new InvitationService(f.pool,vault)};
}
function input(token:string,enrollment:{email:string;mfa_secret:string},extra:Record<string,unknown>={}) {
  return {token,email:enrollment.email,password:'Fixture-private-password-123!',workspace_name:'Ruang saudara',totp:totpCode(enrollment.mfa_secret,Math.floor(Date.now()/30000)),...extra};
}

test('invitation is email-bound, idempotent, single-use and creates an empty isolated workspace with MFA',async()=>{
  const f=await fixture();try{
    const key=randomUUID(),created=await f.invitations.create(f.principal,{email:'  Relative@Example.invalid '},key);
    assert.equal(created.invitation.email,'relative@example.invalid');assert.ok(created.token);
    assert.equal((await f.invitations.create(f.principal,{email:'relative@example.invalid'},key)).token,null);
    await assert.rejects(f.invitations.create(f.principal,{email:'other@example.invalid'},key),{code:'idempotency_conflict'});
    await assert.rejects(f.invitations.create(f.principal,{email:'relative@example.invalid'},randomUUID()),{code:'invitation_pending'});
    const row=(await f.pool.query('SELECT * FROM workspace_invitations WHERE id=$1',[created.invitation.id])).rows[0];
    assert.equal(row.token_hash,digest(created.token!));assert.ok(!JSON.stringify(row).includes(created.token!));
    const enrollment=await f.invitations.prepare(created.token);
    assert.equal((await f.invitations.prepare(created.token)).mfa_secret,enrollment.mfa_secret);
    await assert.rejects(f.invitations.accept(input(created.token!,enrollment,{email:'attacker@example.invalid'})),{code:'invitation_unavailable'});
    const good=input(created.token!,enrollment),bad=(Number(good.totp)+111111)%1000000;
    await assert.rejects(f.invitations.accept({...good,totp:String(bad).padStart(6,'0')}),{code:'invitation_mfa_invalid'});
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n,1);
    await f.invitations.accept(good);
    const newOwner:Principal={type:'owner',userId:row.new_user_id,workspaceId:row.new_workspace_id};
    assert.equal(await f.invitations.isAdministrator(newOwner),false);
    assert.deepEqual((await f.pool.query('SELECT id FROM brands WHERE workspace_id=$1',[row.new_workspace_id])).rows,[]);
    assert.deepEqual((await f.pool.query('SELECT id FROM social_accounts WHERE workspace_id=$1',[row.new_workspace_id])).rows,[]);
    assert.ok(await verifyPassword(good.password,(await f.pool.query('SELECT password_hash FROM users WHERE id=$1',[row.new_user_id])).rows[0].password_hash));
    assert.equal((await f.invitations.list(f.principal))[0].status,'accepted');
    await assert.rejects(f.invitations.prepare(created.token),{code:'invitation_unavailable'});
    await assert.rejects(f.invitations.accept(good),{code:'invitation_unavailable'});
    await assert.rejects(f.invitations.revoke(f.principal,created.invitation.id),{code:'invitation_already_accepted'});
    await assert.rejects(f.invitations.create(newOwner,{email:'third@example.invalid'},randomUUID()),{code:'invitation_forbidden'});
    await assert.rejects(f.invitations.list(newOwner),{code:'invitation_forbidden'});
    const audit=JSON.stringify((await f.pool.query('SELECT * FROM audit_events')).rows);
    for(const secret of [created.token!,enrollment.mfa_secret,good.password])assert.ok(!audit.includes(secret));
    const after=(await f.pool.query('SELECT * FROM workspace_invitations WHERE id=$1',[row.id])).rows[0];
    assert.equal(after.mfa_ciphertext,null);assert.equal(after.enrollment_expires_at,null);
  }finally{await f.close();}
});

test('revoked, expired and expired enrollment cannot provision users; acceptance is atomic under a race',async()=>{
  const f=await fixture();try{
    const revoked=await f.invitations.create(f.principal,{email:'revoked@example.invalid'},randomUUID());
    await f.invitations.prepare(revoked.token);await f.invitations.revoke(f.principal,revoked.invitation.id);await f.invitations.revoke(f.principal,revoked.invitation.id);
    await assert.rejects(f.invitations.prepare(revoked.token),{code:'invitation_unavailable'});
    const expired=await f.invitations.create(f.principal,{email:'expired@example.invalid'},randomUUID());
    await f.pool.query("UPDATE workspace_invitations SET created_at=clock_timestamp()-interval '4 days',expires_at=clock_timestamp()-interval '1 day' WHERE id=$1",[expired.invitation.id]);
    await assert.rejects(f.invitations.prepare(expired.token),{code:'invitation_unavailable'});
    assert.equal((await f.invitations.list(f.principal)).find(x=>x.id===expired.invitation.id)?.status,'expired');
    const race=await f.invitations.create(f.principal,{email:'race@example.invalid'},randomUUID()),enrollment=await f.invitations.prepare(race.token);
    await f.pool.query("UPDATE workspace_invitations SET enrollment_expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[race.invitation.id]);
    await assert.rejects(f.invitations.accept(input(race.token!,enrollment)),{code:'invitation_enrollment_expired'});
    const renewed=await f.invitations.prepare(race.token);assert.notEqual(renewed.mfa_secret,enrollment.mfa_secret);
    const outcomes=await Promise.allSettled([f.invitations.accept(input(race.token!,renewed)),f.invitations.accept(input(race.token!,renewed))]);
    assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n,2);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action='identity.invitation_accepted'")).rows[0].n,1);
  }finally{await f.close();}
});

test('production startup validates MFA for every workspace and recovery affects only the selected owner',async()=>{
  const f=await fixture();try{
    const secret=newTotpSecret(),at=new Date(Date.now()-60000);
    await enrollOwnerMfa(f.pool,f.vault,f.owner,f.workspace,secret,totpCode(secret,Math.floor(at.getTime()/30000)),at);
    await productionAuthGate(f.pool,f.vault,true);
    const created=await f.invitations.create(f.principal,{email:'recover@example.invalid'},randomUUID()),enrollment=await f.invitations.prepare(created.token);
    await f.invitations.accept(input(created.token!,enrollment));await productionAuthGate(f.pool,f.vault,true);
    const relative=(await f.pool.query('SELECT id,password_hash FROM users WHERE email=$1',[enrollment.email])).rows[0];
    await f.pool.query('INSERT INTO sessions(token_hash,user_id,workspace_id,csrf_hash,expires_at,mfa_version,mfa_authenticated_at) VALUES($1,$2,$3,$1,now()+interval \'1 hour\',1,now())',[digest('original-session'),f.owner,f.workspace]);
    await provisionOwner(f.pool,enrollment.email,'Changed-fixture-password-123!',true);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM sessions WHERE user_id=$1',[f.owner])).rows[0].n,1);
    assert.notEqual((await f.pool.query('SELECT password_hash FROM users WHERE id=$1',[relative.id])).rows[0].password_hash,relative.password_hash);
    await f.pool.query('DELETE FROM owner_mfa WHERE user_id=$1',[relative.id]);
    await assert.rejects(productionAuthGate(f.pool,f.vault,true));
  }finally{await f.close();}
});

test('HTTP invitation endpoints enforce administrator, CSRF, origin, no-store, rate limits and tenant isolation',async()=>{
  const f=await fixture(),origin='http://127.0.0.1:4310';
  const app=await buildServer({pool:f.pool,providerVault:f.vault,origin});
  async function session(user:string,workspace:string,mfa=false){
    const token=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex');
    await f.pool.query('INSERT INTO sessions(token_hash,user_id,workspace_id,csrf_hash,expires_at,mfa_version,mfa_authenticated_at) VALUES($1,$2,$3,$4,now()+interval \'1 hour\',$5,CASE WHEN $5::int IS NOT NULL THEN now() ELSE NULL END)',[digest(token),user,workspace,digest(csrf),mfa?1:null]);
    return {cookie:`sosiolab_session=${token}; sosiolab_csrf=${csrf}`,'x-csrf-token':csrf,origin};
  }
  try{
    const admin=await session(f.owner,f.workspace);
    assert.equal((await app.inject({url:'/api/v1/me',headers:admin})).json().canInvite,true);
    const make={method:'POST' as const,url:'/api/v1/invitations',payload:{email:'http-relative@example.invalid'},headers:{...admin,'idempotency-key':randomUUID()}};
    assert.equal((await app.inject({...make,headers:{...make.headers,origin:'https://foreign.invalid'}})).statusCode,403);
    assert.equal((await app.inject({...make,headers:{...make.headers,'x-csrf-token':''}})).statusCode,403);
    assert.equal((await app.inject({url:'/api/v1/invitations'})).statusCode,401);
    const made=await app.inject(make);assert.equal(made.statusCode,201);assert.equal(made.headers['cache-control'],'no-store');
    const token=new URL(made.json().invitation_url).hash.slice(1);
    const csrfResponse=await app.inject({url:'/api/v1/auth/csrf'}),csrf=csrfResponse.json().csrfToken;
    const publicHeaders={cookie:`sosiolab_csrf=${csrf}`,'x-csrf-token':csrf,origin};
    const prepared=await app.inject({method:'POST',url:'/api/v1/auth/invitations/prepare',headers:publicHeaders,payload:{token}});
    assert.equal(prepared.statusCode,200);assert.equal(prepared.headers['cache-control'],'no-store');
    assert.equal((await app.inject({method:'POST',url:'/api/v1/auth/invitations/prepare',headers:admin,payload:{token}})).statusCode,409);
    const enrollment=prepared.json(),accepted=await app.inject({method:'POST',url:'/api/v1/auth/invitations/accept',headers:publicHeaders,payload:input(token,enrollment)});
    assert.equal(accepted.statusCode,200);assert.deepEqual(accepted.json(),{ok:true});
    const row=(await f.pool.query('SELECT new_user_id,new_workspace_id FROM workspace_invitations WHERE token_hash=$1',[digest(token)])).rows[0];
    const invited=await session(row.new_user_id,row.new_workspace_id,true);
    assert.equal((await app.inject({url:'/api/v1/me',headers:invited})).json().canInvite,false);
    assert.deepEqual((await app.inject({url:'/api/v1/brands',headers:invited})).json().brands,[]);
    assert.equal((await app.inject({url:`/api/v1/brands/${f.brand}`,headers:invited})).statusCode,404);
    for(const path of ['/connections','/instagram/connections','/facebook/connections']){
      assert.equal((await app.inject({url:`/api/v1${path}?brand_id=${f.brand}`,headers:invited})).statusCode,404);
    }
    assert.equal((await app.inject({url:'/api/v1/invitations',headers:invited})).statusCode,403);
    assert.equal((await app.inject({...make,headers:{...invited,'idempotency-key':randomUUID()},payload:{email:'unauthorized@example.invalid'}})).statusCode,403);
    const createdBrand=await app.inject({method:'POST',url:'/api/v1/brands',headers:{...invited,'idempotency-key':randomUUID()},payload:{name:'Isolated brand',slug:'isolated-brand',description:'Fixture',timezone:'Asia/Jakarta',color:'#7165e8'}});
    assert.equal(createdBrand.statusCode,201);
    assert.equal((await app.inject({url:`/api/v1/brands/${createdBrand.json().brand.id}`,headers:admin})).statusCode,404);
    const wrongToken='a'.repeat(64);
    for(let n=0;n<15;n++)await app.inject({method:'POST',url:'/api/v1/auth/invitations/prepare',headers:publicHeaders,payload:{token:wrongToken}});
    const limited=await app.inject({method:'POST',url:'/api/v1/auth/invitations/prepare',headers:publicHeaders,payload:{token:wrongToken}});
    assert.equal(limited.statusCode,429);assert.equal(limited.headers['retry-after'],'900');
  }finally{await app.close();await f.close();}
});

test('invited operator logs in with their own password and MFA; used enrollment code is not replayable',async()=>{
  const f=await fixture(),origin='http://127.0.0.1:4310',app=await buildServer({pool:f.pool,providerVault:f.vault,origin});
  try{
    const created=await f.invitations.create(f.principal,{email:'login-relative@example.invalid'},randomUUID()),enrollment=await f.invitations.prepare(created.token);
    const signup=input(created.token!,enrollment);await f.invitations.accept(signup);
    const response=await app.inject({url:'/api/v1/auth/csrf'}),csrf=response.json().csrfToken,headers={origin,cookie:`sosiolab_csrf=${csrf}`,'x-csrf-token':csrf};
    const payload={email:enrollment.email,password:signup.password,totp:signup.totp};
    assert.equal((await app.inject({method:'POST',url:'/api/v1/auth/login',headers,payload})).statusCode,401);
    payload.totp=totpCode(enrollment.mfa_secret,Math.floor(Date.now()/30000)+1);
    const login=await app.inject({method:'POST',url:'/api/v1/auth/login',headers,payload});assert.equal(login.statusCode,200);
    const cookie=login.cookies.map(c=>`${c.name}=${c.value}`).join('; ');
    const me=await app.inject({url:'/api/v1/me',headers:{cookie}});
    assert.equal(me.json().user.email,enrollment.email);assert.equal(me.json().canInvite,false);
    assert.notEqual(me.json().workspace.id,f.workspace);
  }finally{await app.close();await f.close();}
});
