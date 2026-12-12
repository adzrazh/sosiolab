# Persiapan instal ulang Windows — 12 Desember 2026

## Scope dan acceptance

Owner meminta repository siap dipulihkan, GitHub mutakhir, inventaris skill/lingkungan kerja, dan backup kredensial di luar C. Simpan recovery lokal di D di luar Git, dengan enkripsi portabel untuk bahan privat. Jangan mengubah produksi atau menghapus data owner. Pembersihan hanya artefak build/tes yang dapat dibuat ulang setelah backup terverifikasi.

## Verifikasi yang direncanakan

- Fetch remote, bandingkan HEAD/upstream, tinjau diff sebelum commit/push.
- Inventaris lokasi dan versi alat, skill kustom, plugin, konfigurasi, dan file autentikasi tanpa menampilkan isinya.
- Verifikasi checksum salinan skill dan roundtrip arsip privat terenkripsi; kunci pemulihan harus tersedia di D dan dipindah owner ke tempat terpisah sebelum format.
- Simpan panduan restore dan inventaris lokal; dokumentasi publik bebas credential.
- Bedakan backup lokal dari backup eksternal: D tidak melindungi bila seluruh disk diformat.

## Status

Paket privat selesai di `D:\Codex-Recovery\sosiolab-2026-12-12`. Dekripsi penuh dan checksum plaintext lulus: 1.435 file, 2.040.468.441 byte sumber, arsip 2.009.082.242 byte. Semua 30 definisi skill pada inventaris cocok dengan manifest. Tidak ada tindakan produksi.

## Catatan pelaksanaan

- GitHub awal: HEAD dan origin/main identik pada c094970, hasil fetch berhasil.
- Scope C: inventaris skill/plugin, versi alat, dan audit ukuran parsial. Audit penuh sistem dihentikan; tidak mengklaim seluruh pemakaian C telah dipetakan.
- ACL paket D diverifikasi hanya user owner, SYSTEM, Administrators. Kunci tetap memerlukan salinan terpisah milik owner.
- Percobaan arsip pertama gagal pada batas string Node saat membaca file backup lama besar; tidak memiliki manifest valid dan bukan backup siap pakai. Implementasi diperbaiki menjadi chunk 64 KiB; tujuan baru terpisah dari paket lain yang sudah ada.
- Laporan test-results/.last-run.json dibersihkan; .env, .local, node_modules dan build dipertahankan.
- Contoh path PostgreSQL Windows yang mengandung control character diperbaiki.

## Hasil verifikasi

- Node portable aktual: v24.22.1. Node PATH lama: v20.20.2; kebutuhan proyek tetap Node 24.
- `windows-recovery.mjs verify`: AES-256-GCM dan SHA-256 seluruh plaintext lulus pada arsip asli. Pemulihan file aktual tidak ditulis sebagai plaintext; ekstraksi diuji memakai fixture terisolasi.
- `windows-recovery-check.mjs`: roundtrip file lebih dari satu chunk, checksum file, penolakan target berisi, penolakan overwrite backup dan penolakan ciphertext yang diubah lulus. Pembacaan/pemrosesan dibatasi per chunk; versi akhir memakai 1 MiB per record dan buffer baca arsip 4 MiB.
- Pemeriksaan dokumen: 17 Markdown, 36 tautan lokal dan code fences lulus. `git diff --check` lulus. Aplikasi tidak diubah; build/tes domain/produksi tidak dijalankan ulang.
- Inventaris lokal: skill, 27 paket plugin beserta versi cache, versi alat, paket Python/npm global, dan daftar aplikasi Windows. Kredensial, SSH dan konfigurasi terpilih berada dalam arsip terenkripsi. Windows Credential Manager/DPAPI tidak diekspor.
- `RECOVERY-KEY.txt`, `.aes`, `.env` dan `.local` diabaikan Git. Daftar tracked credential-pattern hanya menemukan `.env.example`. ACL folder/kunci diverifikasi untuk owner, SYSTEM dan Administrators. Helper juga membatasi ACL direktori ekstraksi di Windows.
- Percobaan pertama yang gagal dibersihkan setelah arsip pengganti terverifikasi; paket lain yang sudah ada tetap dipertahankan. Hasil lokal rinci berada di `verification.json` pada paket D.

## Batas dan langkah owner

Salin paket D ke media eksternal, simpan salinan kunci di password manager/USB terpisah, pertahankan partisi D, dan cadangkan file pribadi/proyek C lain sebelum format. Audit ukuran C bersifat parsial. Sesi login dan koneksi plugin mungkin perlu autentikasi ulang; riwayat file bukan janji pemulihan database internal/UI Codex. `.env` dan `.local` SosioLab tetap di D dan tidak dibawa oleh clone GitHub.
