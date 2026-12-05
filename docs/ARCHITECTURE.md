# Arsitektur source

React/Vite berkomunikasi dengan Fastify melalui API privat. Route mengautentikasi principal, memvalidasi request dan memakai service di `packages/domain`. PostgreSQL menyimpan tenant scope, konten/revisi/media, snapshot approval, jadwal, attempt/receipt dan audit. Worker memakai service yang sama untuk klaim dan pemrosesan job; SDK MCP mengakses service melalui grant terdelegasi.

`InvitationService` mengelola undangan terikat email serta penerimaan atomik dengan password/MFA. Administrator instalasi ditandai secara terpisah dari role owner workspace. Pengguna baru hanya memiliki workspace sendiri, tanpa hak mengundang. Migrasi023 menambah dua tabel undangan/admin dan memastikan satu owner per workspace; tidak membuat credential atau contoh konten sosial.

## Batas penting

- Workspace, brand dan akun harus terikat konsisten pada setiap operasi. Brand aktif di UI tidak mengganti binding akun job yang sudah disimpan.
- Persetujuan owner diwujudkan backend sebagai snapshot immutable/versioned saat Jadwalkan. Mengubah isi/akun/waktu memerlukan snapshot yang cocok, tanpa review UI tambahan.
- Lease, idempotensi dan receipt mencegah duplikasi. Hasil request ambigu harus direkonsiliasi, bukan dikirim ulang buta. Jadwal kedaluwarsa tidak dikejar otomatis.
- Byte media, staging, keyring dan credential disimpan di direktori privat di luar Git. Provider adapter tidak mengekspos token ke UI/model.
- Pembatalan sesudah send hanya permintaan pembatalan sampai hasilnya pasti. Hapus lokal mempertahankan riwayat dan tidak menghapus posting eksternal.

## Titik masuk

Web: `apps/web/server/index.ts`, konfigurasi `runtime-config.ts`, route `app.ts` dan modul route provider. Worker: `apps/worker/*-index.ts` serta `index.ts` untuk simulasi. MCP: `apps/mcp/index.ts` memakai stdio; stdout milik protokol SDK, sehingga jangan memulainya lewat command yang menambahkan banner ke stdout.

Database: `packages/database/index.ts` dan `migrations/`. Runner `scripts/db.ts` memeriksa urutan/checksum migrasi. Source mencakup migrasi 001–023; kondisi DB aktual harus diperiksa sendiri.

Konfigurasi awal tidak mengaktifkan OAuth/publisher. `apps/web/server/runtime-config.ts` dan startup guard adalah rujukan nama flag serta batas production yang sebenarnya. Source release di `deploy/` harus ditinjau terhadap baseline target sebelum eksekusi.
