"""File/archive and service-control fixtures. No production writes, DB or PID1."""
import ast
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

PROJECT = pathlib.Path(sys.argv.pop(1)) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('files', PROJECT / 'deploy/instagram-worker-files.py')
files = importlib.util.module_from_spec(spec)
spec.loader.exec_module(files)
SCRIPT = (PROJECT / 'deploy/apply-instagram-worker.sh').read_text()


class OverlayTests(unittest.TestCase):
 def setUp(self):
  self.temp = tempfile.TemporaryDirectory(prefix='sosiolab-f5g-fixture-')
  self.path = pathlib.Path(self.temp.name)
  self.root, self.private = self.path / 'release', self.path / 'private'
  self.root.mkdir()
  self.private.mkdir()
  self.new = {n: b'fixture-new' for n in files.SOURCES}
  self.new['apps/web/server/app.ts'] = b"import '../../../packages/domain/instagram-connections.js';"
  self.new['apps/web/server/index.ts'] = b"import './app.js';"
  self.new['packages/domain/instagram-connections.ts'] = b"import './index.js';"
  self.new.update({'dist/client/index.html': b'new-index',
                   'dist/client/assets/index-fixture.js': b'new-js',
                   'dist/client/assets/index-fixture.css': b'new-css'})
  self.old = {n: b'fixture-old' for n in self.new if n not in files.NEW and '/assets/' not in n}
  self.old.update({'package.json': b'{}', 'package-lock.json': b'{}',
                   'packages/domain/index.ts': b'',
                   'scripts/operations-backup.ts': b'',
                   'scripts/operations-receipt.ts': b'',
                   'packages/domain/scheduler.ts': b'',
                   'apps/worker/threads-index.ts': b'',
                   'apps/worker/threads-maintenance-index.ts': b'',
                   'apps/web/server/index.ts': b"import './app.js';"})
  for number in range(1, 13):
   name = '012_instagram_connections.sql' if number == 12 else str(number).zfill(3) + '_fixture.sql'
   self.old['packages/database/migrations/' + name] = b'fixture'
  for name, data in self.old.items():
   dest = self.root / name
   dest.parent.mkdir(parents=True, exist_ok=True)
   dest.write_bytes(data)
  self.manifest = {'base_release': files.RELEASE,
                   'new_hashes': {n: files.digest(b) for n, b in self.new.items()},
                   'base_hashes': {n: files.digest(b) for n, b in self.old.items()}}
  self.manifest['base_hashes'].update({n: None for n in self.new if n not in self.old})
  self.archive = self.path / 'package.tar.gz'

 def tearDown(self):
  self.temp.cleanup()

 def pack(self, corrupt=False, evil=None):
  with tarfile.open(self.archive, 'w:gz') as packed:
   for name, data in {files.MANIFEST: json.dumps(self.manifest).encode(), **self.new}.items():
    item = tarfile.TarInfo(name)
    if evil == name:
     item.type, item.linkname = tarfile.SYMTYPE, '/etc/passwd'
    else:
     item.size = len(data)
    packed.addfile(item, io.BytesIO(b'X' * len(data) if corrupt and name.endswith('app.ts') else data))

 def unchanged(self, compatible=False):
  for name, data in self.old.items():
   expected = self.new[name] if compatible and name in files.RETAIN else data
   self.assertEqual((self.root / name).read_bytes(), expected)
  for name in files.NEW:
   self.assertEqual((self.root / name).exists(), compatible and name in files.RETAIN)

 def test_install_verify_restore_preserves_other_sources_and_old_browser_assets(self):
  old_asset = self.root / 'dist/client/assets/index-previous.js'
  old_asset.parent.mkdir(parents=True)
  old_asset.write_bytes(b'previous-js')
  self.pack()
  self.assertGreater(files.prepare(self.root, self.archive, self.private), 1)
  files.install(self.root, self.private)
  files.verify(self.root, self.private)
  self.assertEqual((self.root / 'dist/client/index.html').read_bytes(), b'new-index')
  self.assertEqual(old_asset.read_bytes(), b'previous-js')
  files.restore(self.root, self.private)
  self.unchanged(compatible=True)
  self.assertEqual(old_asset.read_bytes(), b'previous-js')

 def test_stale_base_fails_before_mutation(self):
  self.pack()
  (self.root / 'apps/web/server/app.ts').write_bytes(b'other-work')
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.assertEqual((self.root / 'dist/client/index.html').read_bytes(), b'fixture-old')

 def test_corrupt_archive_fails_before_mutation(self):
  self.pack(corrupt=True)
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.unchanged()

 def test_archive_symlink_fails_before_mutation(self):
  self.pack(evil='apps/web/server/app.ts')
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.unchanged()

 def test_traversal_and_destination_symlink_rejected(self):
  with self.assertRaises(AssertionError):
   files.target(self.root, '../outside')
  with self.assertRaises(AssertionError):
   files.target(self.root, '/etc/passwd')
  (self.root / 'apps/web/server/evil.ts').symlink_to(self.path / 'outside')
  with self.assertRaises(AssertionError):
   files.target(self.root, 'apps/web/server/evil.ts')
  self.unchanged()

 def test_missing_transitive_import_prevents_install(self):
  self.new['packages/domain/instagram-connections.ts'] = b"import './missing.js';"
  self.manifest['new_hashes']['packages/domain/instagram-connections.ts'] = files.digest(self.new['packages/domain/instagram-connections.ts'])
  self.pack()
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.unchanged()

 def test_partial_overlay_can_restore_original_source(self):
  self.pack()
  files.prepare(self.root, self.archive, self.private)
  files.atomic(self.root / 'apps/web/server/app.ts', self.new['apps/web/server/app.ts'])
  files.atomic(self.root / 'packages/domain/instagram-connections.ts', self.new['packages/domain/instagram-connections.ts'])
  files.restore(self.root, self.private)
  self.unchanged(compatible=True)


class ScriptTests(unittest.TestCase):
 def test_migration_failure_rolls_back_ui_but_keeps_backup46_and_additive_schema(self):
  self.assertIn('packages/database/migrations/015_instagram_worker.sql', files.RETAIN)
  self.assertIn('scripts/operations-schema.mjs', files.RETAIN)
  self.assertIn('scripts/backup.ts', files.RETAIN)
  self.assertIn('deploy/backup-operations.sh', files.RETAIN)
  self.assertNotIn('apps/web/server/runtime-config.ts', files.RETAIN)
  self.assertNotIn('DROP TABLE', SCRIPT)
  self.assertNotIn('systemctl restart sosiolab-threads', SCRIPT)

 def test_only_owner_stage1_can_install_and_publisher_stays_off(self):
  self.assertIn('"${SUDO_USER:-}" == moni && -t 0', SCRIPT)
  self.assertIn("if(!runtime.production||!runtime.instagram||runtime.instagramPublishingEnabled)throw", SCRIPT)
  self.assertIn('database_gate after', SCRIPT)
  self.assertIn('flock -w 60 8', SCRIPT)
  self.assertNotIn('SOSIOLAB_INSTAGRAM_OAUTH_ENABLED=true', SCRIPT)
  self.assertNotIn('systemctl daemon-reload', SCRIPT)

 def test_safe_report_remains_group_readable_under_private_umask(self):
  code = SCRIPT.rsplit("<<'PY'\n", 1)[1].split('\nPY', 1)[0]
  with tempfile.TemporaryDirectory(prefix='sosiolab-f5g-report-') as directory:
   root = pathlib.Path(directory)
   stage, private = root / 'stage', root / 'private'
   stage.mkdir()
   private.mkdir()
   (private / 'before.json').write_text(json.dumps({'counter': 1}))
   (private / 'after.json').write_text(json.dumps({'counter': 1}))
   (private / 'probe.json').write_text(json.dumps({'completed':True,'readonly':True,'clearance_persisted':False,'accounts':[{},{}]}))
   (private / 'backup-after.json').write_text(json.dumps({'generation':'20261025T030000Z'}))
   old = os.umask(0o077)
   try:
    with patch('os.fchown'), patch('sys.argv', ['-', str(stage), str(private), 'a' * 64]):
     exec(code, {})
    self.assertEqual((stage / 'instagram-worker-report.json').stat().st_mode & 0o777, 0o640)
   finally:
    os.umask(old)

 def test_shell_and_embedded_python_parse(self):
  self.assertEqual(subprocess.run(['bash', '-n'], input=SCRIPT, text=True, capture_output=True).returncode, 0)
  for code in re.findall(r"<<'PY'[^\n]*\n(.*?)\nPY", SCRIPT, re.S):
   ast.parse(code)

 def run_failure(self, restore_fails=False):
  rollback = SCRIPT.split('rollback(){\n', 1)[1].split('\ntrap rollback ERR', 1)[0]
  with tempfile.TemporaryDirectory(prefix='sosiolab-f5g-shell-') as directory:
   prefix = r'''
set -euo pipefail
events="$fixture/events";private="$fixture";stage="$fixture";helper=fixture.py;release="$fixture"
log="$fixture/log";step=install;changed=true;web_touched=true
systemctl(){ printf 'service:%s:%s\n' "$1" "$2" >> "$events"; }
python3(){
 if [[ "$2" == restore ]];then
  printf 'restore\n' >> "$events"
  [[ "$restore_fails" != yes ]]
 else cat >/dev/null;fi
}
rollback(){
'''
   code = prefix + rollback + '\ntrap rollback ERR\nfalse\nprintf forbidden >> "$events"\n'
   result = subprocess.run(['bash', '-c', code], capture_output=True, text=True,
                           env={**os.environ, 'fixture': directory, 'restore_fails': 'yes' if restore_fails else 'no'})
   events = (pathlib.Path(directory) / 'events').read_text().splitlines()
   return result.returncode, events

 def test_failed_install_restores_and_restarts_only_web(self):
  code, events = self.run_failure()
  self.assertEqual(code, 1)
  self.assertEqual(events, ['service:stop:sosiolab-web', 'restore', 'service:start:sosiolab-web'])

 def test_failed_restore_leaves_web_stopped_and_never_touches_worker(self):
  code, events = self.run_failure(True)
  self.assertEqual(code, 1)
  self.assertEqual(events, ['service:stop:sosiolab-web', 'restore'])


if __name__ == '__main__':
 unittest.main()
