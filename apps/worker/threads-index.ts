import {ThreadsMediaService} from '../../packages/domain/threads-media.js';
import {ThreadsMediaFetchService} from '../../packages/domain/threads-media-fetch.js';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import {config} from 'dotenv';
import {createPool} from '../../packages/database/index.js';
import {runtimeConfig,runtimeServices,productionAuthGate,automaticSchedulingGate} from '../web/server/runtime-config.js';
import {ThreadsWorker} from './threads.js';
config({quiet:true});
const stop=new AbortController();const shutdown=()=>stop.abort();process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
let pool:ReturnType<typeof createPool>|undefined;
try{
 const flags=process.argv.slice(2);if(flags.some(f=>f!=='--once')||flags.length>1)throw new Error('flags_invalid');
 const configuration=runtimeConfig();if(!configuration.production||!configuration.threadsPublishingEnabled)throw new Error('publishing_runtime_disabled');
 const services=await runtimeServices(configuration);if(!services.vault||!services.threadsOAuth)throw new Error('publishing_runtime_incomplete');
 pool=createPool();await automaticSchedulingGate(pool,configuration.automaticScheduling);await productionAuthGate(pool,services.vault,true);
 const threadsMedia=new ThreadsMediaService(pool,configuration.storageRoot),scheduler=new SchedulerService(pool,{mode:'live',enabled:true,threadsMedia,automaticScheduling:configuration.automaticScheduling});
 const media=new ThreadsMediaFetchService(pool,threadsMedia,scheduler,configuration.origin,true);
 const worker=new ThreadsWorker(pool,services.threadsOAuth.client,services.vault,services.threadsOAuth.clientId,{enabled:true,scheduler,threadsMedia,media});
 console.log('Worker Threads SosioLab berjalan. Setiap pengiriman tetap memerlukan gate akun dan snapshot yang disetujui.');
 await worker.run(stop.signal,flags.includes('--once'));
}catch{console.error('Worker Threads belum diaktifkan atau belum siap. Nilai privat tidak dicetak.');process.exitCode=1;}
finally{process.off('SIGINT',shutdown);process.off('SIGTERM',shutdown);await pool?.end();}
