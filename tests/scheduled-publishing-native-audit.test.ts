import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPool} from '../packages/database/index.js';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import {auditScheduledPublishing,runScheduledAudit,auditFailure} from '../scripts/audit-scheduled-publishing-native.mjs';

test('native diagnostic reads all sections, preserves tenant scope and returns useful data after one query fails',async()=>{
 const f=await instagramWorkerFixture();let readonly:ReturnType<typeof createPool>|undefined;
 try{
  await f.pool.query("UPDATE brands SET name='BotMoni' WHERE id=$1",[f.brand]);await f.delivery();
  const url=new URL(process.env.TEST_DATABASE_URL!);url.searchParams.set('options',`-c search_path=${f.schema} -c default_transaction_read_only=on`);readonly=createPool(url.toString());
  const configuration={workspaceId:f.workspace,instagram:{clientId:f.appId},instagramPublishingEnabled:true};
  const count=(await f.pool.query('SELECT count(*)::int AS n FROM audit_events')).rows[0].n,calls=f.calls.length;
  const result=await auditScheduledPublishing(readonly,'fixture',configuration);
  assert.equal(result.completed,true);assert.deepEqual(result.errors,[]);assert.equal(result.accounts.length,1);assert.equal(result.instagram.accounts.length,1);assert.equal(result.deliveries[0].count,1);
  assert.equal(result.instagram.accounts[0].latest_permit,null);assert.equal(result.accounts[0].publishing_paused,true);assert.deepEqual(result.controls.account,[]);
  const broken={query:async(sql:string,args?:unknown[])=>{if(sql.includes('instagram_operations_ready(workspace_id)'))throw Object.assign(new Error('fixture-secret-private'),{code:'42883'});return readonly!.query(sql,args);},end:async()=>{}};
  const partial=await auditScheduledPublishing(broken,'fixture',configuration);
  assert.equal(partial.completed,false);assert.deepEqual(partial.errors,[{phase:'operations',code:'42883',reason:'unconfirmed'}]);assert.equal(partial.instagram.accounts.length,1);assert.equal(partial.deliveries.length,1);
  const other=await auditScheduledPublishing(readonly,'fixture',{...configuration,workspaceId:f.otherBrand});assert.equal(other.completed,false);assert.equal(other.accounts.length,0);
  const json=JSON.stringify([result,partial]);for(const forbidden of ['token_ciphertext','fixture-long','fixture-secret','password_hash','JPEG fixture only.','snapshot_hash'])assert.equal(json.includes(forbidden),false,forbidden);
  assert.equal(f.calls.length,calls);assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM audit_events')).rows[0].n,count);
  await assert.rejects(auditScheduledPublishing(f.pool,'fixture',configuration),/readonly_required/);
 }finally{await readonly?.end();await f.close();}
});

const env={NODE_ENV:'production',APP_ORIGIN:'https://sosial.botmoni.com',DATABASE_URL:'postgresql://sosiolab_app:fixture-only@127.0.0.1/sosiolab'};
test('complete native CLI runner enforces read-only startup and always returns safe phase metadata',async()=>{
 let closed=0,queries=0,connection='';
 const query=async(sql:string)=>{
  assert.match(sql,/^(SELECT|SHOW)/);queries++;
  if(sql.startsWith('SHOW'))return {rows:[{transaction_read_only:'on'}]};
  if(sql.includes('FROM schema_migrations'))return {rows:[{name:'019_threads_media.sql'}]};
  if(sql.includes("lower(name)='botmoni'"))return {rows:[{id:'brand',workspace_id:'workspace'}]};
  if(sql.includes('FROM memberships'))return {rows:[{user_id:'owner',has_mfa:true}]};
  return {rows:[]};
 };
 const result=await runScheduledAudit('/opt/sosiolab/releases/fixture',env,url=>{connection=url;return {query,end:async()=>{closed++;}};});
 assert.equal(result.completed,true);assert.equal(result.read_only,true);assert.equal(result.schema,'019_threads_media.sql');assert.equal(closed,1);assert.ok(queries>10);
 assert.equal(new URL(connection).searchParams.get('options'),'-c default_transaction_read_only=on -c statement_timeout=15000');
 const failed=await runScheduledAudit('/opt/sosiolab/releases/fixture',env,()=>({query:async()=>{throw Object.assign(new Error('fixture-private-password'),{code:'ECONNREFUSED'});},end:async()=>{closed++;}}));
 assert.equal(failed.completed,false);assert.deepEqual(failed.errors,[{phase:'database_connect',code:'ECONNREFUSED',reason:'unconfirmed'}]);assert.equal(closed,2);assert.equal(JSON.stringify(failed).includes('fixture-private-password'),false);
 const invalid=await runScheduledAudit('/opt/sosiolab/releases/fixture',{...env,NODE_ENV:'development'},()=>{throw Error('must_not_connect');});
 assert.deepEqual(invalid.errors,[{phase:'environment',code:'unconfirmed',reason:'environment_required'}]);
 assert.deepEqual(auditFailure(Object.assign(new Error('token'),{code:'TOKEN'}),'fixture'),{phase:'fixture',code:'unconfirmed',reason:'unconfirmed'});
});
