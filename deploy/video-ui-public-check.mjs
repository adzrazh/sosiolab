import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import process from 'node:process';
import console from 'node:console';
import {verifyPublicRelease} from './release-public-check.mjs';

/** Read-only startup probes. Never retry a publishing request. */
export async function waitForVideoWeb(request=globalThis.fetch,pause=ms=>new Promise(r=>globalThis.setTimeout(r,ms))){
 for(let attempt=1;attempt<=30;attempt++){
  try{
   const r=await request('https://sosial.botmoni.com/health',{redirect:'manual',headers:{'Accept-Encoding':'identity'},signal:globalThis.AbortSignal.timeout(3000)});
   if(r.status===200){if((await r.json()).status==='ok')return {ready:true,attempts:attempt};}
   else await r.body?.cancel();
  }catch{/* Only the fixed health GET is retried while the new process starts. */}
  if(attempt<30)await pause(1000);
 }
 throw Error('web_readiness_timeout');
}
export async function checkVideoPublic(hashes,request=globalThis.fetch,pause){
 const startup=await waitForVideoWeb(request,pause);
 return {...await verifyPublicRelease(hashes,request),startup};
}
if(resolve(process.argv[1]??'')===fileURLToPath(import.meta.url))try{
 console.log(JSON.stringify(await checkVideoPublic(JSON.parse(await readFile(resolve('release-proof.json'),'utf8')))));
}catch(e){
 const allowed=['web_readiness_timeout','asset_path','asset_status','asset_size','asset_checksum','assets_missing','health','login','private_redirect','guest_api','public_transport_unconfirmed'];
 console.log(JSON.stringify({failed:true,code:allowed.includes(e?.message)?e.message:'public_check_unconfirmed'}));process.exitCode=1;
}
