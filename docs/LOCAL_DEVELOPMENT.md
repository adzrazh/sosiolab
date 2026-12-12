# Pengembangan lokal dari clone baru

## Prasyarat

- Git dan Node versi di `.node-version` (24.22.1 pada baseline ini), npm dari instalasi Node tersebut.
- PostgreSQL 16 dengan `initdb`, `pg_ctl`, `psql`, `pg_dump`, `pg_restore`.
- Python 3 hanya untuk tooling/tes operasi tertentu; Chromium Playwright untuk E2E.

Jalankan `npm ci`. Jangan mengganti lockfile untuk sekadar menginstal dependensi.

## Windows: bootstrap terisolasi

```powershell
npm ci
.\scripts\local-setup.ps1 -PgBin 'C:\Program Files\PostgreSQL\16\bin'
npm run db:migrate
npm run owner:setup
npm run db:seed
npm run build
npm start
```

`local-setup.ps1` membuat cluster khusus di `.local/postgres`, bind `127.0.0.1:55439`, role aplikasi non-superuser, tiga database terpisah, serta `.env` privat. Jangan menyalin `.env.example` ke `.env` sebelum bootstrap Windows: script sengaja menolak `.env` tanpa cluster miliknya. Cluster existing dipertahankan; konflik port/path ditolak.

`scripts/npm.ps1` adalah wrapper opsional untuk runtime portable di `.local/runtime/node-v<versi>-win-x64`; bila runtime tersebut tidak ada gunakan `npm` dari Node terpin pada PATH.

## Linux/macOS atau PostgreSQL yang dikelola sendiri

Buat role `sosiolab_app` non-superuser/non-createdb/non-createrole dengan password lokal, lalu database `sosiolab`, `sosiolab_test`, dan `sosiolab_restore_check` yang dimiliki role itu. Gunakan instance khusus proyek dan alamat loopback; jangan memakai DB produksi atau DB aplikasi lain.

Salin `.env.example` menjadi `.env`, ganti placeholder password serta lokasi `PG_BIN`, lalu jalankan migrasi, owner setup, seed opsional, build dan start seperti di atas. `.env` tidak boleh masuk Git. `.env.example` bukan credential yang siap dipakai.

## Owner, web dan worker

`owner:setup` meminta email/password secara interaktif. Hanya untuk database baru, bukan login ulang. Alternatif lokal: `npm run owner:setup:local` menyimpan identitas acak secara privat di `.local/owner-login.txt`; jangan mencetak atau commit berkas itu.

Web: [http://127.0.0.1:4310](http://127.0.0.1:4310), login `/login`, panel `/app`. Pakai host yang sama dengan `APP_ORIGIN` untuk cookie/CSRF. `npm run dev` memantau backend; build ulang frontend dan restart web sesudah perubahan frontend.

`npm run worker` adalah worker simulasi; `npm run threads:worker`, `npm run instagram:worker` dan entrypoint `apps/worker/facebook-index.ts` adalah worker provider nyata. Clone tidak mengaktifkan OAuth/publishing. OAuth runtime memerlukan HTTPS production dan konfigurasi app/provider/vault yang valid. Jangan menyalakan publisher nyata untuk tes.

Satu klik Jadwalkan merupakan consent owner; aturan simulasi/harness tidak boleh dijadikan gate review kedua pada alur owner produksi. Pembuatan draf tidak menetapkan waktu.

## Pemeriksaan dan pemulihan

Lihat [CONTRIBUTING](../CONTRIBUTING.md). Tes DB memerlukan `TEST_DATABASE_URL` terpisah. `.local`, build, screenshot, laporan Playwright dan backup bersifat lokal dan diabaikan Git.

`npm run db:backup` membuat dump/media/manifest lokal. `npm run db:restore:check` hanya memakai database restore khusus, bukan database aplikasi. Jangan mengganti URL target tanpa memahami guard restore. Backup lokal bukan bukti backup terenkripsi/offsite produksi.

Migrasi disimpan sebagai byte sumber asli tanpa konversi line ending Git karena runner menghitung checksum byte. Jangan memformat ulang migrasi terpasang. Sebelum memakai database existing, cocokkan checksum source dengan database tersebut; panduan bootstrap di atas ditujukan untuk database pengembangan baru.

Untuk menguji undangan, gunakan migrasi023, provider vault lokal yang dibuat sekali dengan `npm run provider:key:setup:local`, dan bootstrap owner awal. Buka Pengaturan ruang kerja untuk membuat tautan. Tes undangan memakai database test dan browser terpisah, tanpa akun/credential sosial nyata. Lihat [panduan undangan](INVITATIONS.md).

Hentikan web/worker dari terminal masing-masing. Untuk cluster Windows milik bootstrap, gunakan `pg_ctl -D <root-repo>/.local/postgres -m fast -w stop` dengan binary PostgreSQL yang sama. Jangan menghentikan layanan database aplikasi lain.
