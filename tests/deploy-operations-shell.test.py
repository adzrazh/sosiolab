"""Run only the service-start excerpt against a fake systemctl; never contacts PID1."""
import pathlib
import os
import re
import grp
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = pathlib.Path(sys.argv.pop(1)).read_text()
BACKUP_SCRIPT = pathlib.Path(sys.argv.pop(1)).read_text()
EXCERPT = SCRIPT.split('step=fence\n', 1)[1].split('step=postflight\n', 1)[0]
GRAPH = SCRIPT.split('# Resolve the complete relative-import closure against the effective patched release.\n', 1)[1].split('\nPY\n', 1)[0]


class ServiceStartTests(unittest.TestCase):
 def test_encrypted_generation_stays_group_readable_under_private_umask(self):
  with tempfile.TemporaryDirectory(prefix='sosiolab-archive-mode-') as directory:
   statement=re.search(r'^out=root/generation;[^\n]+',BACKUP_SCRIPT,re.M).group(0)
   previous=os.umask(0o077)
   try:
    with patch('os.chown'):
     exec(statement,{'root':pathlib.Path(directory),'generation':'fixture','grp':grp,'os':os})
    self.assertEqual((pathlib.Path(directory)/'fixture').stat().st_mode&0o777,0o750)
   finally:
    os.umask(previous)

 def run_excerpt(self, fail_backup=False):
  with tempfile.TemporaryDirectory(prefix='sosiolab-service-fixture-') as directory:
   log = str(pathlib.Path(directory) / 'events')
   command = r'''
set -euo pipefail
systemctl(){
 if [[ "$1" == reset-failed ]];then return 1;fi
 if [[ "$1" == start ]];then
  printf '%s\n' "$2" >> "$events"
  if [[ "$fail_backup" == yes && "$2" == sosiolab-operations-backup.service ]];then return 1;fi
 elif [[ "$1" == enable ]];then printf '%s\n' timers-enabled >> "$events"
 else return 97
 fi
}
'''
   result = subprocess.run(['bash', '-c', command + '\n' + EXCERPT],
                           env={'PATH': '/usr/bin:/bin', 'events': log, 'log': str(pathlib.Path(directory) / 'private'),
                                'fail_backup': 'yes' if fail_backup else 'no'}, capture_output=True, text=True)
   return result.returncode, pathlib.Path(log).read_text().splitlines() if pathlib.Path(log).exists() else []

 def test_unloaded_oneshot_does_not_need_failed_state_reset(self):
  code, events = self.run_excerpt()
  self.assertEqual(code, 0)
  self.assertEqual(events, ['sosiolab-operations-check.service', 'sosiolab-operations-backup.service',
                            'sosiolab-threads-maintenance.service', 'timers-enabled'])

 def test_failed_backup_prevents_maintenance_and_timers(self):
  code, events = self.run_excerpt(True)
  self.assertNotEqual(code, 0)
  self.assertEqual(events, ['sosiolab-operations-check.service', 'sosiolab-operations-backup.service'])

 def test_import_graph_rejects_missing_transitive_module_before_service_start(self):
  import re
  with tempfile.TemporaryDirectory(prefix='sosiolab-import-fixture-') as directory:
   root=pathlib.Path(directory);n=root/'release';p=root/'private'
   names=['apps/web/server/index.ts','apps/worker/threads-index.ts','apps/worker/threads-maintenance-index.ts','scripts/operations-backup.ts','scripts/operations-receipt.ts','scripts/operation-notification-setup.ts','scripts/operations-clearance.ts']
   for name in names:
    f=n/name;f.parent.mkdir(parents=True,exist_ok=True);f.write_text('')
   (n/'scripts/operations-receipt.ts').write_text("import {verifyBackupProof} from './backup-proof.mjs';")
   scope={'pathlib':pathlib,'re':re,'n':n,'p':p,'patches':{}}
   with self.assertRaises(AssertionError):
    exec(GRAPH,scope)
   module=p/'patch/scripts/backup-proof.mjs';module.parent.mkdir(parents=True);module.write_text('')
   scope['patches']={'scripts/backup-proof.mjs':{}}
   exec(GRAPH,scope)
   self.assertIn(pathlib.Path('scripts/backup-proof.mjs'),scope['seen'])


if __name__ == '__main__':
 unittest.main()
