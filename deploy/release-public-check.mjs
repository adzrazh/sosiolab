import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Buffer} from 'node:buffer';
import process from 'node:process';
import console from 'node:console';
export async function verifyPublicRelease(hashes,request=globalThis.fetch){
 const origin='https://sosial.botmoni.com';let assets=0;
 async function get(path){
  for(let attempt=0;attempt<2;attempt++)try{return await request(origin+path,{redirect:'manual',headers:{'Accept-Encoding':'identity'},signal:globalThis.AbortSignal.timeout(25000)});}catch{if(attempt===1)throw Error('public_transport_unconfirmed');}
 }
 for(const [name,hash] of Object.entries(hashes))if(name.startsWith('dist/client/assets/')){
  if(!/^dist\/client\/assets\/[A-Za-z0-9_./-]+$/.test(name)||name.split('/').includes('..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('asset_path');
  const response=await get('/'+name.slice('dist/client/'.length));if(response.status!==200)throw Error('asset_status');
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>5*1024*1024)throw Error('asset_size');chunks.push(chunk);}
  if(createHash('sha256').update(Buffer.concat(chunks)).digest('hex')!==hash)throw Error('asset_checksum');assets++;
 }
 if(!assets)throw Error('assets_missing');
 const health=await get('/health');if(health.status!==200||(await health.json()).status!=='ok')throw Error('health');
 const login=await get('/login');if(login.status!==200||!login.headers.get('cache-control')?.includes('no-store'))throw Error('login');await login.body?.cancel();
 const panel=await get('/app');if(panel.status!==302||!['/login',origin+'/login'].includes(panel.headers.get('location')))throw Error('private_redirect');await panel.body?.cancel();
 const api=await get('/api/v1/me');if(api.status!==401||!api.headers.get('cache-control')?.includes('no-store'))throw Error('guest_api');await api.body?.cancel();
 return {assets,health:true,login:true,private_redirect:true,guest_api:true};
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 console.log(JSON.stringify(await verifyPublicRelease(JSON.parse(await readFile(resolve('release-proof.json'),'utf8')))));
}catch{console.error('Pemeriksaan HTTPS/aset/akses privat belum lulus. Detail privat tidak dicetak.');process.exitCode=1;}
