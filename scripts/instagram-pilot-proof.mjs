// Owner TTY diagnostic. No raw responses, tokens, secret paths or provider errors are printed.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {fileURLToPath,pathToFileURL,URL} from 'node:url';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
const {fetch,Response,AbortSignal}=globalThis;
export const RESULT_FIELDS='id,owner,caption,media_type,permalink,timestamp';
export const MINIMAL_FIELDS='id,caption,media_type,permalink,timestamp,username';
const id=v=>typeof v==='string'&&/^[1-9][0-9]{0,31}$/.test(v);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
export function mediaShape(text,status,expected){
 const result={http_status:status,json_valid:false};let d;
 try{d=JSON.parse(text,(key,value,context)=>key==='id'&&typeof value==='number'&&context?.source&&/^[1-9][0-9]{0,31}$/.test(context.source)?context.source:value);}catch{return result;}
 if(!object(d))return result;result.json_valid=true;
 if(object(d.error)){result.error_code=Number.isSafeInteger(d.error.code)?d.error.code:null;return result;}
 const owner=object(d.owner)?d.owner.id:d.owner;
 result.id_matches=d.id===expected.mediaId;result.owner_shape=object(d.owner)?'object':d.owner===undefined?'absent':typeof d.owner;
 result.owner_matches_user=id(owner)&&owner===expected.userId;result.owner_matches_subject=id(owner)&&owner===expected.subjectId;
 result.media_type_image=d.media_type==='IMAGE';result.caption_present=typeof d.caption==='string';result.caption_matches=typeof d.caption==='string'&&hash(d.caption)===expected.captionSha;
 result.username_matches=d.username===expected.username;
 const timestamp=typeof d.timestamp==='string'?Date.parse(d.timestamp):NaN;
 result.timestamp_valid=Number.isFinite(timestamp);if(result.timestamp_valid)result.timestamp=new Date(timestamp).toISOString();
 result.permalink_shape='missing';result.permalink_matches_observed=false;
 if(typeof d.permalink==='string')try{
  const u=new URL(d.permalink);result.permalink_shape='unsafe';
  if(u.protocol==='https:'&&['instagram.com','www.instagram.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash){
   const match=/^\/(?:([A-Za-z0-9_.]{1,30})\/)?p\/([A-Za-z0-9_-]{1,100})\/$/.exec(u.pathname);
   if(match){result.permalink_shape=match[1]?'username':'canonical';result.permalink_matches_observed=match[2]===expected.shortcode&&(!match[1]||match[1]===expected.username);if(result.permalink_matches_observed)result.permalink=u.href;}
  }
 }catch{result.permalink_shape='unsafe';}
 return result;
}
export function permitMediaGet(url,init,count,mediaId){
 const u=new URL(url);if(count>=2||init?.method!=='GET'||u.origin!=='https://graph.instagram.com'||u.pathname!=='/v26.0/'+mediaId||u.username||u.password||u.hash||u.searchParams.size!==1||![RESULT_FIELDS,MINIMAL_FIELDS].includes(u.searchParams.get('fields')))throw new Error('get_only_gate');
}
export async function boundedResponse(response){
 if(response.redirected||response.status>=300&&response.status<400||response.url&&new URL(response.url).origin!=='https://graph.instagram.com'||Number(response.headers.get('content-length'))>65536)throw new Error('response_gate');
 const chunks=[];let length=0;const reader=response.body?.getReader();
 if(reader)try{while(true){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>65536){await reader.cancel();throw new Error('response_gate');}chunks.push(part.value);}}finally{reader.releaseLock();}
 return Buffer.concat(chunks,length);
}
async function main(){
 const current='/opt/sosiolab/current';let pool;let phase='configuration';
 try{
  const {createPool}=await import(pathToFileURL(current+'/packages/database/index.ts'));
  const {runtimeConfig,runtimeServices,productionAuthGate}=await import(pathToFileURL(current+'/apps/web/server/runtime-config.ts'));
  const {readInstagramCredential}=await import(pathToFileURL(current+'/packages/providers/instagram-oauth.ts'));
  const {InstagramPublishingClient,InstagramPublishingError}=await import(pathToFileURL(current+'/packages/providers/instagram-publishing.ts'));
  const config=runtimeConfig();if(!config.production||config.instagram?.clientId!=='2189865605278732')throw new Error();
  const database=new URL(process.env.DATABASE_URL);database.searchParams.set('options','-c default_transaction_read_only=on');pool=createPool(database.href);
  if((await pool.query("SELECT current_setting('default_transaction_read_only') AS value")).rows[0].value!=='on')throw new Error();
  phase='authentication';const services=await runtimeServices(config);await productionAuthGate(pool,services.vault);
  const deliveryId='ff656d8e-ecf1-44d3-b733-312ae5197ef9',accountId='81cd9cfd-f7a8-42cc-a824-4f48a2f23232',mediaId='18111102392213851';
  const read=async()=>(await pool.query(`SELECT d.*,c.id AS connection_id,c.version AS connection_version,c.token_ciphertext,c.token_expires_at,c.state AS connection_state,a.provider_account_id AS current_provider,a.binding_version AS current_binding,j.lease_until,j.done,r.remote_id AS reported_remote_id,
   (SELECT count(*) FROM publish_attempts WHERE delivery_id=d.id) AS attempt_count
   FROM deliveries d JOIN instagram_connections c ON c.workspace_id=d.workspace_id AND c.brand_id=d.brand_id AND c.account_id=d.account_id
   JOIN social_accounts a ON a.workspace_id=d.workspace_id AND a.brand_id=d.brand_id AND a.id=d.account_id JOIN jobs j ON j.delivery_id=d.id
   JOIN instagram_publish_results r ON r.delivery_id=d.id WHERE d.id=$1 AND d.account_id=$2 AND NOT d.is_mock`,[deliveryId,accountId])).rows;
  phase='delivery';const rows=await read();if(rows.length!==1)throw new Error();const d=rows[0];
  if(d.status!=='needs_review'||d.reported_remote_id!==mediaId||d.snapshot_hash!=='44d11d740eac335715a90117600a43707818d17276f62406c0e35e42e9afaa90'||d.provider_account_id!=='17841456222140616'||d.current_provider!==d.provider_account_id||d.binding_version!==1||d.current_binding!==1||Number(d.attempt_count)!==1||d.lease_until||!d.done||d.connection_state!=='connected')throw new Error();
  const attempts=(await pool.query('SELECT send_started_at,request_deadline_at,completed_at FROM publish_attempts WHERE delivery_id=$1',[deliveryId])).rows;
  if(attempts.length!==1||!attempts[0].completed_at||attempts[0].request_deadline_at>=new Date())throw new Error();
  phase='credential';const credential=readInstagramCredential(services.vault.open({workspaceId:d.workspace_id,brandId:d.brand_id,connectionId:d.connection_id,purpose:'instagram_access_token'},d.token_ciphertext),config.instagram.clientId,d.provider_account_id,new Date());
  if(!credential||credential.expiresAt<=Date.now()+30000||credential.userId!==d.provider_account_id||credential.subjectId!=='29013552911600872')throw new Error();
  const expected={mediaId,userId:credential.userId,subjectId:credential.subjectId,captionSha:'711b042bffc79b4b60daaf4ac5132e264e57a2430cfbe6d08b5b8f1fddda134f',username:'terbitwebid',shortcode:'De8c-QzCZ_X'};
  const observations=[];let requests=0;
  const fetcher=async(url,init)=>{permitMediaGet(url,init,requests++,mediaId);const response=await fetch(url,init),bytes=await boundedResponse(response);observations.push(mediaShape(bytes.toString('utf8'),response.status,expected));return new Response(bytes,{status:response.status,headers:{'content-type':'application/json'}});};
  phase='media_get';let adapter='verified';
  try{await new InstagramPublishingClient(fetcher,config.origin).publication({mediaId,accessToken:credential.accessToken});}catch(error){adapter=error instanceof InstagramPublishingError?error.stage+'_'+error.kind:'unconfirmed';}
  if(observations[0]?.http_status===400&&observations[0]?.error_code===100){const u=new URL('/v26.0/'+mediaId,'https://graph.instagram.com');u.searchParams.set('fields',MINIMAL_FIELDS);await fetcher(u,{method:'GET',headers:{Authorization:'Bearer '+credential.accessToken},redirect:'error',signal:AbortSignal.timeout(15000)});}
  phase='unchanged';const after=await read();if(after.length!==1||after[0].version!==d.version||after[0].connection_version!==d.connection_version||after[0].token_ciphertext!==d.token_ciphertext)throw new Error();await productionAuthGate(pool,services.vault);
  console.log(JSON.stringify({completed:true,diagnostic_only:true,adapter,observations,delivery_id:deliveryId,remote_id:mediaId,attempt_count:1,request_count:requests,public_effect_requests:0,database_read_only:true,publishing_paused:true,connection_unchanged:true,checked_at:new Date().toISOString()}));
 }catch{console.log(JSON.stringify({completed:false,diagnostic_only:true,failed_step:phase,public_effect_requests:0}));process.exitCode=1;}finally{await pool?.end();}
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))await main();
