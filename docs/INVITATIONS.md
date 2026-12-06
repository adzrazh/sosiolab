# Akses lewat undangan

SosioLab mendukung satu operator per workspace. Administrator instalasi dapat mengundang pengguna lain ke workspace kosong yang terpisah. Tidak ada pendaftaran publik atau billing. Pengguna undangan tidak mendapat hak mengundang.

## Mengundang

Masuk sebagai administrator awal, buka **Pengaturan ruang kerja → Undang pengguna**, isi email, lalu **Buat undangan**. Salin tautan dan bagikan langsung kepada penerima. Tidak ada email yang dikirim otomatis. Tautan ditampilkan sekali, berlaku 72 jam dan sekali pakai. Jika hilang, cabut undangan lalu buat yang baru. Daftar menampilkan hingga 100 undangan terbaru.

**Cabut undangan** membatalkan tautan yang belum dipakai. Undangan yang sudah dipakai adalah riwayat; mencabut tautan tidak menonaktifkan akun yang sudah dibuat. Manajemen menonaktifkan pengguna lewat panel belum termasuk fitur ini.

## Menerima

Buka tautan lengkap di browser milik penerima, isi nama ruang kerja dan password 12–128 karakter. Tambahkan kunci yang ditampilkan ke aplikasi autentikator, lalu masukkan kode 6 digit. Persiapan autentikator berlaku 15 menit; tombol periksa ulang menyiapkan kunci baru jika sudah kedaluwarsa. Setelah akun siap, masuk dengan password dan kode autentikator berikutnya.

Email mengikuti undangan dan tidak dapat diganti saat penerimaan. Akun, MFA dan workspace dibuat atomik; permintaan bersamaan tidak dapat memakai undangan dua kali. Tidak ada brand, konten, koneksi, credential atau jadwal owner yang disalin. Tambahkan brand milik sendiri, kemudian hubungkan medsos lewat login resmi.

## Akses Meta adalah langkah terpisah

Undangan SosioLab tidak memberikan role atau izin pada app Meta. Untuk **pengujian**, Threads memiliki Threads Tester yang diundang lewat App roles dan menerima undangan pada Website permissions. Akun pengujian Instagram ditambahkan lewat App Roles atau API Setup Instagram; Instagram yang didukung adalah akun Professional. Facebook memiliki Tester/Authorized App Tester, dan pengelola tetap perlu mempunyai akses Page yang sesuai. Role pengujian dipakai untuk pihak yang benar-benar menguji aplikasi.

Untuk pengguna tanpa role, permission yang dibutuhkan memerlukan persetujuan App Review/Advanced Access yang sesuai; app website sudah produksi tidak menyatakan app Meta telah disetujui. Mode, role, bisnis dan izin aktual perlu diperiksa di dashboard Meta. Kode SosioLab tidak mengundang atau mengubah role Meta secara otomatis.

Rujukan resmi diperiksa 5 Desember 2026: [Threads](https://developers.facebook.com/documentation/threads/get-started), [Instagram app setup](https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app), [App Roles](https://developers.facebook.com/documentation/development/build-and-test/app-roles), [tingkat akses](https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/data-handling-questions/faqs/).

## Keamanan dan pengembangan

Token acak 256 bit hanya disimpan sebagai hash di DB dan dibawa lewat fragment tautan, bukan query URL. UI menghapus fragment sesudah dibaca dan menahan token di memori. Endpoint prepare/accept menggunakan same-origin, CSRF, no-store/noindex dan rate limit IP/token. Password memakai scrypt bersama login. Seed autentikator terenkripsi di vault, terikat pada UUID pengguna/workspace; hanya dikirim ke pemegang undangan yang valid untuk enrollment.

Source baru memerlukan migrasi additive `023_invited_workspaces.sql`. Migrasi menandai owner awal sebagai administrator; bootstrap database baru menetapkannya melalui owner setup. Tidak mengubah migrasi lama. Produksi memvalidasi MFA setiap owner aktif. Recovery CLI memilih owner berdasarkan email dan mencabut hanya sesinya; pada instalasi multiowner, recovery tidak menghapus bucket login pengguna lain.

Backup schema023 memverifikasi 57 tabel. Restore check mencabut undangan pending, membersihkan enrollment dan sesi/MFA hanya pada database scratch; identitas administrator dan riwayat undangan tetap disimpan. Rollback kode harus tetap mendukung multiowner/schema023 setelah ada penerima; jangan kembali ke gate single-owner lama atau menghapus akun/schema baru untuk rollback.

Untuk pengembangan lokal, siapkan provider vault dengan `npm run provider:key:setup:local` jika belum ada; key existing tidak ditimpa. Jalankan tes dengan DB test sendiri. Aktivasi source lokal tidak menyatakan deployment selesai atau koneksi Meta pengguna baru sudah diizinkan.

## Paket pemasangan owner

Sesudah build dan pemeriksaan relevan, `python scripts/pack-invitations.py` memverifikasi hash current release, membekukan overlay dan menguji import Linux tanpa DB/API provider. Paket hanya di-staging, belum dipasang. `python scripts/install-invitations-owner.py --check` memeriksa paket lokal tanpa SSH.

Pemasangan harus dijalankan owner di terminal: `python scripts/install-invitations-owner.py`. Password sudo masuk langsung ke SSH/TTY. Installer memverifikasi baseline/root/hash, backup sebelum migrasi, jendela tanpa job aktif/jadwal 10 menit dekat, menghentikan web/worker secara terkontrol, memasang migrasi023, membandingkan hash data existing, lalu menyalakan kembali layanan yang tadinya aktif dan menguji backup/operasi. Tidak mengubah env/unit/nginx atau mengirim contoh posting.

SQL yang sudah terpasang disalin dari baseline server yang terverifikasi agar checksum byte tidak berubah. Rollback kompatibel mempertahankan backend schema023/multiowner dengan frontend lama; tidak menghapus pengguna atau restore DB utama. Paket tidak boleh diulang setelah hasil gagal/ambigu tanpa diagnosis laporan root yang aman. Setelah helper selesai, periksa endpoint publik, akun/UI, hash runtime, worker dan backup/offsite. Status staging atau exit helper saja bukan bukti seluruh produksi terverifikasi.

Pemeriksaan 6 Desember menemukan installer berhenti sebelum migrasi karena backup tidak berhasil dan disk VPS penuh. Jangan ulang paket gagal tersebut. Audit terpisah `python scripts/inspect-invitations-owner.py` mengumpulkan ukuran direktori dan kategori kegagalan backup dengan sudo owner langsung. Audit tidak menghapus, membuat backup, memigrasi atau me-restart layanan; laporan aman ada pada `/var/lib/sosiolab/operations/invitations-disk-audit.json`. Pemulihan ruang harus ditentukan dari inventaris aktual, dengan data/backup yang dipertahankan jelas sebelum tindakan penghapusan apa pun.
