import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {terminalSecret} from './terminal-secret.js';

type Update = {update_id?:number;message?:{date?:number;text?:string;from?:{id?:number;is_bot?:boolean};chat?:{id?:number;type?:string}}};
export function matchingPrivateChat(updates:Update[],command:string,started:number):string|null{
 const ids=new Set<string>();
 for(const update of updates){
  const m=update.message,id=m?.chat?.id;
  if(m?.text===command&&typeof m.date==='number'&&m.date>=started&&m.date<=Math.floor(Date.now()/1000)+30&&m.chat?.type==='private'&&typeof id==='number'&&Number.isSafeInteger(id)&&id>0&&m.from?.id===id&&m.from?.is_bot===false)ids.add(String(id));
 }
 if(ids.size>1)throw new Error('ambiguous_private_chat');
 return ids.values().next().value??null;
}
export async function telegramSetupRequest(token:string,method:'getMe'|'getUpdates',body:Record<string,unknown>,transport:typeof fetch=fetch):Promise<unknown>{
 try{
  if(!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token))return null;
  const response=await transport(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok){await response.body?.cancel();return null;}
  const reader=response.body?.getReader();if(!reader)return null;const chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>65536){await reader.cancel();return null;}chunks.push(part.value);}}finally{reader.releaseLock();}
  const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));return result.ok===true?result.result:null;
 }catch{return null;}
}
async function main(){
 console.log('Temukan Chat ID untuk bot BARU khusus SosioLab. Token tidak disimpan atau dicetak.');
 const token=await terminalSecret('Tempel token dari BotFather lalu Enter (tersembunyi): ');
 const bot=await telegramSetupRequest(token,'getMe',{}) as {is_bot?:boolean;username?:string}|null;
 if(bot?.is_bot!==true||!bot.username||!/^\w{5,32}$/.test(bot.username))throw new Error('bot_unavailable');
 const command=`/start sosiolab_${randomBytes(12).toString('hex')}`,started=Math.floor(Date.now()/1000);
 console.log(`Buka chat pribadi @${bot.username} dari akun Telegram milikmu.`);
 console.log(`Kirim pesan ini persis di chat bot tersebut:\n${command}\nMenunggu maksimal 3 menit...`);
 const deadline=Date.now()+180000;let offset:number|undefined;
 while(Date.now()<deadline){
  const updates=await telegramSetupRequest(token,'getUpdates',{timeout:0,limit:100,allowed_updates:['message'],...(offset===undefined?{}:{offset})});
  if(!Array.isArray(updates)||updates.some(u=>!u||!Number.isSafeInteger(u.update_id)||u.update_id<0))throw new Error('updates_unavailable');
  const id=matchingPrivateChat(updates,command,started);
  if(id){console.log(`Chat ID milikmu: ${id}\nSimpan angka ini untuk prompt Chat ID pemasangan VPS. Jangan kirim token ke chat Codex.`);return;}
  if(updates.length)offset=Math.max(...updates.map(u=>u.update_id))+1;
  await delay(2000);
 }
 throw new Error('pairing_timeout');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(()=>{console.error('Chat ID belum ditemukan. Gunakan token bot baru khusus SosioLab dan pesan yang ditampilkan; token/detail HTTP tidak dicetak.');process.exitCode=1;});
}
