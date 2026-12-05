import {readFile,lstat,writeFile} from 'node:fs/promises';
import console from 'node:console';
import process from 'node:process';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {verifyBackupProof} from '/opt/sosiolab/bin/backup-proof.mjs';
const root='/opt/sosiolab/pilot/20261024-1400',stage='/home/moni/sosiolab-stage-20261023-142739/threads-pilot-backup-20261024-1400';
const hash=async path=>{const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex');};
try{
 const report=JSON.parse(await readFile(root+'/backup-report.json','utf8'));
 if(report.restore_tables!==35||!report.publishing_paused||report.main_mfa_after_restore!=='valid')throw new Error('backup');
 const stat=await lstat(stage+'/offsite-proof.json');if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)throw new Error('receipt');
 const receipt=JSON.parse(await readFile(stage+'/offsite-proof.json','utf8'));
 if(!verifyBackupProof(receipt,report.encrypted_files,await readFile('/etc/sosiolab/owner-enrollment-public.pem','utf8')))throw new Error('signature');
 for(const [name,expected] of Object.entries(report.encrypted_files)){
  if(!/^sosiolab-(data|vault)-20261024\.tar\.age$/.test(name)||await hash(stage+'/'+name)!==expected)throw new Error('checksum');
 }
 const before=JSON.parse(await readFile(root+'/fence.json','utf8')),now=JSON.parse(await readFile(root+'/fence-current.json','utf8'));
 if(!now.fenced||!now.acknowledged||now.trigger_count!==5||now.unresolved!==0||now.history_sha256!==before.history_sha256||now.published!==14||now.account_id!==before.account_id)throw new Error('fence');
 const proof={offsite_verified:true,legacy_fenced:true,backup_sha256:report.encrypted_files['sosiolab-data-20261024.tar.age'],fence_sha256:await hash(root+'/fence.json')};
 await writeFile(root+'/proof.json',JSON.stringify(proof),{flag:'wx',mode:0o644});
 console.log(JSON.stringify({offsite_copy_verified:true,receipt_signature_valid:true,server_ciphertext_hashes_match:true,legacy_fenced:true,restore_tables:35}));
}catch{console.error('Backup/fence receipt belum terverifikasi; detail privat tidak dicetak.');process.exitCode=1;}
