import { config } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { createPool } from '../packages/database/index.js';
import { provisionOwner } from './owner-service.js';
config({quiet:true});

async function secretPrompt(): Promise<string> {
  if (!stdin.isTTY) throw new Error('Gunakan terminal interaktif untuk password, atau --generate-local untuk kredensial lokal acak.');
  stdout.write('Password owner baru (12–128 karakter, input disembunyikan): ');
  stdin.setRawMode(true);
  stdin.resume();
  let value = '';
  return new Promise((resolve,reject) => {
    const onData = (buffer:Buffer) => {
      for (const char of buffer.toString()) {
        if (char === '\r' || char === '\n' || char === '\u0003') {
          stdin.off('data',onData); stdin.setRawMode(false); stdin.pause(); stdout.write('\n');
          if (char === '\u0003') reject(new Error('Dibatalkan.')); else resolve(value);
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0,-1);
        else value += char;
      }
    };
    stdin.on('data',onData);
  });
}
const pool = createPool();
try {
  const generated = process.argv.includes('--generate-local');
  const recover = process.argv[2] === 'recover';
  if (generated && process.env.NODE_ENV === 'production') throw new Error('--generate-local hanya untuk pengembangan lokal.');
  let email = 'owner@sosiolab.local';
  if (!generated) {
    const rl = createInterface({input:stdin,output:stdout});
    email = (await rl.question('Email owner: ')).trim().toLowerCase(); rl.close();
  }
  const password = generated ? randomBytes(24).toString('base64url') : await secretPrompt();
  await provisionOwner(pool,email,password,recover);
  if (generated) {
    await mkdir('.local',{recursive:true});
    await writeFile('.local/owner-login.txt', `Kredensial pengembangan lokal SosioLab. Jangan dibagikan/di-commit.\nEmail: ${email}\nPassword: ${password}\n`, {mode:0o600});
    process.stdout.write('Owner lokal siap. Kredensial berada di .local/owner-login.txt (direktori privat yang diabaikan Git).\n');
  } else process.stdout.write('Owner tersimpan. Sesi lama telah dicabut bila ini recovery.\n');
} catch { process.stderr.write('Owner belum diubah: identitas, password atau keadaan bootstrap tidak sesuai. Periksa prosedur lokal.\n'); process.exitCode=1; }
finally { await pool.end(); }
