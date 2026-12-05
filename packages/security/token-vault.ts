import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

export type TokenContext = {workspaceId:string;brandId:string;connectionId:string;purpose:'threads_access_token'|'instagram_access_token'|'facebook_page_access_token'} | {workspaceId:string;userId:string;purpose:'owner_totp'};
export class TokenVaultError extends Error {
  readonly code='credential_unavailable';
  constructor(){super('Credential belum dapat diverifikasi.');this.name='TokenVaultError';}
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID=/^[a-zA-Z0-9_-]{1,60}$/;
function aad(context:TokenContext,keyId:string):Buffer {
  if(context.purpose==='owner_totp'){
    if(!UUID.test(context.workspaceId)||!UUID.test(context.userId))throw new TokenVaultError();
    return Buffer.from(JSON.stringify({version:1,key_id:keyId,workspace_id:context.workspaceId,user_id:context.userId,purpose:context.purpose}));
  }
  if(!UUID.test(context.workspaceId)||!UUID.test(context.brandId)||!UUID.test(context.connectionId)||!['threads_access_token','instagram_access_token','facebook_page_access_token'].includes(context.purpose))throw new TokenVaultError();
  return Buffer.from(JSON.stringify({version:1,key_id:keyId,workspace_id:context.workspaceId,brand_id:context.brandId,connection_id:context.connectionId,purpose:context.purpose}));
}
/** Server-owned keyring. No key, ciphertext or plaintext is part of a public DTO. */
export class TokenVault {
  private readonly keys:ReadonlyMap<string,Buffer>;
  constructor(keys:ReadonlyMap<string,Buffer>,private readonly activeKeyId:string){
    if(!KEY_ID.test(activeKeyId)||!keys.has(activeKeyId)||keys.size<1||keys.size>20)throw new TokenVaultError();
    for(const [id,key] of keys)if(!KEY_ID.test(id)||!Buffer.isBuffer(key)||key.length!==32)throw new TokenVaultError();
    this.keys=new Map([...keys].map(([id,key])=>[id,Buffer.from(key)]));
  }
  seal(context:TokenContext,plaintext:string):string {
    try{
      if(typeof plaintext!=='string'||Buffer.byteLength(plaintext)<1||Buffer.byteLength(plaintext)>16384)throw new TokenVaultError();
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.keys.get(this.activeKeyId)!,iv);
      cipher.setAAD(aad(context,this.activeKeyId));
      const encrypted=Buffer.concat([cipher.update(plaintext,'utf8'),cipher.final()]);
      return ['v1',this.activeKeyId,iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.');
    }catch{throw new TokenVaultError();}
  }
  open(context:TokenContext,envelope:string):string {
    try{
      if(typeof envelope!=='string'||envelope.length>24000)throw new TokenVaultError();
      const parts=envelope.split('.');if(parts.length!==5||parts[0]!=='v1'||!KEY_ID.test(parts[1])||!parts.slice(2).every(v=>/^[A-Za-z0-9_-]+$/.test(v)))throw new TokenVaultError();
      const key=this.keys.get(parts[1]);if(!key)throw new TokenVaultError();
      const iv=Buffer.from(parts[2],'base64url'),tag=Buffer.from(parts[3],'base64url'),ciphertext=Buffer.from(parts[4],'base64url');
      if(iv.length!==12||tag.length!==16||ciphertext.length<1||ciphertext.length>16384)throw new TokenVaultError();
      const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAAD(aad(context,parts[1]));decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8');
    }catch{throw new TokenVaultError();}
  }
}
export const LOCAL_PROVIDER_KEYRING=resolve('.local/keys/provider-keyring.json');
export async function loadProviderVault(path=LOCAL_PROVIDER_KEYRING):Promise<TokenVault|undefined> {
  try{
    const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size>8192||process.platform!=='win32'&&(info.mode&0o077)!==0)throw new TokenVaultError();
    const input=JSON.parse(await readFile(path,'utf8')) as {active_key_id?:unknown;keys?:unknown};
    if(typeof input.active_key_id!=='string'||!input.keys||typeof input.keys!=='object'||Array.isArray(input.keys))throw new TokenVaultError();
    const keys=new Map<string,Buffer>();
    for(const [id,value] of Object.entries(input.keys)){
      if(typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))throw new TokenVaultError();keys.set(id,Buffer.from(value,'base64url'));
    }
    return new TokenVault(keys,input.active_key_id);
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw new TokenVaultError();}
}
