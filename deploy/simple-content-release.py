"""Owner-console connections/content management web release; preserves the working automatic publishers."""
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

BASE = pathlib.Path('/opt/sosiolab/releases/20261108-calendar-video020')
NEW = pathlib.Path('/opt/sosiolab/releases/20261108-simple-content020')
BASE_PROOF = '33a16948eaf82a174057613f9e85b1dcaeb034d4fa697f79ca5d1b77d1c50253'
CORE_SHA = 'e3def34c57bed3a0cc0ee7f245cf99a19f62b35d78910d214a1658eb2e1731c7'
SOURCE = {'apps/web/client/ThreadsGuide.tsx', 'apps/web/client/Editorial.tsx', 'apps/web/client/InstagramPublishing.tsx', 'apps/web/client/ThreadsPublishing.tsx', 'apps/web/server/f2-routes.ts', 'packages/domain/publishing-calendar.ts', 'apps/web/client/ChannelWorkspace.tsx', 'apps/web/client/Calendar.tsx', 'apps/web/client/PostComposer.tsx', 'apps/web/client/InstagramConnections.tsx', 'apps/web/client/ContentActions.tsx', 'packages/domain/editorial.ts', 'apps/web/client/Dialog.tsx', 'apps/web/client/Panel.tsx'}
HELPERS = ['simple-content-release.py', 'scheduled-release-base.py', 'scheduled-release-guard.mjs', 'release-public-check.mjs', 'video-ui-public-check.mjs']
base_file = pathlib.Path(__file__).with_name('scheduled-release-base.py')
assert hashlib.sha256(base_file.read_bytes()).hexdigest() == CORE_SHA
spec = importlib.util.spec_from_file_location('scheduled_release_base', base_file)
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)
# Only in-process constants change. The frozen original installer/files stay untouched.
core.BASE, core.NEW, core.RB = BASE, NEW, BASE


class ContentRelease(core.Release):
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
            assert 4 <= len(members) <= 45 and all(m.isfile() and m.size < 6 * 1024 * 1024 for m in members)
            names = [m.name for m in members]
            assert len(names) == len(set(names)) and 'manifest.json' in names
            manifest = json.load(archive.extractfile('manifest.json'))
            assert manifest['kind'] == 'simple-content-web-v1' and manifest['base'] == str(BASE)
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
        assert core.CURRENT.resolve() == BASE and not NEW.exists() and not NEW.is_symlink()
        manifest, payload = self.artifact()
        before = self.guard(BASE, 'snapshot'); assert before['schema'] == 20
        self.save('host.json', self.host())
        self.save('baseline.json', before)
        backup = json.loads((core.BACKUPS / 'latest.json').read_bytes())
        assert backup['schema'] == '020_owner_scheduled_publishing.sql' and backup['restore_tables'] == 55 and backup['main_mfa_after_restore'] == 'valid'
        self.receipt(BASE, backup)
        self.step = 'prepare_new_candidate'
        self.clone(NEW, manifest['base_files'], payload)
        self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', core.NODE, '--import', 'tsx', '--input-type=module', '-e', "await import('./apps/web/server/app.ts'); await import('./packages/domain/publishing-calendar.ts'); await import('./packages/domain/editorial.ts'); await import('./apps/web/server/f2-routes.ts');"], cwd=NEW, timeout=60)
        for n in payload:
            if n.endswith('.js'):
                self.run([core.NODE, '--check', str(core.safe(NEW, n))])
        self.same(before, self.guard(NEW, 'snapshot')); self.check_host()
        self.step = 'web_cutover'; self.stopped = True
        self.run(['systemctl', 'stop', 'sosiolab-web'], timeout=120)
        self.same(before, self.guard(BASE, 'snapshot'))
        self.switch(NEW); self.switched = True
        self.run(['systemctl', 'start', 'sosiolab-web'], timeout=180); self.stopped = False
        self.step = 'public_readiness_and_assets'
        public = json.loads(self.run([core.NODE, str(self.admin / 'video-ui-public-check.mjs')], cwd=NEW, capture=True, timeout=300))
        self.step = 'process_verification_after_http_ready'
        pid = self.run(['systemctl', 'show', '-p', 'MainPID', '--value', 'sosiolab-web'], capture=True).decode().strip()
        assert int(pid) > 0 and b'SOSIOLAB_AUTOMATIC_SCHEDULING=true' in (core.PROC / pid / 'environ').read_bytes().split(b'\0'), 'automatic_process_flag_required'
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
    release = ContentRelease(admin, stage, archive_hash)
    def interrupted(_signum, _frame):
        raise InterruptedError('owner_terminal_interrupted')
    for sig in [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]:
        signal.signal(sig, interrupted)
    try:
        release.activate()
        print('Pembaruan koneksi dan pengelolaan konten selesai. Minta agen memverifikasi laporan.', flush=True)
    except Exception as error:
        for sig in [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]:
            signal.signal(sig, signal.SIG_IGN)
        try:
            recovery = release.recover()
        except Exception:
            recovery = {'unconfirmed': True}
        allowed = ['automatic_process_flag_required', 'protected_host_changed', 'content_or_controls_changed', 'inspect_existing_outcome']
        code = str(error) if str(error) in allowed else 'unconfirmed'
        value = {'completed': False, 'step': release.step, 'code': code, 'guard': getattr(release, 'guard_failure', None), 'recovery': recovery}
        release.save('failure.json', value); release.report('failed', value)
        print('Pembaruan belum terkonfirmasi. Jangan ulang helper; agen perlu membaca laporan aman.', flush=True)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
