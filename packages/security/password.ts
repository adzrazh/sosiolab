import {randomBytes, scrypt, timingSafeEqual} from 'node:crypto';

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, {N:131072, r:8, p:1, maxmem:256*1024*1024}, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length<12 || password.length>128) throw new Error('Password harus berisi 12–128 karakter.');
  const salt=randomBytes(16), key=await derive(password,salt);
  return `scrypt$131072$8$1$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts=encoded.split('$');
  if (parts.length!==6 || parts.slice(0,4).join('$')!=='scrypt$131072$8$1'
    || !/^[0-9a-f]{32}$/.test(parts[4]??'') || !/^[0-9a-f]{128}$/.test(parts[5]??'') || password.length>128) return false;
  const key=await derive(password,Buffer.from(parts[4], 'hex'));
  return timingSafeEqual(key,Buffer.from(parts[5], 'hex'));
}
