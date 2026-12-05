import {config} from 'dotenv';
import {createPool} from '../../packages/database/index.js';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import {FacebookReelsClient} from '../../packages/providers/facebook-reels.js';
import {automaticSchedulingGate,facebookPublishingGate,privateTextFile,productionAuthGate,runtimeConfig,runtimeServices} from '../web/server/runtime-config.js';
import {FacebookReelWorker} from './facebook.js';

config({quiet:true});
const stop=new AbortController();
const shutdown=()=>stop.abort();
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
let pool:ReturnType<typeof createPool>|undefined;
try{
 const configuration=runtimeConfig();
 if(!configuration.production||!configuration.facebookPublishingEnabled||!configuration.facebook)throw new Error('facebook_publishing_runtime_disabled');
 const {facebookOAuth,vault}=await runtimeServices(configuration);
 if(!facebookOAuth||!vault)throw new Error('facebook_publishing_runtime_incomplete');
 pool=createPool();
 await automaticSchedulingGate(pool,configuration.automaticScheduling);
 await facebookPublishingGate(pool,true);
 await productionAuthGate(pool,vault,true);
 const scheduler=new SchedulerService(pool,{mode:'live',provider:'facebook',enabled:true,automaticScheduling:true});
 const appSecret=await privateTextFile(configuration.facebook.secretFile);
 const worker=new FacebookReelWorker(pool,scheduler,new FacebookReelsClient(fetch,appSecret),facebookOAuth.gateway,vault,facebookOAuth.clientId,configuration.storageRoot);
 await worker.run(stop.signal);
}catch{
 console.error('Worker Reel Facebook berhenti atau belum siap. Nilai privat tidak dicetak.');
 process.exitCode=1;
}finally{
 process.off('SIGINT',shutdown);
 process.off('SIGTERM',shutdown);
 await pool?.end();
}
