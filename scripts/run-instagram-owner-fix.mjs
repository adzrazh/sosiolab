import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..');
export function runInstagramOwnerFix(run,h){
 if(!['shell_sha256','scheduler_sha256','cli_sha256'].every(k=>typeof h?.[k]==='string'&&/^[a-f0-9]{64}$/.test(h[k])))throw new Error('package_invalid');
 const command=`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/fix-instagram-owner-proof.sh ${h.shell_sha256} ${h.scheduler_sha256} ${h.cli_sha256}`;
 if(run('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',command])!==0)return 1;
 return run(process.execPath,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])===0?0:1;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error();
 const h=JSON.parse(await readFile(resolve(root,'.local/instagram-owner-fix-hashes.json'),'utf8'));
 for(const [key,name] of Object.entries({shell_sha256:'deploy/fix-instagram-owner-proof.sh',scheduler_sha256:'packages/domain/scheduler.ts',cli_sha256:'scripts/reconcile-instagram-pilot.mjs'}))if(!/^[a-f0-9]{64}$/.test(h[key])||createHash('sha256').update(await readFile(resolve(root,name))).digest('hex')!==h[key])throw new Error();
 if(flags[0])console.log('Paket perbaikan bukti IG lulus pemeriksaan lokal. Tanpa SSH/sudo/API.');
 else{console.log('Perbaikan satu berkas SosioLab dan bukti posting Terbit yang sudah ada; restart hanya web/worker IG, backup/restore46 dan salinan PC. Semua akun dijeda, tanpa posting ulang/refresh/OAuth. Masukkan sudo langsung di terminal.');process.exitCode=runInstagramOwnerFix((cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:1200000}).status,h);console.log(process.exitCode===0?'Perbaikan bukti Instagram dan salinan PC selesai.':'Tahap perbaikan bukti belum selesai. Jangan ulangi atau kirim log privat.');}
}catch{console.error('Paket perbaikan belum terkonfirmasi. Nilai privat tidak dicetak.');process.exitCode=1;}
