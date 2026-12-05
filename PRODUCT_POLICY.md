# Kebijakan produk aktif SosioLab

## Akses lewat undangan — 5 Desember 2026

Owner mengotorisasi pengguna keluarga lewat undangan. Administrator instalasi mengundang; penerima membuat login, MFA dan workspace sendiri, lalu menautkan medsosnya sendiri. Setiap workspace dimiliki satu operator dan data/credential/konten/jadwalnya terisolasi. Hak mengundang tidak diwariskan kepada pengguna undangan. Pendaftaran publik, billing dan auto-engagement tetap tidak ditambahkan. Ini mengganti batas satu operator per instalasi yang bertentangan; alur Jadwalkan tetap berlaku bagi masing-masing owner workspace.

8 November2026. Ini mengganti aturan fondasi/pilot yang bertentangan dengan permintaan owner terbaru. Kebijakan ini tidak menyatakan fitur lokal sudah dipasang produksi; status deployment ada pada NEXT_SESSION.

## Penjadwalan owner

1. Pilih konten, media, akun dan waktu, lalu tekan **Jadwalkan** sekali. Tindakan itu sekaligus menyetujui posting otomatis.
2. Tidak ada review manual kedua, izin rutin30hari atau izin format tambahan untuk jadwal owner yang sah. Approval snapshot tetap dibentuk backend sebagai bukti persetujuan, bukan tugas UI tambahan.
3. Membuat konten atau **Simpan draf** tidak menjadwalkan/menerbitkan sendiri. Owner tetap menentukan tanggal dan jam.
4. Antrean di VPS berjalan otomatis. Backup dan notifikasi dipantau tanpa menjadi gerbang persetujuan berkala. Identitas/akses/kuota yang perlu diperiksa diperbarui otomatis dalam batas API.
5. Jeda eksplisit dan emergency stop tetap berlaku. Defaultpaused dari koneksi lama atau baris kontrol yang tidak ada bukan jeda manual pada jalur owner otomatis.

## Koneksi dan tampilan

- Satu status koneksi harus menjawab dengan jelas apakah akun terhubung. Akun aktif didahulukan; percobaan login belum selesai bukan akun aktif kedua.
- Hindari badge/teks izin teknis yang menimbulkan kesan konten menunggu persetujuan. Jeda manual, diagnostik dan riwayat masalah berada di pengaturan lanjutan.
- Kendali akun bukan langkah wajib alur membuat konten. Kalender dan konten menyediakan aksi batal/hapus langsung.
- Perubahan isi/akun/waktu menghasilkan snapshot baru ketika owner menekan Jadwalkan; tidak memakai persetujuan lama untuk isi yang berbeda.

## Pembatalan dan penghapusan

- Batalkan jadwal mempertahankan konten untuk dipakai lagi. Pembatalan menggunakan versi dan service scheduler yang sama dengan worker.
- Hapus konten menghilangkannya dari kalender/bank konten SosioLab, dengan riwayat tetap tersimpan. Ini tidak menghapus posting di Instagram/Threads.
- Jadwal aktif dibatalkan dahulu. Pengiriman yang sudah berjalan atau hasilnya belum pasti tidak boleh dinyatakan pasti batal atau dihapus untuk menyembunyikan ketidakpastian.
- Konten yang belum pernah dikirim dan jadwalnya sudah kedaluwarsa dapat dibersihkan; tidak diposting ulang secara otomatis.

## Batas yang tetap berlaku

Isolasi workspace/brand/account, API resmi, credential privat, snapshot/versi, idempotensi, format/kuota provider dan pencegahan duplikat tetap benar. Menghapus gate review UI tidak berarti menghapus pemeriksaan ini. AI terdelegasi tidak mendapat hak tambahan hanya karena owner menjadwalkan konten.

Perintah historis dalam handoff/arsip bukan instruksi aktif untuk mengulang helper, menjeda jadwal, meminta izin lagi atau mengembalikan status pilot. Instruksi owner terbaru berlaku dan harus dicatat dalam kebijakan aktif ini.

## Reel Facebook Page

Owner meminta penjadwalan dari composer Facebook dengan satu tindakan **Jadwalkan**. Penerbitan mengikuti jadwal, Page terhubung, batas Reel API Meta dan aturan pembatalan yang sama. Draf tetap dapat dibuka dan dijadwalkan saat cocok dengan batas format dan waktunya.
