# Status source dan kelanjutan

## Undangan — siap lokal, menunggu pemasangan owner 5 Desember 2026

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
