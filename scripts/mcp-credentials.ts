import {config} from 'dotenv';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createPool} from '../packages/database/index.js';
import {DelegationService} from '../packages/domain/delegation.js';
config({quiet:true});
const pool=createPool();
let potentiallyActiveCredential:string|undefined;
try {
  const [principalId,hours='24',...extra]=process.argv.slice(2);
  if(!principalId||extra.length||!/^\d+$/.test(hours)||Number(hours)<1||Number(hours)>168)throw new Error('args');
  const origin=new URL(process.env.APP_ORIGIN??'http://127.0.0.1:4310');
  if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.pathname!=='/'||origin.search||origin.hash)throw new Error('local only');
  const result=await pool.query(`SELECT p.owner_user_id,p.workspace_id FROM ai_principals p JOIN memberships m ON m.workspace_id=p.workspace_id AND m.user_id=p.owner_user_id AND m.role='owner' JOIN users u ON u.id=m.user_id AND u.disabled_at IS NULL WHERE p.id=$1`,[principalId]);
  if(result.rowCount!==1)throw new Error('principal');
  const row=result.rows[0],service=new DelegationService(pool);
  const owner={type:'owner' as const,userId:row.owner_user_id as string,workspaceId:row.workspace_id as string};
  const issued=await service.issueCredential(owner,principalId,{expires_at:new Date(Date.now()+Number(hours)*3600000).toISOString()});
  potentiallyActiveCredential=issued.id;
  const path=resolve('.local/mcp-credentials',`${issued.id}.json`);
  try {
    await mkdir(resolve('.local/mcp-credentials'),{recursive:true});
    await writeFile(path,JSON.stringify({token:issued.token,credential_id:issued.id,principal_id:principalId,origin:origin.origin},null,2),{mode:0o600,flag:'wx'});
  } catch(error){
    try{await service.revokeCredential(owner,issued.id,{expected_version:issued.version});potentiallyActiveCredential=undefined;}
    catch{/* Report the safe ID below: a database outage can leave compensation unconfirmed. */}
    throw error;
  }
  potentiallyActiveCredential=undefined;
  process.stdout.write(`Credential privat dibuat: ${path}\nBerlaku sampai ${issued.expires_at}. Principal dan grant tetap mengikuti status di panel.\n`);
} catch {
  process.stderr.write(potentiallyActiveCredential
    ? `File credential belum berhasil disimpan dan pencabutan belum terkonfirmasi. Credential ${potentiallyActiveCredential} mungkin masih aktif; cabut melalui panel sebelum mengulangi.\n`
    : 'Credential belum tersedia. Gunakan mcp:credential <principal-id> [jam 1–168] dari workspace lokal.\n');
  process.exitCode=1;
}
finally {await pool.end();}
