import {createPool} from '../packages/database/index.js';
import {runtimeConfig,runtimeServices,productionAuthGate} from '../apps/web/server/runtime-config.js';
import {InstagramPublishingClient} from '../packages/providers/instagram-publishing.js';
import {inspectInstagramAccounts} from '../packages/domain/instagram-readiness.js';
const pool=createPool();
try{
 const config=runtimeConfig(),services=await runtimeServices(config);
 if(!config.production||!services.instagramOAuth||!services.vault||config.instagramPublishingEnabled)throw new Error('probe_unavailable');
 await productionAuthGate(pool,services.vault);
 console.log(JSON.stringify(await inspectInstagramAccounts(pool,services.vault,services.instagramOAuth,new InstagramPublishingClient(fetch,config.origin))));
}catch{console.log(JSON.stringify({completed:false,readonly:true,clearance_persisted:false,reason:'probe_unconfirmed'}));process.exitCode=1;}
finally{await pool.end();}
