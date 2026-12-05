# Tooling operasi dan deployment

Direktori ini berisi source unit systemd, konfigurasi proxy/database, pemeriksaan backup dan beberapa installer/overlay release. Sebagian helper terikat nama rilis, schema atau baseline historis; keberadaannya tidak berarti aman dijalankan ulang atau cocok untuk server baru.

Tidak ada credential, data server, backup, receipt privat atau paket release yang disertakan. Konfigurasi contoh perlu diisi privat. Domain dan path deployment dalam source lama adalah konteks implementasi asal, bukan konfigurasi otomatis untuk clone baru.

## Sebelum deployment

Inventaris current release dan hash source, schema aktual, konfigurasi/keyring, akun/worker, backup serta layanan lain di host. Susun rilis yang membawa seluruh backend/client berubah, verifikasi backup kompatibel, tinjau migrasi additive serta rollback kode. Jangan menggunakan installer fresh-only pada server existing, mengulang helper selesai/gagal tanpa diagnosis, atau menurunkan schema untuk rollback.

Sesudah cutover, verifikasi web dan worker yang relevan, hash/source/public assets, operasi backup/check serta UI. Pemeriksaan backup/check harus mengikuti current release root-owned yang hash-nya valid, bukan whitelist nama folder rilis lama. Deployment lokal/CI bukan bukti kondisi produksi.

Owner memasukkan sudo, OAuth dan MFA langsung bila diperlukan; jangan membaca atau meminta nilainya. Jangan menjalankan pilot/tes dengan mengirim konten contoh ke akun sosial nyata. Jangan mengubah jadwal/konten produksi existing tanpa tindakan owner yang diminta.

Untuk instalasi baru, buat rencana berdasarkan runtime/server aktual dan konfigurasi contoh, bukan urutan perintah historis. Tidak ada klaim satu script di direktori ini menyediakan instalasi production universal.
