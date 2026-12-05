import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {transaction} from '../database/index.js';
import type {TokenVault} from './token-vault.js';
import {matchTotp} from './totp.js';
/** Called only by the local, interactive owner CLI. No web/MCP enrollment or secret DTO. */
export async function enrollOwnerMfa(pool:Pool,vault:TokenVault,userId:string,workspaceId:string,secret:string,code:string,now=new Date(),expectedPasswordHash?:string):Promise<void>{
  const step=matchTotp(secret,code,now);if(step===null)throw new Error('mfa_code_invalid');
  await transaction(pool,async c=>{
    const locked=(await c.query('SELECT id,password_hash FROM users WHERE id=$1 FOR UPDATE',[userId])).rows[0];
    if(!locked||expectedPasswordHash!==undefined&&locked.password_hash!==expectedPasswordHash)throw new Error('owner_changed');
    const owner=await c.query("SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.user_id=$1 AND m.workspace_id=$2 AND m.role='owner' AND u.disabled_at IS NULL",[userId,workspaceId]);
    if(!owner.rowCount)throw new Error('mfa_owner_invalid');
    const cipher=vault.seal({workspaceId,userId,purpose:'owner_totp'},secret);
    await c.query('INSERT INTO owner_mfa(user_id,workspace_id,secret_ciphertext,last_step) VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET secret_ciphertext=$3,last_step=$4,version=owner_mfa.version+1,enabled_at=now()',[userId,workspaceId,cipher,step]);
    await c.query('DELETE FROM sessions WHERE user_id=$1',[userId]);
    await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id) VALUES($1,'owner',$2,$3,'identity.mfa_enrolled',$2)",[randomUUID(),userId,workspaceId]);
  });
}
