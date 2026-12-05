import {createHash} from 'node:crypto';

/** Worker-side check for the short-lived, server-issued JPEG URL before Meta can fetch it. */
export async function verifyFacebookMediaEdge(url:string,checksum:string,request:typeof fetch=fetch):Promise<void>{
 try{
  const parsed=new URL(url);
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port||parsed.search||parsed.hash||!/^\/provider-media\/facebook\/[A-Za-z0-9_-]{43}\.jpg$/.test(parsed.pathname)||!/^[a-f0-9]{64}$/.test(checksum))throw new Error();
  const response=await request(parsed,{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Accept:'image/jpeg'},cache:'no-store'});
  const cache=response.headers.get('cf-cache-status'),age=response.headers.get('age');
  if(response.status!==200||response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='image/jpeg'||!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control')??'')||cache!==null&&!['BYPASS','DYNAMIC'].includes(cache.toUpperCase())||age!==null&&age!=='0'||!response.body)throw new Error();
  const reader=response.body.getReader(),hash=createHash('sha256');let bytes=0;
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>8_000_000)throw new Error();hash.update(part.value);}}
  finally{await reader.cancel().catch(()=>{});}
  if(bytes===0||hash.digest('hex')!==checksum)throw new Error();
 }catch{throw new Error('facebook_media_edge_unconfirmed');}
}
