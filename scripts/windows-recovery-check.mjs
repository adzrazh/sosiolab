// Isolated roundtrip and tamper checks; never uses real home credentials.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const run = promisify(execFile);
const parent = process.argv[2];
if(!parent) throw new Error('Pass a writable temporary parent directory outside C');
const dir = await fs.mkdtemp(path.join(path.resolve(parent), 'recovery-check-'));
const home = path.join(dir, 'home'), backup = path.join(dir, 'backup');
const script = fileURLToPath(new URL('./windows-recovery.mjs', import.meta.url));
const env = { ...process.env, HOME: home, USERPROFILE: home };
await fs.mkdir(path.join(home, '.codex/skills/example'), { recursive: true });
await fs.writeFile(path.join(home, '.codex/skills/example/SKILL.md'), '# Fixture\n');
await fs.writeFile(path.join(home, '.codex/auth.json'), '{"fixture":true}\n');
const multipleChunks = Buffer.alloc(2 * 1024 * 1024 + 7, 173);
await fs.writeFile(path.join(home, '.codex/skills/example/large.bin'), multipleChunks);
try {
  await run(process.execPath, [script, 'backup', backup], { env });
  const manifest = JSON.parse(await fs.readFile(path.join(backup, 'manifest.json'), 'utf8'));
  assert.equal(manifest.inventory.length, 3);
  const extracted = path.join(dir, 'extracted');
  await run(process.execPath, [script, 'extract', backup, extracted], { env });
  assert.equal(await fs.readFile(path.join(extracted, '.codex/auth.json'), 'utf8'), '{"fixture":true}\n');
  assert.deepEqual(await fs.readFile(path.join(extracted, '.codex/skills/example/large.bin')), multipleChunks);
  await assert.rejects(run(process.execPath, [script, 'extract', backup, extracted], { env }));
  await assert.rejects(run(process.execPath, [script, 'backup', backup], { env }));
  const archive = path.join(backup, 'private-recovery.aes');
  const bytes = await fs.readFile(archive); bytes[0] ^= 1; await fs.writeFile(archive, bytes);
  await assert.rejects(run(process.execPath, [script, 'verify', backup], { env }));
  console.log('PASS: isolated roundtrip, checksums, nonempty target rejection, overwrite rejection, tamper rejection');
} finally {
  // Remove only this freshly created fixture directory after verifying its parent.
  if(path.dirname(dir) !== path.resolve(parent) || !path.basename(dir).startsWith('recovery-check-')) throw new Error('Unsafe fixture cleanup target');
  await fs.rm(dir, { recursive: true, force: true });
}
