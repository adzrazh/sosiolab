import {config} from 'dotenv';
import {mkdir,writeFile,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {randomUUID} from 'node:crypto';
import {createPool,transaction} from '../packages/database/index.js';
import {loadProviderVault} from '../packages/security/token-vault.js';
import {newTotpSecret} from '../packages/security/totp.js';
import {enrollOwnerMfa} from '../packages/security/owner-mfa.js';
import {verifyPassword} from '../apps/web/server/auth.js';
import {terminalSecret} from './terminal-secret.js';
config({quiet:true});
const pool=createPool();let artifact:string|undefined,createdArtifact=false;
try{
 if(!stdin.isTTY||!['enroll','reset'].includes(process.argv[2]))throw new Error('interactive_operation_required');
 const rl=createInterface({input:stdin,output:stdout});const email=(await rl.question('Email owner SosioLab: ')).trim().toLowerCase();rl.close();
 const password=await terminalSecret('Password owner (disembunyikan): ');
 const user=(await pool.query("SELECT u.id,u.password_hash,m.workspace_id FROM users u JOIN memberships m ON m.user_id=u.id AND m.role='owner' WHERE u.email=$1 AND u.disabled_at IS NULL",[email])).rows[0];
 if(!user||!await verifyPassword(password,user.password_hash))throw new Error('owner_invalid');
 if(process.argv[2]==='reset'){
  const warning=createInterface({input:stdin,output:stdout});const confirmation=await warning.question('Reset MFA mencabut semua sesi. Login produksi ditolak sampai enroll lagi. Ketik RESET: ');warning.close();
  if(confirmation!=='RESET')throw new Error('cancelled');
  await transaction(pool,async c=>{const locked=(await c.query('SELECT password_hash,disabled_at FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];if(locked?.password_hash!==user.password_hash||locked.disabled_at)throw new Error('owner_changed');await c.query('DELETE FROM owner_mfa WHERE user_id=$1',[user.id]);await c.query('DELETE FROM sessions WHERE user_id=$1',[user.id]);await c.query("INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id) VALUES($1,'owner',$2,$3,'identity.mfa_reset',$2)",[randomUUID(),user.id,user.workspace_id]);});
  stdout.write('MFA direset; sesi owner dicabut. Enroll kembali sebelum akses produksi.\n');
 }else{
  const vault=await loadProviderVault(process.env.SOSIOLAB_PROVIDER_KEYRING_FILE);if(!vault)throw new Error('key_unavailable');
  const secret=newTotpSecret(),uri=new URL(`otpauth://totp/${encodeURIComponent(`SosioLab:${email}`)}`);
  uri.search=new URLSearchParams({secret,issuer:'SosioLab',algorithm:'SHA1',digits:'6',period:'30'}).toString();
  const directory=resolve(process.env.SOSIOLAB_PRIVATE_DIR??'.local');await mkdir(directory,{recursive:true,mode:0o700});
  artifact=resolve(directory,`mfa-enrollment-${randomUUID()}.txt`);
  await writeFile(artifact,`PRIVAT. Tambahkan akun SosioLab ke autentikator, gunakan kunci manual berikut. Jangan bagikan/commit.\nKunci: ${secret}\nURI: ${uri.href}\n`,{flag:'wx',mode:0o600});
  createdArtifact=true;
  stdout.write(`Buka file privat ${artifact} di perangkat ini. Kunci/URI tidak dicetak di terminal.\n`);
  const code=await terminalSecret('Kode6digit dari autentikator (disembunyikan): ');
  // Recheck the password hash under the same user lock used by login/recovery.
  await enrollOwnerMfa(pool,vault,user.id,user.workspace_id,secret,code,new Date(),user.password_hash);
  stdout.write('MFA aktif. Sesi lama dicabut; tunggu kode baru untuk login. File enrollment sementara dihapus.\n');
 }
}catch{process.stderr.write('Operasi MFA belum selesai. Periksa identitas, kode, key privat dan prosedur lokal. Detail sensitif tidak dicetak.\n');process.exitCode=1;}
finally{if(artifact&&createdArtifact)await unlink(artifact).catch(()=>undefined);await pool.end();}
