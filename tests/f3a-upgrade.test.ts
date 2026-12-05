import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createPool, migrate } from '../packages/database/index.js';
import { DelegationService } from '../packages/domain/delegation.js';
import { installLegacyMigrations, seedLegacyEditorial } from './upgrade-fixture.js';

test('F3 to assisted MCP upgrade preserves immutable histories, paused controls and existing leases without new jobs',async()=>{
  const connection=process.env.TEST_DATABASE_URL;if(!connection)throw new Error('TEST_DATABASE_URL wajib.');
  const admin=createPool(connection),schema=`test_f3aupgrade_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection);url.searchParams.set('options',`-c search_path=${schema}`);const pool=createPool(url.toString());
  try{
    await installLegacyMigrations(pool,['001_foundation.sql','002_media.sql','003_editorial.sql','004_scheduler_mock.sql']);
    const legacy=await seedLegacyEditorial(pool),legacyPrincipal=randomUUID();
    await pool.query('INSERT INTO ai_principals(id,workspace_id,owner_user_id,display_name) VALUES($1,$2,$3,$4)',[legacyPrincipal,legacy.workspace,legacy.owner,'Legacy inactive principal']);
    const statuses=['published','needs_review','preparing'] as const;
    for(const [i,status] of statuses.entries()){
      const a=await legacy.approval(i),delivery=randomUUID(),remote=`mock:${randomUUID()}`,token=randomUUID(),worker=randomUUID();
      await pool.query(`INSERT INTO deliveries(id,workspace_id,brand_id,content_id,revision_id,approval_id,account_id,provider,provider_account_id,binding_version,approval_version,snapshot_hash,snapshot,local_time,timezone,scheduled_at,scheduled_by,status,stage,remote_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,'threads',$8,1,$9,$10,$11,$12,'UTC',$13,$14,$15,'ready',$16)`,[delivery,legacy.workspace,legacy.brand,legacy.content,legacy.revision,a.id,legacy.account,legacy.providerAccountId,a.version,a.hash,JSON.stringify(a.snapshot),a.local,a.scheduledAt,legacy.owner,status,status==='published'?remote:null]);
      await pool.query('INSERT INTO jobs(id,workspace_id,brand_id,delivery_id,available_at,lease_until,claim_token,worker_id,claim_generation,done) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[randomUUID(),legacy.workspace,legacy.brand,delivery,a.scheduledAt,status==='preparing'?new Date(Date.now()+60000):null,status==='preparing'?token:null,status==='preparing'?worker:null,status==='preparing'?1:0,status!=='preparing']);
      if(status!=='preparing'){
        const attempt=randomUUID();
        await pool.query('INSERT INTO publish_attempts(id,workspace_id,brand_id,delivery_id,claim_token,completed_at,outcome,reason,remote_id) VALUES($1,$2,$3,$4,$5,now(),$6,$7,$8)',[attempt,legacy.workspace,legacy.brand,delivery,token,status==='published'?'published':'ambiguous',status==='published'?null:'result_unavailable',status==='published'?remote:null]);
        if(status==='published')await pool.query('INSERT INTO mock_receipts(id,workspace_id,brand_id,delivery_id,attempt_id,account_id,provider_account_id,binding_version,snapshot_hash,remote_id) VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,$9)',[randomUUID(),legacy.workspace,legacy.brand,delivery,attempt,legacy.account,legacy.providerAccountId,a.hash,remote]);
      }
    }
    await legacy.approval(3); // Existing unconsumed approval must remain without a job.
    await pool.query('INSERT INTO mock_workspace_controls(workspace_id) VALUES($1)',[legacy.workspace]);
    await pool.query('INSERT INTO mock_brand_controls(workspace_id,brand_id) VALUES($1,$2)',[legacy.workspace,legacy.brand]);
    await pool.query('INSERT INTO mock_account_controls(account_id,workspace_id,brand_id) VALUES($1,$2,$3)',[legacy.account,legacy.workspace,legacy.brand]);
    const tables=['assets','content_revisions','approvals','deliveries','jobs','publish_attempts','mock_receipts','mock_workspace_controls','mock_brand_controls','mock_account_controls'];
    const before=new Map<string,Record<string,unknown>[]>();
    for(const table of tables)before.set(table,(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows);
    await migrate(pool);await migrate(pool);
    for(const table of tables){
      const rows=(await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows;const previous=before.get(table)!;assert.equal(rows.length,previous.length,`${table} row count`);
      for(const [index,old] of previous.entries())for(const [key,value] of Object.entries(old))assert.deepEqual(rows[index][key],value,`${table}.${key} unchanged`);
    }
    for(const table of ['assets','content_revisions']){
      const row=(await pool.query(`SELECT created_by,created_by_type,created_by_principal_id FROM ${table}`)).rows[0];assert.deepEqual(row,{created_by:legacy.owner,created_by_type:'owner',created_by_principal_id:null});
    }
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM deliveries WHERE scheduled_by_type=$1 AND scheduled_by_principal_id IS NULL AND access_grant_id IS NULL',['owner'])).rows[0].n,3);
    const service=new DelegationService(pool),owner={type:'owner' as const,userId:legacy.owner,workspaceId:legacy.workspace};
    const principal=await service.createPrincipal(owner,{display_name:'New principal stays inactive'});assert.equal(principal.state,'inactive');
    const grant=await service.createGrant(owner,{principal_id:principal.id,brand_id:legacy.brand,capabilities:['brand:read'],account_ids:[],expires_at:new Date(Date.now()+86400000).toISOString()});assert.equal(grant.enabled_at,null);assert.deepEqual(grant.accounts,[]);
    assert.deepEqual((await pool.query('SELECT state,disabled_at,version FROM ai_principals WHERE id=$1',[legacyPrincipal])).rows[0],{state:'inactive',disabled_at:null,version:1});
    assert.equal((await pool.query('SELECT id FROM ai_credentials')).rowCount,0);assert.equal((await pool.query('SELECT id FROM asset_uploads')).rowCount,0);
    assert.equal((await pool.query('SELECT id FROM jobs')).rowCount,3);
  }finally{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});
