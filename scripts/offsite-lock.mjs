// Exclusive owner-PC sync. A crashed process leaves a lock for explicit recovery.
import {open,readFile,unlink,lstat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import process from 'node:process';
export async function offsiteLockActive(path){
 const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>512)throw new Error('offsite_lock_invalid');
 const data=JSON.parse(await readFile(path,'utf8'));if(!Number.isSafeInteger(data.pid)||data.pid<1)throw new Error('offsite_lock_invalid');
 try{process.kill(data.pid,0);return true;}catch(error){return error.code==='EPERM';}
}
export async function acquireOffsiteLock(path,waitMs=0){
 const until=Date.now()+waitMs;
 let file;
 for(;;){
  try{file=await open(path,'wx',0o600);break;}
  catch(error){
   if(error.code!=='EEXIST')throw error;
   await delay(100);
   try{if(!await offsiteLockActive(path))throw new Error('offsite_lock_stale',{cause:error});}
   catch(check){if(check.code==='ENOENT')continue;throw check;}
   if(Date.now()>=until)throw error;
   await delay(150);
  }
 }
 const nonce=randomUUID();
 try{await file.writeFile(JSON.stringify({pid:process.pid,nonce,created_at:new Date().toISOString()}));}
 catch(error){await file.close();await unlink(path);throw error;}
 await file.close();
 return async()=>{const current=JSON.parse(await readFile(path,'utf8'));if(current.nonce!==nonce)throw new Error('offsite_lock_owner_changed');await unlink(path);};
}
