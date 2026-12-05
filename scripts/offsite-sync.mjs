// Owner PC only. Copies encrypted files; private recovery identities never leave this PC.
import {readFile,writeFile,unlink,lstat,mkdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash,createPublicKey} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {signBackupProof,verifyBackupProof} from './backup-proof.mjs';
import {validOperationsBackup,validVaultScope,backupScopeKey} from './operations-schema.mjs';
import {acquireOffsiteLock} from './offsite-lock.mjs';
import process from 'node:process';
import console from 'node:console';
const repo=resolve(import.meta.dirname,'..'),recovery=resolve(process.env.USERPROFILE??'', '.sosiolab-recovery/20261024');
const ssh=['-q','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no'];
const remote='/var/lib/sosiolab/operations-backups',receiptRoot='/home/moni/sosiolab-stage-20261023-142739/operations-receipts';
const run=(cmd,args)=>spawnSync(cmd,args,{stdio:'ignore',windowsHide:true,timeout:120000}).status===0;
const copy=(from,to)=>run('scp',[...ssh,from,to]);
const hash=async path=>{const h=createHash('sha256');for await(const bytes of createReadStream(path))h.update(bytes);return h.digest('hex');};
async function privateDir(path){
 await mkdir(path,{recursive:true});const stat=await lstat(path);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('directory_guard');
 if(process.platform==='win32'){
  const sid=spawnSync('whoami',['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true}).stdout?.match(/S-1-5-[0-9-]+/)?.[0];
  if(!sid||!run('icacls',[path,'/inheritance:r','/grant:r',`*${sid}:(OI)(CI)F`,'*S-1-5-18:(OI)(CI)F']))throw new Error('acl_guard');
 }
}
let phase='preflight';
let releaseLock;
try{
 if(process.platform!=='win32')throw new Error('owner_pc_required');
 const inbox=join(repo,'.local/vps-offsite/operations');await privateDir(inbox);
 phase='lock';releaseLock=await acquireOffsiteLock(join(inbox,'sync.lock'),process.argv.includes('--wait-lock')?60000:0);
 phase='report';const latest=join(inbox,'latest.json');if(!copy('moni@botmoni:'+remote+'/latest.json',latest))throw new Error('report_copy');
 const report=JSON.parse(await readFile(latest,'utf8'));
 if(!/^\d{8}T\d{6}Z$/.test(report.generation)||!validOperationsBackup(report)||!Number.isInteger(report.connected_accounts)||report.connected_accounts<1)throw new Error('backup_gate');
 const generation=report.generation,files=report.encrypted_files,entries=Object.entries(files??{});
 if(entries.length!==2||!entries.some(([n])=>/^sosiolab-data-\d{8}\.tar\.age$/.test(n))||!entries.some(([n])=>/^sosiolab-vault-\d{8}\.tar\.age$/.test(n)))throw new Error('archive_count');
 const dataRoot=join(inbox,generation),vaultRoot=join(recovery,'operations',generation);await privateDir(dataRoot);await privateDir(vaultRoot);
 const saved=join(dataRoot,'offsite-proof.json');
 let done=false;try{
  const proof=JSON.parse(await readFile(saved,'utf8')),key=await readFile(join(repo,'.local/owner-device-20261023/private.pem'),'utf8'),previous=JSON.parse(await readFile(join(dataRoot,'backup-report.json'),'utf8'));
  done=verifyBackupProof(proof,files,createPublicKey(key))&&backupScopeKey(previous)===backupScopeKey(report);
  for(const [name,digest] of entries){const path=join(name.startsWith('sosiolab-vault-')?vaultRoot:dataRoot,name),st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||await hash(path)!==digest)done=false;}
 }catch{done=false;}
 if(!done){
  const age=join(repo,'.local/runtime/age-v1.3.2-windows/age/age.exe');
  for(const [name,digest] of entries){
   if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))throw new Error('hash_invalid');
   const kind=name.startsWith('sosiolab-vault-')?'vault':'data',root=kind==='vault'?vaultRoot:dataRoot,target=join(root,name),plain=join(root,'restore-proof-'+kind+'.tar');
   try{
    let exists=false;try{const st=await lstat(target);if(!st.isFile()||st.isSymbolicLink())throw new Error('target_guard');exists=true;}catch(error){if(error.code!=='ENOENT')throw error;}
    phase='copy';if(!exists&&!copy('moni@botmoni:'+remote+'/'+generation+'/'+name,target))throw new Error('copy_failed');
    if(await hash(target)!==digest)throw new Error('checksum');
    phase='verify';if(!run(age,['--decrypt','-i',join(recovery,kind+'-identity.txt'),'-o',plain,target]))throw new Error('decrypt');
    const listed=spawnSync('tar',['-tf',plain],{encoding:'utf8',windowsHide:true,timeout:60000});if(listed.status!==0)throw new Error('archive');
    const names=listed.stdout.trim().split(/\r?\n/);
    if(kind==='vault'){
     if(!validVaultScope(names,report))throw new Error('vault_scope');
    }else if(!names.length||names.some(n=>n.startsWith('/')||n.split('/').includes('..')||!/^sosiolab-[\dT-]+\.(dump|manifest\.json|media)(\/|$)/.test(n)))throw new Error('data_scope');
   }finally{await unlink(plain).catch(()=>{});}
  }
  phase='sign';const receipt=signBackupProof(files,await readFile(join(repo,'.local/owner-device-20261023/private.pem'),'utf8'));
  await writeFile(saved,JSON.stringify(receipt),{mode:0o600});await writeFile(join(dataRoot,'backup-report.json'),JSON.stringify(report,null,2),{mode:0o600});
 }
 const envelope=join(dataRoot,'receipt-envelope.json');await writeFile(envelope,JSON.stringify({generation,receipt:JSON.parse(await readFile(saved,'utf8'))}),{mode:0o600});
 phase='receipt';if(!copy(envelope,'moni@botmoni:'+receiptRoot+'/'+generation+'.json'))throw new Error('receipt_copy');
 await writeFile(join(inbox,'sync-status.json'),JSON.stringify({verified:true,generation,checked_at:new Date().toISOString(),restore_tables:report.restore_tables}),{mode:0o600});
 console.log('Backup offsite SosioLab terbaru terverifikasi: checksum, dekripsi penuh, scope arsip dan receipt terkirim.');
}catch(error){
 if(phase==='lock'&&error.code==='EEXIST'&&!process.argv.includes('--wait-lock'))console.log('Sinkronisasi offsite lain sedang berjalan; pemeriksaan ini dilewati tanpa membuat receipt baru.');
 else{console.error('Sinkronisasi backup offsite SosioLab belum lulus (tahap '+phase+'). Nilai privat tidak dicetak.');process.exitCode=1;}
}finally{if(releaseLock)await releaseLock().catch(()=>{console.error('Lock offsite perlu diperiksa; nilai privat tidak dicetak.');process.exitCode=1;});}
