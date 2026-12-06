import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {posix} from 'node:path';
test('operational job locks stay within the corresponding systemd writable sandbox',async()=>{
 for(const [script,unit] of [['check-operations.sh','sosiolab-operations-check.service'],['backup-operations.sh','sosiolab-operations-backup.service']]){
  const [shell,service]=await Promise.all([readFile(new URL('../deploy/'+script,import.meta.url),'utf8'),readFile(new URL('../deploy/'+unit,import.meta.url),'utf8')]);
  assert.match(service,/^ProtectSystem=strict$/m);
  const roots=[...service.matchAll(/^ReadWritePaths=(.+)$/gm)].flatMap(m=>m[1].trim().split(/\s+/));
  const locks=[...shell.matchAll(/^exec \d+>(\/[^\s]+)$/gm)].map(m=>m[1]);assert.ok(locks.length);
  for(const lock of locks)assert.ok(roots.some(root=>{const relative=posix.relative(root,lock);return relative!==''&&!relative.startsWith('../')&&!posix.isAbsolute(relative);}),`${script}: lock must be writable without widening the sandbox`);
 }
});
test('backup private workspace avoids protected home directories',async()=>{
 const shell=await readFile(new URL('../deploy/backup-operations.sh',import.meta.url),'utf8');
 const service=await readFile(new URL('../deploy/sosiolab-operations-backup.service',import.meta.url),'utf8');
 assert.match(service,/^ProtectHome=read-only$/m);assert.match(service,/^ReadWritePaths=\/var\/lib\/sosiolab$/m);
 assert.match(shell,/mktemp -d \/var\/lib\/sosiolab\/operations\/backup-private\/run\./);
 assert.doesNotMatch(shell,/mktemp -d \/root/);
 assert.match(shell,/install -d -m 0700 -o root -g root \/var\/lib\/sosiolab\/operations\/backup-private/);
 const publisher=await readFile(new URL('../deploy/backup-storage.py',import.meta.url),'utf8');
 assert.match(shell,/python3 \/opt\/sosiolab\/current\/deploy\/backup-storage\.py publish/);
 assert.match(publisher,/out\.mkdir\(mode=0o750\);out\.chmod\(0o750\)/);
});
