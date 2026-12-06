# Pemulihan ruang dan backup SosioLab — 6 Desember 2026

## Scope dan acceptance

Melanjutkan pemasangan undangan yang tertahan backup/disk penuh. Audit root owner sudah selesai dan tidak menghapus apa pun. Disk tersedia8,3MB; SosioLab memakai52,85GB, termasuk operations17,12GB, plaintext backup15,82GB dan media restore5,22GB. Media utama6,57GB dan backup terenkripsi valid7,80GB harus dipertahankan.

- Klasifikasikan cache backup sebagai redundan hanya jika byte identik dengan arsip yang sudah dipublikasikan, atau data terenkripsi sementara mempunyai snapshot plaintext lengkap, manifest dan bukti restore yang tetap dipertahankan. Vault unik tidak dibuang.
- Salinan media snapshot gagal tanpa manifest 4/5/6Desember hanya boleh dibersihkan bila setiap byte medianya terbukti sama dengan media utama. Semua dump DB lama (termasuk dump gagal), snapshot lengkap/manifest, database utama, media dan backup valid tetap dipertahankan.
- Perbaiki publikasi arsip menjadi hash streaming dan rename pada filesystem yang sama. Jangan membaca arsip multiGB sekaligus ke RAM atau menyimpan duplikat ciphertext privat setiap backup.
- Perbaikan dipasang sebagai rilis kompatibel khusus operasi terhadap current/hash aktual, tanpa migrasi dan tanpa restart web/worker. Backup/check harus diuji sesudah switch.
- Penghapusan root memerlukan tindakan owner terhadap helper yang scope-nya konkret; helper lama yang gagal tidak diulang. Seluruh target/ownership/path/hash diperiksa ulang sebelum penghapusan, backup lock mencegah proses paralel.
- Hasil diuji pada fixture lokal, lalu hanya di-staging. Owner memasukkan sudo langsung. Source bukan bukti produksi sudah diperbaiki.

## Batas

Belum mengubah retensi backup valid atau menghapus riwayat unik. Pemakaian backup harian/kapasitas masih perlu dipantau setelah backup baru dan offsite terverifikasi. Undangan baru diterapkan setelah backup sehat dan paket dipin terhadap baseline operasi baru.

## Implementasi dan verifikasi lokal

`deploy/backup-storage.py` mengganti pembacaan arsip utuh di shell dengan SHA-256 streaming 1MiB, rename atomik pada filesystem sama, verifikasi ciphertext tersimpan dan publikasi report atomik. Scratch media hanya dilepas sesudah setiap byte cocok dengan snapshot backup yang tetap disimpan. Capacity guard membutuhkan ruang dua salinan media +512MiB sebelum snapshot dimulai. Tidak mengubah unit/memory limit atau migrasi.

Pembersihan hanya pada `/var/lib/sosiolab/operations/backup-private/run.*/*.tar.age` dan direktori `.media` dari tiga snapshot gagal yang tercantum audit. Cache terpublikasi wajib cocok SHA-256 dengan arsip valid yang tetap ada. Data archive belum terpublikasi hanya dapat dibuang jika snapshot plaintext lengkap dan restore-checked tetap ada beserta seluruh hash media/dump/manifest yang valid. Vault unik tidak dibuang. Media parsial wajib identik byte/hash dengan media utama; dump DB gagal tetap disimpan. Semua identity inode/ukuran/mtime serta copy yang dipertahankan diperiksa ulang sebelum penghapusan pertama. Jika ada perubahan/symlink/path tak sesuai, helper berhenti.

`backup-storage-recovery.py` menahan lock backup/deployment, memverifikasi audit dan root/current/proof, membuat rencana privat, menjalankan pembersihan terbatas, lalu membuat rilis kompatibel yang hanya mengubah dua file operasi. Web/worker tidak direstart; PID diperiksa tetap. Backup schema022/55 dan operasi diuji sesudah cutover. Jika gagal, hasil ditandai tidak terkonfirmasi, bukan diulang. Retensi backup valid tidak berubah; offsite masih harus diverifikasi setelah backup baru.

7 tes fungsi storage (bounded-memory publish, move tanpa copy tertinggal, arsip hilang, scratch checksum, kapasitas, salinan lengkap/vault yang dipertahankan dan copy yang berubah) serta3tes batas paket pemulihan lulus. Syntax Python Linux dan bash diuji pada paket staging. Mode owner `--check` lulus tanpa SSH/sudo/penghapusan. Paket final6.643byte, SHA256 `3548639b84d0aa978488814f167dc306ef181a425578f6e4492d362791644e6b`, rootbase current4Desember. Belum ada tindakan pembersihan/switch/backup produksi dilakukan agen.

Owner dapat meninjau scope di atas lalu menjalankan `python scripts/recover-backup-storage-owner.py --apply` dari `D:/sosiolab`, memasukkan sudo langsung. Hasil aman berada di `/var/lib/sosiolab/operations/storage-recovery-3548639b84d0aa97.json`. Langkah berikutnya membaca laporan, memverifikasi backup/offsite/ruang dan menyiapkan ulang undangan terhadap current baru; installer gagal sebelumnya tidak digunakan kembali.
