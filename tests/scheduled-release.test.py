"""Linux rollout fixtures. Only private temp paths are written; services/DB/HTTP are mocked.

The verified current release is read for clone/proof checks. No sudo, environment,
production service, primary database or provider request is used by these tests.
"""
import copy
import datetime
import importlib.util
import json
import os
import pathlib
import pwd
import shutil
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

PACKAGE = pathlib.Path(sys.argv.pop(1)).resolve()
CONFIG = json.loads((PACKAGE / 'owner.json').read_text())
spec = importlib.util.spec_from_file_location('scheduled_release', PACKAGE / 'scheduled-release.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class RolloutFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='sosiolab-scheduled-rollout-test-')
        self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.ops, self.units, self.proc, self.nginx, self.backups, self.releases, self.stage, self.admin = [self.root / n for n in ['ops', 'units', 'proc', 'nginx', 'backups', 'releases', 'stage', 'admin']]
        for p in [self.ops, self.units, self.proc, self.nginx, self.backups, self.releases, self.stage, self.admin]:
            p.mkdir(); p.chmod(0o755)
        self.stage.chmod(0o700)
        self.env = self.root / 'fixture.env'; self.env.write_text('fixture only'); self.env.chmod(0o600)
        (self.nginx / 'other-app.conf').write_text('unchanged nginx')
        (self.units / 'unrelated.service').write_text('unchanged unit')
        self.current = self.releases / 'current'; self.current.symlink_to(m.BASE)
        shutil.copyfile(PACKAGE / 'candidate.tar.gz', self.stage / 'candidate.tar.gz')
        for name in ['scheduled-release.py', 'scheduled-release-guard.mjs', 'release-public-check.mjs']:
            shutil.copyfile(PACKAGE / name, self.admin / name); (self.admin / name).chmod(0o644)
        self.calls, self.guard_calls, self.schema, self.immutable, self.due, self.attempts = [], [], 19, 'unchanged-data', 0, 10
        self.fail_public, self.fail_migration, self.fail_backup20, self.omit_receipt = False, False, False, False
        self.host_pids = {'sosiolab-postgres': '200', 'nginx': '201', 'pm2-moni': '202'}
        self.app_pids = dict(zip(m.APPS, ['300', '301', '302']))
        for pid, parent in [('200', '1'), ('201', '1'), ('202', '1'), ('203', '202'), ('300', '1'), ('301', '1'), ('302', '1')]:
            p = self.proc / pid; p.mkdir()
            fields = ['S', parent] + ['0'] * 17 + ['12345']
            (p / 'stat').write_text(pid + ' (fixture) ' + ' '.join(fields))
            (p / 'environ').write_bytes(b'SOSIOLAB_AUTOMATIC_SCHEDULING=false\0')
        originals = {n: getattr(m, n) for n in ['NEW', 'RB', 'CURRENT', 'OPS', 'SYSTEMD', 'PROC', 'NGINX', 'ENV', 'BACKUPS']}
        values = {'NEW': self.releases / 'new', 'RB': self.releases / 'rollback', 'CURRENT': self.current, 'OPS': self.ops, 'SYSTEMD': self.units, 'PROC': self.proc, 'NGINX': self.nginx, 'ENV': self.env, 'BACKUPS': self.backups}
        for n, v in values.items():
            setattr(m, n, v)
        self.addCleanup(lambda: [setattr(m, n, v) for n, v in originals.items()])
        real_stat = pathlib.Path.stat
        app_uid = pwd.getpwnam('sosiolab').pw_uid

        def fake_stat(path, *args, **kwargs):
            value = real_stat(path, *args, **kwargs)
            if path == self.root or self.root in path.parents:
                fields = list(value); fields[4] = app_uid if path == self.env else 0
                return os.stat_result(fields)
            return value
        self.stat_patch = patch.object(pathlib.Path, 'stat', fake_stat); self.stat_patch.start(); self.addCleanup(self.stat_patch.stop)
        self.chown_patch = patch('os.fchown'); self.chown_patch.start(); self.addCleanup(self.chown_patch.stop)
        self.old_mask = os.umask(0o077); self.addCleanup(lambda: os.umask(self.old_mask))
        self.release = m.Release(self.admin, self.stage, CONFIG['archive_sha256'])
        self.release.run = self.run_command
        self.release.guard = self.guard
        self.addCleanup(self.release.log.close)

    def snap(self):
        return {'schema': self.schema, 'immutable_sha256': self.immutable, 'deliveries': 114, 'inflight': 0, 'due60': self.due, 'overdue': 2, 'attempts': self.attempts, 'states': [{'provider': 'instagram', 'status': 'scheduled', 'count': 80}]}

    def guard(self, root, mode, arg=None):
        self.guard_calls.append((root, mode, arg))
        if mode == 'snapshot':
            return copy.deepcopy(self.snap())
        if mode == 'migrate':
            self.schema = 20
            if self.fail_migration:
                raise RuntimeError('fixture connection lost after commit')
            return {'schema': 20, 'migrated': True}
        if mode == 'receipt':
            self.assertEqual(json.loads(arg), self.latest)
            return {'receipt': True}
        if mode == 'ready':
            return {'ready': True, 'workers': []}
        if mode == 'effective':
            return [{'id': 'ig', 'manually_paused': False, 'owner_schedule_authorized': True}, {'id': 'threads', 'manually_paused': False, 'owner_schedule_authorized': True}]
        self.fail('unknown guard mode')

    def run_command(self, args, cwd=None, capture=False, timeout=180):
        self.calls.append(args)
        if args[:2] == ['/bin/bash', '-n']:
            import subprocess
            subprocess.run(args, check=True, capture_output=True)
            return b''
        if args[:4] == ['/usr/sbin/runuser', '-u', 'sosiolab', '--']:
            import subprocess
            # Native imports as the unprivileged fixture user, never sudo/runuser.
            # Production performs this same import preflight as the service user.
            subprocess.run(args[4:], cwd=cwd, check=True, capture_output=True, timeout=60)
            return b''
        if args[0] == 'systemctl':
            if args[1:4] == ['show', '-p', 'MainPID']:
                return (self.host_pids | self.app_pids)[args[-1]].encode()
            if args[1:] == ['start', 'sosiolab-operations-backup']:
                if self.schema == 20 and self.fail_backup20:
                    raise RuntimeError('fixture backup failure')
                stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
                self.latest = {'generation': '20261108T0000' + str(self.schema) + 'Z', 'created_at': stamp, 'restore_tables': 55,
                               'schema': '019_threads_media.sql' if self.schema == 19 else '020_owner_scheduled_publishing.sql', 'main_mfa_after_restore': 'valid', 'instagram_secret_included': True, 'facebook_secret_included': True, 'encrypted_files': {'sosiolab-data-fixture.tar.age': 'a' * 64, 'sosiolab-vault-fixture.tar.age': 'b' * 64}}
                (self.backups / 'latest.json').write_text(json.dumps(self.latest))
            elif args[1:] == ['start', 'sosiolab-operations-check']:
                if not self.omit_receipt:
                    p = self.ops / ('receipt-' + self.latest['generation'] + '.json'); p.write_text('fixture accepted'); p.chmod(0o600)
            elif args[1] == 'start' and args[2:] == m.APPS:
                for unit, pid in self.app_pids.items():
                    enabled = self.release.flag_path(unit).exists()
                    (self.proc / pid / 'environ').write_bytes(b'SOSIOLAB_AUTOMATIC_SCHEDULING=' + (b'true' if enabled else b'false') + b'\0')
            else:
                self.assertIn(args[1], ['stop', 'daemon-reload'])
            return b''
        if args[0] == m.NODE and args[1].endswith('release-public-check.mjs'):
            if self.fail_public:
                raise RuntimeError('fixture public verification failed')
            return json.dumps({'assets': 28, 'health': True, 'login': True, 'private_redirect': True, 'guest_api': True}).encode()
        self.fail('unexpected subprocess')

    def prepare_migrate(self):
        self.release.prepare(); self.release.migrate()

    def test_complete_three_phase_flow_preserves_data_and_root_file_modes(self):
        self.prepare_migrate(); self.release.activate()
        self.assertEqual(self.current.resolve(), m.NEW)
        value = json.loads((self.admin / 'report-activated.json').read_text())
        self.assertTrue(value['content_controls_schedule_unchanged']); self.assertEqual(value['provider_attempts_during_cutover'], 0)
        self.assertEqual(stat.S_IMODE((self.admin / 'report-activated.json').stat().st_mode), 0o640)
        for root in [m.NEW, m.RB]:
            self.assertEqual(stat.S_IMODE(root.stat().st_mode), 0o755)
            for p in root.rglob('*'):
                if not p.is_symlink():
                    self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o755 if p.is_dir() else 0o644, str(p))
        self.assertEqual(sum(c[:2] == ['systemctl', 'stop'] for c in self.calls), 1)
        self.assertTrue((self.release.state / 'activated.json').exists())

    def test_active_hour_window_never_stops_services(self):
        self.prepare_migrate(); self.due = 1
        with self.assertRaises(AssertionError):
            self.release.activate()
        result = self.release.recover()
        self.assertEqual(result['current'], str(m.RB)); self.assertEqual(self.schema, 20)
        self.assertFalse(any(c[:2] == ['systemctl', 'stop'] for c in self.calls))

    def test_public_failure_rolls_back_compatibly_without_db_restore_or_retry(self):
        self.prepare_migrate(); self.fail_public = True
        with self.assertRaises(RuntimeError):
            self.release.activate()
        result = self.release.recover()
        self.assertEqual(self.current.resolve(), m.RB); self.assertEqual(self.schema, 20)
        self.assertTrue(result['no_downmigration']); self.assertTrue(result['no_primary_restore'])
        self.assertTrue(all(not self.release.flag_path(u).exists() for u in m.FLAG_UNITS))
        self.assertEqual(self.attempts, 10)

    def test_lost_migration_result_retains_compatible_source(self):
        self.release.prepare(); self.fail_migration = True
        with self.assertRaises(RuntimeError):
            self.release.migrate()
        self.release.recover()
        self.assertEqual(self.schema, 20); self.assertEqual(self.current.resolve(), m.RB)
        self.assertFalse(any(c[:2] == ['systemctl', 'stop'] for c in self.calls))

    def test_post_migration_backup_failure_keeps_old_services_running(self):
        self.release.prepare(); self.fail_backup20 = True
        with self.assertRaises(RuntimeError):
            self.release.migrate()
        self.release.recover()
        self.assertEqual(self.current.resolve(), m.RB); self.assertEqual(self.schema, 20)
        self.assertFalse(any(c[:2] == ['systemctl', 'stop'] for c in self.calls))

    def test_owner_control_change_aborts_before_migration(self):
        self.release.prepare(); self.immutable = 'owner changed a control'
        with self.assertRaises(AssertionError):
            self.release.migrate()
        self.release.recover()
        self.assertEqual(self.current.resolve(), m.BASE); self.assertEqual(self.schema, 19)

    def test_missing_accepted_receipt_blocks_migration(self):
        self.release.prepare(); self.omit_receipt = True
        with self.assertRaises(FileNotFoundError):
            self.release.migrate()
        self.assertEqual(self.schema, 19)

    def test_unrelated_unit_or_nginx_change_is_detected(self):
        self.release.prepare()
        for path in [self.units / 'unrelated.service', self.nginx / 'other-app.conf']:
            original = path.read_bytes(); path.write_text('changed')
            with self.assertRaises(AssertionError):
                self.release.check_host()
            path.write_bytes(original)
        self.release.check_host()

    def test_archive_corruption_and_escaping_paths_fail_closed(self):
        (self.stage / 'candidate.tar.gz').write_bytes(b'wrong')
        with self.assertRaises(AssertionError):
            self.release.artifact()
        for name in ['../outside', '/etc/passwd', 'dist/client/../../outside.js']:
            with self.assertRaises(AssertionError):
                m.safe(m.NEW, name)


unittest.main()
