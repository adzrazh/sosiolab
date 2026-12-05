import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
export const MAX_VIDEO_BYTES=50*1024*1024;
export interface VideoMetadata {duration:number;fps:number;codec:'h264';audio:'aac'|null;audio_bitrate?:number}
const exec=promisify(execFile),require=createRequire(import.meta.url);
export const MAX_SHARED_VIDEO_AUDIO_BITRATE=128_000;
export class VideoValidationError extends Error {
 constructor(message:string,readonly unavailable=false){super(message);}
}

function validateMp4(bytes:Buffer){
 const invalid=()=>new VideoValidationError('Isi file harus berupa MP4 yang valid.');
 if(!Buffer.isBuffer(bytes)||bytes.length<16||bytes.length>MAX_VIDEO_BYTES||bytes.subarray(4,8).toString('ascii')!=='ftyp')throw invalid();
 let moov=-1,mdat=-1;
 for(let offset=0;offset<bytes.length;){
  if(offset+8>bytes.length)throw invalid();
  const size=bytes.readUInt32BE(offset),type=bytes.subarray(offset+4,offset+8).toString('ascii');
  if(size<8||offset+size>bytes.length)throw invalid();
  if(type==='moov')moov=offset;
  if(type==='mdat'&&mdat<0)mdat=offset;
  offset+=size;
 }
 if(moov<0||mdat<0)throw invalid();
 if(moov>mdat)throw new VideoValidationError('MP4 belum memakai fast start. Ekspor ulang dengan opsi fast start.');
}

type ProbeStream=Record<string,unknown>&{disposition?:{attached_pic?:number}};
function inspectStreams(data:{streams?:ProbeStream[];format?:{duration?:unknown;bit_rate?:unknown}},facebookReel:boolean){
 const {streams}=data;
 if(!Array.isArray(streams)||streams.some(stream=>!stream||typeof stream!=='object'))throw new VideoValidationError('Track MP4 tidak dapat dibaca.');
 const covers=streams.filter(stream=>stream.disposition?.attached_pic===1);
 const tracks=streams.filter(stream=>stream.disposition?.attached_pic!==1);
 const videos=tracks.filter(stream=>stream.codec_type==='video'),audio=tracks.filter(stream=>stream.codec_type==='audio');
 if(covers.length>1||covers.some(cover=>cover.codec_type!=='video'||!['mjpeg','png'].includes(String(cover.codec_name)))||
    videos.length!==1||audio.length>1||tracks.length!==videos.length+audio.length){
  throw new VideoValidationError('MP4 harus berisi satu track video, maksimal satu track audio, dan maksimal satu sampul JPEG atau PNG.');
 }
 const v=videos[0],a=audio[0],width=Number(v.width),height=Number(v.height);
 const duration=Number(data.format?.duration),rate=String(v.avg_frame_rate).split('/').map(Number),fps=rate[0]/rate[1],bitrate=Number(data.format?.bit_rate);
 if(v.codec_name!=='h264'||v.pix_fmt!=='yuv420p')throw new VideoValidationError('Track video harus H.264 dengan format piksel yuv420p.');
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<320||width>1920||height<320||height>3840||Math.abs(width/height-9/16)>.01||
    Array.isArray(v.side_data_list)&&(v.side_data_list as Record<string,unknown>[]).some(s=>Number(s.rotation??0)!==0)){
  throw new VideoValidationError('Video harus vertikal 9:16 tanpa metadata rotasi, dengan lebar 320–1920 piksel.');
 }
 if(!Number.isFinite(duration)||duration<3||duration>900)throw new VideoValidationError('Durasi video harus 3–900 detik.');
 if(!Number.isFinite(fps)||fps<23||fps>60)throw new VideoValidationError('Frame rate video harus 23–60 fps.');
 if(!Number.isFinite(bitrate)||bitrate<=0||bitrate>25000000)throw new VideoValidationError('Bitrate file MP4 harus terbaca dan maksimal 25 Mbps.');
 let bitrateForFacebook:number|undefined;
 if(a){
  if(a.codec_name!=='aac'||Number(a.sample_rate)!==48000||![1,2].includes(Number(a.channels)))throw new VideoValidationError('Audio harus AAC 48 kHz dengan satu atau dua kanal.');
  const audioBitrate=Number(a.bit_rate);
  if(!Number.isFinite(audioBitrate)||audioBitrate<=0)throw new VideoValidationError('Bitrate audio tidak dapat dibaca.');
  if(facebookReel){
   if(a.profile!=='LC'||Number(a.channels)!==2||audioBitrate<128_000)throw new VideoValidationError('Audio Reel Facebook harus AAC-LC stereo, 48 kHz, minimal 128 kbps.');
   bitrateForFacebook=audioBitrate;
  }else if(audioBitrate>MAX_SHARED_VIDEO_AUDIO_BITRATE){
   throw new VideoValidationError(`Audio sekitar ${Math.round(audioBitrate/1000)} kbps. Batas audio Reel adalah 128 kbps.`);
  }
 }
 const video:VideoMetadata={duration,fps,codec:'h264',audio:a?'aac':null,...bitrateForFacebook===undefined?{}:{audio_bitrate:bitrateForFacebook}};
 return {width,height,video};
}
/** Private local MP4 input only. No shell, URLs, external data references or raw probe errors. */
async function inspectVideo(bytes:Buffer,facebookReel:boolean):Promise<{width:number;height:number;video:VideoMetadata}>{
 validateMp4(bytes);
 const folder=await mkdtemp(join(tmpdir(),'sosiolab-video-')).catch(()=>{throw new VideoValidationError('Pemeriksaan video sedang tidak tersedia. Coba lagi.',true);});
 const path=join(folder,'input.mp4');
 try{
  const binary=await writeFile(path,bytes,{mode:0o600,flag:'wx'})
   .then(()=>(require('ffprobe-static') as {path:string}).path)
   .catch(()=>{throw new VideoValidationError('Pemeriksaan video sedang tidak tersedia. Coba lagi.',true);});
  try{
   const result=await exec(binary,['-v','error','-protocol_whitelist','file','-enable_drefs','0','-show_streams','-show_format','-of','json',path],{timeout:15000,maxBuffer:65536,windowsHide:true});
   return inspectStreams(JSON.parse(result.stdout),facebookReel);
  }catch(error){
   if(error instanceof VideoValidationError)throw error;
   if(error instanceof Error&&'code'in error&&['ENOENT','EACCES','EPERM'].includes(String(error.code)))throw new VideoValidationError('Pemeriksaan video sedang tidak tersedia. Coba lagi.',true);
   throw new VideoValidationError('Pemeriksaan MP4 gagal membaca track video dan audio.');
  }
 }finally{await unlink(path).catch(()=>{});await rmdir(folder).catch(()=>{});}
}

export function inspectInstagramVideo(bytes:Buffer){return inspectVideo(bytes,false);}
export function inspectFacebookReelVideo(bytes:Buffer){return inspectVideo(bytes,true);}
