import type {PoolClient} from 'pg';
/** Caller holds workspace/brand locks. Access loss/reconnect cannot revive prior owner authority. */
export async function revokeInstagramAuthority(c:PoolClient,workspace:string,brand:string,account:string,now:Date){
 // Also usable by the connection layer during a guarded rollout from schema015.
 if((await c.query("SELECT to_regclass('instagram_operating_permits') AS name")).rows[0].name){
  await c.query('UPDATE instagram_operating_permits SET revoked_at=$3 WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL',[workspace,account,now]);
  await c.query('UPDATE instagram_account_clearances SET version=version+1 WHERE workspace_id=$1 AND account_id=$2',[workspace,account]);
 }
 if((await c.query("SELECT to_regclass('instagram_publish_checks') AS name")).rows[0].name)await c.query('UPDATE instagram_publish_checks SET revoked_at=$3 WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL',[workspace,account,now]);
 if((await c.query("SELECT to_regclass('live_activation_evidence') AS name")).rows[0].name)await c.query('UPDATE live_activation_evidence SET revoked_at=$3 WHERE workspace_id=$1 AND account_id=$2 AND revoked_at IS NULL',[workspace,account,now]);
 await c.query('UPDATE social_accounts SET publishing_paused=true WHERE workspace_id=$1 AND brand_id=$2 AND id=$3',[workspace,brand,account]);
 if((await c.query("SELECT to_regclass('live_account_controls') AS name")).rows[0].name)await c.query(`INSERT INTO live_account_controls(workspace_id,brand_id,account_id,paused) VALUES($1,$2,$3,true)
  ON CONFLICT(account_id) DO UPDATE SET paused=true,version=live_account_controls.version+1,updated_at=clock_timestamp()`,[workspace,brand,account]);
}
