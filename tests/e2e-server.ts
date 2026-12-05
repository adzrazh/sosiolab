import { config } from 'dotenv';
import { randomUUID, randomBytes } from 'node:crypto';
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPool, migrate } from '../packages/database/index.js';
import { provisionOwner } from '../scripts/owner-service.js';
import { buildServer } from '../apps/web/server/app.js';
import { TokenVault } from '../packages/security/token-vault.js';
config({quiet:true});
const connection=process.env.TEST_DATABASE_URL;
if(!connection) throw new Error('TEST_DATABASE_URL wajib.');
const admin=createPool(connection);
const schema=`test_e2e_${randomUUID().replaceAll('-','')}`;
await admin.query(`CREATE SCHEMA ${schema}`);
const url=new URL(connection); url.searchParams.set('options',`-c search_path=${schema}`);
const pool=createPool(url.toString());
await migrate(pool);
const email='browser-test@example.invalid';
const password=randomBytes(24).toString('base64url');
await provisionOwner(pool,email,password);
const workspace=(await pool.query('SELECT workspace_id FROM memberships')).rows[0].workspace_id;
for(let i=0;i<5;i++) {
  const letter=String.fromCharCode(65+i);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug,description,color,is_demo) VALUES($1,$2,$3,$4,$5,$6,true)',[randomUUID(),workspace,`Brand ${letter}`,`demo-brand-${letter.toLowerCase()}`,'Data contoh lokal. Ganti dengan identitas brand milikmu.',['#7165e8','#c58d4e','#539b84','#b66baa','#559bce'][i]]);
}
await mkdir('.local',{recursive:true});
await writeFile('.local/e2e-auth.json',JSON.stringify({email,password,schema}),{mode:0o600});
const key=randomBytes(32);await writeFile('.local/e2e-vault.json',JSON.stringify({key:key.toString('base64url')}),{mode:0o600});
const app=await buildServer({pool,origin:'http://127.0.0.1:4312',staticRoot:resolve('dist/client'),providerVault:new TokenVault(new Map([['fixture',key]]),'fixture')});
await app.listen({host:'127.0.0.1',port:4312});
async function close() { await app.close(); await pool.end(); await admin.end(); process.exit(0); }
process.on('SIGINT',()=>{void close();}); process.on('SIGTERM',()=>{void close();});
