import {config} from 'dotenv';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
config({quiet:true});
try{
 const path=process.env.SOSIOLAB_PROVIDER_KEYRING_FILE;
 if(process.argv.length!==2||process.env.NODE_ENV!=='production'||!path||!isAbsolute(path))throw new Error('configuration_required');
 await mkdir(dirname(path),{recursive:true,mode:0o700});
 await writeFile(path,JSON.stringify({active_key_id:'production-v1',keys:{'production-v1':randomBytes(32).toString('base64url')}},null,2),{flag:'wx',mode:0o600});
 console.log('Keyring produksi privat dibuat. Simpan salinan melalui kanal terpisah dari DB/media; key tidak dicetak.');
}catch{console.error('Keyring belum dibuat. Konfigurasi/izin tidak sesuai atau file sudah ada; file existing tidak ditimpa.');process.exitCode=1;}
