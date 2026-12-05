import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { createPool, migrate } from '../packages/database/index.js';
import { createLocalBackup, verifyLocalRestore } from './backup.js';
config({quiet:true});
const pool = createPool();
const action = process.argv[2];
try {
  if (action === 'migrate') { await migrate(pool); console.log('Migration PostgreSQL selesai (rerun aman).'); }
  else if (action === 'seed') {
    const membership = await pool.query<{workspace_id:string;user_id:string}>("SELECT workspace_id,user_id FROM memberships WHERE role='owner' ORDER BY workspace_id LIMIT 1");
    if (!membership.rows[0]) throw new Error('Bootstrap owner dahulu.');
    const {workspace_id} = membership.rows[0];
    const colors = ['#7165e8','#c58d4e','#539b84','#b66baa','#559bce'];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let i=0;i<5;i++) {
        const letter = String.fromCharCode(65+i);
        await client.query(`INSERT INTO brands(id,workspace_id,name,slug,description,timezone,color,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,true) ON CONFLICT(workspace_id,slug) DO NOTHING`, [randomUUID(),workspace_id,`Brand ${letter}`,`demo-brand-${letter.toLowerCase()}`,'Data contoh lokal. Ganti dengan identitas brand milikmu.','Asia/Jakarta',colors[i]]);
      }
      await client.query('COMMIT'); console.log('Lima fixture Brand A–E tersedia dengan label demo; publishing tetap dijeda.');
    } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } else if (action === 'backup') {
    await createLocalBackup(pool,process.env.DATABASE_URL!,process.env.PG_BIN);
    console.log('Backup konsisten DB + media + manifest checksum tersimpan privat di direktori backup terkonfigurasi (belum terenkripsi/offsite).');
  } else if (action === 'restore-check') {
    const connectionString=process.env.RESTORE_DATABASE_URL;
    if (!connectionString) throw new Error('RESTORE_DATABASE_URL belum diisi.');
    if(connectionString===process.env.DATABASE_URL)throw new Error('Restore tidak boleh menimpa database aplikasi.');
    const result=await verifyLocalRestore(connectionString,process.env.PG_BIN);
    console.log(`Restore terisolasi lulus: ${result.tables} tabel, ${result.assets} aset dengan checksum cocok; publishing paused, sesi restore dicabut.`);
  } else throw new Error('Perintah database tidak dikenal.');
} catch { console.error('Operasi database belum berhasil. Periksa konfigurasi lokal dan urutan prosedur; credential/error mentah tidak dicetak.'); process.exitCode=1; }
finally { await pool.end(); }
