import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Pool } from 'pg';
import { createPool, migrate } from '../packages/database/index.js';
import { DomainError, type Principal } from '../packages/domain/index.js';
import { EditorialService, resolveLocalSchedule } from '../packages/domain/editorial.js';
import type { ContentInput, ProfileData } from '../packages/domain/editorial-types.js';

const connection = process.env.TEST_DATABASE_URL;
if (!connection) throw new Error('TEST_DATABASE_URL wajib untuk editorial integration test.');
const admin = createPool(connection);
const schema = `test_editorial_${randomUUID().replaceAll('-', '')}`;
let pool: Pool;
let service: EditorialService;
const ownerId = randomUUID();
const workspaceId = randomUUID();
const brandId = randomUUID();
const secondBrand = randomUUID();
const otherWorkspace = randomUUID();
const foreignBrand = randomUUID();
const principal: Principal = { type: 'owner', userId: ownerId, workspaceId };
const otherPrincipal: Principal = { type: 'owner', userId: ownerId, workspaceId: otherWorkspace };
const failCode = (code: string) => (error: unknown) => error instanceof DomainError && error.code === code;
const profile: ProfileData = { product_description: 'Produk uji editorial, bukan data nyata.', audience: 'Operator pengujian', objectives: 'Menguji alur lokal', voice: 'Jelas dan ringkas', preferred_words: '', forbidden_words: '', visual_rules: 'Tidak mengarang klaim', cta: 'Baca sumber uji', language: 'id', pillars: ['Edukasi'], claim_sources: ['https://example.invalid/referensi'], official_domains: ['https://example.invalid'] };
const checkedAt = new Date().toISOString().slice(0, 10);
const localTime = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 16);
let latestProfile = '';
const contentInput = (overrides: Partial<ContentInput> = {}): ContentInput => ({ title: 'Ide konten uji', brief: 'Brief yang berbeda per brand.', profile_revision_id: latestProfile, sources: [{ url: 'https://example.invalid/referensi', note: 'Referensi fiktif untuk test, tanpa klaim publik.', checked_at: checkedAt }], variants: [{ provider: 'threads', format: 'text', text: 'Catat ide sebelum menyusun rencana.', asset_ids: [], alt_text: '' }], ...overrides });

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  const scoped = new URL(connection);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  pool = createPool(scoped.toString());
  await migrate(pool);
  service = new EditorialService(pool);
  await pool.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)', [ownerId, 'editorial@example.invalid', 'test-not-a-password']);
  await pool.query('INSERT INTO workspaces(id,name) VALUES($1,$2),($3,$4)', [workspaceId, 'Editorial workspace', otherWorkspace, 'Foreign workspace']);
  await pool.query('INSERT INTO memberships(user_id,workspace_id) VALUES($1,$2),($1,$3)', [ownerId, workspaceId, otherWorkspace]);
  await pool.query('INSERT INTO brands(id,workspace_id,name,slug) VALUES($1,$2,$3,$4),($5,$2,$6,$7),($8,$9,$10,$11)', [brandId, workspaceId, 'Editorial A', 'editorial-a', secondBrand, 'Editorial B', 'editorial-b', foreignBrand, otherWorkspace, 'Foreign brand', 'foreign']);
});
after(async () => { await pool?.end(); await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end(); });

test('profile revisions are immutable, optimistic and idempotent, with brand-scoped data', async () => {
  const key = randomUUID();
  const first = await service.saveProfile(principal, brandId, { expected_version: 0, data: profile }, key);
  latestProfile = first.id;
  assert.equal(first.version, 1);
  assert.equal((await service.saveProfile(principal, brandId, { expected_version: 0, data: profile }, key)).id, first.id);
  assert.equal((await service.getProfiles(principal, brandId)).length, 1);
  await assert.rejects(service.saveProfile(principal, brandId, { expected_version: 0, data: profile }, randomUUID()), failCode('revision_changed'));
  await assert.rejects(service.getProfiles(principal, foreignBrand), failCode('not_found'));
  await assert.rejects(pool.query('UPDATE brand_profile_revisions SET data=$1 WHERE id=$2', ['{}', first.id]), /immutable/);
  const other = await service.saveProfile(principal, secondBrand, { expected_version: 0, data: profile }, randomUUID());
  await assert.rejects(service.createContent(principal, brandId, contentInput({ profile_revision_id: other.id }), randomUUID()), failCode('not_found'));
});

test('draft supports incomplete editorial data, source URLs are safe and revisions remain immutable', async () => {
  const incomplete = await service.createContent(principal, brandId, contentInput({ title: '<script>alert(1)</script>', sources: [], variants: [], profile_revision_id: null }), randomUUID());
  assert.equal(incomplete.version, 1);
  assert.equal(incomplete.revision.title, '<script>alert(1)</script>');
  assert.equal(incomplete.revision.profile_revision_id, null);
  const draft = await service.createContent(principal, brandId, contentInput(), randomUUID());
  const updated = await service.reviseContent(principal, draft.id, { ...contentInput({ brief: 'Brief revisi kedua' }), expected_version: 1 }, randomUUID());
  assert.equal(updated.version, 2);
  assert.notEqual(updated.revision.id, draft.revision.id);
  const history = await service.getRevisions(principal, draft.id);
  assert.deepEqual(history.map(revision => revision.revision_no), [2, 1]);
  assert.equal(history[1].brief, draft.revision.brief);
  await assert.rejects(pool.query('UPDATE content_revisions SET payload=$1 WHERE id=$2', ['{}', draft.revision.id]), /immutable/);
  await assert.rejects(service.reviseContent(principal, draft.id, { ...contentInput(), expected_version: 1 }, randomUUID()), failCode('revision_changed'));
  for (const url of ['javascript:alert(1)', 'https://user:pass@example.invalid/', 'https://example.invalid/?access_token=private', 'https://example.invalid/#access_token=private', 'https://example.invalid/#access%5Ftoken=private', 'https://example.invalid/#/callback?token=private']) await assert.rejects(service.createContent(principal, brandId, contentInput({ sources: [{ url, note: 'test', checked_at: checkedAt }] }), randomUUID()), failCode('payload_invalid'));
  await assert.rejects(service.createContent(principal, brandId, { ...contentInput(), approved_by: ownerId }, randomUUID()), failCode('payload_invalid'));
});

test('parallel draft mutations are idempotent and current revisions cannot be orphaned', async () => {
  const key = randomUUID();
  const drafts = await Promise.all(Array.from({ length: 5 }, () => service.createContent(principal, brandId, contentInput({ title: 'Idempotent concurrent item' }), key)));
  assert.equal(new Set(drafts.map(draft => draft.id)).size, 1);
  await assert.rejects(service.createContent(principal, brandId, contentInput({ title: 'Changed request' }), key), failCode('idempotency_conflict'));
  const results = await Promise.allSettled([1, 2].map(index => service.reviseContent(principal, drafts[0].id, { ...contentInput({ brief: `Concurrent ${index}` }), expected_version: 1 }, randomUUID())));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((await service.getRevisions(principal, drafts[0].id)).length, 2);
  await assert.rejects(pool.query('INSERT INTO content_items(id,workspace_id,brand_id) VALUES($1,$2,$3)', [randomUUID(), workspaceId, brandId]), error => (error as { code: string }).code === '23503');
});

test('approval pins revision/profile/source/account/time and edited content invalidates old snapshots', async () => {
  const content = await service.createContent(principal, brandId, contentInput(), randomUUID());
  const account = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Akun Threads simulasi' }, randomUUID());
  assert.equal(account.is_mock, true);
  assert.equal(account.publishing_paused, true);
  const request = { expected_version: 1, provider: 'threads', account_id: account.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true };
  const key = randomUUID();
  const approved = await service.approve(principal, content.id, request, key);
  assert.equal(approved.approval_mode, 'assisted');
  assert.equal(approved.approved_by_type, 'operator');
  assert.equal(approved.invalidated_at, null);
  assert.equal(approved.snapshot_hash.length, 64);
  assert.equal((approved.snapshot.account as { id: string }).id, account.id);
  assert.equal((approved.snapshot.profile as { id: string }).id, latestProfile);
  assert.equal((await service.approve(principal, content.id, request, randomUUID())).id, approved.id);
  await assert.rejects(pool.query('UPDATE approvals SET account_id=$1 WHERE id=$2', [randomUUID(), approved.id]), /immutable/);
  await assert.rejects(pool.query('UPDATE approvals SET invalidated_at=now(),invalidation_reason=NULL WHERE id=$1', [approved.id]), error => (error as { code: string }).code === '23514');
  const revised = await service.reviseContent(principal, content.id, { ...contentInput({ variants: [{ provider: 'threads', format: 'text', text: 'Teks sudah berubah.', asset_ids: [], alt_text: '' }] }), expected_version: 1 }, randomUUID());
  assert.equal(revised.approvals[0].invalidation_reason, 'content_revised');
  const replay = await service.approve(principal, content.id, request, key);
  assert.equal(replay.id, approved.id);
  assert.ok(replay.invalidated_at);
  await assert.rejects(service.approve(principal, content.id, request, randomUUID()), failCode('revision_changed'));
});

test('target/time and brand profile changes invalidate approval without silently rebinding', async () => {
  const content = await service.createContent(principal, brandId, contentInput(), randomUUID());
  const firstAccount = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Simulasi pertama' }, randomUUID());
  const secondAccount = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Simulasi kedua' }, randomUUID());
  const base = { expected_version: 1, provider: 'threads', account_id: firstAccount.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true };
  const first = await service.approve(principal, content.id, base, randomUUID());
  const second = await service.approve(principal, content.id, { ...base, account_id: secondAccount.id }, randomUUID());
  assert.notEqual(second.id, first.id);
  assert.equal(second.approval_version, 2);
  const fetched = await service.getContent(principal, content.id);
  assert.equal(fetched.approvals.find(item => item.id === first.id)?.invalidation_reason, 'target_or_time_changed');
  assert.equal((fetched.approvals.find(item => item.id === first.id)?.snapshot.account as { id: string }).id, firstAccount.id);
  const profileUpdate = await service.saveProfile(principal, brandId, { expected_version: 1, data: { ...profile, voice: 'Nada profil yang baru' } }, randomUUID());
  latestProfile = profileUpdate.id;
  assert.ok((await service.getContent(principal, content.id)).approvals.every(item => item.invalidated_at));
  await assert.rejects(service.approve(principal, content.id, { ...base, account_id: secondAccount.id }, randomUUID()), failCode('profile_changed'));
  const revised = await service.reviseContent(principal, content.id, { ...contentInput(), expected_version: 1 }, randomUUID());
  const newApproval = await service.approve(principal, content.id, { ...base, expected_version: revised.version }, randomUUID());
  assert.equal(newApproval.approval_version, 3);
  assert.equal(newApproval.invalidated_at, null);
});

test('equivalent UTC instants still require new approval when local zone or ambiguity choice changes', async () => {
  const content = await service.createContent(principal, brandId, contentInput(), randomUUID());
  const account = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Perubahan zona simulasi' }, randomUUID());
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const request = { expected_version: 1, provider: 'threads', account_id: account.id, local_time: `${day}T08:00`, timezone: 'Asia/Jakarta', reviewed_snapshot: true };
  const jakarta = await service.approve(principal, content.id, request, randomUUID());
  const utc = await service.approve(principal, content.id, { ...request, local_time: `${day}T01:00`, timezone: 'UTC' }, randomUUID());
  assert.equal(jakarta.scheduled_at, utc.scheduled_at);
  assert.notEqual(jakarta.id, utc.id);
  assert.equal(utc.timezone, 'UTC');
  assert.equal(utc.local_time, `${day}T01:00`);
  assert.equal((utc.snapshot.schedule as { timezone: string }).timezone, 'UTC');
  const explicit = await service.approve(principal, content.id, { ...request, local_time: `${day}T01:00`, timezone: 'UTC', disambiguation: 'earlier' }, randomUUID());
  assert.equal(explicit.scheduled_at, utc.scheduled_at);
  assert.notEqual(explicit.id, utc.id);
  const history = (await service.getContent(principal, content.id)).approvals;
  assert.equal(history.find(approval => approval.id === jakarta.id)?.invalidation_reason, 'target_or_time_changed');
  assert.equal(history.find(approval => approval.id === utc.id)?.invalidation_reason, 'target_or_time_changed');
  assert.equal(history.find(approval => approval.id === explicit.id)?.invalidated_at, null);
});

test('asset, account and content relationships reject cross-brand IDs in service and database', async () => {
  const assetA = randomUUID();
  const assetB = randomUUID();
  for (const [id, brand] of [[assetA, brandId], [assetB, secondBrand]]) await pool.query(`INSERT INTO assets(id,workspace_id,brand_id,storage_key,filename,mime,bytes,width,height,checksum,rights_note,created_by)
    VALUES($1,$2,$3,$4,$5,'image/webp',100,10,10,$6,$7,$8)`, [id, workspaceId, brand, `${workspaceId}/${brand}/${id}.webp`, 'fixture.webp', createHash('sha256').update(id).digest('hex'), 'Dibuat untuk pengujian lokal.', ownerId]);
  const image = contentInput({ variants: [{ provider: 'instagram', format: 'image', text: 'Caption gambar fiktif', asset_ids: [assetA], alt_text: 'Gambar pengujian' }] });
  const content = await service.createContent(principal, brandId, image, randomUUID());
  assert.equal(content.revision.variants[0].assets[0].id, assetA);
  const foreignAsset = { ...image, variants: [{ ...image.variants[0], asset_ids: [assetB] }] };
  await assert.rejects(service.createContent(principal, brandId, foreignAsset, randomUUID()), failCode('not_found'));
  await assert.rejects(pool.query('INSERT INTO content_revision_assets(workspace_id,brand_id,revision_id,provider,asset_id,position) VALUES($1,$2,$3,$4,$5,$6)', [workspaceId, brandId, content.revision.id, 'facebook', assetB, 0]), error => (error as { code: string }).code === '23503');
  const wrongAccount = await service.createMockAccount(principal, secondBrand, { provider: 'instagram', display_name: 'Simulasi brand lain' }, randomUUID());
  await assert.rejects(service.approve(principal, content.id, { expected_version: 1, provider: 'instagram', account_id: wrongAccount.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true }, randomUUID()), failCode('not_found'));
  const account = await service.createMockAccount(principal, brandId, { provider: 'instagram', display_name: 'Akun gambar simulasi' }, randomUUID());
  const approval = await service.approve(principal, content.id, { expected_version: 1, provider: 'instagram', account_id: account.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true }, randomUUID());
  const approvedVariant = approval.snapshot.variant as { assets: { checksum: string }[] };
  assert.equal(approvedVariant.assets[0].checksum, content.revision.variants[0].assets[0].checksum);
  const foreignContent = await service.createContent(otherPrincipal, foreignBrand, contentInput({ profile_revision_id: null }), randomUUID());
  await assert.rejects(service.getContent(principal, foreignContent.id), failCode('not_found'));
  assert.equal((await service.listContent(principal)).some(item => item.id === foreignContent.id), false);
});

test('approval/revision concurrency leaves no valid approval for an outdated snapshot', async () => {
  const content = await service.createContent(principal, brandId, contentInput(), randomUUID());
  const account = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Concurrency mock' }, randomUUID());
  await Promise.allSettled([
    service.approve(principal, content.id, { expected_version: 1, provider: 'threads', account_id: account.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true }, randomUUID()),
    service.reviseContent(principal, content.id, { ...contentInput({ title: 'Revisi bersaing' }), expected_version: 1 }, randomUUID()),
  ]);
  const final = await service.getContent(principal, content.id);
  assert.equal(final.version, 2);
  assert.ok(final.approvals.every(approval => approval.invalidated_at));
});

test('approval readiness and AI boundary deny fake confirmation, missing evidence and privilege fields', async () => {
  const incomplete = await service.createContent(principal, brandId, contentInput({ sources: [] }), randomUUID());
  const account = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Evidence mock' }, randomUUID());
  const request = { expected_version: 1, provider: 'threads', account_id: account.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true };
  await assert.rejects(service.approve(principal, incomplete.id, request, randomUUID()), failCode('sources_incomplete'));
  await assert.rejects(service.approve(principal, incomplete.id, { ...request, reviewed_snapshot: false }, randomUUID()), failCode('review_required'));
  await assert.rejects(service.approve(principal, incomplete.id, { ...request, approved_by_type: 'policy' }, randomUUID()), failCode('payload_invalid'));
  const ai: Principal = { type: 'ai', principalId: randomUUID(), workspaceId };
  await assert.rejects(service.listContent(ai), failCode('delegation_denied'));
  await assert.rejects(service.createContent(ai, brandId, contentInput(), randomUUID()), failCode('delegation_denied'));
  await assert.rejects(service.approve(ai, incomplete.id, request, randomUUID()), failCode('forbidden'));
  await assert.rejects(service.createMockAccount(ai, brandId, { provider: 'threads', display_name: 'AI self grant' }, randomUUID()), failCode('forbidden'));
  // Editorial approval alone must not enqueue delivery, even after scheduler migrations exist.
  if ((await pool.query("SELECT to_regclass('deliveries') AS name")).rows[0].name) {
    assert.equal((await pool.query('SELECT id FROM deliveries')).rowCount, 0);
    assert.equal((await pool.query('SELECT id FROM jobs')).rowCount, 0);
  }
});

test('calendar is workspace/brand scoped, bounded and distinguishes invalidated snapshots', async () => {
  const start = new Date(Date.parse(`${localTime}:00Z`) - 86400000).toISOString().slice(0, 10);
  const end = new Date(Date.parse(`${localTime}:00Z`) + 86400000).toISOString().slice(0, 10);
  const events = await service.getCalendar(principal, { brand_id: brandId, from: start, to: end });
  assert.ok(events.length > 0);
  assert.ok(events.every(event => event.brand_id === brandId));
  assert.ok(events.some(event => event.invalidated_at));
  await assert.rejects(service.getCalendar(principal, { brand_id: foreignBrand }), failCode('not_found'));
  await assert.rejects(service.getCalendar(principal, { from: '2026-01-01', to: '2027-01-01' }), failCode('payload_invalid'));
  const boundaryDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const boundaryContent = await service.createContent(principal, brandId, contentInput({ title: 'Batas tanggal WIB' }), randomUUID());
  const account = await service.createMockAccount(principal, brandId, { provider: 'threads', display_name: 'Batas kalender simulasi' }, randomUUID());
  const boundary = await service.approve(principal, boundaryContent.id, { expected_version: 1, provider: 'threads', account_id: account.id, local_time: `${boundaryDate}T00:30`, timezone: 'Asia/Jakarta', reviewed_snapshot: true }, randomUUID());
  assert.notEqual(boundary.scheduled_at.slice(0, 10), boundaryDate);
  const calendar = await service.getCalendar(principal, { from: boundaryDate, to: boundaryDate });
  assert.ok(calendar.some(event => event.id === boundary.id));
});

test('IANA conversion is host-independent; DST gaps reject and overlap needs explicit choice', () => {
  assert.equal(resolveLocalSchedule('2026-11-02T08:00', 'Asia/Jakarta').scheduled_at, '2026-11-02T01:00:00.000Z');
  assert.throws(() => resolveLocalSchedule('2026-03-08T02:30', 'America/New_York'), failCode('local_time_invalid'));
  assert.throws(() => resolveLocalSchedule('2026-03-08T02:30', 'America/New_York', 'earlier'), failCode('local_time_invalid'));
  assert.throws(() => resolveLocalSchedule('2026-11-01T01:30', 'America/New_York'), failCode('local_time_invalid'));
  const first = resolveLocalSchedule('2026-11-01T01:30', 'America/New_York', 'earlier');
  const second = resolveLocalSchedule('2026-11-01T01:30', 'America/New_York', 'later');
  assert.equal(Date.parse(second.scheduled_at) - Date.parse(first.scheduled_at), 3600000);
  assert.throws(() => resolveLocalSchedule('2026-02-30T09:00', 'Asia/Jakarta'), failCode('local_time_invalid'));
});
