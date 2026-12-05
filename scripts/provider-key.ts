import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {LOCAL_PROVIDER_KEYRING} from '../packages/security/token-vault.js';
try{
  if(process.argv.length!==2||process.env.NODE_ENV==='production')throw new Error('local only');
  await mkdir(dirname(LOCAL_PROVIDER_KEYRING),{recursive:true,mode:0o700});
  await writeFile(LOCAL_PROVIDER_KEYRING,JSON.stringify({active_key_id:'local-v1',keys:{'local-v1':randomBytes(32).toString('base64url')}},null,2),{flag:'wx',mode:0o600});
  console.log('Keyring lokal dibuat privat di .local/keys/provider-keyring.json. Simpan terpisah dari backup DB; jangan cetak/commit isi.');
}catch{console.error('Keyring belum dibuat. Key existing tidak ditimpa; periksa prosedur lokal.');process.exitCode=1;}
