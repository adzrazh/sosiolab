# Pemulihan setelah instal ulang Windows

Paket pemulihan privat mesin owner berada di **D:\Codex-Recovery\sosiolab-2026-12-12**, bukan GitHub. Pertahankan partisi D dan salin paket itu ke media eksternal sebelum format. D pada disk yang sama bukan perlindungan terhadap salah format atau kerusakan disk.

Periksa dan cadangkan file pribadi di Desktop, Documents, Downloads serta proyek lain di C secara terpisah. Cakupan paket ini adalah lingkungan kerja Codex/SosioLab dan bahan privat terpilih; audit seluruh pemakaian C belum selesai.

## Yang dipertahankan

- `D:\sosiolab`: checkout Git beserta `.env`, `.local`, data/backup lokal dan runtime portable. Jangan menghapus `.local` hanya karena tidak ada di GitHub.
- Arsip `private-recovery.aes`: skill kustom, konfigurasi, file autentikasi yang dipilih, SSH, aturan, automations dan riwayat sesi berbasis file. Daftar aktual ada di manifest lokal, tanpa isi credential.
- `RECOVERY-KEY.txt`: kunci dekripsi acak. Jangan kirim ke chat atau commit. Pindahkan **salinan** ke password manager atau USB terpisah; kunci dan arsip di drive yang sama tidak melindungi dari pihak yang dapat membaca keduanya. Jangan menghapus satu-satunya kunci.
- Inventaris skill/plugin dan versi alat serta salinan script pemulihan berada bersama paket.

Backup ini tidak mengekspor Windows Credential Manager, cookie browser atau sesi Windows yang terikat DPAPI. Tidak menjanjikan pemulihan database internal Codex yang sedang aktif. Riwayat file dicadangkan saat aplikasi berjalan; percakapan aktif dapat berlanjut setelah snapshot dibuat. Login Codex, GitHub dan koneksi plugin mungkin perlu diulang. Tidak ada credential yang dimasukkan ke repository publik.

## Urutan pemulihan

1. Pasang Windows hanya pada partisi sistem yang sudah diidentifikasi. Pastikan D dan salinan eksternal tetap ada. User Windows baru mungkin harus mengambil ownership folder backup melalui akun administrator karena ACL memakai SID lama.
2. Pasang Git, Codex desktop, Python 3 dan PostgreSQL 16 jika diperlukan untuk pengembangan. Untuk SosioLab pakai **Node 24.22.1** sesuai `.node-version`; runtime portable di `.local/runtime/node-v24.22.1-win-x64` juga sudah berada di D. Node 20 pada PATH mesin lama tidak memenuhi kebutuhan repo.
3. Verifikasi arsip dengan Node:

   ```powershell
   node D:\Codex-Recovery\sosiolab-2026-12-12\windows-recovery.mjs verify D:\Codex-Recovery\sosiolab-2026-12-12
   node D:\Codex-Recovery\sosiolab-2026-12-12\windows-recovery.mjs extract D:\Codex-Recovery\sosiolab-2026-12-12 D:\Codex-Restore-Staging
   ```

   Direktori staging harus kosong. Script memeriksa autentikasi AES-GCM dan checksum sebelum mengekstrak serta memeriksa checksum setiap file. Hasil ekstrak berisi rahasia: batasi akses, jangan masukkan ke Git, hapus staging setelah pemulihan diverifikasi.
4. Tutup Codex sebelum menyalin `.codex/skills`, `.agents`, `AGENTS.md`, rules dan konfigurasi yang ditinjau dari staging ke home user baru. Sesuaikan path `C:\Users\pajak` bila nama user berubah. Jangan menimpa auth baru secara otomatis; login ulang lebih andal. Pasang kembali plugin dari inventaris melalui aplikasi dan hubungkan ulang layanan. Jangan mengaktifkan automation lama sebelum meninjau jadwal dan path.
5. Pulihkan `.ssh` bila masih diperlukan dan batasi ACL private key ke user baru. Jangan menampilkan isi key. GitHub Credential Manager dan passphrase key mungkin meminta login lagi.
6. Buka `D:\sosiolab`. Jalankan `git fetch origin` dan `git status`. Bila D hilang, clone [repository](https://github.com/adzrazh/sosiolab), tetapi clone **tidak** membawa `.env`, `.local`, DB atau kredensial.
7. Ikuti [pengembangan lokal](LOCAL_DEVELOPMENT.md). Gunakan `npm ci`; Chromium Playwright bisa dipasang ulang bila perlu. Jangan bootstrap database baru di atas cluster existing atau menjalankan deployment/helper produksi lama untuk menguji pemulihan.

Tidak ada perubahan layanan produksi dalam persiapan instal ulang ini. Backup PC ini bukan pengganti backup database/media produksi.
