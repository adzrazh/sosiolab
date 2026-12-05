// Uses the exact worker edge verifiers against synthetic media; never a Meta endpoint.
import {readFile} from 'node:fs/promises';
import {pathToFileURL,URL} from 'node:url';
import {Buffer} from 'node:buffer';
import process from 'node:process';
import console from 'node:console';
const [directory,fixturePort]=process.argv.slice(2),root=process.cwd();
const spec=JSON.parse(await readFile(directory+'/edge-spec.json','utf8'));
const {verifyInstagramMediaEdge}=await import(pathToFileURL(root+'/packages/providers/instagram-media-edge.ts').href);
const {verifyThreadsMediaEdge}=await import(pathToFileURL(root+'/packages/providers/threads-media-edge.ts').href);
const request=fixturePort?async(url,options)=>{
 const port=Number(fixturePort);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('fixture_port');
 return globalThis.fetch('http://127.0.0.1:'+port+new URL(url).pathname,{...options,headers:{...options?.headers,Host:'sosial.botmoni.com'}});
}:globalThis.fetch;
for(const item of spec.specs){
 const url='https://sosial.botmoni.com'+item.path;
 const verify=item.path.startsWith('/provider-media/instagram/')?verifyInstagramMediaEdge:verifyThreadsMediaEdge;
 await verify(url,item.sha256,request);
 if(item.mime==='video/mp4'){
  const r=await request(url,{headers:{Range:'bytes=0-31',Accept:'video/mp4'},cache:'no-store',redirect:'error',signal:globalThis.AbortSignal.timeout(20000)});
  const cache=r.headers.get('cf-cache-status'),age=r.headers.get('age');
  if(r.status!==206||r.headers.get('content-range')!=='bytes 0-31/'+item.length||!r.headers.get('cache-control')?.includes('no-store')||cache!==null&&!['DYNAMIC','BYPASS'].includes(cache.toUpperCase())||age!==null&&age!=='0'||!Buffer.from(await r.arrayBuffer()).equals(Buffer.from(item.head,'base64')))throw Error('range_unconfirmed');
 }
}
if(!/^\/__release_probe\/[A-Za-z0-9_-]{43}$/.test(spec.uploadPath))throw Error('upload_probe_path');
const r=await request('https://sosial.botmoni.com'+spec.uploadPath,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.alloc(49*1024*1024,120),redirect:'error',signal:globalThis.AbortSignal.timeout(70000)});
if(r.status!==200||(await r.json()).bytes!==49*1024*1024)throw Error('upload49m_unconfirmed');
console.log(JSON.stringify({worker_edge_verifiers:true,mp4_range:true,upload49m:true}));
