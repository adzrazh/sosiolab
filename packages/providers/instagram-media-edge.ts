import {createHash} from 'node:crypto';

/** Transport URL stays inside the worker. No logging, browser navigation or raw errors. */
export async function verifyInstagramMediaEdge(url:string,checksum:string,request:typeof fetch=fetch):Promise<void>{
 try{
  const parsed=new URL(url);
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port||parsed.search||parsed.hash||!/^\/provider-media\/instagram\/[A-Za-z0-9_-]{43}\.(?:jpg|mp4)$/.test(parsed.pathname)||!/^[a-f0-9]{64}$/.test(checksum))throw new Error();
  const video=parsed.pathname.endsWith('.mp4'),mime=video?'video/mp4':'image/jpeg';
  const response=await request(parsed,{method:'GET',redirect:'error',signal:AbortSignal.timeout(video?15000:8000),headers:{Accept:mime},cache:'no-store'});
  const cache=response.headers.get('cf-cache-status'),age=response.headers.get('age');
  if(response.status!==200||response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!==mime||!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control')??'')||cache!==null&&!['BYPASS','DYNAMIC'].includes(cache.toUpperCase())||age!==null&&age!=='0'||!response.body)throw new Error();
  const reader=response.body.getReader(),hash=createHash('sha256');let bytes=0;
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>(video?50:5)*1024*1024)throw new Error();hash.update(part.value);}}
  finally{await reader.cancel().catch(()=>{});}
  if(bytes===0||hash.digest('hex')!==checksum)throw new Error();
 }catch{throw new Error('instagram_media_edge_unconfirmed');}
}
