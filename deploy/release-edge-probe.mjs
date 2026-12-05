// Ephemeral synthetic-data server during maintenance. No real DB, token, account or provider.
import {readFile,writeFile} from 'node:fs/promises';
import {randomBytes,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import process from 'node:process';
import {setTimeout} from 'node:timers';
const [directory,video,requestedPort]=process.argv.slice(2),root=process.cwd(),require=createRequire(root+'/package.json'),port=Number(requestedPort??4310);
if(![4310,0].includes(port))throw Error('probe_port_invalid');
const sharp=require('sharp'),hash=b=>createHash('sha256').update(b).digest('hex');
globalThis.fetch=()=>{throw Error('provider_network_forbidden');};
const pool={query:()=>{throw Error('database_forbidden');}},png=await sharp({create:{width:480,height:600,channels:3,background:'#6346d8'}}).png().toBuffer(),jpeg=await sharp(png).jpeg().toBuffer(),mp4=await readFile(video);
const records={},specs=[];
for(const [provider,bytes,mime,ext] of [['instagram',jpeg,'image/jpeg','jpg'],['threads',png,'image/png','png'],['instagram',mp4,'video/mp4','mp4'],['threads',mp4,'video/mp4','mp4']]){
 const token=randomBytes(32).toString('base64url');records[token]={bytes,mime};specs.push({path:`/provider-media/${provider}/${token}.${ext}`,sha256:hash(bytes),length:bytes.length,mime,head:bytes.subarray(0,32).toString('base64')});
}
const service={readMedia:async token=>{if(!records[token])throw Error('missing');return records[token];}};
const {buildServer}=await import(pathToFileURL(root+'/apps/web/server/app.ts').href),app=await buildServer({pool,origin:'https://sosial.botmoni.com',storageRoot:directory,stagingRoot:directory,instagramMediaFetch:service,trustLoopbackProxy:port===4310});
const {registerThreadsMediaFetch}=await import(pathToFileURL(root+'/apps/web/server/threads-media-routes.ts').href);registerThreadsMediaFetch(app,service);
const uploadPath='/__release_probe/'+randomBytes(32).toString('base64url');
await app.register(async instance=>{instance.addContentTypeParser('application/octet-stream',{parseAs:'buffer'},(_r,body,done)=>done(null,body));instance.post(uploadPath,{bodyLimit:50*1024*1024},async request=>({bytes:request.body.length}));});
await app.listen({host:'127.0.0.1',port});
await writeFile(directory+'/edge-spec.json',JSON.stringify({specs,uploadPath,port:app.server.address().port}),{mode:0o600});
let closing=false;const close=()=>{if(!closing){closing=true;void app.close().then(()=>process.exit(0));}};process.on('SIGTERM',close);process.on('SIGINT',close);setTimeout(close,180000);
