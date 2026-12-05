import type {FastifyInstance} from 'fastify';
import type {InstagramMediaFetchService} from '../../../packages/domain/instagram-media-fetch.js';

/** No issue/list endpoint. Runtime entrypoint does not configure this route yet. */
export function registerInstagramMediaFetch(app:FastifyInstance,service:InstagramMediaFetchService){
 app.get<{Params:{file:string}}>('/provider-media/instagram/:file',async(request,reply)=>{
  // Reject query/range/conditional shortcuts; callers get the exact approved bytes or one closed error.
  const file=request.params.file;
  if(request.url.includes('?')||request.headers.range!==undefined&&file.endsWith('.jpg')||!/^[A-Za-z0-9_-]{43}\.(?:jpg|mp4)$/.test(file))return reply.code(404).send({error:{code:'not_found',message:'Resource tidak tersedia.'}});
  const {bytes,mime}=await service.readMedia(file.slice(0,-4));
  if((mime==='video/mp4')!==file.endsWith('.mp4'))return reply.code(404).send({error:{code:'not_found',message:'Resource tidak tersedia.'}});
  reply.header('Content-Disposition',`inline; filename="media.${mime==='video/mp4'?'mp4':'jpg'}"`).type(mime);
  if(request.headers.range!==undefined){const match=/^bytes=(\d+)-(\d*)$/.exec(request.headers.range);if(!match)return reply.code(416).header('Content-Range',`bytes */${bytes.length}`).send();const start=Number(match[1]),end=match[2]?Number(match[2]):bytes.length-1;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=bytes.length||end>=bytes.length)return reply.code(416).header('Content-Range',`bytes */${bytes.length}`).send();return reply.code(206).header('Content-Range',`bytes ${start}-${end}/${bytes.length}`).header('Accept-Ranges','bytes').send(bytes.subarray(start,end+1));}
  return reply.send(bytes);
 });
}
