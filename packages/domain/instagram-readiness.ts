import type {Pool} from 'pg';
import type {TokenVault} from '../security/token-vault.js';
import {INSTAGRAM_SCOPES,readInstagramCredential,type InstagramOAuthClient} from '../providers/instagram-oauth.js';
import type {InstagramPublishingClient} from '../providers/instagram-publishing.js';
/** Owner-assisted deployment probe: only GET profile/quota; no DB writes, refresh or permission grants. */
export async function inspectInstagramAccounts(pool:Pool,vault:TokenVault,oauth:{client:InstagramOAuthClient;clientId:string},publishing:InstagramPublishingClient,now:()=>Date=()=>new Date()){
 const accounts=[];
 for(const row of (await pool.query("SELECT c.*,a.binding_version,a.publishing_paused FROM instagram_connections c JOIN social_accounts a ON a.workspace_id=c.workspace_id AND a.brand_id=c.brand_id AND a.id=c.account_id WHERE NOT a.is_mock AND a.provider='instagram' AND c.state='connected' ORDER BY c.id LIMIT 100")).rows){
  const checked=now(),base={account_id:row.account_id as string,brand_id:row.brand_id as string,provider_account_id:row.provider_account_id as string,binding_version:row.binding_version as number,publishing_paused:row.publishing_paused as boolean};
  let phase='credential';
  try{
   const c=readInstagramCredential(vault.open({workspaceId:row.workspace_id,brandId:row.brand_id,connectionId:row.id,purpose:'instagram_access_token'},row.token_ciphertext),oauth.clientId,row.provider_account_id,checked);
   if(!c||c.expiresAt<=checked.getTime()+15000||INSTAGRAM_SCOPES.some(s=>!c.scopes.includes(s)||!row.granted_scopes.includes(s)))throw new Error('unconfirmed');
   phase='identity';const profile=await oauth.client.profile(c.accessToken);if(profile.id!==c.subjectId||profile.user_id!==c.userId||profile.username!==row.username||profile.account_type!==row.account_type)throw new Error('unconfirmed');
   phase='quota';const quota=await publishing.publishingLimit({igUserId:c.userId,accessToken:c.accessToken});
   // Re-read binding/version after HTTP; a disconnected or reconnected row is not a valid current proof.
   phase='changed';const after=(await pool.query('SELECT state,version FROM instagram_connections WHERE id=$1 AND workspace_id=$2 AND brand_id=$3 AND account_id=$4',[row.id,row.workspace_id,row.brand_id,row.account_id])).rows[0];
   if(!after||after.state!=='connected'||after.version!==row.version)throw new Error('unconfirmed');
   accounts.push({...base,verified:true,checked_at:now().toISOString(),subject_id:c.subjectId,path_user_id:c.userId,app_id:oauth.clientId,quota,token_expires_at:new Date(c.expiresAt).toISOString()});
  }catch{accounts.push({...base,verified:false,reason:phase+'_unconfirmed'});}
 }
 return {completed:true,checked_at:now().toISOString(),readonly:true,clearance_persisted:false,accounts};
}
