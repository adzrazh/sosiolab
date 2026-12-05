# SosioLab

Aplikasi privat dengan akses lewat undangan. Setiap operator memiliki ruang kerja dan banyak brand sendiri untuk Threads, Instagram Professional, dan Facebook Pages melalui API resmi.

Pilih brand, siapkan konten dan media, pilih akun serta waktu, lalu tekan **Jadwalkan**. Satu tindakan itu menyetujui publikasi otomatis. **Simpan draf** tetap draf. Jadwal berjalan melalui worker di server, sehingga tidak bergantung pada browser yang terbuka.

## Mulai mengembangkan

Prasyarat: Git, Node sesuai [`.node-version`](.node-version), npm, dan PostgreSQL 16. Dependensi dikunci dalam `package-lock.json`.

```sh
git clone https://github.com/adzrazh/sosiolab.git
cd sosiolab
npm ci
```

Siapkan database dan `.env` mengikuti [pengembangan lokal](docs/LOCAL_DEVELOPMENT.md), lalu:

```sh
npm run db:migrate
npm run owner:setup
npm run db:seed
npm run build
npm start
```

Buka [http://127.0.0.1:4310](http://127.0.0.1:4310). `db:seed` opsional, membuat brand demo pada database pengembangan. Jangan menjalankannya ke database produksi. `npm run dev` memantau perubahan backend; perubahan frontend tetap memerlukan build dan restart web.

Administrator awal dapat membuat undangan dari **Pengaturan ruang kerja**. Penerima membuat password, memasang MFA, lalu masuk ke workspace kosong untuk menautkan medsos miliknya sendiri. Tidak ada pendaftaran publik atau email undangan otomatis. Akses app Meta/tester diperiksa terpisah. Lihat [panduan undangan](docs/INVITATIONS.md).

## Alur kerja Git

Pada mesin owner, gunakan folder kerja **`D:\sosiolab`** untuk pengembangan sekaligus commit/push ke repository ini. Tidak perlu menyalin perubahan aplikasi ke folder lain. Di mesin lain, gunakan folder hasil clone masing-masing.

```sh
git status
git add <file-yang-diubah>
git commit -m "Jelaskan perubahan"
git push
```

Perubahan lokal masuk GitHub setelah di-commit dan di-push. `.gitignore` mempertahankan env, data/runtime, artifact dan arsip sesi lama sebagai file lokal; source baru serta workstream baru tetap terlihat oleh Git.

## Struktur

| Lokasi | Tanggung jawab |
| --- | --- |
| `apps/web/client` | UI React, composer, kalender, koneksi akun |
| `apps/web/server` | Fastify, autentikasi, route API dan konfigurasi runtime |
| `apps/worker` | Antrean, publikasi provider dan maintenance |
| `apps/mcp` | Server MCP stdio dengan grant terdelegasi |
| `packages/domain` | Aturan produk dan service bersama |
| `packages/database` | PostgreSQL dan migrasi berurutan |
| `packages/providers`, `packages/security` | Adapter API resmi dan credential vault |
| `scripts`, `deploy` | Tool pengembangan, backup dan source operasi |
| `tests` | Tes domain, HTTP, database, UI dan operasi |

## Pemeriksaan

```sh
npm run typecheck
npm run lint
npm run build
npm run check:docs
npm test
npx playwright install chromium
npm run test:e2e
```

Tes database memerlukan `TEST_DATABASE_URL` terisolasi; E2E membuat fixture dan server sendiri. CI menjalankan pemeriksaan statis, build dan tautan dokumen. Lihat [kontribusi](CONTRIBUTING.md) untuk cakupan tes lainnya.

## Untuk agen berikutnya

Baca [AGENTS.md](AGENTS.md), [kebijakan produk](PRODUCT_POLICY.md), [guide proyek](PROJECT_GUIDE.md), lalu [status source](NEXT_SESSION.md). [Arsitektur](docs/ARCHITECTURE.md) menjelaskan batas service dan worker. Catat scope serta hasil verifikasi di `docs/workstreams/` sebelum perubahan berarti.

Repository ini berisi source terbaru dari working tree saat persiapan 5 Desember 2026, termasuk perubahan aplikasi yang belum berada di commit lokal sebelumnya. Riwayat Git lama, catatan sesi privat, data produksi, secret, runtime portable, build, backup dan hasil tes tidak disertakan. Clone tidak membawa koneksi akun, database, atau status deployment produksi.

Source publisher Threads, Instagram dan Facebook tersedia, tetapi integrasi nyata default nonaktif pada konfigurasi pengembangan. Ketersediaan source bukan bukti fitur sudah aktif di server. Script release lama bergantung pada baseline tertentu; baca [panduan operasi](deploy/README.md) sebelum menggunakannya.

## Hak penggunaan

Kode aplikasi ini belum diberi lisensi open source. Repository publik tidak memberikan lisensi penggunaan ulang secara otomatis. Atribusi library ikon tersedia di [LICENSES](docs/design/icon-pack/LICENSES.md). Jangan menambahkan lisensi atas nama owner tanpa keputusan owner.
