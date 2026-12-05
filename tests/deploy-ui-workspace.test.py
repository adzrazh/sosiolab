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
spec = importlib.util.spec_from_file_location('files', PROJECT / 'deploy/ui-workspace-files.py')
files = importlib.util.module_from_spec(spec)
spec.loader.exec_module(files)
files.NEW={'packages/domain/publishing-calendar.ts','packages/domain/instagram-operations.ts','apps/web/client/AccountTarget.tsx'}
SCRIPT = (PROJECT / 'deploy/apply-ui-workspace.sh').read_text()


class OverlayTests(unittest.TestCase):
 def setUp(self):
  self.temp = tempfile.TemporaryDirectory(prefix='sosiolab-ux6-fixture-')
  self.path = pathlib.Path(self.temp.name)
  self.root, self.private = self.path / 'release', self.path / 'private'
  self.root.mkdir()
  self.private.mkdir()
  self.new = {n: b'fixture-new' for n in files.SOURCES}
  self.new['apps/web/server/app.ts'] = b"import '../../../packages/domain/dashboard.js';"
  self.new['packages/domain/dashboard.ts'] = b"import './index.js';"
  self.new.update({'dist/client/index.html': b'new-index',
                   'dist/client/assets/index-fixture.js': b'new-js',
                   'dist/client/assets/index-fixture.css': b'new-css', 'dist/client/assets/Calendar-fixture.js':b'calendar-js'})
  self.old = {n: b'fixture-old' for n in self.new if n not in files.NEW and '/assets/' not in n}
  self.old.update({'package.json': b'{}', 'package-lock.json': b'{}',
                   'packages/domain/index.ts': b'',
                   'packages/domain/scheduler.ts': b'',
                   'apps/worker/threads-index.ts': b'',
                   'apps/web/server/index.ts': b"import './app.js';"})
  for number in range(1, 16):
   name = '015_instagram_worker.sql' if number == 15 else str(number).zfill(3) + '_fixture.sql'
   self.old['packages/database/migrations/' + name] = b'fixture'
  for name, data in self.old.items():
   dest = self.root / name
   dest.parent.mkdir(parents=True, exist_ok=True)
   dest.write_bytes(data)
  self.manifest = {'version':1,'schema':'015_instagram_worker.sql','base_release': files.RELEASE,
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

 def unchanged(self):
  for name, data in self.old.items():
   self.assertEqual((self.root / name).read_bytes(), data)
  for name in files.NEW:
   self.assertFalse((self.root / name).exists())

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
  self.unchanged()
  self.assertEqual(old_asset.read_bytes(), b'previous-js')

 def test_stale_base_fails_before_mutation(self):
  self.pack()
  (self.root / 'apps/web/server/app.ts').write_bytes(b'other-work')
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.assertEqual((self.root / 'dist/client/index.html').read_bytes(), b'fixture-old')

 def test_schema016_and_worker_payload_are_rejected(self):
  self.manifest['schema']='016_instagram_routine.sql'
  self.pack()
  with self.assertRaises(AssertionError):files.prepare(self.root,self.archive,self.private)
  self.unchanged()
  self.manifest['schema']='015_instagram_worker.sql'
  name='packages/domain/scheduler.ts';self.new[name]=b'forbidden-worker-change';self.manifest['new_hashes'][name]=files.digest(self.new[name]);self.pack()
  with self.assertRaises(AssertionError):files.prepare(self.root,self.archive,self.private)
  self.unchanged()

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
  self.new['packages/domain/dashboard.ts'] = b"import './missing.js';"
  self.manifest['new_hashes']['packages/domain/dashboard.ts'] = files.digest(self.new['packages/domain/dashboard.ts'])
  self.pack()
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.unchanged()

 def test_partial_overlay_can_restore_original_source(self):
  self.pack()
  files.prepare(self.root, self.archive, self.private)
  files.atomic(self.root / 'apps/web/server/app.ts', self.new['apps/web/server/app.ts'])
  files.atomic(self.root / 'packages/domain/dashboard.ts', self.new['packages/domain/dashboard.ts'])
  files.restore(self.root, self.private)
  self.unchanged()


class ScriptTests(unittest.TestCase):
 def test_preflight_uses_service_owner_for_private_env_and_maintenance_report(self):
  self.assertIn("service_uid=pwd.getpwnam('sosiolab').pw_uid",SCRIPT)
  self.assertIn("expected_uid=service_uid if str(p)=='/etc/sosiolab/sosiolab.env' else 0",SCRIPT)
  self.assertIn('(status_path,service_uid)',SCRIPT)
  self.assertIn('set -Eeuo pipefail',SCRIPT)
  # A failure inside a function must invoke the real rollback, even before touching web.
  rollback=SCRIPT.split('rollback(){\n',1)[1].split('\ntrap rollback ERR',1)[0]
  with tempfile.TemporaryDirectory(prefix='sosiolab-ux6-function-error-') as directory:
   prefix='set -Eeuo pipefail\nprivate="$fixture";stage="$fixture";log="$fixture/log";step=preflight;changed=false;web_touched=false\npython3(){ cat >/dev/null; }\nsystemctl(){ echo forbidden; }\nrollback(){\n'
   result=subprocess.run(['bash','-c',prefix+rollback+'\ntrap rollback ERR HUP INT TERM\nhost_gate(){ false; }\nhost_gate before\necho forbidden\n'],env={**os.environ,'fixture':directory},capture_output=True,text=True)
   self.assertEqual(result.returncode,1);self.assertIn('tahap preflight',result.stdout);self.assertNotIn('forbidden',result.stdout)

 def test_safe_report_remains_group_readable_under_private_umask(self):
  code = SCRIPT.rsplit("<<'PY'\n", 1)[1].split('\nPY', 1)[0]
  with tempfile.TemporaryDirectory(prefix='sosiolab-ux6-report-') as directory:
   root = pathlib.Path(directory)
   stage, private = root / 'stage', root / 'private'
   stage.mkdir()
   private.mkdir()
   (private / 'before.json').write_text(json.dumps({'content_schedule_sha256':'a'*64,'threads_deliveries':30,'threads_pending':30,'main_mfa_valid':True,'schema':'015_instagram_worker.sql'}))
   (private / 'after.json').write_text(json.dumps({'content_schedule_sha256':'a'*64,'threads_deliveries':30,'threads_pending':29,'main_mfa_valid':True,'schema':'015_instagram_worker.sql'}))
   old = os.umask(0o077)
   try:
    with patch('os.fchown'), patch('sys.argv', ['-', str(stage), str(private), 'a' * 64]):
     exec(code, {})
    self.assertEqual((stage / 'ui-workspace-report.json').stat().st_mode & 0o777, 0o640)
   finally:
    os.umask(old)

 def test_shell_and_embedded_python_parse(self):
  self.assertEqual(subprocess.run(['bash', '-n'], input=SCRIPT, text=True, capture_output=True).returncode, 0)
  for code in re.findall(r"<<'PY'[^\n]*\n(.*?)\nPY", SCRIPT, re.S):
   ast.parse(code)

 def run_failure(self, restore_fails=False):
  rollback = SCRIPT.split('rollback(){\n', 1)[1].split('\ntrap rollback ERR', 1)[0]
  with tempfile.TemporaryDirectory(prefix='sosiolab-ux6-shell-') as directory:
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
