import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import process from 'node:process';
import console from 'node:console';
try{
 const root=resolve(import.meta.dirname,'..'),flags=process.argv.slice(2);if(flags.length>1||flags.some(f=>f!=='--check'))throw Error('flags');
 const c=JSON.parse(await readFile(resolve(root,'.local/production-preflight-owner.json'),'utf8'));
 for(const [n,h] of Object.entries(c.files))if(createHash('sha256').update(await readFile(resolve(root,'deploy',n))).digest('hex')!==h)throw Error('hash');
 if(flags[0])console.log('Paket audit baca-saja siap. Tidak menghubungi SSH atau mengubah produksi.');
 else{
  console.log('Audit database produksi baca-saja. Masukkan sudo VPS langsung bila diminta; jangan kirim password atau log privat.');
  const r=spawnSync('ssh',['-tt','-l','moni','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','botmoni',c.command],{cwd:root,stdio:'inherit',timeout:180000});
  if(r.status!==0)throw Error('unconfirmed');
 }
}catch{console.error('Audit produksi belum terkonfirmasi. Jangan ulang otomatis; beri tahu agen pesan terakhir tanpa password atau log privat.');process.exitCode=1;}
