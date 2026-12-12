# Status source dan kelanjutan

## Persiapan instal ulang Windows — 12 Desember 2026

Owner meminta pemulihan lingkungan Codex/skill dan kredensial di luar C serta sinkronisasi GitHub. Panduan: [pemulihan Windows](docs/WINDOWS_RECOVERY.md); bukti/status: [workstream](docs/workstreams/windows-reinstall-readiness-2026-12-12.md). Paket privat disiapkan di `D:\Codex-Recovery\sosiolab-2026-12-12`. Pertahankan `D:\sosiolab`, terutama `.env` dan `.local`; GitHub tidak membawa data tersebut. Jangan menganggap persiapan PC ini sebagai pemeriksaan/deployment produksi baru.

## Undangan — pemasangan tertahan disk VPS penuh, 6 Desember 2026

Owner sudah menjalankan helper paket `089800af…`, tetapi laporan root menunjukkan gagal `pre_migration_backup` sebelum migrasi/cutover. Current tetap rilis 4 Desember; empat layanan aktif. Disk `/dev/sda1` 100%, tersisa sekitar11MB; backup terenkripsi valid terakhir masih1Desember (schema022/55). Source/hash current399file lulus, tidak ada candidate/rollback undangan dibuat. Jangan ulang installer lama. Audit ruang yang hanya bisa dibaca root disiapkan lewat `python scripts/inspect-invitations-owner.py`; tidak menghapus, restart, backup atau migrasi. Setelah laporan tersedia, tentukan pemulihan ruang secara konkret dan verifikasi backup sebelum menyiapkan pemasangan baru. [Diagnosis dan batas](docs/workstreams/invited-workspaces-2026-12-05.md).

Audit root kini sudah dibaca: media utama6,57GB; operations17,12GB, plaintext snapshot15,82GB, scratch restore5,22GB. Log mengonfirmasi disk full. Paket pemulihan operasi terpisah sudah diuji/staging, belum dijalankan: `python scripts/recover-backup-storage-owner.py --apply`. Batasnya hanya cache yang terbukti duplikat dan media snapshot gagal yang identik dengan media utama. Semua dump DB lama, snapshot lengkap, backup valid dan vault unik tetap. Helper memasang publikasi arsip streaming/atomic move dan capacity guard, lalu backup/check tanpa migrasi/restart web/worker. Jangan ulang helper undangan lama; setelah pemulihan sehat, paket undangan harus dipin terhadap baseline operasi baru. [Scope/bukti pemulihan](docs/workstreams/backup-storage-recovery-2026-12-06.md).

## Source undangan — siap lokal sejak 5 Desember 2026

Owner mengotorisasi undangan pengguna keluarga dengan workspace/login/MFA terpisah. Source feature dan migrasi023 tersedia; status tes/paket ada pada [workstream undangan](docs/workstreams/invited-workspaces-2026-12-05.md). Belum dipasang produksi dalam pekerjaan ini. Pemeriksaan SSH baca-saja menemukan current rilis `20261204-facebook-start-fix-78cf6ee53ba7`, lebih baru dari catatan November di bawah; web/Threads/Instagram aktif. Pemasangan memerlukan sudo owner langsung, bukan password lewat agen/chat. Panduan alur pengguna dan akses Meta: [Undangan](docs/INVITATIONS.md).

## Checkout aktif — 5 Desember 2026

Pengembangan owner dan push GitHub memakai satu folder: `D:\sosiolab`, branch `main`, upstream `origin/main` pada `adzrazh/sosiolab`. Source aplikasi terbaru dipertahankan; metadata Git lama dan dokumen sebelumnya dicadangkan di `.local`. Arsip lama tetap lokal melalui `.gitignore`. Baca [workstream penyatuan checkout](docs/workstreams/unify-github-checkout-2026-12-05.md). Tidak ada deployment atau mutasi database dalam pekerjaan repository ini.

## Baseline repository — 5 Desember 2026

Repository bersih ini diambil dari source terbaru di checkout owner, termasuk perubahan yang belum di-commit. Git dimulai dari baseline baru; riwayat operasi, handoff privat, helper `.cmd` sesi, data lokal dan credential tidak dibawa.

Source mencakup web React/Fastify, service domain, MCP stdio, worker Threads/Instagram/Facebook, video upload, pembatalan/penghapusan konten dan migrasi hingga `022_resumable_video_upload.sql`. Jangan menyimpulkan schema produksi dari jumlah migrasi di repository. Jalankan runner migrasi pada database pengembangan baru.

Verifikasi produksi terakhir yang dicatat checkout asal bertanggal 9 November 2026: otomatis Threads/Instagram, kalender/video, koneksi ringkas dan aksi konten; Facebook publisher dan MCP remote/runner AI belum aktif saat itu. Kondisi tersebut bukan pemeriksaan produksi pada tanggal baseline ini. Tidak ada akses server atau akun sosial yang disertakan.

## Memulai pekerjaan baru

1. Baca kebijakan produk dan instruksi agen.
2. Siapkan lingkungan sendiri sesuai [panduan lokal](docs/LOCAL_DEVELOPMENT.md), tanpa menyalin DB/token dari produk atau mesin lain.
3. Jalankan pemeriksaan relevan dan catat hasil di workstream pekerjaan.
4. Periksa deployment aktual sebelum mengubah produksi. Jangan mengulang helper yang baseline/hasil sebelumnya belum dipastikan.

Lihat [pemeriksaan baseline](docs/workstreams/github-clean-2026-12-05.md) untuk hasil verifikasi repository ini.
