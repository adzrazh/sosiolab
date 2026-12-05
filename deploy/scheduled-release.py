"""Closed owner-console rollout for scheduled owner consent. No content/provider calls."""
import datetime
import fcntl
import hashlib
import json
import os
import pathlib
import pwd
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import time
import uuid

BASE = pathlib.Path('/opt/sosiolab/releases/20261030-workspace019')
NEW = pathlib.Path('/opt/sosiolab/releases/20261108-scheduled020')
RB = pathlib.Path('/opt/sosiolab/releases/20261108-rollback019-compat020')
CURRENT = pathlib.Path('/opt/sosiolab/current')
NODE = '/opt/sosiolab/runtime/bin/node'
ENV = pathlib.Path('/etc/sosiolab/sosiolab.env')
BACKUPS = pathlib.Path('/var/lib/sosiolab/operations-backups')
SYSTEMD = pathlib.Path('/etc/systemd/system')
PROC = pathlib.Path('/proc')
NGINX = pathlib.Path('/etc/nginx')
OPS = pathlib.Path('/var/lib/sosiolab/operations')
APPS = ['sosiolab-web', 'sosiolab-threads-worker', 'sosiolab-instagram-routine-worker']
FLAG_UNITS = [*APPS, 'sosiolab-threads-maintenance']
FLAG = b'[Service]\nEnvironment=SOSIOLAB_AUTOMATIC_SCHEDULING=true\n'
RUNTIME = {
 'apps/web/server/app.ts', 'apps/web/server/index.ts', 'apps/web/server/runtime-config.ts',
 'apps/web/server/instagram-publishing-routes.ts', 'apps/web/server/threads-publishing-routes.ts',
 'apps/web/server/instagram-routes.ts', 'packages/domain/instagram-connections.ts', 'apps/web/client/InstagramConnections.tsx',
 'apps/worker/instagram-index.ts', 'apps/worker/threads-index.ts', 'apps/worker/threads-maintenance-index.ts',
 'packages/domain/scheduler.ts', 'packages/domain/instagram-routine.ts', 'packages/domain/instagram-operations.ts', 'packages/domain/threads-operations.ts',
 'apps/web/client/ComposerSchedule.tsx', 'apps/web/client/InstagramOperations.tsx', 'apps/web/client/ThreadsOperations.tsx',
 'apps/web/client/InstagramPublishing.tsx', 'apps/web/client/ThreadsPublishing.tsx',
 'scripts/operations-schema.mjs', 'deploy/backup-operations.sh', 'deploy/check-operations.sh',
 'packages/database/migrations/020_owner_scheduled_publishing.sql',
}
COMPAT = {'packages/domain/scheduler.ts', 'scripts/operations-schema.mjs', 'deploy/backup-operations.sh', 'deploy/check-operations.sh', 'packages/database/migrations/020_owner_scheduled_publishing.sql'}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def safe(root, name):
    parts = pathlib.PurePosixPath(name)
    assert not parts.is_absolute() and parts.parts and all(p not in ('', '.', '..') for p in parts.parts)
    p = root.joinpath(*parts.parts)
    assert p.resolve().is_relative_to(root.resolve()) and not p.is_symlink()
    return p


def write(path, data, mode=0o644, gid=0):
    assert not path.exists() and not path.is_symlink()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as f:
        f.write(data)
        os.fchmod(f.fileno(), mode)
        os.fchown(f.fileno(), 0, gid)


class Release:
    def __init__(self, admin, stage, archive_hash):
        self.admin, self.stage, self.hash = pathlib.Path(admin), pathlib.Path(stage), archive_hash
        assert len(archive_hash) == 64 and all(c in '0123456789abcdef' for c in archive_hash)
        for p in [self.admin, self.admin.parent, BASE.parent, CURRENT.parent]:
            assert p.resolve() == p and p.stat().st_uid == 0 and not p.stat().st_mode & 0o022
        self.state = OPS / ('scheduled-' + archive_hash[:16])
        self.state.mkdir(mode=0o700, exist_ok=True)
        assert self.state.resolve() == self.state and self.state.stat().st_uid == 0 and stat.S_IMODE(self.state.stat().st_mode) == 0o700
        self.log = open(self.state / 'private-errors.log', 'ab', buffering=0)
        self.step, self.stopped, self.switched = 'preflight', False, False
        self.flags_written = []
        assert not (self.state / 'failure.json').exists() and not (self.state / 'activated.json').exists(), 'inspect_existing_outcome'

    def run(self, args, cwd=None, capture=False, timeout=180):
        r = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE if capture else self.log, stderr=self.log, timeout=timeout)
        if r.returncode != 0:
            if capture:
                try:
                    value = json.loads(r.stdout)
                    if value.get('failed'):
                        self.guard_failure = {k: value.get(k) for k in ['code', 'sqlstate']}
                except (ValueError, AttributeError):
                    pass
            raise RuntimeError('command_failed')
        return r.stdout if capture else None

    def save(self, name, value):
        write(self.state / name, json.dumps(value).encode(), 0o600)

    def load(self, name):
        p = self.state / name
        assert stat.S_ISREG(p.lstat().st_mode) and p.stat().st_uid == 0 and not p.is_symlink()
        return json.loads(p.read_bytes())

    def report(self, phase, value):
        p = self.admin / ('report-' + phase + '.json')
        write(p, json.dumps({'phase': phase, 'archive_sha256': self.hash, **value}).encode(), 0o640, pwd.getpwnam('moni').pw_gid)

    def guard(self, root, mode, arg=None):
        args = ['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '--env-file=' + str(ENV), str(self.admin / 'scheduled-release-guard.mjs'), mode]
        if arg is not None:
            args.append(arg)
        return json.loads(self.run(args, cwd=root, capture=True, timeout=100))

    def proof(self, root, expected=None):
        p = root / 'release-proof.json'
        assert stat.S_ISREG(p.lstat().st_mode) and p.stat().st_uid == 0 and not p.is_symlink()
        raw = p.read_bytes()
        if expected:
            assert sha(raw) == expected
        values = json.loads(raw)
        for name, digest in values.items():
            f = safe(root, name)
            assert stat.S_ISREG(f.lstat().st_mode) and sha(f.read_bytes()) == digest
        return values

    def artifact(self):
        frozen = self.state / 'candidate.tar.gz'
        if not frozen.exists():
            p = self.stage / 'candidate.tar.gz'
            assert stat.S_ISREG(p.lstat().st_mode) and not p.is_symlink() and p.stat().st_size < 20 * 1024 * 1024
            data = p.read_bytes()
            assert sha(data) == self.hash
            write(frozen, data, 0o600)
        assert sha(frozen.read_bytes()) == self.hash
        with tarfile.open(frozen, 'r:gz') as archive:
            members = archive.getmembers()
            assert 2 <= len(members) <= 160 and all(m.isfile() and not m.issym() and m.size <= 6 * 1024 * 1024 for m in members)
            names = [m.name for m in members]
            assert len(names) == len(set(names)) and 'manifest.json' in names
            manifest = json.load(archive.extractfile('manifest.json'))
            assert manifest['version'] == 1 and manifest['base'] == str(BASE)
            assert manifest['installer'] == {n: sha((self.admin / n).read_bytes()) for n in ['scheduled-release.py', 'scheduled-release-guard.mjs', 'release-public-check.mjs']}
            allowed = set(manifest['files'])
            assert set(names) == {'manifest.json', *('payload/' + n for n in allowed)}
            assert RUNTIME.issubset(allowed)
            payload = {}
            for name in allowed:
                assert name in RUNTIME or name.startswith('dist/client/') and pathlib.PurePosixPath(name).suffix in ['.js', '.css', '.html', '.svg', '.json', '.png', '.webp', '.ico', '.txt']
                safe(BASE, name)
                data = archive.extractfile('payload/' + name).read()
                assert sha(data) == manifest['files'][name]
                payload[name] = data
        self.proof(BASE, manifest['base_proof_sha256'])
        assert self.proof(BASE) == manifest['base_files']
        return manifest, payload

    def clone(self, root, base, overlay):
        assert root in [NEW, RB] and not root.exists() and not root.is_symlink()
        root.mkdir(mode=0o755)
        root.chmod(0o755)
        values = dict(base)
        for name in sorted(set(base) | set(overlay)):
            p = safe(root, name)
            p.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            # Every intermediate directory must be service-readable under umask077.
            for parent in p.parents:
                if parent == root:
                    break
                parent.chmod(0o755)
            data = overlay[name] if name in overlay else safe(BASE, name).read_bytes()
            write(p, data)
            values[name] = sha(data)
        (root / 'node_modules').symlink_to(BASE / 'node_modules', target_is_directory=True)
        write(root / 'release-proof.json', json.dumps(values, sort_keys=True).encode())
        self.proof(root)

    @staticmethod
    def same(a, b):
        assert a['immutable_sha256'] == b['immutable_sha256'] and a['deliveries'] == b['deliveries'], 'content_or_controls_changed'

    def host(self):
        s = ENV.lstat()
        assert stat.S_ISREG(s.st_mode) and s.st_uid == pwd.getpwnam('sosiolab').pw_uid and stat.S_IMODE(s.st_mode) == 0o600
        result = {'environment': sha(ENV.read_bytes()), 'pids': {}, 'nginx': {}, 'systemd': {}, 'pm2_children': {}}
        for unit in ['sosiolab-postgres', 'nginx', 'pm2-moni']:
            pid = self.run(['systemctl', 'show', '-p', 'MainPID', '--value', unit], capture=True).decode().strip()
            assert pid.isdigit() and int(pid) > 0
            result['pids'][unit] = [pid, (PROC / pid / 'stat').read_text().split(') ', 1)[1].split()[19]]
        for p in NGINX.rglob('*'):
            if p.is_symlink():
                result['nginx'][str(p)] = ['link', os.readlink(p)]
            elif p.is_file():
                result['nginx'][str(p)] = ['file', sha(p.read_bytes())]
        allowed_flags = {self.flag_path(u) for u in FLAG_UNITS}
        for p in SYSTEMD.rglob('*'):
            if p in allowed_flags:
                continue
            if p.is_symlink():
                result['systemd'][str(p)] = ['link', os.readlink(p)]
            elif p.is_file():
                result['systemd'][str(p)] = ['file', sha(p.read_bytes())]
        for p in PROC.glob('[0-9]*/stat'):
            try:
                fields = p.read_text().split(') ', 1)[1].split()
                if fields[1] == result['pids']['pm2-moni'][0]:
                    result['pm2_children'][p.parent.name] = fields[19]
            except (FileNotFoundError, PermissionError):
                pass
        assert result['pm2_children']
        return result

    def check_host(self):
        assert self.host() == self.load('host.json'), 'protected_host_changed'

    @staticmethod
    def flag_path(unit):
        assert unit in FLAG_UNITS
        return SYSTEMD / (unit + '.service.d') / '99-sosiolab-schedule-auto.conf'

    def no_flags(self):
        assert all(not self.flag_path(u).exists() and not self.flag_path(u).is_symlink() for u in FLAG_UNITS)

    def backup(self, schema):
        since = time.time()
        self.run(['systemctl', 'start', 'sosiolab-operations-backup'], timeout=950)
        report = json.loads((BACKUPS / 'latest.json').read_bytes())
        assert report['restore_tables'] == 55 and report['schema'] == ('019_threads_media.sql' if schema == 19 else '020_owner_scheduled_publishing.sql')
        assert report['main_mfa_after_restore'] == 'valid' and report['instagram_secret_included'] and report['facebook_secret_included']
        assert datetime.datetime.fromisoformat(report['created_at'].replace('Z', '+00:00')).timestamp() >= since - 2
        return report

    def receipt(self, root, expected):
        latest = json.loads((BACKUPS / 'latest.json').read_bytes())
        assert latest['generation'] == expected['generation'] and latest['encrypted_files'] == expected['encrypted_files'], 'backup_generation_changed'
        self.run(['systemctl', 'start', 'sosiolab-operations-check'], timeout=300)
        receipt = OPS / ('receipt-' + expected['generation'] + '.json')
        s = receipt.lstat()
        assert stat.S_ISREG(s.st_mode) and s.st_uid == 0 and stat.S_IMODE(s.st_mode) == 0o600
        assert self.guard(root, 'receipt', json.dumps(expected))['receipt']

    def switch(self, root):
        assert root in [NEW, RB] and CURRENT.is_symlink() and CURRENT.lstat().st_uid == 0
        tmp = CURRENT.with_name('scheduled-current-' + uuid.uuid4().hex)
        tmp.symlink_to(root, target_is_directory=True)
        tmp.replace(CURRENT)

    def prepare(self):
        self.step = 'prepare'
        assert CURRENT.resolve() == BASE and not NEW.exists() and not RB.exists()
        manifest, payload = self.artifact()
        self.no_flags()
        self.save('host.json', self.host())
        before = self.guard(BASE, 'snapshot')
        assert before['schema'] == 19
        self.save('baseline.json', before)
        self.clone(NEW, manifest['base_files'], payload)
        self.clone(RB, manifest['base_files'], {n: payload[n] for n in COMPAT})
        # Actual Linux syntax/import checks on the service-readable candidate.
        for root in [NEW, RB]:
            self.run(['/bin/bash', '-n', str(root / 'deploy/backup-operations.sh')])
            self.run(['/bin/bash', '-n', str(root / 'deploy/check-operations.sh')])
            self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '--import', 'tsx', '--input-type=module', '-e', "await Promise.all(['./apps/web/server/app.ts','./apps/worker/threads.ts','./apps/worker/instagram.ts','./apps/worker/threads-maintenance.ts'].map(p=>import(p)));"], cwd=root, timeout=60)
            self.same(before, self.guard(root, 'snapshot'))
        self.step = 'prebackup19'
        backup = self.backup(19)
        self.same(before, self.guard(BASE, 'snapshot'))
        self.check_host()
        self.save('prepared19.json', {'backup': backup})
        self.report('prepared19', {'completed': True, 'schema': 19, 'generation': backup['generation'], 'immutable_sha256': before['immutable_sha256'], 'services_stopped': False})

    def migrate(self):
        self.step = 'migration_preflight'
        assert CURRENT.resolve() == BASE
        self.artifact(); self.proof(NEW); self.proof(RB); self.no_flags(); self.check_host()
        before = self.guard(BASE, 'snapshot')
        self.same(self.load('baseline.json'), before)
        assert before['schema'] == 19
        self.receipt(BASE, self.load('prepared19.json')['backup'])
        self.step = 'migration020'
        self.guard(NEW, 'migrate')
        self.switch(RB)  # Compatible old behavior + backup020 while old services keep running.
        self.step = 'backup20'
        after = self.guard(RB, 'snapshot'); assert after['schema'] == 20; self.same(before, after)
        backup = self.backup(20)
        self.same(before, self.guard(RB, 'snapshot')); self.check_host()
        self.save('prepared20.json', {'backup': backup})
        self.report('prepared20', {'completed': True, 'schema': 20, 'generation': backup['generation'], 'immutable_sha256': before['immutable_sha256'], 'services_stopped': False})

    def activate(self):
        self.step = 'activation_preflight'
        assert CURRENT.resolve() == RB
        self.artifact(); self.proof(NEW); self.proof(RB); self.no_flags(); self.check_host()
        before = self.guard(RB, 'snapshot'); self.same(self.load('baseline.json'), before)
        assert before['schema'] == 20
        self.receipt(RB, self.load('prepared20.json')['backup'])
        self.step = 'quiet_window'
        assert before['inflight'] == 0 and before['due60'] == 0, 'quiet_window_required'
        self.step = 'cutover'
        self.stopped = True
        self.run(['systemctl', 'stop', *APPS], timeout=400)
        check = self.guard(RB, 'snapshot'); self.same(before, check)
        assert check['inflight'] == 0 and check['due60'] == 0
        for unit in FLAG_UNITS:
            path = self.flag_path(unit)
            path.parent.mkdir(mode=0o755, exist_ok=True)
            assert path.parent.resolve() == path.parent and path.parent.stat().st_uid == 0 and not path.parent.stat().st_mode & 0o022
            path.parent.chmod(0o755)
            write(path, FLAG)
            self.flags_written.append(path)
        self.switch(NEW); self.switched = True
        self.run(['systemctl', 'daemon-reload'])
        since = datetime.datetime.now(datetime.timezone.utc).isoformat()
        self.run(['systemctl', 'start', *APPS], timeout=180); self.stopped = False
        self.step = 'verification'
        for _ in range(30):
            if self.guard(NEW, 'ready', since)['ready']:
                break
            time.sleep(2)
        else:
            raise RuntimeError('worker_heartbeat_required')
        units = {}
        for unit in APPS:
            pid = self.run(['systemctl', 'show', '-p', 'MainPID', '--value', unit], capture=True).decode().strip()
            assert int(pid) > 0 and b'SOSIOLAB_AUTOMATIC_SCHEDULING=true' in (PROC / pid / 'environ').read_bytes().split(b'\0')
            units[unit] = pid
        public = json.loads(self.run([NODE, str(self.admin / 'release-public-check.mjs')], cwd=NEW, capture=True, timeout=300))
        after = self.guard(NEW, 'snapshot'); self.same(before, after); assert after['attempts'] == before['attempts']
        self.proof(NEW); manifest, _ = self.artifact(); self.check_host()
        effective = self.guard(NEW, 'effective', json.dumps(manifest['policy_scope']))
        assert all(not a['manually_paused'] and a['owner_schedule_authorized'] for a in effective) and len(effective) == 2
        self.save('activated.json', {'completed': True})
        self.report('activated', {'completed': True, 'automatic_scheduling': True, 'schema': 20, 'offsite_verified': True, 'content_controls_schedule_unchanged': True, 'provider_attempts_during_cutover': 0, 'current': str(NEW), 'units': units, 'public': public, 'states': after['states'], 'accounts': effective})

    def recover(self):
        # No down-migration or primary restore. Leave a compatible020 rollback release.
        schema = None
        try:
            schema = self.guard(NEW if NEW.exists() else BASE, 'snapshot')['schema']
        except Exception:
            pass
        if self.switched or self.stopped:
            self.run(['systemctl', 'stop', *APPS], timeout=400)
        for p in self.flags_written:
            if p.exists():
                assert p.resolve() == p and p.stat().st_uid == 0 and p.read_bytes() == FLAG
                p.unlink()
        if self.flags_written:
            self.run(['systemctl', 'daemon-reload'])
        if schema == 20 or self.step in ['migration020', 'backup20', 'activation_preflight', 'quiet_window', 'cutover', 'verification']:
            self.proof(RB); self.switch(RB)
        if self.switched or self.stopped:
            self.run(['systemctl', 'start', *APPS], timeout=180)
        if (self.state / 'host.json').exists():
            self.check_host()
        return {'schema': schema, 'current': str(CURRENT.resolve()), 'no_downmigration': True, 'no_primary_restore': True}


def main():
    assert os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'moni' and os.isatty(0)
    os.umask(0o077)
    phase, admin, stage, archive_hash = sys.argv[1:]
    assert phase in ['prepare', 'migrate', 'activate']
    lock = os.fdopen(os.open(OPS / 'scheduled-release.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'a+')
    locked_stat = os.fstat(lock.fileno())
    assert locked_stat.st_uid == 0 and stat.S_IMODE(locked_stat.st_mode) == 0o600
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    release = Release(admin, stage, archive_hash)
    def interrupted(_signum, _frame):
        raise InterruptedError('owner_terminal_interrupted')
    signals = [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]
    for sig in signals:
        signal.signal(sig, interrupted)
    try:
        getattr(release, phase)()
        print('Tahap pemasangan jadwal otomatis selesai: ' + phase + '.', flush=True)
    except Exception:
        for sig in signals:
            signal.signal(sig, signal.SIG_IGN)
        recovery = None
        try:
            recovery = release.recover()
        except Exception:
            recovery = {'unconfirmed': True}
        value = {'completed': False, 'step': release.step, 'guard': getattr(release, 'guard_failure', None), 'recovery': recovery}
        release.save('failure.json', value); release.report('failed', value)
        print('Pemasangan belum selesai. Jangan ulang helper; agen perlu membaca laporan aman.', flush=True)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
