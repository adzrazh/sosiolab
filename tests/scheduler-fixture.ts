import { randomUUID,createHash } from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import { createPool, migrate } from '../packages/database/index.js';
import { EditorialService } from '../packages/domain/editorial.js';
import { SchedulerService } from '../packages/domain/scheduler.js';
import type { Principal } from '../packages/domain/index.js';
import type { SimulationScenario } from '../packages/domain/scheduler-types.js';

export async function schedulerFixture(schemaVersion:19|20=20) {
  const connection = process.env.TEST_DATABASE_URL;
  if (!connection) throw new Error('TEST_DATABASE_URL wajib.');
  const admin = createPool(connection);
  const schema = `test_scheduler_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(connection); url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = createPool(url.toString());
  if(schemaVersion===20)await migrate(pool);
  else{
    await pool.query('CREATE TABLE schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const directory=new URL('../packages/database/migrations/',import.meta.url),names=(await readdir(directory)).filter(n=>n.endsWith('.sql')).sort().slice(0,19);
    if(names.at(-1)!=='019_threads_media.sql')throw Error('fixture_schema019_required');
    for(const name of names){const sql=await readFile(new URL(name,directory),'utf8');await pool.query(sql);await pool.query('INSERT INTO schema_migrations(name,checksum) VALUES($1,$2)',[name,createHash('sha256').update(sql).digest('hex')]);}
  }
  const owner = randomUUID(), workspace = randomUUID(), brand = randomUUID(), otherBrand = randomUUID();
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [owner, `${owner}@example.invalid`, 'fixture-not-for-auth']);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2)', [workspace, 'Scheduler fixture']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2)', [owner, workspace]);
  if(schemaVersion===20)await pool.query('INSERT INTO installation_administrators(user_id,workspace_id) VALUES($1,$2)',[owner,workspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4),($5,$2,$6,$7)', [brand, workspace, 'Scheduler A', 'a', otherBrand, 'Scheduler B', 'b']);
  const principal: Principal = { type: 'owner', userId: owner, workspaceId: workspace };
  const editorial = new EditorialService(pool);
  const profile = await editorial.saveProfile(principal, brand, { expected_version: 0, data: { product_description: 'Fixture scheduler.', audience: 'Operator lokal.', voice: 'Ringkas.' } }, randomUUID());
  const account = await editorial.createMockAccount(principal, brand, { provider: 'threads', display_name: 'Threads mock A' }, randomUUID());
  const secondAccount = await editorial.createMockAccount(principal, brand, { provider: 'threads', display_name: 'Threads mock B' }, randomUUID());
  const at = new Date(Math.floor((Date.now() + 2 * 86400000) / 60000) * 60000);
  const clock = { value: new Date(at.getTime() - 60000) };
  const scheduler = new SchedulerService(pool, { now: () => clock.value, random: () => 0 });
  let number = 0;
  async function approve(offsetMinutes = number++, accountId = account.id) {
    const input = { title: `Fixture scheduler ${randomUUID().slice(0, 8)}`, brief: 'Tanpa provider atau akun nyata.', profile_revision_id: profile.id, sources: [{ url: 'https://example.invalid/fixture', note: 'Sumber fiktif pengujian.', checked_at: new Date().toISOString().slice(0, 10) }], variants: [{ provider: 'threads' as const, format: 'text' as const, text: 'Teks snapshot simulasi yang tetap.', asset_ids: [], alt_text: '' }] };
    const content = await editorial.createContent(principal, brand, input, randomUUID());
    const approval = await editorial.approve(principal, content.id, { expected_version: 1, provider: 'threads', account_id: accountId, local_time: new Date(at.getTime() + offsetMinutes * 60000).toISOString().slice(0, 16), timezone: 'UTC', reviewed_snapshot: true }, randomUUID());
    const request = { expected_approval_version: approval.approval_version, expected_revision: 1, expected_snapshot_hash: approval.snapshot_hash, expected_binding_version: 1 };
    return { content, approval, request, input };
  }
  async function delivery(scenario: SimulationScenario = 'success', offsetMinutes?: number, accountId?: string) {
    const approved = await approve(offsetMinutes, accountId);
    const result = await scheduler.schedule(principal, approved.approval.id, { ...approved.request, scenario }, randomUUID());
    return { ...approved, delivery: result };
  }
  async function enable() {
    for (const c of await scheduler.getControls(principal)) await scheduler.setControl(principal, { scope: c.scope, resource_id: c.resource_id, expected_version: c.version, paused: false }, randomUUID());
  }
  async function control(scope: 'workspace' | 'brand' | 'account', resourceId: string, paused: boolean, emergencyStop?: boolean) {
    const c = (await scheduler.getControls(principal)).find(c => c.scope === scope && c.resource_id === resourceId)!;
    return scheduler.setControl(principal, { scope, resource_id: resourceId, expected_version: c.version, paused, ...(emergencyStop === undefined ? {} : { emergency_stop: emergencyStop }) }, randomUUID());
  }
  async function close() { await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
  return { pool, schema, connection: url.toString(), owner, workspace, brand, otherBrand, principal, editorial, profile, account, secondAccount, at, clock, scheduler, approve, delivery, enable, control, close };
}
