// Owner terminal only. --check is local checksum verification, with no SSH/sudo.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import console from 'node:console';
import process from 'node:process';
export function installUI(run,hashes){
 const keys=['installer_sha256','archive_sha256','helper_sha256','guard_sha256'];
 if(!keys.every(k=>/^[a-f0-9]{64}$/.test(hashes?.[k]??'')))throw new Error('hash');
 const command=`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/apply-ui-workspace.sh ${keys.map(k=>hashes[k]).join(' ')}`;
 const r=run('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',command]);
 return !r.error&&!r.signal&&r.status===0;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const root=resolve(import.meta.dirname,'..'),flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error('flags');
 const h=JSON.parse(await readFile(resolve(root,'.local/ui-workspace-hashes.json'),'utf8'));
 for(const [key,name] of Object.entries({archive_sha256:'.local/ui-workspace-20261027.tar.gz',installer_sha256:'deploy/apply-ui-workspace.sh',helper_sha256:'deploy/ui-workspace-files.py',guard_sha256:'deploy/ui-workspace-guard.mjs'}))if(!/^[a-f0-9]{64}$/.test(h[key])||createHash('sha256').update(await readFile(resolve(root,name))).digest('hex')!==h[key])throw new Error('hash');
 if(flags[0])console.log('Pemeriksaan launcher UI lulus. Tanpa SSH/sudo/perubahan data.');
 else{
  console.log('Pembaruan UI dan endpoint baca saja. Hanya web SosioLab direstart; jadwal dan worker Threads tetap. Masukkan sudo VPS langsung saat diminta.');
  if(!installUI((cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit'}),h))throw new Error('install_unconfirmed');
 }
}catch{console.error('Pembaruan UI belum terkonfirmasi. Jangan ulang helper atau kirim password/log privat; minta agen membaca laporan aman.');process.exitCode=1;}
