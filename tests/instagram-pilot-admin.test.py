"""Run as moni on Linux. All writes and every simulated command stay in a temp fixture."""
import copy
import datetime
import importlib.util
import io
import json
import os
import pathlib
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import traceback
import unittest
from unittest.mock import patch

PACKAGE_ROOT = pathlib.Path(sys.argv.pop(1)).resolve()
LIVE_STAGE = pathlib.Path('/home/moni/sosiolab-stage-20261023-142739')
LIVE_CURRENT = pathlib.Path('/opt/sosiolab/releases/20261024-threads-operations')


class ControllerFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sosiolab-ig-pilot-fixture-')
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        spec = importlib.util.spec_from_file_location('pilot_admin', PACKAGE_ROOT / 'deploy/instagram-pilot-admin.py')
        self.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.m)
        for name in ['STAGE', 'CURRENT', 'PILOT', 'BACKUPS', 'OPERATIONS', 'PRIVATE_ROOT']:
            p = self.root / name.lower()
            p.mkdir()
            setattr(self.m, name, p)
        self.m.PILOT.rmdir()
        self.m.CURRENT_LINK = self.root / 'current-link'
        self.m.CURRENT_LINK.symlink_to(self.m.CURRENT, target_is_directory=True)
        self.m.ENV = self.root / 'environment'
        self.before_env = b'DATABASE_URL=fixture-only\nSOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED=false\n'
        self.m.ENV.write_bytes(self.before_env)
        self.m.ENV.chmod(0o600)
        self.m.UNIT = self.root / 'unit.service'
        self.m.SITE = self.root / 'site.conf'
        self.m.SITE.write_bytes(pathlib.Path('/etc/nginx/sites-available/sosial.botmoni.com').read_bytes())
        self.archive = PACKAGE_ROOT / '.local/instagram-pilot-20261026.tar.gz'
        with tarfile.open(self.archive) as bundle:
            self.manifest = json.load(bundle.extractfile('manifest.json'))
        for name, digest in self.manifest['base'].items():
            if digest is not None:
                p = self.m.CURRENT / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes((LIVE_CURRENT / name).read_bytes())
        (self.m.CURRENT / 'node_modules').symlink_to(LIVE_CURRENT / 'node_modules', target_is_directory=True)
        shutil.copyfile(LIVE_STAGE / 'instagram-worker-report.json', self.m.STAGE / 'instagram-worker-report.json')
        (self.m.STAGE / 'instagram-worker-report.json').chmod(0o640)
        shutil.copyfile(LIVE_STAGE / 'instagram-worker-20261025.tar.gz', self.m.STAGE / 'instagram-worker-20261025.tar.gz')
        self.m.root_file = lambda p, mode: self.assertTrue(p.is_file() and not p.is_symlink() and stat.S_IMODE(p.stat().st_mode) == mode)
        self.reports = {}
        self.actual_safe_report = self.m.safe_report
        self.m.safe_report = lambda name, value: self.reports.__setitem__(name, value)
        self.calls = []
        self.fail_action = None
        self.protected = {'files': {'fixture-unit': 'fixed'}, 'protected': {'nginx': '1', 'pm2-moni': '2', 'sosiolab-postgres': '3'}, 'pm2_children': {'4': 'fixed'}}

    def private(self, name):
        p = self.m.PRIVATE_ROOT / ('sosiolab-instagram-pilot.' + name)
        p.mkdir()
        return p

    def execute(self, args, _input):
        self.calls.append(args)
        if args[0] == 'runuser':
            i = next(i for i, value in enumerate(args) if value.endswith('/scripts/instagram-pilot.ts'))
            action = args[i + 1]
            if action == self.fail_action:
                raise RuntimeError('fixture step failure')
            if action == 'guard':
                self.assertEqual(self.m.ENV.read_bytes(), self.before_env)
                for name in ['scripts', 'packages', 'packages/domain']:
                    self.assertEqual(stat.S_IMODE((self.m.PILOT / name).stat().st_mode), 0o755)
                return b'{"guard_passed":true}'
            if action == 'ready':
                self.assertIn(b'SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED=true', self.m.ENV.read_bytes())
                return b'{"ready":true}'
            if action == 'prepare':
                self.plan = {**self.m.EXPECTED_TARGET, 'workspace_id': 'fixture', 'owner_id': 'fixture', 'delivery_id': 'fixture', 'approval_id': 'fixture', 'evidence_id': 'fixture', 'check_id': 'fixture', 'snapshot_hash': 'f' * 64, 'scheduled_at': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=15)).isoformat()}
                return json.dumps(self.plan).encode()
            if action == 'activate':
                return json.dumps({'activated': True, **self.plan}).encode()
            return b'{}'
        if args[0] == 'systemctl':
            if args[1:3] == ['is-enabled', 'sosiolab-instagram-worker']:
                return b'static\n'
            if args[1:3] == ['start', 'sosiolab-operations-backup']:
                backup = {'restore_tables': 46, 'schema': '015_instagram_worker.sql', 'main_mfa_after_restore': 'valid', 'generation': '20261026T040000Z', 'created_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'encrypted_files': {'sosiolab-data-20261026.tar.age': 'a' * 64, 'sosiolab-vault-20261026.tar.age': 'b' * 64}}
                (self.m.BACKUPS / 'latest.json').write_text(json.dumps(backup))
            return b''
        if args[0] == '/bin/bash':
            p = self.m.OPERATIONS / 'receipt-20261026T040000Z.json'
            p.write_text('{}')
            p.chmod(0o600)
            return b''
        if args[0] == 'curl':
            if '--write-out' in args:
                return b'200'
            return b'HTTP/1.1 404\r\ncache-control: no-store\r\ncf-cache-status: BYPASS\r\n'
        self.fail('unexpected command')

    def run_phase(self, mode, name):
        old_mask = os.umask(0o077)
        try:
            return self.m.controller(mode, self.archive, self.private(name), executor=self.execute, host_probe=lambda: copy.deepcopy(self.protected), error_observer=lambda error: traceback.print_exception(error))
        finally:
            os.umask(old_mask)

    def test_report_is_group_readable_even_with_owner_shell_umask077(self):
        old_mask = os.umask(0o077)
        try:
            with patch.object(self.m.os, 'fchown'):
                self.actual_safe_report('safe-fixture.json', {'failed_step': 'paused_guard'})
        finally:
            os.umask(old_mask)
        self.assertEqual(stat.S_IMODE((self.m.STAGE / 'safe-fixture.json').stat().st_mode), 0o640)

    def test_private_layout_public_file_modes_and_real_node_import(self):
        self.assertEqual(self.run_phase('prepare', 'layout'), 0)
        for name in ['package.json', 'target.json', 'scripts/instagram-pilot.ts', 'packages/domain/instagram-pilot-activation.ts']:
            self.assertEqual(stat.S_IMODE((self.m.PILOT / name).stat().st_mode), 0o644, name)
        code = "globalThis.fetch=()=>{throw new Error('network_forbidden')};const m=await import('./packages/domain/instagram-pilot-activation.ts');if(typeof m.InstagramPilotActivation!=='function')throw new Error('import_invalid');"
        result = subprocess.run([self.m.NODE, '--import', str(self.m.CURRENT / 'node_modules/tsx/dist/loader.mjs'), '--input-type=module'], cwd=self.m.PILOT, input=code, capture_output=True, text=True, env={'PATH': '/usr/bin:/bin', 'NODE_NO_WARNINGS': '1'}, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_known_guard_failure_can_be_quarantined_before_fresh_preparation(self):
        self.fail_action = 'guard'
        self.assertEqual(self.run_phase('prepare', 'one'), 1)
        report = self.m.STAGE / 'instagram-pilot-status.json'
        report.write_text(json.dumps(self.reports[report.name]))
        report.chmod(0o600)
        self.fail_action = None
        self.assertEqual(self.run_phase('prepare', 'two'), 0)
        self.assertTrue((self.m.PRIVATE_ROOT / 'sosiolab-instagram-pilot.two/failed-preparation/state.json').is_file())
        self.assertTrue((self.m.PILOT / 'plan.json').is_file())

    def test_recovery_refuses_any_failure_after_guard_or_any_existing_plan(self):
        for phase, has_plan in [('heartbeat', False), ('paused_guard', True)]:
            with self.subTest(phase=phase, has_plan=has_plan):
                if self.m.PILOT.exists():
                    shutil.rmtree(self.m.PILOT)
                self.fail_action = 'guard'
                self.assertEqual(self.run_phase('prepare', phase + '-initial'), 1)
                report = self.m.STAGE / 'instagram-pilot-status.json'
                report.write_text(json.dumps({**self.reports[report.name], 'failed_step': phase}))
                report.chmod(0o600)
                if has_plan:
                    (self.m.PILOT / 'plan.json').write_text('{}')
                self.fail_action = None
                self.calls.clear()
                self.assertEqual(self.run_phase('prepare', phase + '-retry'), 1)
                self.assertEqual(self.calls, [])

    def test_prepare_then_receipt_then_activation_never_enables_boot_or_calls_provider(self):
        self.assertEqual(self.run_phase('prepare', 'one'), 0)
        self.assertTrue(self.reports['instagram-pilot-prepared.json']['accounts_paused'])
        self.assertEqual(self.reports['instagram-pilot-status.json']['phase'], 'prepare')
        self.assertNotIn('instagram-pilot-activated.json', self.reports)
        self.assertEqual(self.run_phase('activate', 'two'), 0)
        self.assertTrue(self.reports['instagram-pilot-activated.json']['activated'])
        self.assertTrue(self.reports['instagram-pilot-status.json']['completed'])
        self.assertFalse(any('enable' in c for c in self.calls))
        self.assertTrue(self.m.UNIT.is_file())
        self.assertTrue((self.m.PILOT / 'plan.json').is_file())

    def test_preparation_failure_restores_env_and_code_and_does_not_schedule(self):
        self.fail_action = 'ready'
        old = (self.m.CURRENT / 'apps/worker/instagram.ts').read_bytes()
        self.assertEqual(self.run_phase('prepare', 'one'), 1)
        self.assertEqual(self.m.ENV.read_bytes(), self.before_env)
        self.assertEqual((self.m.CURRENT / 'apps/worker/instagram.ts').read_bytes(), old)
        self.assertFalse((self.m.CURRENT / 'packages/providers/instagram-media-edge.ts').exists())
        self.assertFalse((self.m.PILOT / 'plan.json').exists())
        self.assertEqual(self.reports['instagram-pilot-status.json']['failed_step'], 'heartbeat')

    def test_activation_failure_pauses_before_stopping_and_restores_env(self):
        self.assertEqual(self.run_phase('prepare', 'one'), 0)
        self.fail_action = 'activate'
        self.assertEqual(self.run_phase('activate', 'two'), 1)
        stop_index = next(i for i, c in enumerate(self.calls) if 'stop' in c and c[0] == 'runuser')
        system_stop = next(i for i, c in enumerate(self.calls) if c[:3] == ['systemctl', 'stop', 'sosiolab-instagram-worker'])
        self.assertLess(stop_index, system_stop)
        self.assertEqual(self.m.ENV.read_bytes(), self.before_env)
        self.assertNotIn('instagram-pilot-activated.json', self.reports)

    def test_changed_base_fails_before_runtime_mutation(self):
        (self.m.CURRENT / 'apps/worker/instagram.ts').write_text('changed')
        self.assertEqual(self.run_phase('prepare', 'one'), 1)
        self.assertEqual(self.calls, [])
        self.assertEqual(self.m.ENV.read_bytes(), self.before_env)

    def test_environment_update_changes_only_two_flags_and_rejects_duplicate(self):
        updated = self.m.enabled_env(self.before_env)
        self.assertIn(b'DATABASE_URL=fixture-only\n', updated)
        self.assertIn(b'SOSIOLAB_INSTAGRAM_MEDIA_EDGE_VERIFIED=true\n', updated)
        with self.assertRaises(AssertionError):
            self.m.enabled_env(b'SOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED=false\nSOSIOLAB_INSTAGRAM_PUBLISHING_ENABLED=true\n')

    def test_archive_rejects_links_duplicate_or_escape_members(self):
        for name in ['../escape', 'target.json']:
            archive = self.root / ('bad-' + name.replace('/', '_') + '.tar')
            with tarfile.open(archive, 'w') as bundle:
                for _ in range(6):
                    entry = tarfile.TarInfo(name)
                    entry.size = 1
                    bundle.addfile(entry, io.BytesIO(b'x'))
            out = self.root / ('out-' + archive.stem)
            out.mkdir()
            with self.assertRaises(AssertionError):
                self.m.unpack(archive, out)


if __name__ == '__main__':
    unittest.main()
