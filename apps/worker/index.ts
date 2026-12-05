import { config } from 'dotenv';
import { createPool } from '../../packages/database/index.js';
import { MockWorker } from './runtime.js';

config({ quiet: true });
const controller = new AbortController();
const shutdown = () => controller.abort();
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
const pool = createPool();
try {
  const flags = process.argv.slice(2);
  if (flags.some(flag => flag !== '--once') || flags.length > 1) throw new Error('Argumen worker tidak didukung.');
  console.log('Worker SosioLab mock aktif. Tidak ada koneksi atau publishing Meta.');
  const worker = new MockWorker(pool);
  await worker.run(controller.signal, flags.includes('--once'));
  console.log('Worker SosioLab mock berhenti.');
} catch {
  console.error('Worker mock belum dapat berjalan; periksa konfigurasi dan database lokal.');
  process.exitCode = 1;
} finally {
  process.off('SIGINT', shutdown);
  process.off('SIGTERM', shutdown);
  await pool.end();
}
