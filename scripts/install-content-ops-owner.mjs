import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
let phase='package_verification';
try{
 const root=resolve(import.meta.dirname,'..'),args=process.argv.slice(2);
 if(args.length>1||args.some(a=>a!=='--check'))throw Error('flags');
 let completed;try{completed=JSON.parse(await readFile(resolve(root,'.local/content-ops-completed.json'),'utf8'));}catch{/* No verified local completion yet. */}
 if(completed?.verified){console.log('Pembaruan koneksi dan pengelolaan konten sudah aktif dan terverifikasi. Tidak ada SSH, sudo atau pemasangan ulang.');process.exit(0);}
 const c=JSON.parse(await readFile(resolve(root,'.local/content-ops-owner.json'),'utf8')),hash=d=>createHash('sha256').update(d).digest('hex');
 for(const item of Object.values(c.files))if(hash(await readFile(resolve(root,item.path)))!==item.sha256)throw Error('helper_changed');
 if(hash(await readFile(resolve(root,c.archive)))!==c.archive_sha256)throw Error('candidate_changed');
 if(args.length)console.log('Paket koneksi dan pengelolaan konten terverifikasi lokal. Tidak ada SSH, sudo atau pemasangan.');
 else{
  if(process.platform!=='win32')throw Error('owner_pc_required');
  console.log('Memperbaiki pemeriksaan rilis backup, lalu memasang koneksi ringkas dan tombol batal/hapus.');
  console.log('Skrip operasi dan web diperbarui. Worker tetap berjalan; isi, jadwal dan jeda manual dipertahankan.');
  console.log('Pemeriksaan menunggu web siap sebelum memverifikasi seluruh aset. Jadwal otomatis tetap aktif.');
  console.log('Masukkan sudo langsung di terminal satu kali. Jika galat, jangan ulang helper.');
  phase='server_installation';
  const r=spawnSync('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',c.command],{cwd:root,stdio:'inherit',windowsHide:true,timeout:1500000});
  if(r.error||r.signal||r.status!==0)throw Error('unconfirmed');
  phase='offsite_sync';
  const offsite=spawnSync(process.execPath,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'],{cwd:root,stdio:'inherit',windowsHide:true,timeout:1200000});
  if(offsite.error||offsite.signal||offsite.status!==0)throw Error('offsite_unconfirmed');
  console.log('Pemasangan selesai. Minta agen memverifikasi laporan dan aset web.');
 }
}catch{console.error('Pembaruan belum terkonfirmasi (tahap '+phase+'). Jangan ulang helper; beri tahu agen pesan terakhir tanpa password atau log privat.');process.exitCode=1;}
