// Trusted owner TTY entrypoint. Reconciles one existing result; never grants or republishes.
import {pathToFileURL,fileURLToPath,URL} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
const {fetch,Headers}=globalThis;
export const PILOT={deliveryId:'ff656d8e-ecf1-44d3-b733-312ae5197ef9',accountId:'81cd9cfd-f7a8-42cc-a824-4f48a2f23232',brandId:'548dfdfd-6d8c-46fe-aa65-0e1fea4fa0b8',mediaId:'18111102392213851',userId:'17841456222140616',subjectId:'29013552911600872',appId:'2189865605278732',snapshot:'44d11d740eac335715a90117600a43707818d17276f62406c0e35e42e9afaa90',imageSha:'dd776c13dc5e86a1ff3ea7bd0692cb31d91064f3f97cb1c9c7e64687c27e1635'};
export function assertPilotRow(d){
 if(!d||d.id!==PILOT.deliveryId||d.account_id!==PILOT.accountId||d.brand_id!==PILOT.brandId||d.provider!=='instagram'||d.is_mock!==false||!['needs_review','published'].includes(d.status)||d.snapshot_hash!==PILOT.snapshot||d.provider_account_id!==PILOT.userId||d.current_provider!==PILOT.userId||d.binding_version!==1||d.current_binding!==1||d.reported_remote_id!==PILOT.mediaId||Number(d.attempt_count)!==1||d.lease_until||!d.done||d.connection_state!=='connected'||d.snapshot?.instagram_image?.descriptor?.checksum!==PILOT.imageSha)throw new Error('pilot_gate');
 if(d.status==='published'&&(d.remote_id!==PILOT.mediaId||!d.verified_at))throw new Error('published_gate');
}
export function assertLookupRequest(url,init,count){
 const u=new URL(url);if(init?.method!=='GET'||count>=2||u.origin!=='https://graph.instagram.com'||!['/v26.0/me','/v26.0/'+PILOT.mediaId].includes(u.pathname)||u.username||u.password||u.hash||u.searchParams.has('access_token'))throw new Error('get_only_gate');
}
export function lookupInput(url,init,count){
 const u=new URL(url);let request=init;
 if(u.pathname==='/v26.0/me'&&u.searchParams.has('access_token')){
  const token=u.searchParams.get('access_token');u.searchParams.delete('access_token');
  const headers=new Headers(init.headers);headers.set('Authorization','Bearer '+token);request={...init,headers};
 }
 assertLookupRequest(u,request,count);return [u,request];
}
async function main(){
 let pool,phase='configuration';
 try{
  const [mode,...extra]=process.argv.slice(2);if(!['guard','reconcile'].includes(mode)||extra.length)throw new Error();
  const base='/opt/sosiolab/current',load=name=>import(pathToFileURL(base+'/'+name));
  const {createPool}=await load('packages/database/index.ts'),{runtimeConfig,runtimeServices,productionAuthGate}=await load('apps/web/server/runtime-config.ts');
  const {SchedulerService}=await load('packages/domain/scheduler.ts'),{readInstagramCredential,InstagramOAuthClient}=await load('packages/providers/instagram-oauth.ts'),{InstagramPublishingClient}=await load('packages/providers/instagram-publishing.ts');
  const config=runtimeConfig();if(!config.production||config.instagram?.clientId!==PILOT.appId)throw new Error();
  const database=new URL(process.env.DATABASE_URL);if(mode==='guard')database.searchParams.set('options','-c default_transaction_read_only=on');pool=createPool(database.href);
  phase='authentication';const services=await runtimeServices(config);await productionAuthGate(pool,services.vault);
  const owners=(await pool.query("SELECT u.id,m.workspace_id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.role='owner' AND u.disabled_at IS NULL")).rows;if(owners.length!==1)throw new Error();
  const principal={type:'owner',userId:owners[0].id,workspaceId:owners[0].workspace_id};
  const read=async()=>(await pool.query(`SELECT d.*,c.id AS connection_id,c.version AS connection_version,c.token_ciphertext,c.state AS connection_state,c.username,c.account_type,
   a.provider_account_id AS current_provider,a.binding_version AS current_binding,j.lease_until,j.done,r.remote_id AS reported_remote_id,r.verified_at,
   (SELECT count(*) FROM publish_attempts WHERE delivery_id=d.id) AS attempt_count
   FROM deliveries d JOIN instagram_connections c ON c.workspace_id=d.workspace_id AND c.brand_id=d.brand_id AND c.account_id=d.account_id
   JOIN social_accounts a ON a.workspace_id=d.workspace_id AND a.brand_id=d.brand_id AND a.id=d.account_id
   JOIN jobs j ON j.delivery_id=d.id JOIN instagram_publish_results r ON r.delivery_id=d.id WHERE d.id=$1 AND d.workspace_id=$2`,[PILOT.deliveryId,principal.workspaceId])).rows[0];
  phase='paused_guard';const unsafe=(await pool.query("SELECT (SELECT count(*) FROM workspaces WHERE NOT publishing_paused)+(SELECT count(*) FROM brands WHERE NOT publishing_paused)+(SELECT count(*) FROM social_accounts WHERE NOT is_mock AND NOT publishing_paused)+(SELECT count(*) FROM deliveries WHERE NOT is_mock AND status IN('scheduled','preparing','retry_wait','publishing')) AS count")).rows[0];if(Number(unsafe.count)!==0)throw new Error();
  phase='delivery';const before=await read();assertPilotRow(before);
  const attempts=(await pool.query('SELECT completed_at,request_deadline_at FROM publish_attempts WHERE delivery_id=$1',[PILOT.deliveryId])).rows;if(attempts.length!==1||!attempts[0].completed_at||attempts[0].request_deadline_at>=new Date())throw new Error();
  if(mode==='guard'){console.log(JSON.stringify({guard_passed:true,publishing_paused:true,status:before.status,attempt_count:1,public_effect_requests:0}));return;}
  let requestCount=0;const scheduler=new SchedulerService(pool,{mode:'live',provider:'instagram'});
  if(before.status==='needs_review'){
   phase='credential';const cred=readInstagramCredential(services.vault.open({workspaceId:before.workspace_id,brandId:before.brand_id,connectionId:before.connection_id,purpose:'instagram_access_token'},before.token_ciphertext),PILOT.appId,PILOT.userId,new Date());if(!cred||cred.userId!==PILOT.userId||cred.subjectId!==PILOT.subjectId||cred.expiresAt<=Date.now()+30000)throw new Error();
   const get=async(u,init)=>{const [url,request]=lookupInput(u,init,requestCount++);return fetch(url,request);};
   phase='fresh_proof';await scheduler.reconcileInstagram(principal,PILOT.deliveryId,{expected_version:before.version,decision:'confirm_published',remote_id:PILOT.mediaId,reviewed_provider:true},'ig-pilot-verified-owner-20261026',async remoteId=>{
    if(remoteId!==PILOT.mediaId)throw new Error();const profile=await new InstagramOAuthClient(get).profile(cred.accessToken);
    if(profile.id!==cred.subjectId||profile.user_id!==cred.userId||profile.username!==before.username||profile.account_type!==before.account_type)throw new Error();
    return new InstagramPublishingClient(get,config.origin).publication({mediaId:remoteId,accessToken:cred.accessToken});
   });
  }
  phase='verify';const after=await read();assertPilotRow(after);if(after.status!=='published'||after.connection_version!==before.connection_version||after.token_ciphertext!==before.token_ciphertext)throw new Error();await productionAuthGate(pool,services.vault);
  const result=await scheduler.get(principal,PILOT.deliveryId);if(result.publication?.permalink!=='https://www.instagram.com/p/De8c-QzCZ_X/'||!result.publication.verified_at||result.attempts.length!==1)throw new Error();
  console.log(JSON.stringify({completed:true,status:'published',delivery_id:result.id,remote_id:result.remote_id,permalink:result.publication.permalink,verified_at:result.publication.verified_at,snapshot_hash:result.snapshot_hash,attempt_count:1,request_count:requestCount,public_effect_requests:0,publishing_paused:true,checked_at:new Date().toISOString()}));
 }catch{console.log(JSON.stringify({completed:false,failed_step:phase,public_effect_requests:0}));process.exitCode=1;}finally{await pool?.end();}
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))await main();
