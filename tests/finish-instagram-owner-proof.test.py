"""Linux-only backup finalization fixtures. No services, database or production writes."""
import ast
import datetime
import hashlib
import json
import os
import pathlib
import re
import shutil
import stat
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

PACKAGE = pathlib.Path(sys.argv.pop(1)).resolve()
LIVE = pathlib.Path('/opt/sosiolab/current')
STAGE = pathlib.Path('/home/moni/sosiolab-stage-20261023-142739')


class FinalBackupFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='sosiolab-final-backup-test-')
        self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.stage, self.private, self.current = [self.root / n for n in ['stage', 'private', 'current']]
        for p in [self.stage, self.private, self.current, self.root / 'proc', self.root / 'backups']:
            p.mkdir()
        archive = STAGE / 'instagram-pilot-20261026.tar.gz'
        shutil.copyfile(archive, self.stage / archive.name)
        with tarfile.open(archive) as t:
            m = json.load(t.extractfile('manifest.json'))
        expected = {**m['base'], **{n: m['payload'][n] for n in ['apps/worker/instagram.ts', 'packages/providers/instagram-media-edge.ts']}, 'packages/domain/scheduler.ts': 'afcbbd623defe4e2130ce6d2d6d68c87cd842cb4d69c1d08560ddc4a1368a9a8'}
        for n, digest in expected.items():
            p = self.current / n
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes((LIVE / n).read_bytes())
            self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), digest)
        report = self.stage / 'instagram-owner-fix-report.json'
        report.write_text(json.dumps({'completed': False, 'failed_step': 'reconcile', 'source_applied': True, 'source_rollback_attempted': False, 'public_effect_requests': 0}))
        report.chmod(0o640)
        self.blocks = re.findall(r"<<'PY'\n(.*?)\nPY", (PACKAGE / 'deploy/finish-instagram-owner-proof.sh').read_text(), re.S)
        self.assertEqual(len(self.blocks), 4)
        for block in self.blocks:
            ast.parse(block)
        self.pids = {u: str(900000+i) for i, u in enumerate(['sosiolab-web', 'sosiolab-instagram-worker', 'sosiolab-threads-worker', 'sosiolab-postgres', 'nginx', 'pm2-moni'])}
        self.original_stat = pathlib.Path.stat

    def execute(self, index, args=None):
        code = self.blocks[index]
        for old, new in [('/opt/sosiolab/current', self.current), ('/proc', self.root / 'proc'), ('/var/lib/sosiolab/operations-backups', self.root / 'backups')]:
            code = code.replace(old, str(new))
        def metadata(path, *a, **kw):
            value = self.original_stat(path, *a, **kw)
            if path == self.stage / 'instagram-owner-fix-report.json':
                fields = list(value)
                fields[4] = 0
                return os.stat_result(fields)
            return value
        old = os.umask(0o077)
        try:
            with patch.object(sys, 'argv', ['fixture', *(args or [str(self.stage), str(self.private)])]), patch.object(pathlib.Path, 'stat', metadata), patch('subprocess.check_output', side_effect=lambda command, **kw: self.pids[command[-1]]+'\n'), patch('os.fchown'):
                exec(compile(code, 'fixture-backup', 'exec'), {})
        finally:
            os.umask(old)

    def prepared(self):
        self.execute(1)
        (self.private / 'guard.json').write_text(json.dumps({'guard_passed': True, 'publishing_paused': True, 'status': 'published', 'attempt_count': 1, 'public_effect_requests': 0}))
        self.execute(2, [str(self.private)])
        started = datetime.datetime.fromisoformat(json.loads((self.private / 'before.json').read_text())['started_at'])
        self.backup = {'schema': '015_instagram_worker.sql', 'restore_tables': 46, 'restore_assets': 2, 'main_mfa_after_restore': 'valid', 'published_deliveries': 2, 'created_at': (started+datetime.timedelta(milliseconds=1)).isoformat(), 'generation': 'fixture', 'encrypted_files': {'data': 'fixture', 'vault': 'fixture'}}
        self.write_backup()

    def write_backup(self):
        (self.root / 'backups/latest.json').write_text(json.dumps(self.backup))

    def test_finalization_checks_published_guard_and_writes_group_readable_report(self):
        self.prepared()
        self.execute(3)
        p = self.stage / 'instagram-owner-finish-report.json'
        r = json.loads(p.read_text())
        self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o640)
        self.assertTrue(r['completed'])
        self.assertEqual(r['source_entries_verified'], 147)
        self.assertEqual(r['provider_requests'], 0)
        self.assertFalse(r['services_restarted'])

    def test_guard_rejects_needs_review_or_unpaused_or_multiple_attempts(self):
        for change in [{'status': 'needs_review'}, {'publishing_paused': False}, {'attempt_count': 2}]:
            (self.private / 'guard.json').write_text(json.dumps({'guard_passed': True, 'publishing_paused': True, 'status': 'published', 'attempt_count': 1, 'public_effect_requests': 0, **change}))
            with self.assertRaises(AssertionError):
                self.execute(2, [str(self.private)])

    def test_finalization_rejects_old_backup_or_incomplete_restore(self):
        self.prepared()
        for change in [{'created_at': '2026-10-26T04:28:33+00:00'}, {'restore_assets': 0}, {'restore_tables': 39}, {'published_deliveries': 1}]:
            original = self.backup.copy()
            self.backup.update(change)
            self.write_backup()
            with self.assertRaises(AssertionError):
                self.execute(3)
            self.backup = original

    def test_finalization_refuses_any_protected_pid_change(self):
        self.prepared()
        self.pids['sosiolab-web'] = '12345'
        with self.assertRaises(AssertionError):
            self.execute(3)


if __name__ == '__main__':
    unittest.main()
