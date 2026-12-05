# Satukan checkout pengembangan dan GitHub — 5 Desember 2026

## Scope dan acceptance

Owner memilih satu folder kerja: `D:/sosiolab` harus terhubung langsung ke repository GitHub yang sudah dibuat. Tidak lagi menyalin perubahan ke folder `sosiolab-github`.

- Cadangkan metadata Git lama dan dokumen lokal yang diganti di `.local`, tanpa menghapus source/perubahan/data lokal.
- Hubungkan checkout existing ke baseline `main` GitHub tanpa force-push atau checkout/reset yang menimpa source.
- Ambil dokumentasi onboarding bersih yang sudah dibuat, pertahankan kebijakan produk, perluas `.gitignore` agar arsip lokal lama tidak terunggah.
- Verifikasi hash source aplikasi/migrasi dan file privat tanpa membaca/mencetak secret; inventaris Git hanya memuat aplikasi dan dokumen relevan.
- Catat alur satu folder pada README/guide, periksa dokumentasi, commit/push perubahan repository yang relevan, dan verifikasi remote/CI.

## Hasil

`D:/sosiolab` memakai baseline GitHub dan upstream `origin/main`. Riwayat Git sebelum penyatuan, patch/status awal serta dokumen yang diganti dicadangkan secara privat pada `.local/git-before-unify-20261205-160024`; metadata lama terverifikasi menuju commit `1759e58` dan connectivity check lulus. Salinan `sosiolab-github` dipindah ke arsip privat di backup yang sama, sehingga hanya folder kerja asal yang dipakai untuk pengembangan/push.

Tidak ada checkout atau reset yang menimpa working tree. Source yang dipertahankan diperiksa memakai manifest SHA-256: 479 file aplikasi/packages/scripts/tests/deploy tidak berubah, 22 migrasi cocok byte Git, metadata file privat yang diperiksa tidak berubah. Database, runtime, media, secret, arsip dan helper sesi tetap lokal. Source/dokumen baru tidak diblokir `.gitignore`; dokumen historis existing dikecualikan dengan path spesifik.

README, guide dan status pekerjaan menjelaskan alur satu folder. `check:docs` lulus (12 Markdown/25 tautan) dan inventaris Git 503 file bebas artifact/credential-file terlarang. Perubahan ini hanya Git/config ignore/dokumentasi; suite DB/E2E dan produksi tidak dijalankan. Commit/push dari folder kerja yang sama dan hasil CI diverifikasi terpisah.
