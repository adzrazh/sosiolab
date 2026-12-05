import {readFile} from 'node:fs/promises';
import {createPool} from '../packages/database/index.js';
import {PilotActivation,type PilotTarget,type PilotPlan,type PilotProof} from '../packages/domain/pilot-activation.js';
import {runtimeConfig,runtimeServices,productionAuthGate} from '../apps/web/server/runtime-config.js';
const pool=createPool();
try{
 const [mode,path,proofPath,...extra]=process.argv.slice(2);
 if(!['inspect','activate','stop'].includes(mode)||!path||extra.length||(mode==='activate')!==Boolean(proofPath))throw new Error('flags_invalid');
 const config=runtimeConfig();if(!config.production||mode==='activate'&&!config.threadsPublishingEnabled)throw new Error('production_gate');
 const {vault}=await runtimeServices(config);await productionAuthGate(pool,vault,mode!=='inspect');
 const input=JSON.parse(await readFile(path,'utf8')) as PilotPlan;
 const owners=(await pool.query("SELECT u.id,m.workspace_id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.role='owner' AND u.disabled_at IS NULL")).rows;
 if(owners.length!==1)throw new Error('owner_gate');
 const principal={type:'owner' as const,userId:owners[0].id as string,workspaceId:owners[0].workspace_id as string},service=new PilotActivation(pool);
 if(mode==='inspect')console.log(JSON.stringify(await service.inspect(principal,input as PilotTarget)));
 else if(mode==='activate'){await service.activate(principal,input,JSON.parse(await readFile(proofPath,'utf8')) as PilotProof);console.log(JSON.stringify({activated:true,delivery_id:input.delivery_id,evidence_id:input.evidence_id,scheduled_at:input.scheduled_at}));}
 else{await service.stop(principal,input);console.log(JSON.stringify({emergency_paused:true,evidence_revoked:true}));}
}catch{console.error('Gate pilot belum lulus. Nilai privat tidak dicetak.');process.exitCode=1;}
finally{await pool.end();}
