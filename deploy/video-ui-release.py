"""Owner-console UI-only release; keeps the verified automatic scheduling runtime."""
import fcntl
import hashlib
import importlib.util
import json
import os
import pathlib
import signal
import stat
import sys
import tarfile

BASE = pathlib.Path('/opt/sosiolab/releases/20261108-scheduled020')
NEW = pathlib.Path('/opt/sosiolab/releases/20261108-video-ui020')
BASE_PROOF = '040b782f1d5c28bb286bb00c2df542b1ed38f0be249f3c2817b1d7619f625a17'
PREVIOUS_HASH = '80ead41e5e33d40ab3a000d1041ecedf34ce7f0b80d3edb9d10adba923d1f045'
PREVIOUS_ADMIN = pathlib.Path('/opt/sosiolab/admin/video-ui-80ead41e5e33')
PREVIOUS_NEW_PROOF = 'f9275ee886f3090bb12eeb8d66c1a217ec855e52fe05a8a6a64b9dd1792be92c'
CORE_SHA = 'e3def34c57bed3a0cc0ee7f245cf99a19f62b35d78910d214a1658eb2e1731c7'
SOURCE = {'apps/web/client/PostComposer.tsx', 'apps/web/client/Editorial.tsx'}
HELPERS = ['video-ui-release.py', 'scheduled-release-base.py', 'scheduled-release-guard.mjs', 'release-public-check.mjs', 'video-ui-public-check.mjs']
base_file = pathlib.Path(__file__).with_name('scheduled-release-base.py')
assert hashlib.sha256(base_file.read_bytes()).hexdigest() == CORE_SHA
spec = importlib.util.spec_from_file_location('scheduled_release_base', base_file)
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)
# Only in-process constants change. The frozen original installer/files stay untouched.
core.BASE, core.NEW, core.RB = BASE, NEW, BASE


class VideoRelease(core.Release):
    @staticmethod
    def previous_file(path, mode):
        s = path.lstat()
        assert stat.S_ISREG(s.st_mode) and s.st_uid == 0 and stat.S_IMODE(s.st_mode) == mode and not path.is_symlink()
        return path.read_bytes()

    def classify_previous(self):
        self.step = 'recovery_classification'
        r = json.loads(self.previous_file(PREVIOUS_ADMIN / 'report-failed.json', 0o640))
        assert r == {'phase': 'failed', 'archive_sha256': PREVIOUS_HASH, 'completed': False, 'step': 'verification', 'guard': None,
            'recovery': {'current': str(BASE), 'automatic_scheduling_preserved': True, 'no_migration_or_restore': True}}, 'previous_failure_required'
        assert not (PREVIOUS_ADMIN / 'report-activated.json').exists()
        previous = core.OPS / ('scheduled-' + PREVIOUS_HASH[:16])
        log = self.previous_file(previous / 'private-errors.log', 0o600)
        assert b'Pemeriksaan HTTPS/aset/akses privat belum lulus. Detail privat tidak dicetak.' in log, 'previous_public_failure_unclassified'
        assert self.host() == json.loads(self.previous_file(previous / 'host.json', 0o600)), 'protected_host_changed'
        before = self.guard(BASE, 'snapshot')
        self.same(json.loads(self.previous_file(previous / 'baseline.json', 0o600)), before)
        assert before['schema'] == 20
        self.report('classified', {'completed': True, 'previous_archive_sha256': PREVIOUS_HASH, 'category': 'public_verification_failed',
            'rollback_verified': True, 'automatic_scheduling_preserved': True, 'content_controls_schedule_unchanged': True})
        return before

    def artifact(self):
        frozen = self.state / 'candidate.tar.gz'
        if not frozen.exists():
            p = self.stage / 'candidate.tar.gz'
            assert stat.S_ISREG(p.lstat().st_mode) and not p.is_symlink() and p.stat().st_size < 10 * 1024 * 1024
            data = p.read_bytes(); assert core.sha(data) == self.hash
            core.write(frozen, data, 0o600)
        assert core.sha(frozen.read_bytes()) == self.hash
        with tarfile.open(frozen, 'r:gz') as archive:
            members = archive.getmembers()
            assert 4 <= len(members) <= 25 and all(m.isfile() and m.size < 6 * 1024 * 1024 for m in members)
            names = [m.name for m in members]
            assert len(names) == len(set(names)) and 'manifest.json' in names
            manifest = json.load(archive.extractfile('manifest.json'))
            assert manifest['kind'] == 'video-ui-only-v1' and manifest['base'] == str(BASE)
            assert manifest['base_proof_sha256'] == BASE_PROOF
            assert manifest['installer'] == {n: core.sha((self.admin / n).read_bytes()) for n in HELPERS}
            allowed = set(manifest['files'])
            assert SOURCE.issubset(allowed) and 'dist/client/index.html' in allowed
            assert set(names) == {'manifest.json', *('payload/' + n for n in allowed)}
            payload = {}
            for n in allowed:
                assert n in SOURCE or n.startswith('dist/client/') and pathlib.PurePosixPath(n).suffix in ['.js', '.css', '.html']
                core.safe(BASE, n)
                data = archive.extractfile('payload/' + n).read()
                assert core.sha(data) == manifest['files'][n]
                payload[n] = data
        assert self.proof(BASE, BASE_PROOF) == manifest['base_files']
        return manifest, payload

    def host(self):
        value = super().host()
        # Both workers stay running in the original automatic-scheduling release.
        for unit in core.APPS[1:]:
            pid = self.run(['systemctl', 'show', '-p', 'MainPID', '--value', unit], capture=True).decode().strip()
            assert pid.isdigit() and int(pid) > 0
            value['pids'][unit] = [pid, (core.PROC / pid / 'stat').read_text().split(') ', 1)[1].split()[19]]
        value['automatic_flags'] = {}
        for unit in core.FLAG_UNITS:
            p = self.flag_path(unit); s = p.lstat()
            assert stat.S_ISREG(s.st_mode) and s.st_uid == 0 and stat.S_IMODE(s.st_mode) == 0o644 and p.read_bytes() == core.FLAG
            value['automatic_flags'][unit] = core.sha(p.read_bytes())
        return value

    def activate(self):
        self.step = 'preflight'
        assert core.CURRENT.resolve() == BASE and NEW.exists() and not NEW.is_symlink()
        manifest, payload = self.artifact()
        before = self.classify_previous()
        expected = {**manifest['base_files'], **manifest['files']}
        assert self.proof(NEW, PREVIOUS_NEW_PROOF) == expected, 'previous_candidate_changed'
        self.save('host.json', self.host())
        self.save('baseline.json', before)
        backup = json.loads((core.BACKUPS / 'latest.json').read_bytes())
        assert backup['schema'] == '020_owner_scheduled_publishing.sql' and backup['restore_tables'] == 55 and backup['main_mfa_after_restore'] == 'valid'
        self.receipt(BASE, backup)
        # Reuse the exact already-verified candidate; never overwrite the failed release.
        for n in payload:
            if n.endswith('.js'):
                self.run([core.NODE, '--check', str(core.safe(NEW, n))])
        self.same(before, self.guard(NEW, 'snapshot')); self.check_host()
        self.step = 'web_cutover'; self.stopped = True
        self.run(['systemctl', 'stop', 'sosiolab-web'], timeout=120)
        self.same(before, self.guard(BASE, 'snapshot'))
        self.switch(NEW); self.switched = True
        self.run(['systemctl', 'start', 'sosiolab-web'], timeout=180); self.stopped = False
        self.step = 'process_verification'
        pid = self.run(['systemctl', 'show', '-p', 'MainPID', '--value', 'sosiolab-web'], capture=True).decode().strip()
        assert int(pid) > 0 and b'SOSIOLAB_AUTOMATIC_SCHEDULING=true' in (core.PROC / pid / 'environ').read_bytes().split(b'\0')
        self.step = 'public_verification'
        public = json.loads(self.run([core.NODE, str(self.admin / 'video-ui-public-check.mjs')], cwd=NEW, capture=True, timeout=300))
        self.step = 'data_verification'
        after = self.guard(NEW, 'snapshot'); assert after['schema'] == 20; self.same(before, after)
        self.step = 'source_host_verification'
        self.proof(NEW); self.artifact(); self.check_host()
        self.save('activated.json', {'completed': True})
        self.report('activated', {'completed': True, 'schema': 20, 'automatic_scheduling': True, 'current': str(NEW), 'web_pid': pid,
            'worker_pids_unchanged': True, 'content_controls_schedule_unchanged': True, 'database_migrated': False,
            'offsite_generation': backup['generation'], 'public': public, 'immutable_sha256': after['immutable_sha256']})

    def recover(self):
        if self.stopped or self.switched:
            self.run(['systemctl', 'stop', 'sosiolab-web'], timeout=120)
            self.switch(BASE)
            self.run(['systemctl', 'start', 'sosiolab-web'], timeout=180)
        if (self.state / 'host.json').exists():
            self.check_host()
        return {'current': str(core.CURRENT.resolve()), 'automatic_scheduling_preserved': True, 'no_migration_or_restore': True}


def main():
    assert os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'moni' and os.isatty(0)
    os.umask(0o077)
    admin, stage, archive_hash = sys.argv[1:]
    lock = os.fdopen(os.open(core.OPS / 'scheduled-release.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'a+')
    s = os.fstat(lock.fileno()); assert s.st_uid == 0 and stat.S_IMODE(s.st_mode) == 0o600
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    release = VideoRelease(admin, stage, archive_hash)
    def interrupted(_signum, _frame):
        raise InterruptedError('owner_terminal_interrupted')
    for sig in [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]:
        signal.signal(sig, interrupted)
    try:
        release.activate()
        print('Pembaruan pemilih video Instagram dan Media selesai. Minta agen memverifikasi laporan.', flush=True)
    except Exception as error:
        for sig in [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]:
            signal.signal(sig, signal.SIG_IGN)
        try:
            recovery = release.recover()
        except Exception:
            recovery = {'unconfirmed': True}
        allowed = ['previous_failure_required', 'previous_public_failure_unclassified', 'protected_host_changed', 'previous_candidate_changed', 'content_or_controls_changed']
        code = str(error) if str(error) in allowed else 'unconfirmed'
        value = {'completed': False, 'step': release.step, 'code': code, 'guard': getattr(release, 'guard_failure', None), 'recovery': recovery}
        release.save('failure.json', value); release.report('failed', value)
        print('Pembaruan belum terkonfirmasi. Jangan ulang helper; agen perlu membaca laporan aman.', flush=True)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
