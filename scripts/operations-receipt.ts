import {readFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createPool} from '../packages/database/index.js';
import {verifyBackupProof} from './backup-proof.mjs';
import {operationsTableCount,validOperationsBackup} from './operations-schema.mjs';
const pool=createPool();
try{
 const chunks:Buffer[]=[];let size=0;for await(const chunk of process.stdin){size+=chunk.length;if(size>32768)throw new Error('input_limit');chunks.push(chunk);}
 const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(process.argv[2]==='backup'){
  const file=Object.keys(input.encrypted_files??{}).find(n=>/^sosiolab-data-\d{8}\.tar\.age$/.test(n)),hash=file?input.encrypted_files[file]:null;
  const expected=operationsTableCount((await pool.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map(row=>row.name));
  if(!/^[a-f0-9]{64}$/.test(hash)||!validOperationsBackup(input)||input.restore_tables!==expected)throw new Error('backup_invalid');
  await pool.query(`INSERT INTO threads_operations_status(workspace_id,backup_at,backup_sha256) SELECT id,$1,$2 FROM workspaces
   ON CONFLICT(workspace_id) DO UPDATE SET backup_at=excluded.backup_at,backup_sha256=excluded.backup_sha256`,[input.created_at,hash]);
 }else if(process.argv[2]==='offsite'){
  const root='/var/lib/sosiolab/operations-backups/';if(!/^\d{8}T\d{6}Z$/.test(input.generation))throw new Error('generation_invalid');
  const path=root+input.generation+'/backup-report.json',st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0)throw new Error('report_invalid');
  const report=JSON.parse(await readFile(path,'utf8'));
  if(!validOperationsBackup(report))throw new Error('backup_invalid');
  if(!verifyBackupProof(input.receipt,report.encrypted_files,await readFile('/etc/sosiolab/owner-enrollment-public.pem','utf8')))throw new Error('receipt_invalid');
  for(const [name,hash] of Object.entries(report.encrypted_files)){
   if(!/^sosiolab-(?:data|vault)-\d{8}\.tar\.age$/.test(name))throw new Error('filename_invalid');
   if(createHash('sha256').update(await readFile(root+input.generation+'/'+name)).digest('hex')!==hash)throw new Error('checksum');
  }
  const name=Object.keys(report.encrypted_files).find(n=>n.startsWith('sosiolab-data-'))!;
  await pool.query('UPDATE threads_operations_status SET offsite_at=clock_timestamp(),offsite_backup_at=$2,offsite_sha256=$1 WHERE backup_sha256=$1',[report.encrypted_files[name],report.created_at]);
 }else throw new Error('action_invalid');
 console.log('Metadata backup/offsite SosioLab diperbarui setelah verifikasi.');
}catch{console.error('Receipt backup belum terverifikasi. Nilai privat tidak dicetak.');process.exitCode=1;}
finally{await pool.end();}
