# Instruksi aktif agen SosioLab

## Sumber keputusan

Permintaan owner terbaru mengalahkan keputusan lama. Baca [PRODUCT_POLICY](PRODUCT_POLICY.md), [NEXT_SESSION](NEXT_SESSION.md), [PROJECT_GUIDE](PROJECT_GUIDE.md), dan workstream terkait. Repository hasil clone tidak membawa bukti runtime, PID, akses server, credential atau izin dari mesin asal.

## Produk

- Produk privat dengan undangan: satu operator per workspace, banyak brand; administrator instalasi mengundang pengguna ke workspace terpisah. Threads, Instagram Professional dan Facebook Pages. Pendaftaran publik, TikTok, SaaS/billing dan auto-engagement hanya ditambah bila diminta.
- Brand aktif menetapkan konteks seluruh halaman. Percobaan OAuth yang belum selesai bukan akun aktif kedua.
- Satu tindakan **Jadwalkan** menyetujui isi, media, akun dan waktunya. Jangan menambah review kedua, izin rutin 30 hari atau persetujuan format tambahan.
- **Simpan draf** tidak menjadwalkan atau menerbitkan. Jadwal sah diproses otomatis oleh worker server.
- Default jeda lama atau baris kontrol yang tidak ada bukan jeda manual owner. Jeda eksplisit, emergency stop, koneksi dicabut, validasi format dan batas provider tetap berlaku.
- Diagnostik/jeda manual adalah pengaturan lanjutan. Aksi batal/hapus harus mudah ditemukan.
- Hapus konten lokal tidak menghapus posting eksternal. Pertahankan audit dan hasil kirim ambigu.

## Pelaksanaan

- Kerjakan permintaan yang sudah diotorisasi tanpa meminta izin yang sama lagi.
- Sebelum perubahan berarti, catat scope, acceptance dan verifikasi relevan pada `docs/workstreams/`. Pertahankan perubahan lain pada checkout; jangan force-push.
- Web, worker dan MCP memakai service domain/backend yang sama. Isolasi workspace/brand/account, binding akun tetap, snapshot, versi, idempotensi dan audit harus benar.
- Jangan mengimpor database/auth/env/runtime produk Moni/BotMoni. Jangan mencetak token, secret, OAuth code/state, cookie atau respons privat mentah.
- Owner memasukkan password sudo, OAuth atau MFA langsung bila benar-benar diperlukan. Jangan membaca atau meminta nilainya. Helper owner-TTY dijalankan owner.
- Jangan mengirim contoh ke akun nyata untuk mengetes. Konten/jadwal produksi tidak diedit, dihapus atau dibatalkan tanpa tindakan owner yang diminta.
- Hasil publish ambigu tidak diulang buta; jadwal lewat tidak dikejar/requeue otomatis. Pembatalan saat request berjalan tidak boleh disebut pasti berhasil.
- Deployment harus membawa backend/client yang berubah, baseline/hash, backup kompatibel, rollback dan pemeriksaan layanan. Jangan mengulang helper selesai/gagal tanpa diagnosis dan langkah baru.
- Backup/check harus memverifikasi current yang root-owned beserta hash, bukan membatasi nama rilis lama. Uji operasi sesudah cutover.
- Migrasi yang sudah diterapkan immutable. Verifikasi source/database aktual; jangan down-migrate atau restore database utama untuk rollback kode.
- Jalankan pemeriksaan relevan dan bedakan hasil lokal dari produksi terverifikasi. Jangan menjalankan script release historis hanya karena ada di repository.

AI terdelegasi mengikuti grant owner dan kebijakan AI; consent penjadwalan owner tidak memperluas akses AI.
