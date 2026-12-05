import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { createPool } from '../packages/database/index.js';
import { EditorialService } from '../packages/domain/editorial.js';
import { SchedulerService } from '../packages/domain/scheduler.js';
import type { Principal } from '../packages/domain/index.js';

config({ quiet: true });
const pool = createPool();
try {
  const owner = (await pool.query("SELECT user_id,workspace_id FROM memberships WHERE role='owner' ORDER BY workspace_id LIMIT 1")).rows[0];
  if (!owner) throw new Error('Owner belum tersedia.');
  const principal: Principal = { type: 'owner', userId: owner.user_id, workspaceId: owner.workspace_id };
  const brand = (await pool.query("SELECT id FROM brands WHERE workspace_id=$1 AND slug='demo-brand-a' AND is_demo AND archived_at IS NULL", [owner.workspace_id])).rows[0];
  if (!brand) throw new Error('Brand A demo belum tersedia.');
  const editorial = new EditorialService(pool), scheduler = new SchedulerService(pool);
  const profile = (await editorial.getProfiles(principal, brand.id))[0];
  if (!profile || !profile.data.product_description || !profile.data.audience || !profile.data.voice) throw new Error('Profil demo F2 belum lengkap.');
  const existing = await editorial.listContent(principal, brand.id);
  // Allow enough time to inspect/control the two new jobs; no existing approval is consumed.
  let plan = Temporal.Now.zonedDateTimeISO('Asia/Jakarta').add({ minutes: 1 }).with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
  if (plan.epochMilliseconds - Date.now() < 20000) plan = plan.add({ minutes: 1 });
  let created = 0;
  for (const [title, name, scenario] of [
    ['DEMO F3 · Satu snapshot, satu hasil', 'DEMO F3 · Threads berhasil', 'success'],
    ['DEMO F3 · Hasil ambigu perlu diperiksa', 'DEMO F3 · Threads hasil ambigu', 'publish_timeout'],
  ] as const) {
    if (existing.some(item => item.revision.title === title)) continue;
    let account = (await editorial.listAccounts(principal, brand.id)).find(item => item.display_name === name);
    account ??= await editorial.createMockAccount(principal, brand.id, { provider: 'threads', display_name: name }, randomUUID());
    const content = await editorial.createContent(principal, brand.id, {
      title, brief: 'Contoh scheduler lokal. Seluruh isi dan target fiktif; tidak ada pengiriman ke platform.',
      profile_revision_id: profile.id,
      sources: [{ url: 'https://example.org/', note: 'Sumber placeholder untuk fixture lokal, bukan bukti klaim produk nyata.', checked_at: Temporal.Now.plainDateISO('Asia/Jakarta').toString() }],
      variants: [{ provider: 'threads', format: 'text', text: 'Ide kecil menjadi cerita yang berarti.\n\nDEMO SosioLab · simulasi lokal, belum diterbitkan ke platform.', asset_ids: [], alt_text: '' }],
    }, randomUUID());
    const approval = await editorial.approve(principal, content.id, { expected_version: 1, provider: 'threads', account_id: account.id, local_time: plan.toPlainDateTime().toString({ smallestUnit: 'minute' }), timezone: 'Asia/Jakarta', reviewed_snapshot: true }, randomUUID());
    await scheduler.schedule(principal, approval.id, { expected_approval_version: approval.approval_version, expected_revision: 1, expected_snapshot_hash: approval.snapshot_hash, expected_binding_version: account.binding_version, scenario }, randomUUID());
    created++;
  }
  console.log(`Fixture scheduler: ${created} konten/job mock baru. Kontrol simulasi tidak diubah; publisher nyata tetap dijeda. Rerun mempertahankan fixture yang sudah ada.`);
} catch {
  console.error('Fixture scheduler belum selesai. Periksa owner, migrasi dan demo editorial F2; secret/error mentah tidak dicetak.'); process.exitCode = 1;
} finally { await pool.end(); }
