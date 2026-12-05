import {config} from 'dotenv';
import {createPool} from '../packages/database/index.js';
import {runtimeConfig,runtimeServices,productionAuthGate} from '../apps/web/server/runtime-config.js';
config({quiet:true});
let pool:ReturnType<typeof createPool>|undefined;
try{
 const runtime=runtimeConfig();if(!runtime.production)throw new Error('production_required');
 const services=await runtimeServices(runtime);pool=createPool();await productionAuthGate(pool,services.vault);
 console.log('Konfigurasi produksi, MFA owner, key dan publishing paused terverifikasi. Tidak ada panggilan Meta. HTTPS/proxy/offsite/alert/restore tetap gate operasional terpisah.');
}catch{console.error('Preflight belum lulus. Periksa konfigurasi produksi, migrasi, owner/MFA dan file privat; nilai sensitif tidak dicetak.');process.exitCode=1;}
finally{await pool?.end();}
