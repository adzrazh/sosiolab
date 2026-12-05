# Guide pengembangan

Urutan sumber kebenaran: permintaan owner terbaru, [kebijakan produk](PRODUCT_POLICY.md), [instruksi agen](AGENTS.md), source/runtime yang diverifikasi, lalu kontrak domain. [NEXT_SESSION](NEXT_SESSION.md) membedakan source dan deployment.

UI menyatakan niat operator, service domain menegakkan aturan, adapter memanggil API resmi, dan worker memproses jadwal. Jangan menduplikasi validasi atau penerbitan pada UI/MCP. Baca [arsitektur](docs/ARCHITECTURE.md) dan [setup lokal](docs/LOCAL_DEVELOPMENT.md).

Sebelum perubahan berarti, inventaris Git dan bagian source terkait, lalu tulis scope/acceptance pada workstream baru di `docs/workstreams/`. Implementasikan hasil yang diminta dan uji bagian yang berubah. Perubahan rutin yang sudah diotorisasi tidak memerlukan izin ulang.

Untuk perubahan kode, jalankan typecheck, lint, tes domain/HTTP/UI yang relevan dan build. Untuk dokumen, cek tautan/konsistensi. Perintah tersedia di `package.json`; dokumentasikan tes tambahan Python/Node yang dijalankan langsung. Jangan menyatakan semua tes lulus bila hanya menjalankan pemeriksaan statis.

Selesai berarti perilaku teruji, error/loading/empty state jelas, data owner terjaga, dokumen aktif cocok, dan batas verifikasi dilaporkan. Serah terima mencakup perubahan, hasil tes, kondisi lokal/produksi, migrasi/kompatibilitas, rollback, dan pekerjaan tersisa. Jangan menambahkan seluruh log sesi ke README atau AGENTS.

## Checkout dan GitHub

Folder kerja owner `D:\sosiolab` terhubung langsung ke `origin` (`adzrazh/sosiolab`), branch `main`. Kembangkan, commit dan push dari checkout yang sama; jangan membuat salinan aplikasi khusus untuk sinkronisasi GitHub. Arsip lokal diabaikan melalui `.gitignore`; workstream baru tetap dicatat di `docs/workstreams/`. Riwayat Git lama dicadangkan secara privat di `.local` dan tidak menjadi branch yang ikut ter-push.
