import {mkdir,access,writeFile,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const directory=resolve('.local/releases');
try{
 await access('dist/client/index.html');await mkdir(directory,{recursive:true,mode:0o700});
 const stamp=new Date().toISOString().replace(/[:.]/g,'-'),archive=resolve(directory,`sosiolab-${stamp}.tar.gz`);
 const args=['-czf',archive,'--exclude=.env','--exclude=.env.*','--exclude=.local','--exclude=.git','--exclude=node_modules','--exclude=*.png','--exclude=*.pub','--exclude=*.pem','--exclude=*.key','--exclude=*.log','--','apps','packages','scripts','deploy','dist/client','package.json','package-lock.json','tsconfig.json'];
 const packed=spawnSync('tar',args,{encoding:'utf8',windowsHide:true});if(packed.status!==0)throw new Error('pack_failed');
 const checksum=createHash('sha256').update(await readFile(archive)).digest('hex');
 await writeFile(`${archive}.sha256`,`${checksum}  ${archive.split(/[\\/]/).at(-1)}\n`,{flag:'wx',mode:0o600});
 console.log(`Paket lokal: ${archive}\nSHA256: ${checksum}\nBelum diunggah/deploy. Tanpa .env/.local/key/data pengguna.`);
}catch{console.error('Paket belum selesai. Periksa build dan utilitas tar; detail sensitif tidak dicetak.');process.exitCode=1;}
