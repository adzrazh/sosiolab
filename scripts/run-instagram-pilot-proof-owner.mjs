import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..');
export function runInstagramProof(run,h){
 if(!['shell_sha256','source_sha256'].every(k=>typeof h?.[k]==='string'&&/^[a-f0-9]{64}$/.test(h[k])))throw new Error('package_invalid');
 return run('ssh',['-tt','-l','moni','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=10','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','RemoteCommand=none','botmoni',`sudo -- /bin/bash /home/moni/sosiolab-stage-20261023-142739/probe-instagram-pilot.sh ${h.shell_sha256} ${h.source_sha256}`])===0?0:1;
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 const flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw new Error();
 const h=JSON.parse(await readFile(resolve(root,'.local/instagram-pilot-proof-hashes.json'),'utf8'));
 for(const [key,name] of Object.entries({shell_sha256:'deploy/probe-instagram-pilot.sh',source_sha256:'scripts/instagram-pilot-proof.mjs'}))if(!/^[a-f0-9]{64}$/.test(h[key])||createHash('sha256').update(await readFile(resolve(root,name))).digest('hex')!==h[key])throw new Error();
 if(flags[0])console.log('Paket diagnosis Instagram lulus pemeriksaan lokal. Tanpa SSH/sudo/API.');
 else{console.log('Baca maksimal dua GET posting pilot yang sudah ada. Tidak posting, refresh, restart atau mengubah kontrol. Masukkan sudo langsung di terminal.');process.exitCode=runInstagramProof((cmd,args)=>spawnSync(cmd,args,{cwd:root,stdio:'inherit',timeout:180000}).status,h);}
}catch{console.error('Paket diagnosis belum terkonfirmasi. Nilai privat tidak dicetak.');process.exitCode=1;}
