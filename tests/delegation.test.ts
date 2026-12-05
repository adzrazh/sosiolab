import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { authorizeAccount, authorizeAI, authorizeBrand, accessibleBrandIds } from '../packages/domain/access.js';
import { DelegationService, MCP_AUDIENCE, UPLOAD_AUDIENCE, type DelegatedCapability } from '../packages/domain/delegation.js';
import { DomainError, type Principal } from '../packages/domain/index.js';
import { schedulerFixture } from './scheduler-fixture.js';

type Fixture=Awaited<ReturnType<typeof schedulerFixture>>;
const code=(value:string)=>(error:unknown)=>error instanceof DomainError&&error.code===value;
const denied=(error:unknown)=>error instanceof DomainError&&error.status===403;
const future=()=>new Date(Date.now()+10*86400000).toISOString();
async function fixture(action:(f:Fixture,s:DelegationService)=>Promise<void>){const f=await schedulerFixture();try{await action(f,new DelegationService(f.pool));}finally{await f.close();}}
async function identity(f:Fixture,s:DelegationService,caps:DelegatedCapability[]=['brand:read','schedule:approved','delivery:read','delivery:cancel'],accounts=[f.account.id]){
  const p=await s.createPrincipal(f.principal,{display_name:'AI fixture'});
  await s.setPrincipalState(f.principal,p.id,{expected_version:p.version,state:'active'});
  const draft=await s.createGrant(f.principal,{principal_id:p.id,brand_id:f.brand,capabilities:caps,account_ids:accounts,expires_at:future()});
  const grant=await s.setGrantEnabled(f.principal,draft.id,{expected_version:draft.version,enabled:true});
  const credential=await s.issueCredential(f.principal,p.id,{expires_at:future()});
  const ai=await s.authenticateCredential(credential.token,MCP_AUDIENCE);
  return {p,grant,credential,ai};
}

test('delegation defaults inactive, owner-only controls and version conflicts are enforced',()=>fixture(async(f,s)=>{
  const p=await s.createPrincipal(f.principal,{display_name:'Operator AI'});
  assert.equal(p.state,'inactive');assert.equal(p.version,1);
  const ai:Principal={type:'ai',principalId:p.id,workspaceId:f.workspace};
  await assert.rejects(s.createPrincipal(ai,{display_name:'Self grant'}),denied);
  await assert.rejects(s.listCredentials(ai),denied);
  await assert.rejects(s.issueCredential(ai,p.id,{expires_at:future()}),denied);
  const credential=await s.issueCredential(f.principal,p.id,{expires_at:future()});
  await assert.rejects(s.authenticateCredential(credential.token,MCP_AUDIENCE),code('credential_invalid'));
  const states=await Promise.allSettled([
    s.setPrincipalState(f.principal,p.id,{expected_version:1,state:'active'}),
    s.setPrincipalState(f.principal,p.id,{expected_version:1,state:'active'})
  ]);
  assert.equal(states.filter(v=>v.status==='fulfilled').length,1);
  const failure=states.find(v=>v.status==='rejected');assert.equal(failure?.status==='rejected'&&failure.reason.code,'revision_changed');
  const grant=await s.createGrant(f.principal,{principal_id:p.id,brand_id:f.brand,capabilities:['brand:read','account:read'],account_ids:[],expires_at:future()});
  assert.equal(grant.enabled_at,null);assert.deepEqual(grant.accounts,[]);
  await assert.rejects(authorizeBrand(f.pool,ai,f.brand,'brand:read'),denied);
  const active=await s.setGrantEnabled(f.principal,grant.id,{expected_version:1,enabled:true});assert.equal(active.version,2);
  assert.equal((await authorizeBrand(f.pool,ai,f.brand,'brand:read')).ownerId,f.owner);
  await assert.rejects(authorizeAccount(f.pool,ai,f.brand,f.account.id,'account:read'),denied);
  assert.deepEqual(await accessibleBrandIds(f.pool,ai,'brand:read'),[f.brand]);
  assert.deepEqual(await accessibleBrandIds(f.pool,ai,'media:read'),[]);
  await f.pool.query("UPDATE internal_access_grants SET enabled_at=now()+interval '1 hour' WHERE id=$1",[grant.id]);
  await assert.rejects(authorizeBrand(f.pool,ai,f.brand,'brand:read'),denied);
  assert.deepEqual(await accessibleBrandIds(f.pool,ai,'brand:read'),[]);
  await assert.rejects(s.createGrant(f.principal,{principal_id:p.id,brand_id:f.brand,capabilities:['publisher:enable'],account_ids:[],expires_at:future()}),code('delegation_invalid'));
  await assert.rejects(s.createGrant(f.principal,{principal_id:p.id,brand_id:f.brand,capabilities:['brand:read'],account_ids:[],expires_at:future(),enabled:true}),code('delegation_invalid'));
}));

test('credential hash, audience, expiry, revoke and delegator liveness are checked without secret DTOs',()=>fixture(async(f,s)=>{
  const {p,ai}=await identity(f,s);
  const issued=await s.issueCredential(f.principal,p.id,{expires_at:future(),audiences:[MCP_AUDIENCE]});
  const trusted=await s.authenticateCredential(issued.token,MCP_AUDIENCE);assert.equal(trusted.credentialId,issued.id);
  await assert.rejects(s.authenticateCredential(issued.token,UPLOAD_AUDIENCE),code('credential_invalid'));
  await assert.rejects(s.authenticateCredential('slai_invalid',MCP_AUDIENCE),code('credential_invalid'));
  const stored=(await f.pool.query('SELECT token_hash FROM ai_credentials WHERE id=$1',[issued.id])).rows[0];
  assert.equal(stored.token_hash,createHash('sha256').update(issued.token).digest('hex'));assert.notEqual(stored.token_hash,issued.token);
  const metadata=await s.listCredentials(f.principal,p.id);
  assert.ok(metadata.every(row=>!('token' in row)&&!('token_hash' in row)));
  assert.ok(!JSON.stringify((await f.pool.query('SELECT * FROM audit_events')).rows).includes(issued.token));
  await s.revokeCredential(f.principal,issued.id,{expected_version:1});
  await assert.rejects(s.authenticateCredential(issued.token,MCP_AUDIENCE),code('credential_invalid'));
  await assert.rejects(authorizeBrand(f.pool,trusted,f.brand,'brand:read'),denied);
  const expired=await s.issueCredential(f.principal,p.id,{expires_at:future()});
  await f.pool.query("UPDATE ai_credentials SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.id]);
  await assert.rejects(s.authenticateCredential(expired.token,MCP_AUDIENCE),code('credential_invalid'));
  await f.pool.query('UPDATE users SET disabled_at=now() WHERE id=$1',[f.owner]);
  await assert.rejects(authorizeBrand(f.pool,ai,f.brand,'brand:read'),denied);
  await assert.rejects(s.authenticateCredential(expired.token,MCP_AUDIENCE),code('credential_invalid'));
}));

test('brand, capability, exact account binding, grant version and credential principal are isolated',()=>fixture(async(f,s)=>{
  const {p,grant,ai,credential}=await identity(f,s,['brand:read','content:read','account:read'],[f.account.id]);
  const context=await authorizeAccount(f.pool,ai,f.brand,f.account.id,'account:read');
  assert.equal(context.grantId,grant.id);assert.equal(context.grantVersion,grant.version);assert.equal(context.credentialId,credential.id);
  await assert.rejects(authorizeBrand(f.pool,ai,f.otherBrand,'brand:read'),denied);
  await assert.rejects(authorizeBrand(f.pool,ai,f.brand,'content:write'),denied);
  await assert.rejects(authorizeAccount(f.pool,ai,f.brand,f.secondAccount.id,'account:read'),denied);
  const other=await s.createPrincipal(f.principal,{display_name:'Another principal'});
  await s.setPrincipalState(f.principal,other.id,{expected_version:1,state:'active'});
  const foreignCredential=await s.issueCredential(f.principal,other.id,{expires_at:future()});
  await assert.rejects(authorizeBrand(f.pool,{...ai,credentialId:foreignCredential.id},f.brand,'brand:read'),denied);
  const foreignAccount=await f.editorial.createMockAccount(f.principal,f.otherBrand,{provider:'threads',display_name:'Foreign brand'},randomUUID());
  await assert.rejects(s.createGrant(f.principal,{principal_id:p.id,brand_id:f.brand,capabilities:['account:read'],account_ids:[foreignAccount.id],expires_at:future()}),code('delegation_invalid'));
  const revised=await s.updateGrant(f.principal,grant.id,{expected_version:grant.version,capabilities:['brand:read'],account_ids:[],expires_at:future()});
  assert.equal(revised.enabled_at,null);assert.equal(revised.version,grant.version+1);
  await s.setGrantEnabled(f.principal,grant.id,{expected_version:revised.version,enabled:true});
  await assert.rejects(authorizeAI(f.pool,ai,f.brand,'brand:read',{grantId:grant.id,grantVersion:grant.version}),denied);
  await f.pool.query("UPDATE internal_access_grants SET expires_at=now()-interval '1 second' WHERE id=$1",[grant.id]);
  await assert.rejects(authorizeBrand(f.pool,ai,f.brand,'brand:read'),denied);
}));

test('revoke fences a prepared AI job, preserving the owner approval and AI audit attribution',()=>fixture(async(f,s)=>{
  const {grant,ai}=await identity(f,s);const approved=await f.approve();
  const delivery=await f.scheduler.schedule(ai,approved.approval.id,approved.request,randomUUID());
  const row=(await f.pool.query('SELECT scheduled_by,scheduled_by_type,scheduled_by_principal_id,access_grant_id,access_grant_version,credential_id FROM deliveries WHERE id=$1',[delivery.id])).rows[0];
  assert.equal(row.scheduled_by,null);assert.equal(row.scheduled_by_type,'ai');assert.equal(row.scheduled_by_principal_id,ai.principalId);assert.equal(row.access_grant_id,grant.id);
  await f.enable();f.clock.value=f.at;const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);assert.equal(claim.owner.type,'owner');
  await f.scheduler.savePreparation(claim,'ready');
  await s.revokeGrant(f.principal,grant.id,{expected_version:grant.version});
  const blocked=await f.scheduler.get(f.principal,delivery.id);assert.equal(blocked.status,'blocked');assert.equal(blocked.reason,'delegation_grant_changed');
  const job=(await f.pool.query('SELECT done,claim_token,lease_until,claim_generation FROM jobs WHERE delivery_id=$1',[delivery.id])).rows[0];
  assert.equal(job.done,true);assert.equal(job.claim_token,null);assert.equal(job.lease_until,null);assert.ok(Number(job.claim_generation)>1);
  assert.equal(await f.scheduler.beginSend(claim),null);assert.equal((await f.pool.query('SELECT id FROM publish_attempts')).rowCount,0);
  assert.equal((await f.pool.query('SELECT invalidated_at FROM approvals WHERE id=$1',[approved.approval.id])).rows[0].invalidated_at,null);
  const audit=(await f.pool.query("SELECT actor_type,actor_id FROM audit_events WHERE target_id=$1 AND action='mock.delivery_scheduled'",[delivery.id])).rows[0];
  assert.equal(audit.actor_type,'ai');assert.equal(audit.actor_id,ai.principalId);
}));

test('principal disable and credential revoke hold pending AI work but preserve in-flight evidence',()=>fixture(async(f,s)=>{
  const first=await identity(f,s),second=await identity(f,s),third=await identity(f,s);
  const approvals=await Promise.all([f.approve(0),f.approve(1),f.approve(2)]);
  const deliveries=[];
  for(const [i,identity] of [first,second,third].entries())deliveries.push(await f.scheduler.schedule(identity.ai,approvals[i].approval.id,approvals[i].request,randomUUID()));
  await s.setPrincipalState(f.principal,first.p.id,{expected_version:2,state:'inactive'});
  await s.revokeCredential(f.principal,second.credential.id,{expected_version:1});
  assert.equal((await f.scheduler.get(f.principal,deliveries[0].id)).status,'blocked');
  assert.equal((await f.scheduler.get(f.principal,deliveries[1].id)).status,'blocked');
  await f.enable();f.clock.value=new Date(f.at.getTime()+120000);const claim=await f.scheduler.claim(randomUUID());assert.ok(claim);
  await f.scheduler.savePreparation(claim,'ready');const attempt=await f.scheduler.beginSend(claim);assert.ok(attempt);
  await s.revokeGrant(f.principal,third.grant.id,{expected_version:third.grant.version});
  assert.equal((await f.scheduler.get(f.principal,deliveries[2].id)).status,'publishing');
  assert.equal((await f.pool.query('SELECT id FROM publish_attempts WHERE delivery_id=$1',[deliveries[2].id])).rowCount,1);
  await f.scheduler.complete(claim,attempt.id,{outcome:'ambiguous',reason:'result_unavailable'});
  assert.equal((await f.scheduler.get(f.principal,deliveries[2].id)).status,'needs_review');
}));
