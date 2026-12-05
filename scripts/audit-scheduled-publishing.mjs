// Owner-terminal production diagnosis only. No provider calls or mutation queries.
import {pathToFileURL,fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';

export async function auditScheduledPublishing(pool,root,configuration){
 if((await pool.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('readonly_required');
 const matches=(await pool.query(`SELECT b.id,b.workspace_id FROM brands b WHERE lower(b.name)='botmoni' AND b.archived_at IS NULL`)).rows;
 if(matches.length!==1)throw Error('exact_brand_required');
 const brand=matches[0],owner=(await pool.query(`SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id AND u.disabled_at IS NULL
  WHERE m.workspace_id=$1 AND m.role='owner' ORDER BY m.user_id LIMIT 1`,[brand.workspace_id])).rows[0];
 if(!owner)throw Error('owner_required');
 const principal={type:'owner',workspaceId:brand.workspace_id,userId:owner.user_id};
 const {InstagramOperationsService}=await import(pathToFileURL(root+'/packages/domain/instagram-operations.ts').href);
 const {ThreadsOperations}=await import(pathToFileURL(root+'/packages/domain/threads-operations.ts').href);
 const instagram=await new InstagramOperationsService(pool,{configured:Boolean(configuration.instagram),runtimeEnabled:Boolean(configuration.instagramPublishingEnabled),appId:configuration.instagram?.clientId}).read(principal,brand.id);
 const threads=await new ThreadsOperations(pool).status(principal,brand.id);
 const controls={};
 for(const [scope,table] of [['workspace','live_workspace_controls'],['brand','live_brand_controls'],['account','live_account_controls']]){
  controls[scope]=(await pool.query(`SELECT workspace_id,${scope==='workspace'?'NULL::uuid':scope==='brand'?'brand_id':'account_id'} AS resource_id,paused,version,updated_at${scope==='workspace'?',emergency_stop':''}
   FROM ${table} WHERE workspace_id=$1${scope==='workspace'?'':' AND brand_id=$2'}`,scope==='workspace'?[brand.workspace_id]:[brand.workspace_id,brand.id])).rows;
 }
 const deliveries=(await pool.query(`SELECT provider,account_id,status,reason,count(*)::int AS count,
  count(*) FILTER(WHERE scheduled_at<clock_timestamp()-interval '15 minutes')::int AS overdue,
  min(scheduled_at) AS first_at,max(scheduled_at) AS last_at FROM deliveries
  WHERE workspace_id=$1 AND brand_id=$2 AND NOT is_mock GROUP BY provider,account_id,status,reason ORDER BY provider,account_id,status,reason`,[brand.workspace_id,brand.id])).rows;
 const recent=(await pool.query(`SELECT provider,account_id,max(updated_at) AS last_published_at FROM deliveries WHERE workspace_id=$1 AND brand_id=$2 AND NOT is_mock AND status='published' GROUP BY provider,account_id`,[brand.workspace_id,brand.id])).rows;
 const accounts=(await pool.query(`SELECT id,provider,publishing_paused,binding_version FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND NOT is_mock ORDER BY provider,id`,[brand.workspace_id,brand.id])).rows;
 const actions=(await pool.query(`SELECT action,target_id,created_at,metadata->>'scope' AS scope,metadata->>'paused' AS paused
  FROM audit_events WHERE workspace_id=$1 AND (brand_id=$2 OR brand_id IS NULL)
  AND (action IN('instagram.control_changed','threads.control_changed','instagram.operating_permit_created','instagram.operating_permit_revoked','threads.operating_permit_created','threads.operating_permit_revoked','instagram.confirm','instagram.disconnect'))
  ORDER BY created_at DESC LIMIT 40`,[brand.workspace_id,brand.id])).rows;
 return {checked_at:new Date().toISOString(),read_only:true,provider_requests:0,brand_id:brand.id,workspace_id:brand.workspace_id,
  schema:(await pool.query('SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1')).rows[0].name,
  instagram,threads,controls,accounts,deliveries,recent,actions};
}

if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
 let pool;
 try{
  const root=process.cwd();if(!root.startsWith('/opt/sosiolab/releases/')||process.argv.length!==2)throw Error('release_required');
  const {runtimeConfig}=await import(pathToFileURL(root+'/apps/web/server/runtime-config.ts').href),c=runtimeConfig();if(!c.production)throw Error('production_required');
  const {createPool}=await import(pathToFileURL(root+'/packages/database/index.ts').href),url=new URL(process.env.DATABASE_URL);url.searchParams.set('options','-c default_transaction_read_only=on -c statement_timeout=15000');pool=createPool(url.toString());
  console.log(JSON.stringify(await auditScheduledPublishing(pool,root,c)));
 }catch{console.error('Audit baca-saja belum terkonfirmasi. Nilai privat tidak dicetak.');process.exitCode=1;}
 finally{await pool?.end();}
}
