// Run only by the owner in their terminal. --check performs no SSH/sudo.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import console from 'node:console';
import process from 'node:process';
export function installInstagramWorker(run,h){
 if(!['installer_sha256','archive_sha256','helper_sha256'].every(key=>typeof h?.[key]==='string'&&/^[a-f0-9]{64}$/.test(h[key])))throw new Error('hash');
 const command=`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/apply-instagram-worker.sh ${h.installer_sha256} ${h.archive_sha256} ${h.helper_sha256}`;
 // Force a remote TTY even when the Windows console exposes stdin as a pipe.
 // SSH inherits the console directly; never capture password input or output.
 const r=run('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',command]);
 if(r.error)return {ok:false,reason:'ssh_start_failed'};
 if(r.signal)return {ok:false,reason:'ssh_interrupted'};
 if(r.status!==0)return {ok:false,reason:'ssh_exit',exitCode:Number.isInteger(r.status)?r.status:null};
 return {ok:true};
}

if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const root=resolve(import.meta.dirname,'..'),flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error('flags');
 const h=JSON.parse(await readFile(resolve(root,'.local/instagram-worker-hashes.json'),'utf8'));
 for(const [key,file] of Object.entries({archive_sha256:'.local/instagram-worker-20261025.tar.gz',installer_sha256:'deploy/apply-instagram-worker.sh',helper_sha256:'deploy/instagram-worker-files.py'}))if(!/^[a-f0-9]{64}$/.test(h[key])||createHash('sha256').update(await readFile(resolve(root,file))).digest('hex')!==h[key])throw new Error('hash');
 if(flags[0])console.log('Pemeriksaan launcher lulus. Tidak ada SSH atau sudo.');
 else{
  console.log('Pemasangan source IG/backup46; publisher IG tetap mati. Masukkan sudo VPS langsung saat diminta. Tidak perlu App Secret atau OTP.');
  const r=installInstagramWorker((cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit'}),h);
  if(!r.ok){console.error(`Kode pemeriksaan terminal: ${r.reason}${r.exitCode==null?'':` (${r.exitCode})`}.`);throw new Error('install_unconfirmed');}
 }
}catch{console.error('Tahap belum selesai. Jangan kirim password/log privat; laporkan pesan terakhir untuk pemeriksaan laporan aman.');process.exitCode=1;}
