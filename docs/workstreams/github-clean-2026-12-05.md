# Baseline GitHub — 5 Desember 2026

## Scope

Ambil source terbaru working tree owner, termasuk perubahan belum di-commit. Bentuk repository baru tanpa history lama, secret, data/runtime lokal, build, backup, screenshot, log, catatan sesi dan arsip. Pertahankan aplikasi, migrasi, dependency lock, tes, source tooling operasi dan atribusi ikon. Source operasi yang dibutuhkan oleh tes/release dipertahankan; baseline historis bukan instruksi menjalankan ulang helper.

Dokumentasi diganti menjadi onboarding mandiri: README, instruksi agen, kebijakan produk, setup lokal, arsitektur, kontribusi, status source dan batas deployment. Tambahkan ignore dan CI statis/build/dokumen. Tidak deploy atau mengirim konten sosial.

## Acceptance dan verifikasi

Inventaris source/config yang masuk Git bebas file runtime/credential dan artifact; riwayat dimulai dari commit baseline baru. Cek tautan Markdown, typecheck, lint dan build pada salinan bersih. Tes DB/E2E tidak memakai data/credential mesin asal. Hasil pemeriksaan dicatat sebelum push.

## Hasil lokal

- `npm ci --no-audit --no-fund`: lulus, 238 package; lockfile tidak berubah.
- Typecheck, lint dan build: lulus. Build memberi peringatan chunk JavaScript di atas 500 kB.
- `check:docs`: 11 Markdown, 24 tautan lokal dan code fences lulus.
- 5 tes terisolasi: backup proof, private enrollment, dan public readiness/asset verification lulus. CI juga menjalankan tes tersebut.
- Audit inventaris: 502 file sekitar 3,5 MB; tidak ada artifact terlarang atau pola credential umum yang terdeteksi. Seluruh file `apps/` dan `packages/` cocok hash-nya dengan working tree asal.
- Ignore terverifikasi untuk env privat, runtime, dependency, build, hasil tes dan dump. Tidak ada `.git` lama dibawa.
- Atribut Git migrasi mempertahankan byte asli agar clone lintas OS tidak mengubah checksum SQL. Dua trailing whitespace bawaan pada UI dipertahankan agar source aplikasi tetap sama dengan working tree owner.

Tes DB/E2E tidak dijalankan karena clone belum memiliki database test sendiri; tidak menyalin credential/data lokal asal. Percobaan menjalankan semua `.test.mjs` langsung dengan Node menemui tes release yang memerlukan staging privat historis dan tes TypeScript yang memerlukan loader `tsx`; ini bukan suite mandiri untuk clone baru. Kebutuhan argumen/staging dijelaskan di CONTRIBUTING. Pemeriksaan awal sempat dijalankan saat ekstraksi dependency belum selesai; pemeriksaan statis/build kemudian diulang dan lulus setelah file dependency tersedia. Tidak ada deployment, mutasi konten produksi atau panggilan publish sosial.
