import {config} from 'dotenv';
import {createPool} from '../../packages/database/index.js';
import {runtimeConfig,runtimeServices,productionAuthGate,automaticSchedulingGate} from '../web/server/runtime-config.js';
import {InstagramImageService} from '../../packages/domain/instagram-images.js';
import {InstagramMediaFetchService} from '../../packages/domain/instagram-media-fetch.js';
import {SchedulerService} from '../../packages/domain/scheduler.js';
import {InstagramPublishingClient} from '../../packages/providers/instagram-publishing.js';
import {InstagramWorker} from './instagram.js';
config({quiet:true});const stop=new AbortController(),shutdown=()=>stop.abort();process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
let pool:ReturnType<typeof createPool>|undefined;
try{
 const flags=process.argv.slice(2);if(flags.some(f=>f!=='--once')||flags.length>1)throw new Error('flags_invalid');
 const c=runtimeConfig();if(!c.production||!c.instagramPublishingEnabled)throw new Error('publishing_runtime_disabled');
 const s=await runtimeServices(c);if(!s.vault||!s.instagramOAuth)throw new Error('publishing_runtime_incomplete');
 pool=createPool();await automaticSchedulingGate(pool,c.automaticScheduling);await productionAuthGate(pool,s.vault,true);
 // A boot-enabled unit must never run a partially installed routine build.
 if(!(await pool.query("SELECT to_regclass('instagram_send_authorizations') IS NOT NULL AND EXISTS(SELECT 1 FROM schema_migrations WHERE name='016_instagram_routine.sql') AS ready")).rows[0].ready)throw new Error('instagram_routine_schema_required');
 const images=new InstagramImageService(pool,c.storageRoot),scheduler=new SchedulerService(pool,{mode:'live',provider:'instagram',enabled:true,instagramImages:images,automaticScheduling:c.automaticScheduling,instagramAppId:s.instagramOAuth.clientId}),media=new InstagramMediaFetchService(pool,images,scheduler,c.origin,true);
 const worker=new InstagramWorker(pool,new InstagramPublishingClient(fetch,c.origin),s.instagramOAuth.client,s.vault,s.instagramOAuth.clientId,scheduler,media);
 console.log('Worker Instagram SosioLab berjalan; setiap pengiriman mengikuti gate akun dan snapshot.');await worker.run(stop.signal,flags.includes('--once'));
}catch{console.error('Worker Instagram belum diaktifkan atau belum siap. Nilai privat tidak dicetak.');process.exitCode=1;}
finally{process.off('SIGINT',shutdown);process.off('SIGTERM',shutdown);await pool?.end();}
