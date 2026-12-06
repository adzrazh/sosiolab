# Akses lewat undangan dan ruang kerja terpisah — 5 Desember 2026

## Scope dan keputusan owner

Owner meminta agar saudara dapat menggunakan SosioLab lewat undangan, memiliki login dan ruang kerja sendiri, lalu menautkan medsos sendiri. Ini memperluas model satu operator per instalasi menjadi satu owner per workspace dengan administrator instalasi yang mengundang. Tidak membuka pendaftaran publik, SaaS/billing atau auto-engagement.

## Acceptance

- Administrator asal dapat membuat, melihat status dan mencabut undangan lewat Pengaturan. Pengguna undangan tidak mendapat hak mengundang pengguna lain.
- Undangan terikat email, sekali pakai, kedaluwarsa, token hanya di-hash di DB; tautan dibagikan sendiri oleh owner (tidak ada pengiriman pesan otomatis).
- Penerimaan undangan membuat password, MFA dan workspace kosong secara atomik. Tidak membuat konten/contoh posting atau menyalin data/credential owner.
- MFA produksi tetap wajib bagi setiap owner. Login, sesi, OAuth, konten, media, scheduler dan MCP tetap memakai scope workspace/brand/account yang benar.
- Tidak ada token undangan, seed MFA/password atau respons privat mentah pada log/audit/query URL. Endpoint sensitif no-store, same-origin/CSRF dan rate limit.
- Migrasi additive baru; jangan edit migrasi terpasang. Perbarui recovery/backup/count schema dan dokumentasi yang mengasumsikan satu owner global. Pertahankan job/koneksi existing.
- Verifikasi domain/HTTP, expiry/revocation/replay/race, auth/MFA/startup, isolasi dua workspace dan UI, typecheck/lint/build/dokumen. Tes hanya DB test terisolasi dan provider fixture, tanpa publish nyata.

## Deployment dan batas

Source lokal bukan bukti produksi aktif. Deployment harus meninjau baseline/hash/schema/backup/worker aktual dan membutuhkan owner-TTY bila sudo diperlukan. Rollback kode satu-owner lama tidak kompatibel setelah undangan diterima; schema/data pengguna baru tidak boleh dihapus untuk rollback.

## Hasil

## Hasil source dan pengujian

- Implementasi `InvitationService`, endpoint admin/penerima, UI Pengaturan/halaman undangan, password primitive bersama, MFA atomik dan migrasi023. Administrator awal dipisahkan dari owner workspace undangan. Tidak ada pendaftaran umum atau pengiriman email otomatis.
- Runtime memverifikasi MFA seluruh owner aktif, recovery CLI memilih email dan tidak mencabut sesi/bucket pengguna lain. Notification setup/test memilih workspace administrator. Backup schema023 memverifikasi 57 tabel persistent (59 tabel fisik termasuk sesi/login bucket); restore mencabut pending invitation dan membersihkan seed enrollment pada scratch.
- 42 tes regresi HTTP/auth, production gate, operasi/backup Facebook/Instagram, penjadwalan owner dan video lulus. Suite undangan/guard/ops terakhir 12 tes lulus; upgrade/restore undangan 2 tes lulus; 7 tes transfer/delegasi sebelumnya lulus. Percobaan awal dua assertion fixture (jumlah tabel fisik dan jam fixture) diperbaiki dan tes terkait diulang lulus.
- 7 E2E lulus: 2 alur undangan dan 5 alur video/Reel/draf/media existing. Screenshot desktop/mobile diperiksa; tidak ada overflow atau error browser. Pengujian memakai akun/seed sintetis, DB test terisolasi dan adapter provider fixture; tidak mengirim posting nyata.
- 5 tes Python batas paket/rollback lulus. Typecheck/lint/build/dokumen lulus; build masih memberi warning chunk >500 kB. CI ditambah job PostgreSQL16 dengan role aplikasi non-superuser untuk undangan/auth/guard.
- Migrasi001–022 tidak diedit. Tidak memigrasi database utama lokal/produksi untuk pengujian. Cluster PostgreSQL lokal khusus SosioLab hanya dimulai kembali untuk DB test.

## Baseline produksi dan paket

SSH baca-saja menemukan current `/opt/sosiolab/releases/20261204-facebook-start-fix-78cf6ee53ba7` dengan web/Threads/Instagram aktif. Inventaris 299 file dibandingkan terhadap Git; selain file fitur ini, tiga perbedaan adalah perbaikan upload/validator lokal yang lebih baru daripada deployment. Source terbaru lokal dipertahankan, versi server hanya disimpan sebagai bukti pembanding privat. Paket menyertakan client/backend upload yang kompatibel dengan build; tes video/transfer/E2E terkait lulus.

Paket overlay disiapkan terhadap proof/hash rilis tersebut, dengan import Linux, password roundtrip dan bash syntax lulus tanpa DB/API provider atau perubahan runtime. Hanya di-staging, belum ada sudo/cutover. Installer owner memverifikasi current/root/hash, backup55 sebelum migrasi, jendela tanpa pengiriman aktif/jadwal 10 menit dekat, snapshot/hash data existing, migrasi additive023, restart hanya layanan SosioLab yang tadinya aktif, backup57/check dan rollback backend kompatibel. SQL terpasang disalin byte-asli dari baseline server; tidak ada downgrade/restore DB utama. Pengulangan helper hasil gagal/ambigu ditolak sampai diagnosis.

Paket final: 30 file payload, SHA256 `089800af02c3875f814df0995775108aa0453c7bd67022a9e0b3a3912ef6c337`, konfigurasi owner privat `.local/invitations-release/owner.json`. Mode `--check` memverifikasi archive, installer dan semua source/aset terhadap paket final, lulus. Tidak ada password/token atau paket staging yang masuk Git. Pemeriksaan dokumentasi terakhir: 14 Markdown/30 tautan, lulus.

Feature dipush sebagai commit `7248087`; kedua job GitHub Actions (check dan invitations/PostgreSQL) lulus pada [run47506181703](https://github.com/adzrazh/sosiolab/actions/runs/47506181703). Hardening installer berikutnya menata permission direktori sebelum menambahkan symlink dependency bersama, sehingga traversal chmod tidak menyentuh dependency baseline. Lima tes batas paket/rollback dan validasi Linux paket terakhir lulus kembali. Tidak ada pemasangan produksi dilakukan.

`sudo -n true` mengonfirmasi password diperlukan. Sesuai AGENTS, owner memasukkannya langsung di terminal. Setelah source/paket terakhir terverifikasi, jalankan `python scripts/install-invitations-owner.py` dari checkout ini; mode `--check` hanya memeriksa paket dan tidak melakukan SSH/sudo. Produksi belum dinyatakan mendukung undangan sampai owner menjalankan helper dan hasil root/public/UI/worker/backup/offsite diverifikasi.

## Verifikasi setelah owner menjalankan helper — 6 Desember 2026

Laporan root paket `089800af…` menyatakan `completed:false`, tahap `pre_migration_backup`, `do_not_retry:true`. Current tetap rilis 4 Desember dan empat layanan web/Threads/Instagram/Facebook aktif. Tidak ada folder candidate/rollback baru, migrasi/cutover tidak dijalankan, tidak ada restore DB utama. Backup service exit1 pada 07:21:47–07:21:52 WIB; backup valid terbaru masih generasi `20261201T223458Z`, schema022/55 tabel, MFA valid pada saat backup itu.

Diagnosis baca-saja: 399 file proof rilis current cocok, seluruh trust ownership/mode lolos dan shell syntax/line ending normal. Filesystem `/dev/sda1` 100% terpakai, sisa 11.280 KiB, inode baru 5% terpakai. Kekurangan ruang adalah hambatan nyata untuk backup; alasan privat service lebih rinci memerlukan pemeriksaan root yang aman. Jangan ulang installer lama. Inventaris pemakaian ruang sendiri dan langkah pemulihan harus konkret sebelum meminta owner menjalankan helper baru.

Inventaris user-level hanya lengkap untuk release/source/staging dan backup terenkripsi, sekitar2,6GB/20MB/7,6GB; direktori media, DB, plaintext backup dan restore terlindungi tidak dapat dihitung dari user SSH. Tidak menyimpulkan folder mana yang dapat dihapus dari jumlah parsial ini. Audit root terpisah `scripts/inspect-invitations-owner.py` disiapkan: hanya ukuran, metadata generation dan kategori error yang di-whitelist; tidak membaca isi dump/media/credential, tidak mengulang backup/installer, tidak menghapus atau restart. Hasil aman disimpan pada `/var/lib/sosiolab/operations/invitations-disk-audit.json`, root/moni0640. Menunggu owner memasukkan sudo langsung untuk audit ini, lalu agen membaca hasil dan menyusun tindakan pemulihan yang reviewable.

Audit `--check` lulus tanpa SSH; tiga tes Python parsing nama generation, delimiter du dan allowlist perintah tanpa destruksi lulus. Dokumentasi dan staged whitespace diperiksa. CI menyertakan tes audit. Tidak menyiapkan atau menjalankan ulang paket pemasangan baru pada filesystem yang masih penuh.

Audit root berikutnya sudah dibaca, termasuk cache operations17,12GB dan tiga media snapshot parsial6,5GB. Pemulihan ruang dan perbaikan proses backup ditangani terpisah pada [workstream storage](backup-storage-recovery-2026-12-06.md). Tidak ada penghapusan, backup baru, migrasi atau restart yang dijalankan agen; paket pemulihan khusus owner sudah disiapkan. Undangan tetap belum aktif produksi.

## Pemeriksaan akses Meta terpisah

Rujukan resmi Meta diperiksa: Threads Tester harus menerima undangan melalui Website permissions; akun pengujian Instagram ditambahkan lewat App Roles/API Setup; Facebook memiliki Tester/Authorized App Tester. Role tester untuk pengujian, sementara non-role memerlukan review/akses izin yang sesuai. Tidak mengubah mode/role/izin app Meta. Rujukan dan batas ada pada [panduan undangan](../INVITATIONS.md).
