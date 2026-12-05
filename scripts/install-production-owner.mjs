import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
export function runRelease(run,c,node,root){
 const ssh=['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
 for(const phase of c.resume_backup55?['resume-backup55','activate']:c.repair_backup55?['repair-backup55','activate']:c.resume_dependencies?['resume-dependencies','activate']:['prebackup','prepare','activate']){
  if(run('ssh',[...ssh,c.command+' '+phase])!==0)return false;
  if(phase!=='activate'&&run(node,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])!==0)return false;
 }
 return true;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const root=resolve(import.meta.dirname,'..'),flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw Error('flags');
 const c=JSON.parse(await readFile(resolve(root,'.local/production-release-owner.json'),'utf8'));
 for(const item of Object.values(c.files))if(createHash('sha256').update(await readFile(resolve(root,item.path))).digest('hex')!==item.sha256)throw Error('installer_hash_changed');
 if(createHash('sha256').update(await readFile(resolve(root,'.local/production-20261030-candidate.tar.gz'))).digest('hex')!==c.archive_hash)throw Error('candidate_hash_changed');
 if(flags[0])console.log('Paket produksi terverifikasi lokal. Tidak ada SSH, sudo, migrasi atau restart.');
 else{
  if(process.platform!=='win32')throw Error('owner_pc_required');
  console.log('Pembaruan UI dan worker SosioLab. Ikuti sampai selesai dan tetap di terminal.');
  console.log(c.resume_backup55?'Lanjut checkpoint LF terverifikasi: backup55 online/offsite, lalu tunggu window aman untuk aktivasi. Tidak mengulang perbaikan, dependency atau migrasi; sudo mungkin dua kali.':c.repair_backup55?'Pemulihan khusus backup55: perbaiki skrip LF, backup55/offsite, lalu aktivasi. Migrasi/dependency tidak diulang; layanan kompatibilitas tetap berjalan sampai cutover. Sudo mungkin dua kali.':c.resume_dependencies?'Resume khusus dependency: verifikasi backup52 yang sah, lanjut prepare+backup55/offsite, lalu aktifkan. Sudo mungkin diminta dua kali.':'Alur: backup52/offsite, release baru+migrasi+backup55/offsite, probe HTTPS, lalu aktifkan. Sudo mungkin diminta tiga kali.');
  console.log('Masukkan sudo VPS langsung pada prompt. Jangan kirim password atau log privat.');
  console.log('Saat pemasangan web/worker dihentikan sementara. Konten, target dan tanggal posting tidak diedit.');
  console.log('Jika ada jadwal dekat, helper menunggu dulu dengan layanan tetap berjalan (maksimum satu jam).');
  if(!runRelease((cmd,args)=>{const r=spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:cmd==='ssh'?5400000:1200000});return r.error||r.signal?1:r.status;},c,process.execPath,root))throw Error('unconfirmed');
  console.log('Pembaruan produksi selesai. Minta agen memeriksa root report, UI dan antrean.');
 }
}catch{console.error('Pembaruan produksi belum terkonfirmasi. Jangan ulang helper; beri tahu agen pesan terakhir tanpa password atau log privat.');process.exitCode=1;}
