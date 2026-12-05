// Owner terminal only: SSH inherits stdin directly; credentials are never captured here.
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..');
export function runInstagramPilot(run,h){
 if(!['shell_sha256','helper_sha256','archive_sha256'].every(key=>typeof h?.[key]==='string'&&/^[a-f0-9]{64}$/.test(h[key])))throw new Error('package_invalid');
 const ssh=['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni'];
 const command=mode=>`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/instagram-pilot-owner.sh ${mode} ${h.shell_sha256} ${h.helper_sha256} ${h.archive_sha256}`;
 if(run('ssh',[...ssh,command('prepare')])!==0)return 1;
 if(run(process.execPath,[resolve(root,'scripts/offsite-sync.mjs'),'--wait-lock'])!==0)return 1;
 return run('ssh',[...ssh,command('activate')])===0?0:1;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error();
 const h=JSON.parse(await readFile(resolve(root,'.local/instagram-pilot-hashes.json'),'utf8'));
 for(const [key,path] of Object.entries({shell_sha256:'deploy/instagram-pilot-owner.sh',helper_sha256:'deploy/instagram-pilot-admin.py',archive_sha256:'.local/instagram-pilot-20261026.tar.gz'}))if(!/^[a-f0-9]{64}$/.test(h[key])||createHash('sha256').update(await readFile(resolve(root,path))).digest('hex')!==h[key])throw new Error();
 if(flags[0])console.log('Paket pilot IG lulus pemeriksaan lokal. Tidak ada SSH/sudo/jadwal.');
 else{
  console.log('Pilot TERBIT @terbitwebid: gambar/caption yang disetujui. Jadwal BARU 15 menit setelah runtime siap, dibulatkan ke menit berikutnya; ini menggantikan target 10.17 yang sudah lewat.');
  console.log('Sudo mungkin diminta dua kali. Hanya SosioLab: restart web/worker Threads, mulai unit IG tanpa enableboot, backup/restore46 dan offsite, lalu izinkan satu snapshot. BotMoni/Terbit tidak diubah.');
  process.exitCode=runInstagramPilot((cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:1200000}).status,h);
  console.log(process.exitCode===0?'Aktivasi pilot Instagram selesai. Agen akan memeriksa waktu, akun dan hasil.':'Tahap pilot belum selesai. Jangan ulang otomatis atau kirim log privat; agen perlu memeriksa laporan aman.');
 }
}catch{console.error('Paket pilot belum terkonfirmasi. Nilai privat tidak dicetak.');process.exitCode=1;}
