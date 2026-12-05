import {test, expect, type Page,selectBrand} from '../e2e-fixtures.js';
import { readFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../packages/database/index.js';
import { SchedulerService } from '../../packages/domain/scheduler.js';
import { MockWorker } from '../../apps/worker/runtime.js';
import type { ApprovalDTO, ContentDTO } from '../../packages/domain/editorial-types.js';
import type { DeliveryDTO } from '../../packages/domain/scheduler-types.js';

mkdirSync('.local/e2e/f3', { recursive: true });
async function login(page: Page) {
  const user = JSON.parse(readFileSync('.local/e2e-auth.json', 'utf8')) as { email: string; password: string };
  await page.goto('/login'); await page.getByLabel('Email', { exact: true }).fill(user.email); await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Masuk ke ruang kerja', exact: true }).click(); await expect(page).toHaveURL(/\/app$/);await selectBrand(page,{label:'Brand D'});
}
async function post<T>(page: Page, path: string, body: unknown): Promise<T> {
  const me = await (await page.request.get('/api/v1/me')).json();
  const result = await page.request.post(`/api/v1${path}`, { headers: { Origin: 'http://127.0.0.1:4312', 'X-CSRF-Token': me.csrfToken, 'Idempotency-Key': randomUUID() }, data: body });
  expect(result.ok()).toBe(true); return result.json() as Promise<T>;
}
async function approved(page: Page, title: string, offset = 0) {
  const brands = (await (await page.request.get('/api/v1/brands')).json()).brands as { id: string; name: string }[];
  const brand = brands.find(b => b.name === 'Brand D')!.id;
  const profiles = (await (await page.request.get(`/api/v1/brands/${brand}/profile-revisions`)).json()).profiles as { id: string }[];
  const profile = profiles[0] ?? (await post<{ profile: { id: string } }>(page, `/brands/${brand}/profile-revisions`, { expected_version: 0, data: { product_description: 'Fixture browser scheduler.', audience: 'Operator kreatif.', voice: 'Ringkas dan jelas.' } })).profile;
  const { content } = await post<{ content: ContentDTO }>(page, `/brands/${brand}/content`, { title, brief: 'Demo UI F3 lokal saja.', profile_revision_id: profile.id, sources: [{ url: 'https://example.invalid/mock', note: 'Referensi fiktif, tanpa klaim nyata.', checked_at: new Date().toISOString().slice(0, 10) }], variants: [{ provider: 'threads', format: 'text', text: 'Satu ide kecil dengan jejak persetujuan yang jelas.', asset_ids: [], alt_text: '' }] });
  const { account } = await post<{ account: { id: string } }>(page, `/brands/${brand}/mock-accounts`, { provider: 'threads', display_name: `${title} · mock` });
  const localTime = new Date(Date.now() + (2 + offset) * 86400000).toISOString().slice(0, 16);
  const { approval } = await post<{ approval: ApprovalDTO }>(page, `/content/${content.id}/approvals`, { expected_version: 1, provider: 'threads', account_id: account.id, local_time: localTime, timezone: 'UTC', reviewed_snapshot: true });
  return { brand, content, account, approval };
}
async function scheduleUI(page: Page, contentId: string, timeout = false) {
  await page.goto(`/app/content/${contentId}`);
  const history = page.locator('.approval-history'); await expect(history.getByText('Disetujui', { exact: true })).toBeVisible();
  if (timeout) { await history.getByText('Skenario simulasi', { exact: true }).click(); await history.getByLabel('Hasil yang diuji').selectOption('publish_timeout'); }
  await history.getByRole('checkbox', { name: /Jadwalkan target mock ini pada/ }).check();
  await history.getByRole('button', { name: 'Jadwalkan simulasi', exact: true }).click();
  await expect(page.getByText('Job simulasi tersimpan.', { exact: false })).toBeVisible();
  await history.getByRole('link', { name: 'Lihat job simulasi' }).click();
  await expect(page.getByTestId('delivery-detail')).toBeVisible();
  return page.url().split('/').at(-1)!;
}
async function allow(page: Page, scope: string, name?: string) {
  const cards = page.getByTestId(`mock-control-${scope}`);
  const card = name ? cards.filter({ has: page.getByRole('heading', { name, exact: true }) }) : cards;
  await expect(card).toBeVisible();
  if (await card.getByRole('button', { name: 'Jeda simulasi', exact: true }).isVisible()) return;
  await card.getByRole('button', { name: 'Izinkan simulasi', exact: true }).click();
  await card.getByRole('button', { name: 'Ya, simpan kontrol', exact: true }).click();
  await expect(card.getByText('Diizinkan', { exact: true })).toBeVisible();
}
async function executeMock(at: string) {
  const credentials = JSON.parse(readFileSync('.local/e2e-auth.json', 'utf8')) as { schema: string };
  if (!/^test_e2e_[a-f0-9]{32}$/.test(credentials.schema) || !process.env.TEST_DATABASE_URL) throw new Error('Invalid isolated browser database.');
  const url = new URL(process.env.TEST_DATABASE_URL); url.searchParams.set('options', `-c search_path=${credentials.schema}`);
  const pool = createPool(url.toString());
  try { await new MockWorker(pool, { scheduler: new SchedulerService(pool, { now: () => new Date(at) }) }).runOnce(); }
  finally { await pool.end(); }
}
async function capture(page: Page, file: string) {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  await page.screenshot({ path: `.local/e2e/f3/${file}`, fullPage: true });
}
async function noOverflow(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true); }

test('owner schedules a frozen snapshot, enables mock scopes and inspects one successful attempt', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1050 }); await login(page);
  const item = await approved(page, 'DEMO F3 UI · Rencana menjadi jejak');
  const id = await scheduleUI(page, item.content.id); await page.reload();
  await expect(page.locator('.badge').getByText('Menunggu waktu', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(item.account.id, { exact: true })).toBeVisible();
  await capture(page, 'scheduled-desktop-dark.png');
  await page.goto('/app/publications');
  await expect(page.getByRole('navigation', { name: 'Peralatan brand' }).locator('a[href="/app/operations"]')).toHaveCount(0);
  await page.getByRole('link', { name: 'Kontrol simulasi', exact: true }).click();
  await expect(page.getByTestId('worker-health')).toBeVisible();
  await expect(page.locator('.breadcrumb strong')).toHaveText('Simulasi');
  await allow(page, 'workspace'); await allow(page, 'brand', 'Brand D'); await allow(page, 'account', `${item.content.revision.title} · mock`);
  await capture(page, 'operations-desktop-dark.png');
  await executeMock(item.approval.scheduled_at);
  await page.goto(`/app/publications/${id}`); await expect(page.getByText('Simulasi selesai', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Attempt 1', { exact: true })).toBeVisible();
  const result = (await (await page.request.get(`/api/v1/deliveries/${id}`)).json()).delivery as DeliveryDTO;
  expect(result.attempts).toHaveLength(1); expect(result.remote_id).toMatch(/^mock:/); expect(result.account_id).toBe(item.account.id);
  await capture(page, 'result-desktop-dark.png');
  await page.goto('/app/publications'); await expect(page.getByRole('link', { name: item.content.revision.title, exact: true })).toBeVisible();
  await capture(page, 'queue-desktop-dark.png'); expect(errors).toEqual([]);
});

test('uncertain mock result is visible and receipt reconciliation never sends again', async ({ page }) => {
  await login(page); const item = await approved(page, 'DEMO F3 UI · Hasil perlu diperiksa', 1);
  const id = await scheduleUI(page, item.content.id, true);
  await page.goto('/app/operations'); await allow(page, 'workspace'); await allow(page, 'brand', 'Brand D'); await allow(page, 'account', `${item.content.revision.title} · mock`);
  await executeMock(item.approval.scheduled_at);
  await page.goto(`/app/publications/${id}`); await expect(page.getByRole('heading', { name: 'Periksa hasil mock' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Periksa dan antrekan ulang', exact: true })).toHaveCount(0);
  await capture(page, 'needs-review-desktop-dark.png');
  await page.getByRole('button', { name: 'Periksa receipt mock', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Tidak ada pengiriman ulang');
  await expect(page.getByText('Simulasi selesai', { exact: true }).first()).toBeVisible();
  const result = (await (await page.request.get(`/api/v1/deliveries/${id}`)).json()).delivery as DeliveryDTO;
  expect(result.attempts).toHaveLength(1); expect(result.status).toBe('published');
});

test('390px shows mock account controls, persistent cancellation and an isolated brand filter', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 }); await login(page);
  const item = await approved(page, 'DEMO F3 UI · Batal sebelum waktu', 2);
  const id = await scheduleUI(page, item.content.id); await noOverflow(page);
  await page.getByRole('button', { name: 'Batalkan job', exact: true }).click();
  await page.getByRole('button', { name: 'Ya, simpan pembatalan', exact: true }).click();
  await expect(page.getByText('Dibatalkan', { exact: true }).first()).toBeVisible(); await page.reload();
  await expect(page.getByText('Dibatalkan', { exact: true }).first()).toBeVisible(); await noOverflow(page);
  expect((await (await page.request.get(`/api/v1/deliveries/${id}`)).json()).delivery.attempts).toHaveLength(0);
  await capture(page, 'cancelled-mobile-dark.png');
  await page.goto('/app/publications'); await noOverflow(page); await capture(page, 'queue-mobile-dark.png');
  const brands = (await (await page.request.get('/api/v1/brands')).json()).brands as { id: string; name: string }[];
  await selectBrand(page,brands.find(brand => brand.name === 'Brand B')!.id);
  await expect(page.getByRole('heading', { name: 'Antrean dimulai dari snapshot yang disetujui.' })).toBeVisible();
  await selectBrand(page,{label:'Brand D'}); await page.goto('/app/operations'); await expect(page.getByTestId('worker-health')).toBeVisible();
  await noOverflow(page); await capture(page, 'operations-mobile-dark.png'); expect(errors).toEqual([]);
});
