// Installed administrator helper; no HTTP/MCP route. It can only preserve the known BotMoni fence.
import {createPool} from '../packages/database/index.js';
const pool=createPool();
try{
 let data='';for await(const b of process.stdin){data+=b;if(data.length>4096)throw new Error('input_limit');}
 const proof=JSON.parse(data);
 if(!/^[a-f0-9]{64}$/.test(proof.sha256)||!Number.isFinite(Date.parse(proof.checked_at))||Math.abs(Date.now()-Date.parse(proof.checked_at))>900000)throw new Error('proof_invalid');
 const result=await pool.query(`INSERT INTO threads_account_clearances(workspace_id,brand_id,account_id,provider_account_id,binding_version,disposition,checked_at,checked_by,proof_sha256)
 SELECT s.workspace_id,s.brand_id,s.id,s.provider_account_id,s.binding_version,'fenced',$2,m.user_id,$3
 FROM social_accounts s JOIN memberships m ON m.workspace_id=s.workspace_id AND m.role='owner'
 WHERE NOT s.is_mock AND s.provider='threads' AND s.provider_account_id=$1`,['29205364892481524',proof.checked_at,proof.sha256]);
 if(result.rowCount!==1)throw new Error('binding_invalid');
 console.log('Pengunci publisher lama direkam; akun tetap dijeda.');
}catch{console.error('Bukti pengunci belum valid. Detail privat tidak dicetak.');process.exitCode=1;}
finally{await pool.end();}
