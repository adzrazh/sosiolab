import {writeFile,lstat} from 'node:fs/promises';
import {terminalSecret} from './terminal-secret.js';
import {telegramAlertSender} from '../packages/providers/operation-notification.js';
import {createPool} from '../packages/database/index.js';
import {runtimeConfig,runtimeServices,productionAuthGate} from '../apps/web/server/runtime-config.js';
import {ConnectionService} from '../packages/domain/connections.js';
import {ThreadsMaintenance} from '../apps/worker/threads-maintenance.js';
const pool=createPool();
try{
 if(!process.stdin.isTTY||!runtimeConfig().production)throw new Error('interactive_required');
 const path='/etc/sosiolab/keys/operation-notification.json';
 let exists=false;try{await lstat(path);exists=true;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}if(exists)throw new Error('already_configured');
 console.log('Notifikasi khusus SosioLab. Jangan memakai token/kunci BotMoni atau mengirimnya ke chat.');
 const token=await terminalSecret('Token bot Telegram SosioLab (tersembunyi): '),chatId=await terminalSecret('Chat ID tujuan milikmu (tersembunyi): ');
 const send=telegramAlertSender({token,chatId}),services=await runtimeServices(runtimeConfig());await productionAuthGate(pool,services.vault,true);
 if(!services.threadsOAuth||!services.vault)throw new Error('runtime_incomplete');
 const rows=(await pool.query('SELECT workspace_id AS id FROM installation_administrators')).rows;if(rows.length!==1)throw new Error('workspace_invalid');
 const maintenance=new ThreadsMaintenance(pool,new ConnectionService(pool,services.vault,{mode:'live',liveGateway:services.threadsOAuth.gateway}),send);
 if(!await maintenance.test(rows[0].id))throw new Error('test_failed');
 await writeFile(path,JSON.stringify({kind:'telegram',token,chatId}),{mode:0o600,flag:'wx'});
 console.log('Kanal SosioLab tersimpan privat dan notifikasi uji berhasil dikirim.');
}catch{console.error('Konfigurasi notifikasi belum lulus. Token dan detail HTTP tidak dicetak.');process.exitCode=1;}
finally{await pool.end();}
