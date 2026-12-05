"""Native Linux filesystem fixtures for the exact owner audit bootstrap.

Root identity, fchown and subprocesses are mocked. All paths are rewritten to a
private temporary directory; no production path, database or service is used.
"""
import ast
import hashlib
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

PACKAGE = pathlib.Path(sys.argv.pop(1)).resolve()
CONFIG = json.loads((PACKAGE / 'owner.json').read_text())
PREFIX = 'sudo -- /usr/bin/python3 -c '
quoted = CONFIG['command'][len(PREFIX):]
assert CONFIG['command'].startswith(PREFIX) and quoted.startswith("'") and quoted.endswith("'")
CODE = quoted[1:-1].replace("'\\''", "'")
ast.parse(CODE)


class AuditOwnerFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='sosiolab-audit-fixture-')
        self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.stage = self.root / 'stage'
        self.stage.mkdir(mode=0o700)
        self.admin_parent = self.root / 'admin'
        self.admin_parent.mkdir(mode=0o755)
        self.admin_parent.chmod(0o755)
        self.admin = self.admin_parent / 'audit'
        self.current = self.root / 'release'
        self.current.mkdir()
        payload = (PACKAGE / 'audit.mjs').read_bytes()
        self.assertEqual(hashlib.sha256(payload).hexdigest(), CONFIG['sha256'])
        (self.stage / 'audit.mjs').write_bytes(payload)
        (self.current / 'public.txt').write_text('unchanged fixture')
        proof = json.dumps({'public.txt': hashlib.sha256(b'unchanged fixture').hexdigest()})
        (self.current / 'release-proof.json').write_text(proof)
        self.replacements = {
            CONFIG['stage']: str(self.stage), CONFIG['admin']: str(self.admin),
            CONFIG['current']: str(self.current),
            '/opt/sosiolab/current': str(self.current),
            CONFIG['proof_sha256']: hashlib.sha256(proof.encode()).hexdigest(),
        }
        self.real_stat = pathlib.Path.stat
        self.calls = []

    def partial(self, mode=0o700, data=None):
        self.admin.mkdir()
        self.admin.chmod(mode)
        (self.admin / 'audit.mjs').write_bytes(data if data is not None else (PACKAGE / 'audit.mjs').read_bytes())
        (self.admin / 'audit.mjs').chmod(0o644)

    def run_bootstrap(self, failure=False):
        class Rewrite(ast.NodeTransformer):
            def visit_Constant(inner, node):
                if isinstance(node.value, str) and node.value in self.replacements:
                    return ast.copy_location(ast.Constant(self.replacements[node.value]), node)
                return node
        tree = ast.fix_missing_locations(Rewrite().visit(ast.parse(CODE)))

        def fake_stat(path, *args, **kwargs):
            value = self.real_stat(path, *args, **kwargs)
            fields = list(value)
            # Simulate root ownership for installed/admin/current fixtures only.
            if path == self.admin_parent or path == self.admin or self.admin in path.parents or self.current in path.parents:
                fields[4] = 0
            return os.stat_result(fields)

        def fake_run(args, **kwargs):
            self.calls.append(args)
            if args[0] == '/usr/sbin/runuser':
                self.assertEqual(kwargs['cwd'], self.current)
                self.assertEqual(stat.S_IMODE(self.real_stat(self.admin).st_mode), 0o755)
                self.assertEqual(stat.S_IMODE(self.real_stat(self.admin / 'audit.mjs').st_mode), 0o644)
                self.assertEqual((self.admin / 'audit.mjs').read_bytes(), (PACKAGE / 'audit.mjs').read_bytes())
                if failure == 'timeout':
                    raise subprocess.TimeoutExpired(args, 90, stderr=b'fixture-private-error')
                if failure == 'environment':
                    return subprocess.CompletedProcess(args, 0, json.dumps({'completed': False, 'read_only': False, 'provider_requests': 0, 'schema': None, 'errors': [{'phase': 'environment', 'code': 'unconfirmed', 'reason': 'environment_required'}]}).encode(), b'')
                if failure == 'partial':
                    return subprocess.CompletedProcess(args, 0, json.dumps({'completed': False, 'read_only': True, 'provider_requests': 0, 'schema': '019_threads_media.sql', 'errors': [{'phase': 'operations', 'code': '42883', 'reason': 'unconfirmed'}]}).encode(), b'')
                return subprocess.CompletedProcess(args, 1 if failure else 0, b'' if failure else json.dumps({'read_only': True, 'provider_requests': 0, 'schema': '019_threads_media.sql'}).encode(), b'fixture-private-error')
            self.assertEqual(args[:2], ['systemctl', 'show'])
            return subprocess.CompletedProcess(args, 0, 'MainPID=123\nActiveState=active\nNRestarts=0\n', '')

        old = os.umask(0o077)
        try:
            with patch('os.geteuid', return_value=0), patch('os.isatty', return_value=True), patch.dict(os.environ, {'SUDO_USER': 'moni'}), patch.object(pathlib.Path, 'stat', fake_stat), patch('os.fchown') as chown, patch('subprocess.run', side_effect=fake_run):
                exec(compile(tree, '<exact-owner-bootstrap>', 'exec'), {})
                chown.assert_called_once()
        finally:
            os.umask(old)

    def test_fresh_install_explicit_modes_survive_umask077(self):
        self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o755)
        self.assertEqual(stat.S_IMODE((self.admin / 'report.json').stat().st_mode), 0o640)
        report = json.loads((self.admin / 'report.json').read_text())
        self.assertTrue(report['source_verified'])
        self.assertTrue(report['repaired_private_directory'])

    def test_exact_known_0700_partial_is_recovered(self):
        self.partial()
        self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o755)

    def test_unknown_directory_mode_rejected_without_mutation(self):
        self.partial(0o750)
        with self.assertRaises(AssertionError):
            self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o750)
        self.assertEqual(self.calls, [])

    def test_wrong_existing_script_rejected_before_permission_change(self):
        self.partial(data=b'unrelated')
        with self.assertRaises(AssertionError):
            self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o700)
        self.assertEqual(self.calls, [])

    def test_existing_report_never_reruns_audit_or_changes_permissions(self):
        self.partial()
        (self.admin / 'report.json').write_text('existing')
        with self.assertRaises(AssertionError):
            self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o700)
        self.assertEqual(self.calls, [])

    def test_existing_failure_requires_inspection_without_rerun(self):
        self.partial()
        (self.admin / 'failure.json').write_text('existing')
        with self.assertRaises(AssertionError):
            self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o700)
        self.assertEqual(self.calls, [])

    def test_source_change_rejected_before_recovery(self):
        self.partial()
        (self.current / 'public.txt').write_text('changed')
        with self.assertRaises(AssertionError):
            self.run_bootstrap()
        self.assertEqual(stat.S_IMODE(self.admin.stat().st_mode), 0o700)
        self.assertEqual(self.calls, [])

    def test_failed_child_does_not_expose_private_error_or_make_success_report(self):
        self.partial()
        with self.assertRaises(SystemExit) as caught:
            self.run_bootstrap(True)
        self.assertNotIn('fixture-private-error', str(caught.exception))
        self.assertFalse((self.admin / 'report.json').exists())
        safe = json.loads((self.admin / 'failure.json').read_text())
        self.assertEqual(safe['phase'], 'node_start')
        self.assertNotIn('fixture-private-error', json.dumps(safe))
        self.assertEqual(stat.S_IMODE((self.admin / 'failure.json').stat().st_mode), 0o640)

    def test_timeout_produces_safe_metadata(self):
        with self.assertRaises(SystemExit):
            self.run_bootstrap('timeout')
        value = json.loads((self.admin / 'failure.json').read_text())
        self.assertEqual(value['phase'], 'node_timeout')
        self.assertNotIn('fixture-private-error', json.dumps(value))

    def test_failed_environment_still_produces_readable_safe_report(self):
        with self.assertRaises(SystemExit):
            self.run_bootstrap('environment')
        value = json.loads((self.admin / 'failure.json').read_text())
        self.assertEqual(value['errors'][0]['phase'], 'environment')
        self.assertFalse((self.admin / 'report.json').exists())

    def test_partial_query_failure_keeps_available_readonly_data(self):
        self.run_bootstrap('partial')
        value = json.loads((self.admin / 'report.json').read_text())
        self.assertFalse(value['completed'])
        self.assertEqual(value['errors'][0]['code'], '42883')
        self.assertFalse((self.admin / 'failure.json').exists())


unittest.main()
