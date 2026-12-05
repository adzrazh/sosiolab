"""Linux fixtures only. Dummy credentials, temporary files, no DB/network/service mutations."""
import ast
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT = pathlib.Path(sys.argv.pop(1)) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('files', PROJECT / 'deploy/instagram-oauth-files.py')
files = importlib.util.module_from_spec(spec)
spec.loader.exec_module(files)
SCRIPT = (PROJECT / 'deploy/configure-instagram-oauth.sh').read_text()


class ConfigTests(unittest.TestCase):
 def test_env_preserves_existing_values_and_recovery_flag_is_off(self):
  original = 'DATABASE_URL=postgres://fixture\nTHREADS_APP_ID=fixture\nPUBLIC_OPERATOR_NAME="Fixture Owner"\n\n'
  prepared = files.transform(original, 'prepare')
  self.assertTrue(prepared.startswith(original))
  self.assertEqual(files.transform(prepared, 'verify-off'), prepared)
  enabled = files.transform(prepared, 'enable')
  self.assertEqual(files.transform(enabled, 'verify-on'), enabled)
  self.assertEqual(files.transform(enabled, 'disable'), prepared)
  self.assertEqual(enabled.replace('SOSIOLAB_INSTAGRAM_OAUTH_ENABLED=true', 'SOSIOLAB_INSTAGRAM_OAUTH_ENABLED=false'), prepared)
  crlf = 'DATABASE_URL=postgres://fixture\r\nPUBLIC_OPERATOR_NAME="Fixture Owner"\r\n'
  self.assertTrue(files.transform(crlf, 'prepare').startswith(crlf))

 def test_duplicate_or_noncanonical_or_wrong_ig_values_fail_closed(self):
  for text in ['INSTAGRAM_APP_ID=other\n', 'INSTAGRAM_APP_ID=2189865605278732\n' * 2,
               '  INSTAGRAM_APP_ID=2189865605278732\n', 'export INSTAGRAM_APP_ID=2189865605278732\n',
               'INSTAGRAM_APP_ID =2189865605278732\n', 'SOSIOLAB_INSTAGRAM_OAUTH_ENABLED=true\n']:
   with self.assertRaises(AssertionError):
    files.transform(text, 'prepare')
  with self.assertRaises(AssertionError):
   files.transform('INSTAGRAM_APP_ID=2189865605278732\n', 'enable')

 def test_secret_is_private_and_never_overwrites_existing_file(self):
  with tempfile.TemporaryDirectory() as name:
   path = pathlib.Path(name) / 'ig-secret'
   dummy = b'fixture_private_secret_only'
   files.store_secret(path, dummy, os.getuid(), os.getgid())
   self.assertEqual(path.stat().st_mode & 0o777, 0o600)
   with self.assertRaises(FileExistsError):
    files.store_secret(path, b'another_fixture_secret', os.getuid(), os.getgid())
   self.assertEqual(path.read_bytes(), dummy)

 def test_secret_validation_symlink_and_partial_failure_leave_no_new_credential(self):
  with tempfile.TemporaryDirectory() as name:
   root = pathlib.Path(name)
   for value in [b'', b'tiny', b'x' * 257, b'fixture secret with spaces']:
    with self.assertRaises(AssertionError):
     files.store_secret(root / 'invalid', value, os.getuid(), os.getgid())
    self.assertFalse((root / 'invalid').exists())
   (root / 'link').symlink_to(root / 'outside')
   with self.assertRaises(AssertionError):
    files.store_secret(root / 'link', b'fixture_private_secret', os.getuid(), os.getgid())
   with patch('os.fchown', side_effect=PermissionError('fixture')):
    with self.assertRaises(PermissionError):
     files.store_secret(root / 'partial', b'fixture_private_secret', os.getuid(), os.getgid())
   self.assertFalse((root / 'partial').exists())

 def test_atomic_env_preserves_mode_and_refuses_symlinks_or_existing_temp(self):
  with tempfile.TemporaryDirectory() as name:
   root = pathlib.Path(name);path = root / 'config';path.write_text('fixture');path.chmod(0o600)
   files.atomic_env(path, 'changed')
   self.assertEqual(path.read_text(), 'changed');self.assertEqual(path.stat().st_mode & 0o777, 0o600)
   (root / 'link').symlink_to(path)
   with self.assertRaises(AssertionError):files.atomic_env(root / 'link', 'bad')
   (root / 'config.instagram-config-new').write_text('other-work')
   with self.assertRaises(FileExistsError):files.atomic_env(path, 'bad')
   self.assertEqual(path.read_text(), 'changed')

 def test_report_is_exclusive_and_group_readable_under_private_umask(self):
  with tempfile.TemporaryDirectory() as name:
   path = pathlib.Path(name) / 'report.json';old = os.umask(0o077)
   try:
    with patch('os.fchown'):
     files.safe_report(path, {'prepared': True})
    self.assertEqual(path.stat().st_mode & 0o777, 0o640)
    with self.assertRaises(FileExistsError):files.safe_report(path, {'other': True})
    self.assertEqual(json.loads(path.read_text()), {'prepared': True})
   finally:os.umask(old)


class ShellTests(unittest.TestCase):
 def test_shell_python_and_node_parse(self):
  r = subprocess.run(['bash', '-n'], input=SCRIPT, text=True, capture_output=True);self.assertEqual(r.returncode, 0, r.stderr)
  for body in re.findall(r"<<'PY'[^\n]*\n(.*?)\nPY", SCRIPT, re.S):ast.parse(body)
  for body in re.findall(r"<<'JS'[^\n]*\n(.*?)\nJS", SCRIPT, re.S):
   r = subprocess.run(['/opt/sosiolab/runtime/bin/node', '--check', '--input-type=module'], input=body, text=True, capture_output=True)
   self.assertEqual(r.returncode, 0, r.stderr)

 def test_activation_gates_exact_offsite_before_enabling_and_only_restarts_web(self):
  self.assertLess(SCRIPT.index('database_gate offsite'), SCRIPT.index('python3 "$helper" enable'))
  self.assertIn('ops[0].offsite_backup_at?.toISOString()!==process.argv[4]', SCRIPT)
  self.assertIn('IFS= read -r -s', SCRIPT)
  self.assertIn('printf \'%s\' "$secret" | python3 "$helper" secret', SCRIPT)
  self.assertNotIn('set -x', SCRIPT)
  self.assertNotIn('systemctl restart sosiolab-threads', SCRIPT)
  self.assertNotIn('systemctl daemon-reload', SCRIPT)

 def rollback(self, phase, disable_fails=False):
  body = SCRIPT.split('rollback(){\n', 1)[1].split('\ntrap rollback ERR', 1)[0]
  with tempfile.TemporaryDirectory() as name:
   prefix = '''set -euo pipefail
private="$fixture";stage="$fixture";log="$fixture/log";events="$fixture/events"
helper=fixture.py;envfile=fixture.env;secretfile=fixture.secret;step=fixture
changed=true;created=false;web_touched=false
if [[ "$phase" == prepare ]];then created=true;else web_touched=true;fi
cp(){ printf 'restore-env\\n' >> "$events"; }
rm(){ printf 'remove-new-secret\\n' >> "$events"; }
systemctl(){ printf 'service:%s:%s\\n' "$1" "$2" >> "$events"; }
python3(){
 if [[ "$2" == disable ]];then printf 'disable-ig\\n' >> "$events";[[ "$disable_fails" != yes ]]
 else cat >/dev/null;fi
}
rollback(){
'''
   r = subprocess.run(['bash', '-c', prefix + body + '\ntrap rollback ERR\nfalse\n'], capture_output=True, text=True,
                      env={**os.environ, 'fixture': name, 'phase': phase, 'disable_fails': 'yes' if disable_fails else 'no'})
   self.assertEqual(r.returncode, 1)
   return (pathlib.Path(name) / 'events').read_text().splitlines()

 def test_prepare_failure_restores_env_and_removes_only_new_secret_without_restart(self):
  self.assertEqual(self.rollback('prepare'), ['restore-env', 'remove-new-secret'])

 def test_activate_failure_disables_ig_and_restarts_only_web(self):
  self.assertEqual(self.rollback('activate'), ['disable-ig', 'service:restart:sosiolab-web'])

 def test_failed_disable_does_not_restart_web_with_uncertain_config(self):
  self.assertEqual(self.rollback('activate', True), ['disable-ig'])


if __name__ == '__main__':unittest.main()
