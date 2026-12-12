// Portable encrypted recovery for owner-selected files. Never prints contents.
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import readline from 'node:readline';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const [mode, directory, target] = process.argv.slice(2);
if (!['backup', 'verify', 'extract'].includes(mode) || !directory) {
  throw new Error('Usage: node windows-recovery.mjs backup|verify|extract <backup-directory> [empty-extract-directory]');
}
const base = path.resolve(directory);
const keyPath = path.join(base, 'RECOVERY-KEY.txt');
const archive = path.join(base, 'private-recovery.aes');
const metadataPath = path.join(base, 'manifest.json');
const hash = () => crypto.createHash('sha256');
const home = os.homedir();
if(base === path.parse(base).root || base === path.resolve(home)) throw new Error('Use a dedicated recovery directory');
async function protectDirectory(directory) {
  if(process.platform !== 'win32') { await fs.chmod(directory, 0o700); return; }
  const run = promisify(execFile);
  const { stdout } = await run('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const sid = stdout.match(/S-1-5-21-[0-9-]+/)?.[0];
  if(!sid) throw new Error('Cannot identify owner SID for private directory ACL');
  await run('icacls.exe', [directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F']);
}
const selected = [
  '.codex/skills', '.agents', '.ssh', '.gitconfig', '.git-credentials', '.npmrc', '.pypirc',
  '.codex/config.toml', '.codex/auth.json', '.codex/AGENTS.md', '.codex/rules',
  '.codex/automations', '.codex/memories', '.codex/sessions', '.codex/archived_sessions',
  '.codex/private', '.codex/.sandbox-secrets', '.codex/pets',
  '.codex/session_index.jsonl', '.codex/.codex-global-state.json',
  '.codex/plugins/config.json', '.codex/plugins/installed_plugins.json',
  '.config/git', 'AppData/Roaming/GitHub CLI', 'AppData/Roaming/gh',
  '.config/browserbase', '.config/gh', '.claude/settings.json', '.claude/.credentials.json', '.gemini/settings.json',
  '.claude.json', '.mcp-auth', '.sosiolab-recovery', '.gemini/oauth_creds.json', '.gemini/google_accounts.json',
  'Documents/PowerShell', 'Documents/WindowsPowerShell',
];
const skipped = [];
async function* files(absolute, relative, ancestors = new Set()) {
  let st;
  try { st = await fs.stat(absolute); } catch (e) { if(e.code === 'ENOENT') return; throw e; }
  if(st.isDirectory()) {
    const real = await fs.realpath(absolute);
    if(ancestors.has(real)) throw new Error('Symlink cycle in selected directory');
    const next = new Set(ancestors).add(real);
    for(const entry of await fs.readdir(absolute)) {
      if(['node_modules', '__pycache__', '.git', '.venv', 'venv', 'cache', 'debug', 'telemetry'].includes(entry)) {
        skipped.push(`${relative}/${entry}`); continue;
      }
      yield* files(path.join(absolute, entry), `${relative}/${entry}`, next);
    }
  } else if(st.isFile()) yield { absolute, relative };
}
async function decryptTo(stream) {
  const meta = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
  const key = Buffer.from((await fs.readFile(keyPath, 'utf8')).trim(), 'hex');
  const dec = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'hex'));
  dec.setAuthTag(Buffer.from(meta.tag, 'hex'));
  await pipeline(createReadStream(archive, { highWaterMark: 4 * 1024 * 1024 }), dec,
    createGunzip({ chunkSize: 1024 * 1024 }), stream);
}
if(mode === 'backup') {
  await fs.mkdir(base, { recursive: true });
  await protectDirectory(base);
  const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  // Exclusive creation prevents accidental overwrite of an existing recovery set.
  await fs.writeFile(keyPath, key.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  const digest = hash(); const inventory = [];
  async function* records() {
    function record(value) { const bytes = Buffer.from(JSON.stringify(value) + '\n'); digest.update(bytes); return bytes; }
    for(const item of selected) for await(const f of files(path.join(home, item), item)) {
      const fileHash = hash(); let bytes = 0;
      yield record({ type: 'file', path: f.relative });
      for await(const chunk of createReadStream(f.absolute, { highWaterMark: 1024 * 1024 })) {
        fileHash.update(chunk); bytes += chunk.length;
        yield record({ type: 'chunk', data: chunk.toString('base64') });
      }
      const entry = { path: f.relative, bytes, sha256: fileHash.digest('hex') };
      inventory.push(entry);
      yield record({ type: 'end', bytes, sha256: entry.sha256 });
    }
  }
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  await pipeline(Readable.from(records()), createGzip({ level: 1, chunkSize: 1024 * 1024 }), cipher,
    createWriteStream(archive, { flags: 'wx' }));
  const meta = { version: 2, algorithm: 'AES-256-GCM', createdAt: new Date().toISOString(),
    iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'),
    plaintextSha256: digest.digest('hex'), inventory, skipped,
    note: 'Live history files are best-effort snapshots. Reauthenticate services after reinstall. Key must be kept separately.' };
  await fs.writeFile(metadataPath, JSON.stringify(meta, null, 2), { flag: 'wx' });
}
// Verification finishes before extraction, so unauthenticated data is never restored.
const verified = hash();
await decryptTo(new Transform({ transform(chunk, encoding, cb) { verified.update(chunk); cb(); } }));
const meta = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
if(verified.digest('hex') !== meta.plaintextSha256) throw new Error('Recovery digest mismatch');
if(mode === 'extract') {
  if(!target) throw new Error('An empty extraction directory is required');
  const out = path.resolve(target);
  await fs.mkdir(out, { recursive: true });
  if((await fs.readdir(out)).length) throw new Error('Extraction directory must be empty');
  await protectDirectory(out);
  const bridge = new Transform({ transform(chunk, encoding, cb) { cb(null, chunk); } });
  const lines = readline.createInterface({ input: bridge, crlfDelay: Infinity });
  const consume = (async () => {
    let count = 0, current;
    try {
      for await(const line of lines) {
        const record = JSON.parse(line);
        if(record.type === 'file') {
          if(current) throw new Error('Unfinished recovery file');
          const expected = meta.inventory[count++], dest = path.resolve(out, record.path);
          if(!dest.startsWith(out + path.sep) || !expected || record.path !== expected.path) throw new Error('Invalid recovery path');
          await fs.mkdir(path.dirname(dest), { recursive: true });
          current = { handle: await fs.open(dest, 'wx', 0o600), hash: hash(), bytes: 0, expected };
        } else if(record.type === 'chunk' && current) {
          const data = Buffer.from(record.data, 'base64');
          current.bytes += data.length; current.hash.update(data);
          await current.handle.writeFile(data);
        } else if(record.type === 'end' && current) {
          const sha = current.hash.digest('hex');
          if(current.bytes !== record.bytes || current.bytes !== current.expected.bytes || sha !== record.sha256 || sha !== current.expected.sha256) throw new Error('File digest mismatch');
          await current.handle.close(); current = undefined;
        } else throw new Error('Invalid recovery record');
      }
      if(current || count !== meta.inventory.length) throw new Error('Missing recovery files');
    } finally {
      if(current) await current.handle.close();
    }
  })();
  await Promise.all([decryptTo(bridge), consume.catch(error => { bridge.destroy(error); throw error; })]);
}
console.log(JSON.stringify({ status: 'verified', files: meta.inventory.length, bytes: meta.inventory.reduce((n, f) => n + f.bytes, 0), mode }));
