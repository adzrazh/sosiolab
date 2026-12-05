import { readFile, unlink } from 'node:fs/promises';
import { createPool } from '../packages/database/index.js';
export default async function teardown() {
  const data=JSON.parse(await readFile('.local/e2e-auth.json','utf8')) as {schema:string};
  if(!/^test_e2e_[a-f0-9]{32}$/.test(data.schema)) throw new Error('Unexpected E2E schema.');
  const pool=createPool(process.env.TEST_DATABASE_URL);
  try { await pool.query(`DROP SCHEMA IF EXISTS ${data.schema} CASCADE`); }
  finally { await pool.end(); await unlink('.local/e2e-auth.json'); await unlink('.local/e2e-vault.json').catch(()=>undefined); }
}
