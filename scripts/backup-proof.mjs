import {Buffer} from 'node:buffer';
import {sign,verify,constants} from 'node:crypto';
const prefix=Buffer.from('SosioLab offsite backup receipt v1\n');
function normalized(files){
 if(!files||typeof files!=='object'||Object.keys(files).length!==2)throw new Error('backup_proof_invalid');
 const entries=Object.entries(files).sort();
 if(!entries.some(([n])=>n.startsWith('sosiolab-data-'))||!entries.some(([n])=>n.startsWith('sosiolab-vault-')))throw new Error('backup_proof_invalid');
 for(const [name,hash] of entries)if(!/^sosiolab-(?:data|vault)-\d{8}\.tar\.age$/.test(name)||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))throw new Error('backup_proof_invalid');
 return Object.fromEntries(entries);
}
export function signBackupProof(files,privateKey){
 const payload=JSON.stringify({kind:'sosiolab_offsite_v1',files:normalized(files)});
 const signature=sign('sha256',Buffer.concat([prefix,Buffer.from(payload)]),{key:privateKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64url');
 return {payload,signature};
}
export function verifyBackupProof(receipt,expected,publicKey){
 try{
  if(!receipt||typeof receipt.payload!=='string'||receipt.payload.length>4096||typeof receipt.signature!=='string'||!/^[-A-Za-z0-9_]{256,1024}$/.test(receipt.signature))return false;
  if(!verify('sha256',Buffer.concat([prefix,Buffer.from(receipt.payload)]),{key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(receipt.signature,'base64url')))return false;
  const decoded=JSON.parse(receipt.payload);
  return decoded.kind==='sosiolab_offsite_v1'&&JSON.stringify(normalized(decoded.files))===JSON.stringify(normalized(expected));
 }catch{return false;}
}
