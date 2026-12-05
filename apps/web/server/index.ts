import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createPool } from '../../../packages/database/index.js';
import { buildServer } from './app.js';
import {runtimeConfig,runtimeServices,productionAuthGate,automaticSchedulingGate} from './runtime-config.js';

dotenv.config({ quiet: true });
let startupPool:ReturnType<typeof createPool>|undefined;
try{
const configuration=runtimeConfig(),{port,origin}=configuration;
const pool = createPool();startupPool=pool;
const staticRoot = resolve(fileURLToPath(new URL('../../../dist/client', import.meta.url)));
const services=await runtimeServices(configuration);
await automaticSchedulingGate(pool,configuration.automaticScheduling);
if(configuration.production)await productionAuthGate(pool,services.vault,Boolean(configuration.threadsPublishingEnabled||configuration.instagramPublishingEnabled||configuration.facebookPublishingEnabled));
const app = await buildServer({ pool, origin, staticRoot, providerVault:services.vault,threadsOAuth:services.threadsOAuth,instagramOAuth:services.instagramOAuth,facebookOAuth:services.facebookOAuth,threadsPublishingEnabled:configuration.threadsPublishingEnabled,instagramPublishingEnabled:configuration.instagramPublishingEnabled,facebookPublishingEnabled:configuration.facebookPublishingEnabled,automaticScheduling:configuration.automaticScheduling,requireMfa:configuration.production,trustLoopbackProxy:configuration.production,storageRoot:configuration.storageRoot,stagingRoot:configuration.stagingRoot,publicInformation:configuration.publicInformation });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => pool.end()).then(() => process.exit(0));
  });
}
await app.listen({ host: '127.0.0.1', port });
console.info(`Server SosioLab tersedia di ${new URL(origin).origin}. Kendali penerbitan diperiksa per akun.`);

}catch{console.error("SosioLab belum dapat dimulai. Periksa konfigurasi, database, owner/MFA dan file privat. Detail sensitif tidak dicetak.");await startupPool?.end();process.exitCode=1;}
