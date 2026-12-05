import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
export function runScheduledRelease(run,c,node,root){
 const ssh=['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
 for(const phase of ['prepare','migrate','activate']){
  if(run('ssh',[...ssh,c.command+' '+phase])!==0)return false;
  if(phase!=='activate'&&run(node,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])!==0)return false;
 }
 return true;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const root=resolve(import.meta.dirname,'..'),flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw Error('flags');
 let completed;try{completed=JSON.parse(await readFile(resolve(root,'.local/scheduled-release-completed.json'),'utf8'));}catch{/* No completed local receipt yet. */}
 if(completed?.verified){console.log('Jadwal otomatis sudah aktif dan terverifikasi. Tidak ada SSH, sudo atau pemasangan ulang.');process.exit(0);}
 const c=JSON.parse(await readFile(resolve(root,'.local/scheduled-release-owner.json'),'utf8'));
 const hash=data=>createHash('sha256').update(data).digest('hex');
 for(const item of Object.values(c.files))if(hash(await readFile(resolve(root,item.path)))!==item.sha256)throw Error('helper_changed');
 if(hash(await readFile(resolve(root,c.archive)))!==c.archive_sha256)throw Error('candidate_changed');
 if(flags.length)console.log('Paket jadwal otomatis terverifikasi lokal. Tidak ada SSH, sudo atau pemasangan.');
 else{
  if(process.platform!=='win32')throw Error('owner_pc_required');
  console.log('Memasang aturan Jadwalkan = setujui posting otomatis. Ikuti terminal sampai selesai.');
  console.log('Backup/offsite019 → migrasi020 dan backup/offsite55 → aktivasi web, worker dan maintenance. Sudo mungkin tiga kali.');
  console.log('Jadwal/akun/isi dan jeda manual dipertahankan. Posting yang terlewat atau terblokir tidak dikirim ulang.');
  console.log('Masukkan sudo langsung di terminal. Jika ada galat, berhenti dan beri tahu agen pesan terakhir.');
  if(!runScheduledRelease((cmd,args)=>{const r=spawnSync(cmd,args,{cwd:root,stdio:'inherit',windowsHide:true,timeout:cmd==='ssh'?1500000:1200000});return r.error||r.signal?1:r.status;},c,process.execPath,root))throw Error('unconfirmed');
  console.log('Pemasangan selesai. Minta agen memverifikasi laporan root, antrean dan mode otomatis.');
 }
}catch{console.error('Pemasangan belum terkonfirmasi. Jangan ulang helper; beri tahu agen pesan terakhir tanpa password atau log privat.');process.exitCode=1;}
