// Owner console only. Each failed phase stops; no automatic installation retries.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..');
export const FACEBOOK_PACKAGE_FILES={installer_sha256:'deploy/apply-facebook-connections.sh',archive_sha256:'.local/facebook-connections-20261027.tar.gz',helper_sha256:'deploy/facebook-files.py',guard_sha256:'deploy/facebook-guard.mjs',config_sha256:'deploy/facebook-oauth-files.py'};
export function installFacebook(run,hashes){
 const keys=Object.keys(FACEBOOK_PACKAGE_FILES);if(!keys.every(k=>/^[a-f0-9]{64}$/.test(hashes?.[k]??'')))throw new Error('facebook_package_invalid');
 const ssh=['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
 const command=`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/apply-facebook-connections.sh ${keys.map(k=>hashes[k]).join(' ')}`;
 if(run('ssh',[...ssh,command+' prepare'])!==0)return false;
 if(run(process.execPath,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])!==0)return false;
 return run('ssh',[...ssh,command+' activate'])===0;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error('flags');
 const hashes=JSON.parse(await readFile(resolve(root,'.local/facebook-hashes.json'),'utf8'));
 for(const [key,name] of Object.entries(FACEBOOK_PACKAGE_FILES))if(!/^[a-f0-9]{64}$/.test(hashes[key]??'')||createHash('sha256').update(await readFile(resolve(root,name))).digest('hex')!==hashes[key])throw new Error('package_checksum');
 if(flags[0])console.log('Pemeriksaan paket Facebook lulus. Tanpa SSH/sudo/secret/perubahan data.');
 else{
  if(process.platform!=='win32')throw new Error('owner_pc_required');
  console.log('Koneksi Facebook: pemasangan web/schema additive, secret privat, backup52/offsite, lalu login Page. Worker dan jadwal Threads dipertahankan.');
  console.log('Masukkan sudo VPS langsung bila diminta. App Secret SosioLab hanya melalui prompt tersembunyi, jika tidak tersedia untuk app yang sama.');
  if(!installFacebook((cmd,args)=>{const r=spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:900000});return r.error||r.signal?1:r.status;},hashes))throw new Error('installation_unconfirmed');
  console.log('Konfigurasi Facebook selesai. Agen akan memeriksa laporan dan kesiapan login Page.');
 }
}catch{console.error('Tahap Facebook belum terkonfirmasi. Jangan kirim password/secret/log privat atau mengulang helper; beri tahu agen pesan terakhir.');process.exitCode=1;}
