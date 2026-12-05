// Owner console only: SSH never shares its hidden stdin with this process.
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';

const root=resolve(import.meta.dirname,'..');
export function configureInstagram(run,scriptHash,helperHash){
 if(![scriptHash,helperHash].every(h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h)))throw new Error('configuration_package_invalid');
 const ssh=['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
 const command='sudo /bin/bash /home/moni/sosiolab-stage-20261023-142739/configure-instagram-oauth.sh '+scriptHash+' '+helperHash;
 if(run('ssh',[...ssh,command+' prepare'])!==0)return 1;
 if(run(process.execPath,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])!==0)return 1;
 return run('ssh',[...ssh,command+' activate'])===0?0:1;
}

if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url)){
 try{
  const [scriptHash,helperHash,flag]=process.argv.slice(2);
  if(![scriptHash,helperHash].every(h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h))||flag!==undefined&&flag!=='--check')throw new Error('arguments');
  console.log('SosioLab-IG: simpan secret privat, verifikasi backup offsite PC, lalu aktifkan login IG. Publishing tetap dijeda.');
  if(flag!=='--check'){
   if(process.platform!=='win32')throw new Error('owner_pc_required');
   console.log('Password sudo mungkin diminta dua kali. Instagram App Secret hanya diminta sekali pada prompt tersembunyi.');
   const run=(cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:900000}).status;
   process.exitCode=configureInstagram(run,scriptHash,helperHash);
   console.log(process.exitCode===0?'Konfigurasi privat Instagram selesai. Agen akan memverifikasi hasilnya.':'Tahap belum selesai. Jangan kirim log privat; beri tahu agen pesan terakhir.');
  }
 }catch{console.error('Konfigurasi belum dijalankan; paket/lingkungan perlu diperiksa. Nilai privat tidak dicetak.');process.exitCode=1;}
}
