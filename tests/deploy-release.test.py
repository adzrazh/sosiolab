"""Unprivileged native Linux fixtures: real candidate bytes, no DB, PID1 or private files."""
import ast
import importlib.util
import io
import json
import pathlib
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

PROJECT = pathlib.Path(sys.argv.pop(1))
sys.path.insert(0, str(PROJECT / 'deploy'))
import release_files as files
spec = importlib.util.spec_from_file_location('controller', PROJECT / 'deploy/release-controller.py')
controller = importlib.util.module_from_spec(spec)
spec.loader.exec_module(controller)
ARCHIVE = PROJECT / '.local/production-20261030-candidate.tar.gz'


class FileTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sosiolab-release-tests-')
        self.path = pathlib.Path(self.temp.name)
        self.base, self.new, self.rollback = [self.path / n for n in ['base', 'new', 'rollback']]
        self.base.mkdir()
        self.manifest, self.payload = files.read_candidate(ARCHIVE)
        real = pathlib.Path(files.BASE)
        for n in self.manifest['base_hashes']:
            files.write(self.base, n, files.data(files.safe(real, n)))
        files.write(self.base, 'tsconfig.json', files.data(real / 'tsconfig.json'))

    def tearDown(self):
        self.temp.cleanup()

    def test_construct_verify_and_immutable_base(self):
        files.baseline(self.base, self.manifest, ownership=False)
        hashes = files.construct(self.base, self.new, self.payload, self.manifest)
        files.verify(self.new, hashes)
        files.baseline(self.base, self.manifest, ownership=False)
        self.assertEqual(len(list((self.new / 'packages/database/migrations').glob('*.sql'))), 19)
        self.assertIn(files.NEW.encode(), (self.new / 'deploy/backup-operations.sh').read_bytes())
        self.assertEqual((self.new / 'dist/client/index.html').read_bytes(), self.payload['dist/client/index.html'])
        self.assertTrue(all(p.stat().st_mode & 0o055 == 0o055 for p in self.new.rglob('*') if p.is_dir()))
        self.assertTrue(all(p.stat().st_mode & 0o044 == 0o044 for p in self.new.rglob('*') if p.is_file()))

    def test_rollback_retains_schema_and_backup_but_exact_legacy_worker(self):
        rb = files.rollback_payload(self.base, self.payload, self.manifest)
        hashes = files.construct(self.base, self.rollback, rb, self.manifest)
        files.verify(self.rollback, hashes)
        for n in files.RETAIN:
            self.assertEqual((self.rollback / n).read_bytes(), self.payload[n])
        self.assertEqual((self.rollback / 'apps/worker/threads.ts').read_bytes(), (self.base / 'apps/worker/threads.ts').read_bytes())
        self.assertEqual((self.rollback / 'packages/domain/scheduler.ts').read_bytes(), (self.base / 'packages/domain/scheduler.ts').read_bytes())
        self.assertIn(files.ROLLBACK.encode(), (self.rollback / 'deploy/check-operations.sh').read_bytes())

    def test_changed_base_rejected(self):
        (self.base / 'package.json').write_text('tampered')
        with self.assertRaises(AssertionError):
            files.baseline(self.base, self.manifest, ownership=False)

    def test_symlink_and_path_escape_rejected(self):
        outside = self.path / 'outside'
        outside.mkdir()
        (self.base / 'escape').symlink_to(outside, target_is_directory=True)
        for name in ['../outside/file', '/tmp/file', 'apps/../file', 'escape/file', 'apps\\file']:
            with self.assertRaises(AssertionError):
                files.write(self.base, name, b'bad')
        self.assertEqual(list(outside.iterdir()), [])

    def test_existing_release_refused_and_modified_payload_detected(self):
        hashes = files.construct(self.base, self.new, self.payload, self.manifest)
        with self.assertRaises(AssertionError):
            files.construct(self.base, self.new, self.payload, self.manifest)
        (self.new / 'apps/web/server/app.ts').write_text('tamper')
        with self.assertRaises(AssertionError):
            files.verify(self.new, hashes)

    def test_archive_duplicate_symlink_traversal_and_mismatch_rejected(self):
        def rewrite(kind):
            out = self.path / (kind + '.tar.gz')
            with tarfile.open(ARCHIVE, 'r:gz') as src, tarfile.open(out, 'w:gz') as dst:
                for m in src.getmembers():
                    b = src.extractfile(m).read()
                    if kind == 'checksum' and m.name == 'package.json':
                        b = b'{}'
                        m.size = len(b)
                    dst.addfile(m, io.BytesIO(b))
                if kind == 'duplicate':
                    m = tarfile.TarInfo('package.json')
                    m.size = 2
                    dst.addfile(m, io.BytesIO(b'{}'))
                elif kind == 'symlink':
                    m = tarfile.TarInfo('apps/evil')
                    m.type = tarfile.SYMTYPE
                    m.linkname = '/etc/passwd'
                    dst.addfile(m)
                elif kind == 'traversal':
                    m = tarfile.TarInfo('../escaped')
                    m.size = 1
                    dst.addfile(m, io.BytesIO(b'x'))
            return out
        for kind in ['duplicate', 'symlink', 'traversal', 'checksum']:
            with self.subTest(kind=kind), self.assertRaises(AssertionError):
                files.read_candidate(rewrite(kind))

    def test_source_projections_are_bounded(self):
        for source in [b'unknown', ('prefix\n' + '[[ "$(readlink -f /opt/sosiolab/current)" == ' + files.BASE + ' ]]\n') .encode() * 2]:
            with self.assertRaises(AssertionError):
                files.operations_projection(source)

    def test_projected_shells_pass_raw_byte_syntax_and_prefix_execution(self):
        for name in ['deploy/backup-operations.sh', 'deploy/check-operations.sh']:
            value = self.payload[name]
            self.assertNotIn(b'\r', value)
            import subprocess
            self.assertEqual(subprocess.run(['bash', '-n'], input=value, capture_output=True).returncode, 0)
        prefix = self.payload['deploy/backup-operations.sh'].split(b'[[ "$EUID"', 1)[0]
        self.assertEqual(subprocess.run(['bash'], input=prefix, capture_output=True).returncode, 0)
        self.assertNotEqual(subprocess.run(['bash'], input=prefix.replace(b'\n', b'\r\n'), capture_output=True).returncode, 0)

    def test_crlf_repair_changes_only_known_backup_file_and_its_proof(self):
        legacy = {**self.payload, 'deploy/backup-operations.sh': self.payload['deploy/backup-operations.sh'].replace(b'\n', b'\r\n')}
        hashes = files.construct(self.base, self.new, legacy, self.manifest)
        updated = files.fix_backup_crlf(self.new, hashes)
        self.assertEqual([n for n in hashes if hashes[n] != updated[n]], ['deploy/backup-operations.sh'])
        files.verify(self.new, updated)
        self.assertNotIn(b'\r', (self.new / 'deploy/backup-operations.sh').read_bytes())
        self.assertEqual(json.loads((self.new / 'release-proof.json').read_text()), updated)
        with self.assertRaises(AssertionError):
            files.fix_backup_crlf(self.new, updated)

    def test_backup_recovery_preserves_schema_and_services_and_refuses_other_failure(self):
        legacy = {**self.payload, 'deploy/backup-operations.sh': self.payload['deploy/backup-operations.sh'].replace(b'\n', b'\r\n')}
        new_hashes = files.construct(self.base, self.new, legacy, self.manifest)
        rb_hashes = files.construct(self.base, self.rollback, legacy, self.manifest)
        current = self.path / 'current'
        current.symlink_to(self.rollback, target_is_directory=True)
        r = object.__new__(controller.Rollout)
        r.state = self.path / 'state'
        r.state.mkdir()
        r.hash = 'a' * 64
        snapshot = {'content_schedule_sha256': 'a', 'assets_sha256': 'b', 'threads_deliveries': 30, 'inflight_or_review': 0, 'due_within_60_minutes': 1}
        saved = {'failure.json': {'failed_step': 'other', 'error_type': 'AssertionError', 'rollback_completed': True}, 'build-ready.json': {'archive_sha256': r.hash}, 'new-hashes.json': new_hashes, 'rollback-hashes.json': rb_hashes, 'before.json': snapshot}
        (r.state / 'failure.json').write_text('{}')
        r.load = lambda name: saved[name]
        def save(name, value):
            saved[name] = value
            (r.state / name).write_text(json.dumps(value))
        r.save = save
        calls = []
        r.check_host = lambda: calls.append('host')
        r.guard = lambda root, mode, count: snapshot if root == self.rollback and count == 19 else self.fail('schema_changed')
        r.wait_quiet = lambda root, count: calls.append(('quiet', root, count))
        r.run = lambda args: calls.append(args)
        r.backup = lambda count: calls.append(('backup', count)) or {'generation': 'test55'}
        r.report = lambda phase, value: calls.append((phase, value))
        with patch.object(controller, 'NEW', self.new), patch.object(controller, 'ROLLBACK', self.rollback), patch.object(controller, 'CURRENT', current):
            with self.assertRaises(AssertionError):
                r.repair_backup55()
            self.assertEqual(calls, [])
            files.verify(self.new, new_hashes)
            saved['failure.json']['failed_step'] = 'backup55'
            r.repair_backup55()
        self.assertEqual(current.resolve(), self.rollback)
        self.assertIn(('backup', 55), calls)
        commands = [c for c in calls if isinstance(c, list)]
        self.assertEqual(commands, [['systemctl', 'reset-failed', 'sosiolab-operations-backup']])
        self.assertFalse(any(isinstance(c, tuple) and c[0] == 'quiet' for c in calls))
        window = next(c[1] for c in calls if isinstance(c, tuple) and c[0] == 'window')
        self.assertEqual(window['due_within_60_minutes'], 1)
        self.assertTrue(window['backup_online'])
        self.assertTrue(saved['prepared.json']['activate_from_rollback'])
        self.assertTrue(calls[-1][1]['old_services_running'])
        self.assertFalse(calls[-1][1]['migration_repeated'])
        files.verify(self.new, saved['new-hashes.json'])
        files.verify(self.rollback, saved['rollback-hashes.json'])

    def test_resume_verifies_exact_lf_transform_and_refuses_unrelated_changes(self):
        legacy = {**self.payload, 'deploy/backup-operations.sh': self.payload['deploy/backup-operations.sh'].replace(b'\n', b'\r\n')}
        original = files.construct(self.base, self.new, legacy, self.manifest)
        updated = files.fix_backup_crlf(self.new, original)
        files.verify_backup_repair(self.new, original, updated)
        for bad in [{**updated, 'package.json': 'a' * 64}, original, {**updated, 'unexpected': 'b' * 64}]:
            with self.assertRaises(AssertionError):
                files.verify_backup_repair(self.new, original, bad)

    def test_window_resume_uses_existing_repair_without_migration_or_repeat_fix(self):
        legacy = {**self.payload, 'deploy/backup-operations.sh': self.payload['deploy/backup-operations.sh'].replace(b'\n', b'\r\n')}
        saved = {}
        for root, name in [(self.new, 'new-hashes.json'), (self.rollback, 'rollback-hashes.json')]:
            original = files.construct(self.base, root, legacy, self.manifest)
            saved[name.replace('.json', '-before-crlf.json')] = original
            saved[name] = files.fix_backup_crlf(root, original)
        current = self.path / 'current'
        current.symlink_to(self.rollback, target_is_directory=True)
        r = object.__new__(controller.Rollout)
        r.state = self.path / 'state'
        r.state.mkdir()
        import shutil
        shutil.copyfile(ARCHIVE, r.state / 'candidate.tar.gz')
        r.hash = files.sha(ARCHIVE.read_bytes())
        saved['backup-crlf-recovery.json'] = {'archive_sha256': r.hash, 'schema': 19, 'normalized_only_backup_scripts': True}
        saved['build-ready.json'] = {'archive_sha256': r.hash}
        r.load = lambda n: saved[n]
        calls = []
        r.check_host = lambda: calls.append('host')
        r.complete_backup55 = lambda: calls.append('online_backup55')
        baseline = files.baseline
        with patch.object(controller, 'NEW', self.new), patch.object(controller, 'BASE', self.base), patch.object(controller, 'ROLLBACK', self.rollback), patch.object(controller, 'CURRENT', current), patch.object(files, 'baseline', lambda root, manifest: baseline(root, manifest, ownership=False)):
            r.resume_backup55()
            self.assertEqual(calls, ['host', 'online_backup55'])
            saved['backup-crlf-recovery.json']['schema'] = 17
            with self.assertRaises(AssertionError):
                r.resume_backup55()
            self.assertEqual(calls, ['host', 'online_backup55'])


class ControlTests(unittest.TestCase):
    def test_absolute_runuser_resolves_with_the_restricted_dependency_path(self):
        import subprocess
        r = subprocess.run(['/usr/sbin/runuser', '--version'], env={'PATH': '/opt/sosiolab/runtime/bin:/usr/bin:/bin'}, capture_output=True, timeout=10)
        self.assertEqual(r.returncode, 0)
        with self.assertRaises(FileNotFoundError):
            subprocess.run(['runuser', '--version'], env={'PATH': '/opt/sosiolab/runtime/bin:/usr/bin:/bin'}, capture_output=True, timeout=10)

    def test_dependency_recovery_accepts_only_the_exact_classified_pre_migration_failure(self):
        failure = {'failed_step': 'dependencies', 'error_type': 'FileNotFoundError', 'rollback_completed': True}
        log = b"FileNotFoundError: [Errno 2] No such file or directory: 'runuser'\n"
        self.assertTrue(files.recoverable_dependency_failure(failure, log))
        for key, value in [('failed_step', 'migrate'), ('error_type', 'AssertionError'), ('rollback_completed', False)]:
            changed = {**failure, key: value}
            self.assertFalse(files.recoverable_dependency_failure(changed, log))
        self.assertFalse(files.recoverable_dependency_failure(failure, b'unknown'))
        self.assertFalse(files.recoverable_dependency_failure(failure, log + b"FileNotFoundError: [Errno 2] No such file or directory: '/different'\n"))

    def test_waits_readonly_until_queue_is_quiet_without_stopping_a_service(self):
        r = object.__new__(controller.Rollout)
        snapshots = [{'inflight_or_review': 0, 'due_within_60_minutes': 1, 'needs_review': 0}, {'inflight_or_review': 0, 'due_within_60_minutes': 0, 'needs_review': 0}]
        reports = []
        r.guard = lambda *a: snapshots.pop(0)
        r.report = lambda *a: reports.append(a)
        with patch.object(controller.time, 'sleep') as sleep:
            result = r.wait_quiet()
            sleep.assert_called_once_with(60)
        self.assertEqual(result['due_within_60_minutes'], 0)
        self.assertEqual(reports[0][0], 'waiting')
        self.assertFalse(reports[0][1]['services_stopped'])

    def test_review_queue_stops_waiting_for_owner_review(self):
        r = object.__new__(controller.Rollout)
        r.guard = lambda *a: {'inflight_or_review': 1, 'due_within_60_minutes': 0, 'needs_review': 1}
        with patch.object(controller.time, 'sleep') as sleep, self.assertRaises(controller.QuietWindowError):
            r.wait_quiet()
        sleep.assert_not_called()

    def test_busy_or_soon_queue_fails_closed(self):
        for busy, soon in [(1, 0), (0, 1), (1, 1)]:
            with self.assertRaises(AssertionError):
                controller.Rollout.quiet({'inflight_or_review': busy, 'due_within_60_minutes': soon})
        controller.Rollout.quiet({'inflight_or_review': 0, 'due_within_60_minutes': 0})

    def test_fingerprint_or_assets_or_delivery_change_refused(self):
        before = {'content_schedule_sha256': 'a', 'assets_sha256': 'b', 'threads_deliveries': 30}
        controller.Rollout.same(before, dict(before))
        for key in before:
            after = dict(before)
            after[key] = 'changed'
            with self.assertRaises(AssertionError):
                controller.Rollout.same(before, after)

    def test_before_mutation_rollback_never_starts_services(self):
        r = object.__new__(controller.Rollout)
        r.switched = r.stopped = r.changed_nginx = r.timers_stopped = False
        calls = []
        r.run = lambda *a, **k: calls.append(a)
        r.timers = lambda *a: calls.append(a)
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            base, current = root / 'base', root / 'current'
            base.mkdir()
            current.symlink_to(base, target_is_directory=True)
            with patch.object(controller, 'BASE', base), patch.object(controller, 'CURRENT', current):
                r.rollback()
        self.assertEqual(calls, [])

    def test_rollback_selects_base_before_migration_and_compat_after(self):
        for count in [17, 19, 18]:
            with self.subTest(count=count), tempfile.TemporaryDirectory() as d:
                root = pathlib.Path(d)
                base, new, rb = [root / n for n in ['base', 'new', 'rb']]
                for p in [base, new, rb]:
                    p.mkdir()
                r = object.__new__(controller.Rollout)
                r.switched = r.stopped = r.timers_stopped = True
                r.changed_nginx = False
                r.state = root
                calls, switches = [], []
                r.run = lambda args, **kw: str(count).encode() if '--input-type=module' in args else calls.append(args)
                r.load = lambda n: {} if n != 'before.json' else {'content_schedule_sha256': 'a', 'assets_sha256': 'b', 'threads_deliveries': 30}
                r.guard = lambda *a: r.load('before.json')
                r.switch = lambda p: switches.append(p)
                r.health = lambda: None
                r.timers = lambda a: calls.append(['timers', a])
                with patch.object(controller, 'UNITS', root), patch.object(controller, 'BASE', base), patch.object(controller, 'NEW', new), patch.object(controller, 'ROLLBACK', rb), patch.object(files, 'verify'):
                    if count == 18:
                        with self.assertRaises(AssertionError):
                            r.rollback()
                        self.assertEqual(switches, [])
                    else:
                        r.rollback()
                        self.assertEqual(switches, [base if count == 17 else rb])
                        self.assertIn(['systemctl', 'start', 'sosiolab-threads-worker'], calls)

    def test_no_shell_execution_or_primary_restore_in_controller(self):
        tree = ast.parse((PROJECT / 'deploy/release-controller.py').read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                self.assertFalse(any(k.arg == 'shell' and isinstance(k.value, ast.Constant) and k.value.value for k in node.keywords))


if __name__ == '__main__':
    unittest.main()
