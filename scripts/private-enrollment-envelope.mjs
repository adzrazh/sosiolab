import {randomBytes,createCipheriv,createDecipheriv,publicEncrypt,privateDecrypt,constants} from 'node:crypto';
import {Buffer} from 'node:buffer';
const purpose=Buffer.from('sosiolab-owner-enrollment-v1');
const fail=()=>new Error('private_enrollment_invalid');
export function sealEnrollment(bytes,publicKey){
 if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>8192)throw fail();
 const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(purpose);
 const data=Buffer.concat([cipher.update(bytes),cipher.final()]);
 const wrapped=publicEncrypt({key:publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256',oaepLabel:purpose},key);
 return {version:1,wrapped:wrapped.toString('base64url'),iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),data:data.toString('base64url')};
}
export function openEnrollment(envelope,privateKey){
 try{
  if(!envelope||envelope.version!==1)throw fail();
  for(const field of ['wrapped','iv','tag','data'])if(typeof envelope[field]!=='string'||!envelope[field]||envelope[field].length>12000||!/^[A-Za-z0-9_-]+$/.test(envelope[field]))throw fail();
  const iv=Buffer.from(envelope.iv,'base64url'),tag=Buffer.from(envelope.tag,'base64url'),wrapped=Buffer.from(envelope.wrapped,'base64url'),data=Buffer.from(envelope.data,'base64url');
  if(iv.length!==12||tag.length!==16||data.length>8192||wrapped.length<256||wrapped.length>512)throw fail();
  const key=privateDecrypt({key:privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256',oaepLabel:purpose},wrapped);
  if(key.length!==32)throw fail();
  const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAAD(purpose);decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data),decipher.final()]);
 }catch{throw fail();}
}
