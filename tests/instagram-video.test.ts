import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {inspectInstagramVideo} from '../packages/providers/instagram-video.js';
const exec=promisify(execFile),require=createRequire(import.meta.url);
test('real MP4 probe accepts AAC48k audio and refuses wrong sample rate, landscape and non-faststart bytes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sosiolab-video-test-')),cleanupTarget=resolve(dir);assert.ok(cleanupTarget.startsWith(resolve(join(tmpdir(),'sosiolab-video-test-'))),'Invalid scratch cleanup');try{
  for(const kind of ['valid','sample','landscape','slow']){
   const path=join(dir,kind+'.mp4');await exec(require('ffmpeg-static') as string,['-v','error','-f','lavfi','-i',`color=c=purple:s=${kind==='landscape'?'640x360':'360x640'}:r=30`,'-f','lavfi','-i',`sine=frequency=440:sample_rate=${kind==='sample'?44100:48000}`,'-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-b:a','96k','-ac','2',...kind==='slow'?[]:['-movflags','+faststart'],'-y',path],{timeout:20000,maxBuffer:65536,windowsHide:true});
   const bytes=await readFile(path);if(kind==='valid'){const result=await inspectInstagramVideo(bytes);assert.equal(result.video.audio,'aac');assert.equal(result.width,360);assert.ok(result.video.duration>=3);}else await assert.rejects(inspectInstagramVideo(bytes));
  }
 }finally{await rm(cleanupTarget,{recursive:true,force:true});}
});

test('an embedded JPEG is metadata, while a second timed track and over-limit audio remain invalid',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'sosiolab-video-test-'));
 const cleanupTarget=resolve(folder);
 assert.ok(cleanupTarget.startsWith(resolve(join(tmpdir(),'sosiolab-video-test-'))),'Invalid scratch cleanup');
 const ffmpeg=require('ffmpeg-static') as string;
 const options={timeout:20000,maxBuffer:65536,windowsHide:true};
 const clean=join(folder,'clean.mp4'),cover=join(folder,'cover.jpg');
 try{
  await exec(ffmpeg,['-v','error','-f','lavfi','-i','color=c=purple:s=360x640:r=30','-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','3.2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-b:a','96k','-movflags','+faststart',clean],options);
  await exec(ffmpeg,['-v','error','-f','lavfi','-i','color=c=black:s=360x640','-frames:v','1','-update','1',cover],options);
  const withCover=join(folder,'with-cover.mp4');
  await exec(ffmpeg,['-v','error','-i',clean,'-i',cover,'-map','0','-map','1:v:0','-c','copy','-disposition:v:1','attached_pic','-movflags','+faststart',withCover],options);
  assert.deepEqual(await inspectInstagramVideo(await readFile(withCover)),await inspectInstagramVideo(await readFile(clean)));
  const twoTracks=join(folder,'two-tracks.mp4');
  await exec(ffmpeg,['-v','error','-i',clean,'-map','0','-map','0:v:0','-c','copy','-movflags','+faststart',twoTracks],options);
  await assert.rejects(inspectInstagramVideo(await readFile(twoTracks)),/satu track video/);
  const loud=join(folder,'high-bitrate.mp4');
  await exec(ffmpeg,['-v','error','-i',withCover,'-f','lavfi','-i','anoisesrc=color=white:r=48000:a=.25','-map','0:v','-map','1:a','-c:v','copy','-c:a','aac','-ac','2','-b:a','224k','-t','3.2','-disposition:v:1','attached_pic','-movflags','+faststart',loud],options);
  await assert.rejects(inspectInstagramVideo(await readFile(loud)),/Batas audio Reel adalah 128 kbps/);
 }finally{await rm(cleanupTarget,{recursive:true,force:true});}
});
