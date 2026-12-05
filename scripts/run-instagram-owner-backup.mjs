import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..');
export function runInstagramFinalBackup(run,h){
 if(!/^[a-f0-9]{64}$/.test(h?.shell_sha256??''))throw new Error('package_invalid');
 if(run('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/finish-instagram-owner-proof.sh ${h.shell_sha256}`])!==0)return 1;
 return run(process.execPath,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])===0?0:1;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error();
 const h=JSON.parse(await readFile(resolve(root,'.local/instagram-owner-backup-hashes.json'),'utf8'));
 if(!/^[a-f0-9]{64}$/.test(h.shell_sha256)||createHash('sha256').update(await readFile(resolve(root,'deploy/finish-instagram-owner-proof.sh'))).digest('hex')!==h.shell_sha256)throw new Error();
 if(flags[0])console.log('Paket backup akhir Instagram lulus pemeriksaan lokal. Tanpa SSH/sudo/API.');
 else{console.log('Hanya pemeriksaan DB read-only lalu backup/restore46 dan salinan PC. Posting sudah Terbit/Bukti API cocok; tanpa restart, pemasangan kode, API, rekonsiliasi atau posting ulang. Masukkan sudo langsung di terminal.');process.exitCode=runInstagramFinalBackup((cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:1200000}).status,h);console.log(process.exitCode===0?'Backup akhir Instagram dan salinan PC selesai.':'Tahap backup akhir belum selesai. Jangan ulangi atau kirim log privat.');}
}catch{console.error('Paket backup akhir belum terkonfirmasi. Nilai privat tidak dicetak.');process.exitCode=1;}
