import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createPool} from '../packages/database/index.js';
import {InstagramPilotActivation,type InstagramPilotTarget,type InstagramPilotPlan,type InstagramPilotProof} from '../packages/domain/instagram-pilot-activation.js';
import {InstagramImageService} from '../packages/domain/instagram-images.js';
import {SchedulerService} from '../packages/domain/scheduler.js';
import {InstagramPublishingClient} from '../packages/providers/instagram-publishing.js';
import {inspectInstagramAccounts} from '../packages/domain/instagram-readiness.js';
import {runtimeConfig,runtimeServices,productionAuthGate} from '../apps/web/server/runtime-config.js';
const pool=createPool();
try{
 const [mode,path,proofPath,...extra]=process.argv.slice(2);
 if(!['guard','prepare','inspect','activate','stop','ready'].includes(mode)||!path||extra.length||(mode==='activate')!==Boolean(proofPath))throw new Error();
 const config=runtimeConfig();if(!config.production||mode==='activate'&&!config.instagramPublishingEnabled)throw new Error();
 const services=await runtimeServices(config);await productionAuthGate(pool,services.vault,mode!=='inspect');
 const owners=(await pool.query("SELECT u.id,m.workspace_id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.role='owner' AND u.disabled_at IS NULL")).rows;
 if(owners.length!==1)throw new Error();
 const principal={type:'owner' as const,userId:owners[0].id as string,workspaceId:owners[0].workspace_id as string};
 const images=new InstagramImageService(pool,config.storageRoot),service=new InstagramPilotActivation(pool,images),input=JSON.parse(await readFile(path,'utf8'));
 if(mode==='guard'){
  if(config.instagramPublishingEnabled)throw new Error();await service.verifyContent(principal,input);
  const unsafe=(await pool.query(`SELECT (SELECT count(*) FROM workspaces WHERE NOT publishing_paused)+(SELECT count(*) FROM brands WHERE NOT publishing_paused)+(SELECT count(*) FROM social_accounts WHERE NOT is_mock AND NOT publishing_paused)+(SELECT count(*) FROM deliveries WHERE NOT is_mock AND status IN('scheduled','preparing','retry_wait','publishing','needs_review')) AS count`)).rows[0];
  if(Number(unsafe.count)!==0)throw new Error();console.log(JSON.stringify({guard_passed:true,accounts_paused:true}));
 }
 else if(mode==='prepare')console.log(JSON.stringify(await service.prepare(principal,input,'ig-pilot-'+input.content_id+'-'+input.image_id)));
 else if(mode==='inspect')console.log(JSON.stringify(await service.inspect(principal,input as InstagramPilotTarget)));
 else if(mode==='ready')console.log(JSON.stringify({ready:(await pool.query('SELECT instagram_operations_ready($1) AS ready',[principal.workspaceId])).rows[0].ready}));
 else if(mode==='stop'){
  await service.stop(principal,input as InstagramPilotPlan);
  const scheduler=new SchedulerService(pool,{mode:'live',provider:'instagram',instagramImages:images}),delivery=await scheduler.get(principal,input.delivery_id);
  if(['scheduled','preparing','retry_wait','blocked','publishing'].includes(delivery.status))await scheduler.cancel(principal,delivery.id,{expected_version:delivery.version},'pilot-stop-'+input.evidence_id);
  console.log(JSON.stringify({paused:true}));
 }
 else{
  if(!services.vault||!services.instagramOAuth)throw new Error();
  const checked=await inspectInstagramAccounts(pool,services.vault,services.instagramOAuth,new InstagramPublishingClient(fetch,config.origin));
  const account=checked.accounts.find(a=>a.account_id===input.account_id);
  if(!account||!account.verified||!('subject_id' in account))throw new Error();
  const proof={...JSON.parse(await readFile(proofPath!,'utf8')),account_id:account.account_id,provider_account_id:account.provider_account_id,binding_version:account.binding_version,subject_id:account.subject_id,path_user_id:account.path_user_id,app_id:account.app_id,checked_at:account.checked_at,proof_sha256:createHash('sha256').update(JSON.stringify(account)).digest('hex')} as InstagramPilotProof;
  await service.activate(principal,input as InstagramPilotPlan,proof);
  console.log(JSON.stringify({activated:true,delivery_id:input.delivery_id,evidence_id:input.evidence_id,check_id:input.check_id,scheduled_at:input.scheduled_at}));
 }
}catch{console.error('Gate pilot Instagram belum lulus. Nilai privat tidak dicetak.');process.exitCode=1;}
finally{await pool.end();}
