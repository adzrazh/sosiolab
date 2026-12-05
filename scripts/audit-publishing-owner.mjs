// Owner PC only; --check validates local artifacts without SSH or sudo.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
try{
 const root=resolve(import.meta.dirname,'..'),flags=process.argv.slice(2);
 if(flags.length>1||flags.some(f=>f!=='--check'))throw Error('flags');
 const c=JSON.parse(await readFile(resolve(root,'.local/scheduled-publishing-audit-owner.json'),'utf8'));
 const script=c.script??'scripts/audit-scheduled-publishing.mjs';
 if(!['scripts/audit-scheduled-publishing.mjs','scripts/audit-scheduled-publishing-native.mjs'].includes(script)||createHash('sha256').update(await readFile(resolve(root,script))).digest('hex')!==c.sha256)throw Error('audit_changed');
 if(flags.length)console.log('Audit baca-saja terverifikasi lokal. Tidak ada SSH, sudo atau perubahan produksi.');
 else{
  console.log('Memeriksa jeda, izin dan hasil jadwal BotMoni. Tidak mengubah akun, jadwal, backup, layanan atau posting.');
  console.log('Masukkan sudo VPS langsung di terminal. Jangan kirim password atau log privat ke chat.');
  const r=spawnSync('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',c.command],{cwd:root,stdio:'inherit',windowsHide:true,timeout:120000});
  if(r.status!==0||r.error||r.signal)throw Error('unconfirmed');
  console.log('Laporan audit tersimpan. Beri tahu agen agar membaca hasil dan kategori aman. Tidak ada posting atau persetujuan baru dibuat.');
 }
}catch{console.error('Audit belum terkonfirmasi. Jangan ulang helper; beri tahu agen pesan terakhir tanpa password.');process.exitCode=1;}
