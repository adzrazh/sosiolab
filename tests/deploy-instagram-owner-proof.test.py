"""Linux-only fixtures: extracted controller blocks run solely against temporary paths."""
import ast
import hashlib
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

PACKAGE = pathlib.Path(sys.argv.pop(1)).resolve()
LIVE = pathlib.Path('/opt/sosiolab/current')
STAGE = pathlib.Path('/home/moni/sosiolab-stage-20261023-142739')


class OwnerFixFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='sosiolab-owner-proof-test-')
        self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.current, self.stage, self.private = [self.root / x for x in ['current', 'stage', 'private']]
        for p in [self.current, self.stage, self.private, self.root / 'units', self.root / 'proc', self.root / 'backups', self.root / 'nginx']:
            p.mkdir()
        archive = STAGE / 'instagram-pilot-20261026.tar.gz'
        shutil.copyfile(archive, self.stage / archive.name)
        with tarfile.open(archive) as t:
            m = json.load(t.extractfile('manifest.json'))
        expected = {**m['base'], **{n: m['payload'][n] for n in ['apps/worker/instagram.ts', 'packages/providers/instagram-media-edge.ts']}}
        for n, digest in expected.items():
            p = self.current / n
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes((LIVE / n).read_bytes())
            self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), digest)
        (self.current / 'node_modules').symlink_to(LIVE / 'node_modules', target_is_directory=True)
        report = self.stage / 'instagram-pilot-proof-report.json'
        report.write_text(json.dumps({'completed': True, 'database_read_only': True, 'public_effect_requests': 0, 'attempt_count': 1, 'observations': [{'owner_matches_subject': True, 'caption_matches': True, 'id_matches': True, 'permalink_matches_observed': True}]}))
        report.chmod(0o640)
        (self.root / 'units/sosiolab-web.service').write_text('unchanged')
        (self.root / 'nginx/site').write_text('unchanged')
        self.pids = {u: str(900000+i) for i, u in enumerate(['sosiolab-web', 'sosiolab-instagram-worker', 'sosiolab-threads-worker', 'sosiolab-postgres', 'nginx', 'pm2-moni'])}
        self.blocks = re.findall(r"<<'PY'\n(.*?)\nPY", (PACKAGE / 'deploy/fix-instagram-owner-proof.sh').read_text(), re.S)
        self.assertEqual(len(self.blocks), 3)
        for block in self.blocks:
            ast.parse(block)
        self.original_stat = pathlib.Path.stat

    def execute(self, index, extra=()):
        code = self.blocks[index]
        for old, new in [('/opt/sosiolab/current', self.current), ('/etc/systemd/system', self.root / 'units'), ('/etc/nginx/sites-available/sosial.botmoni.com', self.root / 'nginx/site'), ('/var/lib/sosiolab/operations-backups', self.root / 'backups'), ('/proc', self.root / 'proc')]:
            code = code.replace(old, str(new))
        def metadata(path, *args, **kwargs):
            value = self.original_stat(path, *args, **kwargs)
            if path == self.stage / 'instagram-pilot-proof-report.json':
                values = list(value)
                values[4] = 0
                return os.stat_result(values)
            return value
        old_mask = os.umask(0o077)
        try:
            with patch.object(sys, 'argv', ['fixture', str(self.stage), str(self.private), *extra]), patch.object(pathlib.Path, 'stat', metadata), patch('subprocess.check_output', side_effect=lambda args, **kwargs: self.pids[args[-1]]+'\n'), patch('os.fchown'):
                exec(compile(code, 'fixture-controller', 'exec'), {})
        finally:
            os.umask(old_mask)

    def prepared(self):
        self.execute(1)
        source = (PACKAGE / 'packages/domain/scheduler.ts').read_bytes()
        (self.current / 'packages/domain/scheduler.ts').write_bytes(source)
        digest = hashlib.sha256(source).hexdigest()
        result = {'completed': True, 'status': 'published', 'publishing_paused': True, 'attempt_count': 1, 'public_effect_requests': 0, 'verified_at': '2026-10-26T05:00:00.000Z'}
        (self.private / 'result.json').write_text(json.dumps(result))
        self.backup = {'schema': '015_instagram_worker.sql', 'restore_tables': 46, 'restore_assets': 2, 'main_mfa_after_restore': 'valid', 'created_at': '2026-10-26T05:01:00.000Z', 'generation': 'fixture'}
        self.write_backup()
        return digest

    def write_backup(self):
        (self.root / 'backups/latest.json').write_text(json.dumps(self.backup))

    def test_final_report_matches_overlay_and_has_group_read_mode_under_umask077(self):
        digest = self.prepared()
        self.execute(2, [digest])
        p = self.stage / 'instagram-owner-fix-report.json'
        self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o640)
        self.assertEqual(json.loads(p.read_text())['source_entries_verified'], 147)

    def test_protected_pid_change_is_rejected(self):
        digest = self.prepared()
        self.pids['sosiolab-threads-worker'] = 'changed'
        with self.assertRaises(AssertionError):
            self.execute(2, [digest])

    def test_incomplete_restore_or_pre_publication_backup_is_rejected(self):
        digest = self.prepared()
        for changed in [{'restore_tables': 39}, {'restore_assets': 0}, {'created_at': '2026-10-26T04:28:33.000Z'}]:
            with self.subTest(changed=changed):
                original = self.backup.copy()
                self.backup.update(changed)
                self.write_backup()
                with self.assertRaises(AssertionError):
                    self.execute(2, [digest])
                self.backup = original

    def test_preflight_rejects_changed_existing_source(self):
        (self.current / 'packages/domain/scheduler.ts').write_text('changed')
        with self.assertRaises(AssertionError):
            self.execute(1)

    def test_final_rejects_changed_unit_or_other_source(self):
        digest = self.prepared()
        (self.root / 'units/sosiolab-web.service').write_text('changed')
        with self.assertRaises(AssertionError):
            self.execute(2, [digest])

    def test_new_scheduler_imports_on_actual_base_without_database_or_network(self):
        self.prepared()
        code = "globalThis.fetch=()=>{throw new Error('network_forbidden')};const m=await import('./packages/domain/scheduler.ts');if(typeof m.SchedulerService!=='function')throw new Error('invalid_import');"
        r = subprocess.run(['/opt/sosiolab/runtime/bin/node', '--import', 'tsx', '--input-type=module'], cwd=self.current, input=code, text=True, capture_output=True, timeout=20, env={'PATH': '/usr/bin:/bin', 'NODE_NO_WARNINGS': '1'})
        self.assertEqual(r.returncode, 0, r.stderr)


if __name__ == '__main__':
    unittest.main()
