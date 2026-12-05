# Kontribusi dan pemeriksaan

Baca [AGENTS.md](AGENTS.md) dan [PROJECT_GUIDE.md](PROJECT_GUIDE.md). Gunakan branch `codex/<topik>` atau konvensi yang diminta owner. Jangan memasukkan `.env`, token, data media privat atau hasil tes ke commit.

## Alur perubahan

1. Periksa `git status`, source terkait dan kebijakan aktif; pertahankan pekerjaan yang sudah ada.
2. Catat scope/acceptance sebelum perubahan berarti dalam `docs/workstreams/<topik>-YYYY-MM-DD.md`.
3. Ubah service domain bersama untuk perilaku yang dipakai web, worker dan MCP.
4. Jalankan pemeriksaan sesuai dampak dan catat hasil serta batasnya.
5. Jelaskan masalah, hasil perubahan, kompatibilitas/migrasi dan validasi pada PR.

## Tes

`npm run typecheck`, `npm run lint`, `npm run build` dan `npm run check:docs` tidak memerlukan koneksi sosial atau DB. `npm test` menjalankan `tests/*.test.ts` dengan `.env`, PostgreSQL nyata pada `TEST_DATABASE_URL`, serta schema fixture terisolasi. Pastikan URL test berbeda dari database aplikasi/produksi.

Untuk tes tertentu: `node --env-file=.env --import tsx --test tests/<nama>.test.ts`. Tes unit tanpa database dapat dijalankan tanpa `--env-file=.env`. Untuk UI: `npx playwright install chromium`, lalu `npm run test:e2e`; harness membuat server dan identitas fixture sendiri.

Tes `.test.mjs` dan `.test.py` tidak otomatis termasuk `npm test`. Beberapa memerlukan paket staging atau argumen path tertentu; baca header/argumen tes sebelum menjalankannya. Tes release/owner bootstrap bukan perintah deployment. Jangan menjalankan pack/install/pilot terhadap server atau akun nyata sebagai pengganti fixture.

## Migrasi dan deployment

Tambahkan migrasi baru dengan nomor urut berikutnya. Jangan mengedit migrasi terpasang. Rollback kode mempertahankan schema additive dan memerlukan tinjauan kompatibilitas. Deployment menggunakan [panduan operasi](deploy/README.md), baseline/hash, backup dan verifikasi setelah cutover. CI bukan bukti deployment berhasil.
