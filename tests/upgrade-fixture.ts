import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { transaction } from '../packages/database/index.js';

/** Frozen SQL fixture for historical schemas. Never call current services before upgrade. */
export async function installLegacyMigrations(pool:Pool,names:string[]):Promise<void> {
  const directory=new URL('../packages/database/migrations/',import.meta.url);
  await transaction(pool,async client=>{
    await client.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    for(const name of names){
      const sql=await readFile(new URL(name,directory),'utf8');await client.query(sql);
      await client.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);
    }
  });
}

export async function seedLegacyEditorial(pool:Pool) {
  const owner=randomUUID(),workspace=randomUUID(),brand=randomUUID(),profile=randomUUID(),content=randomUUID(),revision=randomUUID(),account=randomUUID(),asset=randomUUID();
  const at=new Date(Math.floor((Date.now()+86400000)/60000)*60000);
  const data={product_description:'Fixture upgrade.',audience:'Operator lokal.',voice:'Jelas.'};
  const sources=[{url:'https://example.invalid/upgrade',note:'Referensi fiktif, bukan klaim nyata.',checked_at:new Date().toISOString().slice(0,10)}];
  const variant={provider:'threads',format:'text',text:'Konten simulasi upgrade.',asset_ids:[],alt_text:''};
  const payload={title:'Snapshot historis tetap',brief:'Fixture upgrade saja.',sources,variants:[variant]};
  const providerAccountId=`mock:${randomUUID()}`;
  await transaction(pool,async client=>{
    await client.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)',[owner,`${owner}@example.invalid`,'fixture-not-for-auth']);
    await client.query('INSERT INTO workspaces(id,name) VALUES($1,$2)',[workspace,'Preserved legacy workspace']);
    await client.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)',[owner,workspace]);
    await client.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4)',[brand,workspace,'Preserved legacy brand','preserved']);
    await client.query('INSERT INTO assets(id,workspace_id,brand_id,storage_key,filename,mime,bytes,width,height,checksum,rights_note,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[asset,workspace,brand,`${workspace}/${brand}/${asset}.webp`,'legacy.webp','image/webp',5,1,1,createHash('sha256').update('fixture-only').digest('hex'),'Fixture rights metadata.',owner]);
    await client.query('INSERT INTO brand_profile_revisions(id,workspace_id,brand_id,version,data,created_by) VALUES($1,$2,$3,1,$4,$5)',[profile,workspace,brand,JSON.stringify(data),owner]);
    await client.query('INSERT INTO content_items(id,workspace_id,brand_id) VALUES($1,$2,$3)',[content,workspace,brand]);
    await client.query('INSERT INTO content_revisions(id,workspace_id,brand_id,content_item_id,revision_no,profile_revision_id,payload,created_by) VALUES($1,$2,$3,$4,1,$5,$6,$7)',[revision,workspace,brand,content,profile,JSON.stringify(payload),owner]);
    await client.query('INSERT INTO social_accounts(id,workspace_id,brand_id,provider,display_name,provider_account_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[account,workspace,brand,'threads','Target historis',providerAccountId,owner]);
  });
  async function approval(offset=0){
    const id=randomUUID(),scheduledAt=new Date(at.getTime()+offset*60000),local=scheduledAt.toISOString().slice(0,16);
    const snapshot={approval_version:offset+1,content_id:content,revision_id:revision,revision_no:1,title:payload.title,brief:payload.brief,sources,profile:{id:profile,brand_id:brand,version:1,data},variant:{...variant,assets:[]},account:{id:account,brand_id:brand,provider:'threads',display_name:'Target historis',provider_account_id:providerAccountId,binding_version:1,is_mock:true,publishing_paused:true},binding_version:1,schedule:{local_time:local,timezone:'UTC',scheduled_at:scheduledAt.toISOString(),disambiguation:'reject'},approval_mode:'assisted',approved_by_type:'operator',approved_by:owner,is_mock:true};
    const hash=createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    await pool.query('INSERT INTO approvals(id,workspace_id,brand_id,content_id,revision_id,account_id,provider,binding_version,approval_version,local_time,timezone,scheduled_at,snapshot_hash,snapshot,approved_by) VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10,$11,$12,$13,$14)',[id,workspace,brand,content,revision,account,'threads',offset+1,local,'UTC',scheduledAt,hash,JSON.stringify(snapshot),owner]);
    return {id,snapshot,hash,scheduledAt,local,version:offset+1};
  }
  return {owner,workspace,brand,profile,content,revision,account,asset,providerAccountId,approval};
}
