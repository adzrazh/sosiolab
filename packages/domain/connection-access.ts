import type {Pool,PoolClient} from 'pg';
/** Legacy standalone mock targets remain valid; paired targets also require their connection. */
export async function connectionIssue(client:Pool|PoolClient,workspaceId:string,brandId:string,accountId:string,requireReal=false):Promise<string|null>{
 const account=(await client.query('SELECT provider,is_mock FROM social_accounts WHERE workspace_id=$1 AND brand_id=$2 AND id=$3',[workspaceId,brandId,accountId])).rows[0];
 if(account?.provider==='instagram'&&!account.is_mock){
  const c=(await client.query(`SELECT state,token_ciphertext IS NOT NULL AS has_credential,token_expires_at>clock_timestamp() AS unexpired,
   granted_scopes @> ARRAY['instagram_business_basic','instagram_business_content_publish']::text[] AS scoped
   FROM instagram_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3`,[workspaceId,brandId,accountId])).rows[0];
  if(!c||c.state!=='connected'||!c.has_credential)return 'connection_not_ready';
  if(!c.unexpired)return 'connection_expired';if(!c.scoped)return 'connection_scope_missing';return null;
 }
 if(account?.provider==='facebook'&&!account.is_mock){
  const c=(await client.query(`SELECT state,token_ciphertext IS NOT NULL AS has_credential,access_valid_until>clock_timestamp() AS unexpired,
   granted_scopes @> ARRAY['pages_show_list','pages_read_engagement','pages_manage_posts']::text[] AS scoped,
   tasks @> ARRAY['CREATE_CONTENT']::text[] AS can_create
   FROM facebook_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3`,[workspaceId,brandId,accountId])).rows[0];
  if(!c||c.state!=='connected'||!c.has_credential)return 'connection_not_ready';
  if(!c.unexpired)return 'connection_expired';if(!c.scoped)return 'connection_scope_missing';if(!c.can_create)return 'connection_task_missing';return null;
 }
 const row=(await client.query(`SELECT state,is_mock,token_ciphertext IS NOT NULL AS has_credential,token_expires_at>clock_timestamp() AS unexpired,
 granted_scopes @> ARRAY['threads_basic','threads_content_publish']::text[] AS scoped
 FROM provider_connections WHERE workspace_id=$1 AND brand_id=$2 AND account_id=$3`,[workspaceId,brandId,accountId])).rows[0];
 if(!row)return requireReal?'connection_not_ready':null;
 if(requireReal&&row.is_mock)return 'connection_not_ready';
 if(row.state!=='connected'||!row.has_credential)return 'connection_not_ready';
 if(!row.unexpired)return 'connection_expired';
 if(!row.scoped)return 'connection_scope_missing';
 return null;
}
