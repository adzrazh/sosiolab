"""File/archive and service-control fixtures. No production writes, DB or PID1."""
import ast
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

PROJECT = pathlib.Path(sys.argv.pop(1)) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('files', PROJECT / 'deploy/facebook-files.py')
files = importlib.util.module_from_spec(spec)
spec.loader.exec_module(files)
files.NEW={'apps/web/server/facebook-routes.ts','packages/domain/facebook-connections.ts','packages/providers/facebook-oauth.ts','packages/database/migrations/016_instagram_routine.sql','packages/database/migrations/017_facebook_connections.sql','apps/web/client/BrandPicker.tsx','apps/web/client/FacebookConnections.tsx'}
SCRIPT = (PROJECT / 'deploy/apply-facebook-connections.sh').read_text()


class OverlayTests(unittest.TestCase):
 def setUp(self):
  self.temp = tempfile.TemporaryDirectory(prefix='sosiolab-ux6-fixture-')
  self.path = pathlib.Path(self.temp.name)
  self.root, self.private = self.path / 'release', self.path / 'private'
  self.root.mkdir()
  self.private.mkdir()
  self.new = {n: b'fixture-new' for n in files.SOURCES}
  self.new['apps/web/server/app.ts'] = b"import '../../../packages/domain/facebook-connections.js';"
  self.new['apps/web/server/index.ts'] = b"import './app.js';"
  self.new['packages/domain/facebook-connections.ts'] = b"import './index.js';"
  self.new.update({'dist/client/index.html': b'new-index',
                   'dist/client/assets/index-fixture.js': b'new-js',
                   'dist/client/assets/index-fixture.css': b'new-css', 'dist/client/assets/Calendar-fixture.js':b'calendar-js'})
  self.old = {n: b'fixture-old' for n in self.new if n not in files.NEW and '/assets/' not in n}
  self.old.update({'package.json': b'{}', 'package-lock.json': b'{}',
                   'dist/client/assets/index-protected-old.js':b'protected-browser-asset',
                   'apps/web/index.html':b'public-vite-entry',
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
  self.manifest = {'version':1,'base_schema':'015_instagram_worker.sql','schema':'017_facebook_connections.sql','restore_tables':52,'retain_after_migration':list(files.RETAIN),'base_release': files.RELEASE,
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
  old_asset.parent.mkdir(parents=True,exist_ok=True)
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
  self.manifest['schema']='017_facebook_connections.sql'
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
  self.new['packages/domain/facebook-connections.ts'] = b"import './missing.js';"
  self.manifest['new_hashes']['packages/domain/facebook-connections.ts'] = files.digest(self.new['packages/domain/facebook-connections.ts'])
  self.pack()
  with self.assertRaises(AssertionError):
   files.prepare(self.root, self.archive, self.private)
  self.unchanged()

 def test_partial_overlay_can_restore_original_source(self):
  self.pack()
  files.prepare(self.root, self.archive, self.private)
  files.atomic(self.root / 'apps/web/server/app.ts', self.new['apps/web/server/app.ts'])
  files.atomic(self.root / 'packages/domain/facebook-connections.ts', self.new['packages/domain/facebook-connections.ts'])
  files.restore(self.root, self.private)
  self.unchanged()

 def test_post_migration_rollback_retains_schema_and_backup_compatibility(self):
  self.pack();files.prepare(self.root,self.archive,self.private);files.install(self.root,self.private)
  files.restore(self.root,self.private,True)
  for name in files.RETAIN:self.assertEqual((self.root/name).read_bytes(),self.new[name])
  self.assertEqual((self.root/'apps/web/server/app.ts').read_bytes(),self.old['apps/web/server/app.ts'])
  self.assertFalse((self.root/'apps/web/server/facebook-routes.ts').exists())

 def test_incorrect_rollback_allowlist_is_rejected(self):
  self.manifest['retain_after_migration'].append('packages/domain/scheduler.ts');self.pack()
  with self.assertRaises(AssertionError):files.prepare(self.root,self.archive,self.private)


class ConfigTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  spec=importlib.util.spec_from_file_location('config',PROJECT/'deploy/facebook-oauth-files.py');cls.config=importlib.util.module_from_spec(spec);spec.loader.exec_module(cls.config)

 def test_prepare_enable_disable_preserves_unrelated_environment(self):
  c=self.config;before='DATABASE_URL=fixture\nTHREADS_APP_ID=999\nSOSIOLAB_INSTAGRAM_OAUTH_ENABLED=true\n'
  off=c.transform(before,'prepare');self.assertEqual(c.environment_fingerprint(before),c.environment_fingerprint(off))
  self.assertEqual(c.transform(off,'prepare'),off);self.assertEqual(c.transform(off,'verify-off'),off)
  on=c.transform(off,'enable');self.assertIn('SOSIOLAB_FACEBOOK_OAUTH_ENABLED=true',on);self.assertEqual(c.transform(on,'verify-on'),on)
  self.assertEqual(c.transform(on,'disable'),off)
  for text in [off+'FACEBOOK_APP_ID=2021883725189492\n',off.replace('2021883725189492','999'),off.replace('https://sosial.botmoni.com/oauth/facebook/callback','https://other.invalid/callback')]:
   with self.assertRaises(AssertionError):c.transform(text,'prepare')

 def test_secret_storage_is_private_exclusive_and_never_follows_symlink(self):
  with tempfile.TemporaryDirectory() as directory:
   p=pathlib.Path(directory)/'facebook-app-secret';c=self.config
   c.store_secret(p,b'fixture-private-secret',os.getuid(),os.getgid());self.assertEqual(stat.S_IMODE(p.stat().st_mode),0o600)
   with self.assertRaises(FileExistsError):c.store_secret(p,b'fixture-private-secret',os.getuid(),os.getgid())
   q=pathlib.Path(directory)/'link';q.symlink_to(p)
   with self.assertRaises(AssertionError):c.store_secret(q,b'fixture-private-secret',os.getuid(),os.getgid())

 def test_reuse_requires_same_app_exact_path_owner_and_private_mode(self):
  c=self.config
  with tempfile.TemporaryDirectory() as directory:
   root=pathlib.Path(directory);p=root/'threads-app-secret';p.write_bytes(b'fixture-server-side-secret');p.chmod(0o600)
   self.assertFalse(c.reuse_existing('THREADS_APP_ID=999\n',root,os.getuid(),os.getgid()));self.assertFalse((root/'facebook-app-secret').exists())
   text='THREADS_APP_ID=2021883725189492\nTHREADS_APP_SECRET_FILE='+str(p)+'\n'
   self.assertTrue(c.reuse_existing(text,root,os.getuid(),os.getgid()));self.assertEqual((root/'facebook-app-secret').read_bytes(),p.read_bytes())
   (root/'facebook-app-secret').unlink();p.chmod(0o644)
   with self.assertRaises(AssertionError):c.reuse_existing(text,root,os.getuid(),os.getgid())

 def test_report_chmod_is_0640_even_under_private_umask(self):
  with tempfile.TemporaryDirectory() as directory:
   p=pathlib.Path(directory)/'report.json';old=os.umask(0o077)
   try:
    with patch('os.fchown'):self.config.safe_report(p,{'prepared':True})
    self.assertEqual(stat.S_IMODE(p.stat().st_mode),0o640)
   finally:os.umask(old)


class ScriptTests(unittest.TestCase):
 def test_shell_and_embedded_python_parse(self):
  self.assertEqual(subprocess.run(['bash','-n'],input=SCRIPT,text=True,capture_output=True).returncode,0)
  for code in re.findall(r"<<'PY'[^\n]*\n(.*?)\nPY",SCRIPT,re.S):ast.parse(code)
  self.assertIn('set -Eeuo pipefail',SCRIPT)

 def failure(self,restore_fails=False,migrated=False):
  rollback=SCRIPT.split('rollback(){\n',1)[1].split('\ntrap rollback ERR',1)[0]
  with tempfile.TemporaryDirectory() as directory:
   prefix=r'''set -Eeuo pipefail
events="$fixture/events";private="$fixture";stage="$fixture";helper=fixture.py;config=fixture.py;release="$fixture";envfile=fixture.env;node=node
log="$fixture/log";step=install;phase=prepare;changed=true;web_touched=true;created=false;env_changed=false;migration_started="$migrated"
systemctl(){ printf 'service:%s:%s\n' "$1" "$2" >> "$events"; }
runuser(){ cat >/dev/null;echo migrated; }
python3(){ if [[ "$2" == restore ]];then printf 'restore:%s\n' "${5:-base}" >> "$events";[[ "$restore_fails" != yes ]];else cat >/dev/null;fi; }
rollback(){
'''
   result=subprocess.run(['bash','-c',prefix+rollback+'\ntrap rollback ERR HUP INT TERM\nfalse\necho forbidden\n'],env={**os.environ,'fixture':directory,'restore_fails':'yes' if restore_fails else 'no','migrated':'true' if migrated else 'false'},capture_output=True,text=True)
   self.assertEqual(result.returncode,1);self.assertNotIn('forbidden',result.stdout)
   return (pathlib.Path(directory)/'events').read_text().splitlines()

 def test_failure_restores_and_restarts_web_only(self):
  self.assertEqual(self.failure(),['service:stop:sosiolab-web','restore:base','service:start:sosiolab-web'])

 def test_post_commit_signal_retains_new_backup_sources(self):
  self.assertEqual(self.failure(migrated=True),['service:stop:sosiolab-web','restore:migrated','service:start:sosiolab-web'])

 def test_failed_restore_keeps_web_stopped_without_touching_workers(self):
  self.assertEqual(self.failure(restore_fails=True),['service:stop:sosiolab-web','restore:base'])


if __name__=='__main__':unittest.main()
