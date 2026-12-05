"""Root owner-console release coordinator. Reports contain no credentials or content."""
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
import tempfile
import time
import traceback
import urllib.request
import uuid
import release_files as files

BASE, NEW, ROLLBACK = map(pathlib.Path, [files.BASE, files.NEW, files.ROLLBACK])
CURRENT = pathlib.Path('/opt/sosiolab/current')
NODE = '/opt/sosiolab/runtime/bin/node'
ENV = '/etc/sosiolab/sosiolab.env'
APP_UNITS = ['sosiolab-threads-worker', 'sosiolab-instagram-worker', 'sosiolab-web']
ACTIVE_UNITS = ['sosiolab-threads-worker', 'sosiolab-instagram-routine-worker', 'sosiolab-web']
TIMERS = ['sosiolab-threads-maintenance.timer', 'sosiolab-operations-check.timer', 'sosiolab-operations-backup.timer']
UNIT_FILES = ['sosiolab-threads-worker.service', 'sosiolab-instagram-worker.service', 'sosiolab-instagram-routine-worker.service']
UNITS = pathlib.Path('/etc/systemd/system')
NGINX = pathlib.Path('/etc/nginx/sites-available/sosial.botmoni.com')
BACKUPS = pathlib.Path('/var/lib/sosiolab/operations-backups')


class QuietWindowError(AssertionError):
    def __init__(self, snapshot):
        self.counts = {k: snapshot[k] for k in ['inflight_or_review', 'due_within_60_minutes']}
        super().__init__('quiet_window_required')


class Rollout:
    def __init__(self, admin, stage, archive_hash):
        self.admin, self.stage = pathlib.Path(admin), pathlib.Path(stage)
        self.hash = archive_hash
        assert len(archive_hash) == 64 and all(c in '0123456789abcdef' for c in archive_hash)
        self.state = pathlib.Path('/var/lib/sosiolab/operations') / ('release-' + archive_hash[:16])
        self.state.mkdir(mode=0o700, exist_ok=True)
        assert self.state.resolve() == self.state and self.state.stat().st_uid == 0 and stat.S_IMODE(self.state.stat().st_mode) == 0o700
        self.log = open(self.state / 'private-errors.log', 'ab', buffering=0)
        self.step, self.stopped, self.switched, self.changed_nginx, self.timers_stopped = 'preflight', False, False, False, False
        self.entry_target = CURRENT.resolve()

    def run(self, argv, cwd=None, capture=False, timeout=900, env=None, umask=0o077):
        r = subprocess.run(argv, cwd=cwd, env=env, stdout=subprocess.PIPE if capture else self.log, stderr=self.log, timeout=timeout, umask=umask)
        assert r.returncode == 0, 'command_failed'
        return r.stdout if capture else None

    def save(self, name, value):
        p = self.state / name
        assert not p.is_symlink()
        tmp = p.with_suffix('.tmp')
        with open(tmp, 'x') as f:
            json.dump(value, f)
            f.flush()
            os.fsync(f.fileno())
        tmp.chmod(0o600)
        tmp.replace(p)

    def load(self, name):
        p = self.state / name
        assert p.is_file() and not p.is_symlink() and p.stat().st_uid == 0
        return json.loads(p.read_text())

    def report(self, phase, value):
        p = self.stage / ('release-' + phase + '.json')
        if p.exists() and (phase in ['prebackup', 'waiting'] or phase.startswith('blocked-')):
            assert not p.is_symlink() and p.stat().st_uid == 0 and json.loads(p.read_text())['archive_sha256'] == self.hash
            p.rename(p.with_name(p.stem + '-previous-' + uuid.uuid4().hex + '.json'))
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640)
        with os.fdopen(fd, 'w') as f:
            json.dump({'phase': phase, 'archive_sha256': self.hash, **value}, f)
            os.fchmod(f.fileno(), 0o640)
            os.fchown(f.fileno(), 0, pwd.getpwnam('moni').pw_gid)

    def guard(self, root, mode, count, *extra):
        out = self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '--env-file=' + ENV, '--import', 'tsx', str(self.admin / 'release-guard.mjs'), mode, str(count), *extra], cwd=root, capture=True, timeout=90)
        return json.loads(out)

    def host(self):
        envfile = pathlib.Path(ENV)
        assert envfile.resolve() == envfile and stat.S_IMODE(envfile.stat().st_mode) == 0o600 and envfile.stat().st_uid == pwd.getpwnam('sosiolab').pw_uid
        result = {'environment': files.sha(pathlib.Path(ENV).read_bytes()), 'pids': {}, 'nginx_files': {}, 'nginx_links': {}}
        for unit in ['sosiolab-postgres', 'nginx', 'pm2-moni']:
            pid = self.run(['systemctl', 'show', '-p', 'MainPID', '--value', unit], capture=True).decode().strip()
            assert pid.isdigit() and int(pid) > 0
            result['pids'][unit] = [pid, pathlib.Path('/proc', pid, 'stat').read_text().split(') ', 1)[1].split()[19]]
        for p in pathlib.Path('/etc/nginx').rglob('*'):
            if p.is_symlink():
                result['nginx_links'][str(p)] = os.readlink(p)
            if p.is_file() and not p.is_symlink() and p != NGINX:
                result['nginx_files'][str(p)] = files.sha(p.read_bytes())
        result['pm2_children'] = {}
        for p in pathlib.Path('/proc').glob('[0-9]*/stat'):
            try:
                fields = p.read_text().split(') ', 1)[1].split()
                if fields[1] == result['pids']['pm2-moni'][0]:
                    result['pm2_children'][p.parent.name] = fields[19]
            except (FileNotFoundError, PermissionError):
                pass
        assert result['pm2_children']
        result['units'] = {}
        for p in UNITS.glob('sosiolab-*'):
            if p.is_file() and not p.is_symlink() and p.name not in UNIT_FILES:
                result['units'][p.name] = files.sha(p.read_bytes())
        return result

    def check_host(self):
        assert self.host() == self.load('host.json')

    def initial(self):
        assert CURRENT.is_symlink() and CURRENT.resolve() == BASE
        assert CURRENT.lstat().st_uid == 0
        for parent in [CURRENT.parent, BASE.parent]:
            assert parent.resolve() == parent and parent.stat().st_uid == 0 and not parent.stat().st_mode & 0o022
        archive = self.state / 'candidate.tar.gz'
        if not archive.exists():
            source = self.stage / 'candidate.tar.gz'
            assert source.resolve() == source and source.is_file()
            shutil.copyfile(source, archive)
            archive.chmod(0o600)
        assert files.sha(archive.read_bytes()) == self.hash
        manifest, payload = files.read_candidate(archive)
        files.baseline(BASE, manifest)
        return manifest, payload

    @staticmethod
    def quiet(snapshot):
        if snapshot['inflight_or_review'] != 0 or snapshot['due_within_60_minutes'] != 0:
            raise QuietWindowError(snapshot)

    def wait_quiet(self, root=BASE, count=17):
        deadline = time.monotonic() + 3600
        while True:
            snapshot = self.guard(root, 'snapshot', count)
            try:
                self.quiet(snapshot)
                return snapshot
            except QuietWindowError:
                if snapshot.get('needs_review', 0) or time.monotonic() >= deadline:
                    raise
                self.report('waiting', {'completed': False, 'waiting_for_schedule_window': True, 'due_within_60_minutes': snapshot['due_within_60_minutes'], 'inflight_or_review': snapshot['inflight_or_review'], 'next_due_at': snapshot.get('next_due_at'), 'services_stopped': False})
                print('Menunggu jendela jadwal aman; layanan tetap berjalan. Pemeriksaan berikut dalam 60 detik.', flush=True)
                time.sleep(60)

    @staticmethod
    def same(a, b):
        assert a['content_schedule_sha256'] == b['content_schedule_sha256'] and a['assets_sha256'] == b['assets_sha256'] and a['threads_deliveries'] == b['threads_deliveries']

    def backup(self, count):
        before = time.time()
        self.run(['systemctl', 'start', 'sosiolab-operations-backup'], timeout=950)
        r = json.loads((BACKUPS / 'latest.json').read_text())
        assert r['restore_tables'] == count and r['main_mfa_after_restore'] == 'valid'
        from datetime import datetime
        assert datetime.fromisoformat(r['created_at'].replace('Z', '+00:00')).timestamp() >= before - 2
        assert r['facebook_secret_included'] and r['instagram_secret_included']
        return r

    def receipt(self, root, count, expected):
        r = json.loads((BACKUPS / 'latest.json').read_text())
        assert r['generation'] == expected['generation'] and r['encrypted_files'] == expected['encrypted_files'] and r['restore_tables'] == count
        self.run(['systemctl', 'start', 'sosiolab-operations-check'])
        name = next(n for n in r['encrypted_files'] if n.startswith('sosiolab-data-'))
        self.guard(root, 'receipt', 19 if count == 55 else 17, r['encrypted_files'][name], r['created_at'])
        proof = pathlib.Path('/var/lib/sosiolab/operations') / ('receipt-' + r['generation'] + '.json')
        assert proof.resolve() == proof and proof.stat().st_uid == 0 and stat.S_IMODE(proof.stat().st_mode) == 0o600

    def switch(self, target):
        assert target in [BASE, NEW, ROLLBACK] and target.resolve() == target
        assert CURRENT.is_symlink() and CURRENT.resolve() in [BASE, NEW, ROLLBACK]
        tmp = CURRENT.with_name('current-release-' + self.hash[:16])
        assert not tmp.exists() and not tmp.is_symlink()
        tmp.symlink_to(target, target_is_directory=True)
        tmp.replace(CURRENT)

    def timers(self, action):
        for t in TIMERS:
            self.run(['systemctl', action, t])

    def prebackup(self):
        self.initial()
        snapshot = self.wait_quiet()
        self.save('host.json', self.host())
        self.save('nginx-source.json', {'sha256': files.sha(files.data(NGINX))})
        for name in UNIT_FILES:
            p = UNITS / name
            if name == 'sosiolab-instagram-routine-worker.service':
                assert not p.exists() and not p.is_symlink()
                self.save('routine-unit-absent.json', {'absent': True})
                continue
            assert p.resolve() == p and p.stat().st_uid == 0 and not p.stat().st_mode & 0o022
            (self.state / name).write_bytes(p.read_bytes())
        for u in APP_UNITS:
            assert self.run(['systemctl', 'is-active', u], capture=True).decode().strip() == 'active'
        for t in TIMERS:
            assert self.run(['systemctl', 'is-active', t], capture=True).decode().strip() == 'active'
        self.step = 'backup52'
        r = self.backup(52)
        self.save('prebackup.json', r)
        self.check_host()
        self.report('prebackup', {'completed': True, 'restore_tables': 52, 'generation': r['generation'], 'mutations_to_content': 0})

    def dependencies(self):
        self.step = 'dependencies'
        build = pathlib.Path(tempfile.mkdtemp(prefix='release-deps-', dir='/var/lib/sosiolab/staging'))
        uid = pwd.getpwnam('sosiolab')
        os.chown(build, uid.pw_uid, uid.pw_gid)
        for n in ['package.json', 'package-lock.json']:
            shutil.copyfile(NEW / n, build / n)
            (build / n).chmod(0o644)
        env = {'PATH': '/opt/sosiolab/runtime/bin:/usr/bin:/bin', 'NPM_CONFIG_CACHE': str(build / '.npm-cache'), 'NPM_CONFIG_USERCONFIG': '/dev/null', 'NODE_NO_WARNINGS': '1'}
        self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '/opt/sosiolab/runtime/lib/node_modules/npm/bin/npm-cli.js', 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], cwd=build, env=env, timeout=400, umask=0o022)
        for n in ['package.json', 'package-lock.json']:
            assert files.sha((build / n).read_bytes()) == files.sha((NEW / n).read_bytes())
        modules = build / 'node_modules'
        assert modules.is_dir() and not modules.is_symlink()
        os.chown(build, 0, 0)
        build.chmod(0o700)
        for directory, dirs, names in os.walk(modules, followlinks=False):
            for p in [pathlib.Path(directory)] + [pathlib.Path(directory) / n for n in dirs + names]:
                if p.is_symlink():
                    assert p.resolve().is_relative_to(modules.resolve())
                else:
                    p.chmod(0o755 if p.is_dir() or p.stat().st_mode & 0o111 else 0o644)
                os.chown(p, 0, 0, follow_symlinks=False)
        modules.rename(NEW / 'node_modules')
        (ROLLBACK / 'node_modules').symlink_to(BASE / 'node_modules', target_is_directory=True)
        js = "const {inspectInstagramVideo}=await import('./packages/providers/instagram-video.ts');const {readFile}=await import('node:fs/promises');const r=await inspectInstagramVideo(await readFile(" + json.dumps(str(self.admin / 'probe.mp4')) + "));if(r.width!==360||r.height!==640||r.video.codec!=='h264')throw Error('native_probe');"
        self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '--import', 'tsx', '--input-type=module', '-e', js], cwd=NEW, timeout=40)

    def sandbox(self):
        self.step = 'sandbox'
        js = "const fs=await import('node:fs/promises');const p='/var/lib/sosiolab/media/.release-proof-'+process.pid;try{await fs.writeFile(p,'probe',{flag:'wx',mode:0o600});if(await fs.readFile(p,'utf8')!=='probe')throw Error();}finally{await fs.unlink(p).catch(()=>{});}let denied=false;try{await fs.writeFile('/opt/sosiolab/current/.release-write-denied','x',{flag:'wx'});}catch(e){denied=['EROFS','EACCES'].includes(e.code);}if(!denied)throw Error('sandbox');"
        self.run(['systemd-run', '--quiet', '--wait', '--collect', '--pipe', '--unit=sosiolab-release-sandbox-' + self.hash[:12], '-p', 'User=sosiolab', '-p', 'ProtectSystem=strict', '-p', 'ProtectHome=true', '-p', 'PrivateTmp=true', '-p', 'ReadWritePaths=/var/lib/sosiolab/media', NODE, '--input-type=module', '-e', js], timeout=40)

    def install_units(self):
        for name in UNIT_FILES:
            p = UNITS / name
            if name == 'sosiolab-instagram-routine-worker.service':
                assert self.load('routine-unit-absent.json')['absent'] and not p.exists() and not p.is_symlink()
            else:
                assert p.resolve() == p and p.stat().st_uid == 0 and not p.stat().st_mode & 0o022
                assert p.read_bytes() == (self.state / name).read_bytes()
            tmp = p.with_suffix('.release-tmp')
            with open(tmp, 'xb') as f:
                f.write((NEW / 'deploy' / name).read_bytes())
            tmp.chmod(0o644)
            tmp.replace(p)
        self.run(['systemctl', 'daemon-reload'])
        for name in UNIT_FILES:
            assert self.run(['systemctl', 'show', '-p', 'ReadWritePaths', '--value', name], capture=True).decode().strip() == '/var/lib/sosiolab/media'
            assert self.run(['systemctl', 'show', '-p', 'ProtectSystem', '--value', name], capture=True).decode().strip() == 'strict'
            assert self.run(['systemctl', 'show', '-p', 'User', '--value', name], capture=True).decode().strip() == 'sosiolab'

    def prepare(self):
        assert not (self.state / 'prepared.json').exists()
        manifest, payload = self.initial()
        self.receipt(BASE, 52, self.load('prebackup.json'))
        self.check_host()
        self.wait_quiet()
        self.step = 'construct'
        if (self.state / 'build-ready.json').exists():
            assert self.load('build-ready.json')['archive_sha256'] == self.hash
            files.verify(NEW, self.load('new-hashes.json'))
            files.verify(ROLLBACK, self.load('rollback-hashes.json'))
        else:
            if (self.state / 'dependency-recovery.json').exists():
                assert self.load('dependency-recovery.json')['archive_sha256'] == self.hash
                files.verify(NEW, self.load('new-hashes.json'))
                files.verify(ROLLBACK, self.load('rollback-hashes.json'))
                assert not (NEW / 'node_modules').exists() and not (NEW / 'node_modules').is_symlink()
                assert not (ROLLBACK / 'node_modules').exists() and not (ROLLBACK / 'node_modules').is_symlink()
            else:
                hashes = files.construct(BASE, NEW, payload, manifest)
                rollback = files.rollback_payload(BASE, payload, manifest)
                rollback_hashes = files.construct(BASE, ROLLBACK, rollback, manifest)
                self.save('new-hashes.json', hashes)
                self.save('rollback-hashes.json', rollback_hashes)
            self.dependencies()
            self.sandbox()
            self.save('build-ready.json', {'archive_sha256': self.hash})
        self.step = 'quiet_window'
        before = self.wait_quiet()
        self.save('before.json', before)
        self.timers_stopped = True
        self.timers('stop')
        # Let any timer invocation finish; never kill a refresh or backup halfway.
        for unit in ['sosiolab-threads-maintenance', 'sosiolab-operations-check', 'sosiolab-operations-backup']:
            for _ in range(100):
                status = self.run(['systemctl', 'show', '-p', 'ActiveState', '--value', unit], capture=True).decode().strip()
                if status in ['inactive', 'failed']:
                    break
                time.sleep(1)
            else:
                raise AssertionError('timer_invocation_busy')
        self.step = 'stop'
        self.stopped = True
        for u in reversed(APP_UNITS):
            self.run(['systemctl', 'stop', u], timeout=360)
        check = self.guard(BASE, 'snapshot', 17)
        self.quiet(check)
        self.same(before, check)
        self.install_units()
        self.step = 'switch'
        self.switch(NEW)
        self.switched = True
        self.step = 'migrate'
        self.guard(NEW, 'migrate', 19)
        self.step = 'snapshot19'
        after = self.guard(NEW, 'snapshot', 19)
        self.same(before, after)
        self.step = 'backup55'
        backup = self.backup(55)
        self.check_host()
        self.save('prepared.json', {'backup': backup, 'after': after})
        self.report('prepared', {'completed': True, 'restore_tables': 55, 'generation': backup['generation'], 'content_schedule_unchanged': True, 'threads_pending': after['threads_pending'], 'services_held_until_offsite': True})

    def resume_dependencies(self):
        self.step = 'classify_dependency_failure'
        self.initial()
        assert files.recoverable_dependency_failure(self.load('failure.json'), (self.state / 'private-errors.log').read_bytes())
        assert not (self.state / 'prepared.json').exists() and not (self.state / 'build-ready.json').exists()
        assert not (self.state / 'activated.json').exists() and not (self.state / 'dependency-recovery.json').exists()
        assert not (NEW / 'node_modules').exists() and not (NEW / 'node_modules').is_symlink()
        assert not (ROLLBACK / 'node_modules').exists() and not (ROLLBACK / 'node_modules').is_symlink()
        files.verify(NEW, self.load('new-hashes.json'))
        files.verify(ROLLBACK, self.load('rollback-hashes.json'))
        self.check_host()
        self.receipt(BASE, 52, self.load('prebackup.json'))
        for u in APP_UNITS:
            assert self.run(['systemctl', 'is-active', u], capture=True).decode().strip() == 'active'
        self.wait_quiet()
        (self.state / 'failure.json').rename(self.state / ('failure-runuser-archived-' + uuid.uuid4().hex + '.json'))
        self.save('dependency-recovery.json', {'archive_sha256': self.hash, 'classified_runuser_path_failure': True, 'schema': 17})
        self.report('dependency-recovery', {'completed': True, 'classified_runuser_path_failure': True, 'source_and_backup52_verified': True, 'migration_not_repeated': True})
        self.prepare()

    def nginx(self):
        self.step = 'nginx'
        assert NGINX.resolve() == NGINX and NGINX.stat().st_uid == 0 and not NGINX.stat().st_mode & 0o022
        value = NGINX.read_bytes()
        assert files.sha(value) == self.load('nginx-source.json')['sha256']
        assert value.count(b'client_max_body_size 6m;') == 1
        (self.state / 'nginx-before').write_bytes(value)
        tmp = NGINX.with_suffix('.release-tmp')
        with open(tmp, 'xb') as f:
            f.write(value.replace(b'client_max_body_size 6m;', b'client_max_body_size 52m;'))
        tmp.chmod(0o644)
        tmp.replace(NGINX)
        self.changed_nginx = True
        self.run(['nginx', '-t'])
        self.run(['systemctl', 'reload', 'nginx'])

    def repair_backup55(self):
        self.step = 'classify_backup55_crlf'
        assert CURRENT.resolve() == ROLLBACK
        failure = self.load('failure.json')
        assert failure['failed_step'] == 'backup55' and failure['error_type'] == 'AssertionError' and failure['rollback_completed'] is True
        assert not (self.state / 'prepared.json').exists() and not (self.state / 'activated.json').exists()
        assert not (self.state / 'backup-crlf-recovery.json').exists()
        assert self.load('build-ready.json')['archive_sha256'] == self.hash
        files.verify(NEW, self.load('new-hashes.json'))
        files.verify(ROLLBACK, self.load('rollback-hashes.json'))
        for root in [NEW, ROLLBACK]:
            raw = files.data(root / 'deploy/backup-operations.sh')
            assert raw.count(b'\r\n') > 0 and subprocess.run(['bash', '-n'], input=raw, capture_output=True).returncode != 0
        self.check_host()
        before = self.guard(ROLLBACK, 'snapshot', 19)
        self.same(self.load('before.json'), before)
        self.step = 'normalize_backup_scripts'
        for root, name in [(NEW, 'new-hashes.json'), (ROLLBACK, 'rollback-hashes.json')]:
            original = self.load(name)
            self.save(name.replace('.json', '-before-crlf.json'), original)
            updated = files.fix_backup_crlf(root, original)
            self.save(name, updated)
        (self.state / 'failure.json').rename(self.state / ('failure-backup55-crlf-archived-' + uuid.uuid4().hex + '.json'))
        self.save('backup-crlf-recovery.json', {'archive_sha256': self.hash, 'schema': 19, 'normalized_only_backup_scripts': True})
        self.run(['systemctl', 'reset-failed', 'sosiolab-operations-backup'])
        self.complete_backup55()

    def complete_backup55(self):
        # This is the normal online backup job; it never stops a publisher.
        # A quiet window is required only for the later service cutover.
        before = self.guard(ROLLBACK, 'snapshot', 19)
        self.same(self.load('before.json'), before)
        keys = ['checked_at', 'schema', 'inflight_or_review', 'needs_review', 'due_within_60_minutes', 'next_due_at', 'threads_pending']
        self.report('window', {**{k: before[k] for k in keys if k in before}, 'completed': True, 'read_only': True, 'services_stopped': False, 'backup_online': True})
        self.step = 'backup55_repaired'
        backup = self.backup(55)
        after = self.guard(ROLLBACK, 'snapshot', 19)
        self.same(self.load('before.json'), after)
        self.check_host()
        self.save('prepared.json', {'backup': backup, 'after': after, 'activate_from_rollback': True})
        self.report('prepared', {'completed': True, 'restore_tables': 55, 'generation': backup['generation'], 'content_schedule_unchanged': True, 'backup_crlf_repaired': True, 'schema': 19, 'migration_repeated': False, 'old_services_running': True})

    def resume_backup55(self):
        self.step = 'verify_normalized_backup_checkpoint'
        assert CURRENT.resolve() == ROLLBACK
        assert all(not (self.state / n).exists() for n in ['failure.json', 'prepared.json', 'activated.json'])
        marker = self.load('backup-crlf-recovery.json')
        assert marker == {'archive_sha256': self.hash, 'schema': 19, 'normalized_only_backup_scripts': True}
        assert self.load('build-ready.json')['archive_sha256'] == self.hash
        manifest, _ = files.read_candidate(self.state / 'candidate.tar.gz')
        assert files.sha((self.state / 'candidate.tar.gz').read_bytes()) == self.hash
        files.baseline(BASE, manifest)
        for root, name in [(NEW, 'new-hashes.json'), (ROLLBACK, 'rollback-hashes.json')]:
            original = self.load(name.replace('.json', '-before-crlf.json'))
            updated = self.load(name)
            files.verify_backup_repair(root, original, updated)
        self.check_host()
        self.complete_backup55()

    def edge(self):
        self.step = 'edge'
        directory = pathlib.Path(tempfile.mkdtemp(prefix='release-edge-', dir='/var/lib/sosiolab/staging'))
        uid = pwd.getpwnam('sosiolab')
        os.chown(directory, uid.pw_uid, uid.pw_gid)
        video = directory / 'probe.mp4'
        shutil.copyfile(self.admin / 'probe.mp4', video)
        os.chown(video, uid.pw_uid, uid.pw_gid)
        video.chmod(0o600)
        unit = 'sosiolab-release-edge-' + self.hash[:12]
        try:
            self.run(['systemd-run', '--quiet', '--collect', '--unit=' + unit, '-p', 'User=sosiolab', '-p', 'WorkingDirectory=' + str(NEW), '-p', 'ProtectSystem=strict', '-p', 'ProtectHome=true', '-p', 'PrivateTmp=true', '-p', 'ReadWritePaths=' + str(directory), '-p', 'RuntimeMaxSec=180', NODE, '--import', 'tsx', str(self.admin / 'release-edge-probe.mjs'), str(directory), str(video)])
            for _ in range(40):
                if (directory / 'edge-spec.json').is_file():
                    break
                time.sleep(1)
            spec = json.loads((directory / 'edge-spec.json').read_text())
            self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '--import', 'tsx', str(self.admin / 'release-edge-check.mjs'), str(directory)], cwd=NEW, timeout=150)
        finally:
            subprocess.run(['systemctl', 'stop', unit], stdout=self.log, stderr=self.log, timeout=30)
            # Preserve the short-lived token file privately for diagnosis; the server is stopped.

    def health(self):
        for _ in range(35):
            try:
                with urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:4310/health', headers={'Host': 'sosial.botmoni.com'}), timeout=2) as r:
                    if r.status == 200:
                        return
            except Exception:
                time.sleep(1)
        raise AssertionError('health')

    def activate(self):
        assert not (self.state / 'activated.json').exists()
        prepared = self.load('prepared.json')
        if CURRENT.resolve() == ROLLBACK:
            self.step = 'cutover_after_backup_repair'
            assert prepared.get('activate_from_rollback') is True and self.load('backup-crlf-recovery.json')['schema'] == 19
            self.receipt(ROLLBACK, 55, prepared['backup'])
            self.check_host()
            before = self.wait_quiet(ROLLBACK, 19)
            self.same(self.load('before.json'), before)
            self.timers_stopped = True
            self.timers('stop')
            for unit in ['sosiolab-threads-maintenance', 'sosiolab-operations-check', 'sosiolab-operations-backup']:
                for _ in range(100):
                    status = self.run(['systemctl', 'show', '-p', 'ActiveState', '--value', unit], capture=True).decode().strip()
                    if status in ['inactive', 'failed']:
                        break
                    time.sleep(1)
                else:
                    raise AssertionError('timer_invocation_busy')
            self.stopped = True
            for u in reversed(APP_UNITS):
                self.run(['systemctl', 'stop', u], timeout=360)
            after = self.guard(ROLLBACK, 'snapshot', 19)
            self.quiet(after)
            self.same(before, after)
            self.install_units()
            self.switch(NEW)
            self.switched = True
        assert CURRENT.resolve() == NEW
        for unit in APP_UNITS:
            assert self.run(['systemctl', 'show', '-p', 'ActiveState', '--value', unit], capture=True).decode().strip() == 'inactive'
        self.stopped = self.switched = self.timers_stopped = True
        files.verify(NEW, self.load('new-hashes.json'))
        self.receipt(NEW, 55, prepared['backup'])
        self.check_host()
        snapshot = self.guard(NEW, 'snapshot', 19)
        self.same(self.load('before.json'), snapshot)
        self.quiet(snapshot)
        self.nginx()
        self.edge()
        self.step = 'start'
        from datetime import datetime, timezone
        started = datetime.now(timezone.utc).isoformat()
        self.run(['systemctl', 'start', 'sosiolab-web'])
        self.health()
        self.run(['systemctl', 'enable', 'sosiolab-instagram-routine-worker'])
        for unit in ACTIVE_UNITS[:2]:
            self.run(['systemctl', 'start', unit])
        if self.timers_stopped:
            self.timers('start')
        for unit in ACTIVE_UNITS:
            assert self.run(['systemctl', 'is-active', unit], capture=True).decode().strip() == 'active'
        assert self.run(['systemctl', 'is-enabled', 'sosiolab-instagram-routine-worker'], capture=True).decode().strip() == 'enabled'
        for _ in range(25):
            if self.guard(NEW, 'ready', 19, started)['ready']:
                break
            time.sleep(2)
        else:
            raise AssertionError('worker_readiness')
        self.step = 'public_assets'
        self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, str(self.admin / 'release-public-check.mjs')], cwd=NEW, timeout=300)
        self.step = 'final'
        self.same(self.load('before.json'), self.guard(NEW, 'snapshot', 19))
        self.check_host()
        self.save('activated.json', {'activated': True, 'backup_generation': prepared['backup']['generation']})
        self.report('activated', {'completed': True, 'schema': '019_threads_media.sql', 'restore_tables': 55, 'content_schedule_unchanged': True, 'offsite_verified': True, 'sandbox_write_verified': True, 'media_https_and_range_verified': True, 'upload49m_verified': True, 'instagram_routine_enabled': True, 'reboot_performed': False})

    def rollback(self):
        if not self.switched and CURRENT.resolve() not in [BASE, getattr(self, 'entry_target', BASE)]:
            raise AssertionError('unexpected_transition_requires_review')
        if self.changed_nginx:
            NGINX.write_bytes((self.state / 'nginx-before').read_bytes())
            NGINX.chmod(0o644)
            self.run(['nginx', '-t'])
            self.run(['systemctl', 'reload', 'nginx'])
        if self.switched:
            self.run(['systemctl', 'stop', 'sosiolab-instagram-routine-worker'], timeout=360)
            self.run(['systemctl', 'disable', 'sosiolab-instagram-routine-worker'])
            for u in reversed(APP_UNITS):
                self.run(['systemctl', 'stop', u], timeout=360)
            # Determine committed migration state without guessing or down-migrating.
            js = "const {createPool}=await import('./packages/database/index.ts');const p=createPool();try{const n=(await p.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n;if(![17,19].includes(n))throw Error();console.log(n);}finally{await p.end();}"
            count = int(self.run(['/usr/sbin/runuser', '-u', 'sosiolab', '--', NODE, '--env-file=' + ENV, '--import', 'tsx', '--input-type=module', '-e', js], cwd=NEW, capture=True))
            assert count in [17, 19]
            if count == 19:
                self.same(self.load('before.json'), self.guard(NEW, 'snapshot', 19))
                files.verify(ROLLBACK, self.load('rollback-hashes.json'))
                self.switch(ROLLBACK)
            else:
                self.switch(BASE)
        if self.stopped:
            for name in UNIT_FILES:
                saved = self.state / name
                if name == 'sosiolab-instagram-routine-worker.service' and not saved.exists():
                    target = UNITS / name
                    if target.exists():
                        assert not target.is_symlink() and target.stat().st_uid == 0
                        assert target.read_bytes() == (NEW / 'deploy' / name).read_bytes()
                        target.unlink()
                    continue
                if saved.exists():
                    target = UNITS / name
                    target.write_bytes(saved.read_bytes())
                    target.chmod(0o644)
            self.run(['systemctl', 'daemon-reload'])
            for unit in APP_UNITS:
                self.run(['systemctl', 'start', unit])
            self.health()
        if self.timers_stopped:
            self.timers('start')


def main():
    assert os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'moni' and sys.stdin.isatty()
    phase, admin, stage, archive_hash = sys.argv[1:]
    assert phase in ['prebackup', 'prepare', 'activate', 'resume-dependencies', 'repair-backup55', 'resume-backup55']
    lock = os.open('/opt/sosiolab/production-release.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    r = Rollout(admin, stage, archive_hash)
    if (r.state / 'activated.json').exists():
        print('Rilis ini sudah diaktifkan. Tidak ada pemasangan ulang.')
        return
    recovery = phase in ['resume-dependencies', 'repair-backup55', 'resume-backup55']
    allowed_pointer = CURRENT.resolve() == BASE or phase == 'activate' or phase in ['repair-backup55', 'resume-backup55'] and CURRENT.resolve() == ROLLBACK
    if (r.state / 'failure.json').exists() and not recovery or not allowed_pointer:
        print('Ada checkpoint yang perlu diperiksa agen. Tidak ada pemasangan ulang.')
        sys.exit(1)
    def interrupted(_signum, _frame):
        raise RuntimeError('interrupted')
    for sig in [signal.SIGHUP, signal.SIGTERM, signal.SIGINT]:
        signal.signal(sig, interrupted)
    try:
        assert (recovery or not (r.state / 'failure.json').exists()) and not (r.state / 'activated.json').exists()
        assert phase == 'prebackup' or not (r.stage / ('release-' + phase + '.json')).exists()
        assert not list(r.stage.glob('release-failed-*.json'))
        getattr(r, phase.replace('-', '_'))()
        print('Tahap produksi ' + phase + ' selesai dan terverifikasi.')
    except BaseException as error:
        r.log.write(traceback.format_exc().encode())
        for sig in [signal.SIGHUP, signal.SIGTERM, signal.SIGINT]:
            signal.signal(sig, signal.SIG_IGN)
        recovered = False
        try:
            r.rollback()
            recovered = True
        except Exception:
            # No restore of primary DB, requeue, provider calls or speculative source switch.
            for unit in ['sosiolab-web', 'sosiolab-instagram-routine-worker', 'sosiolab-instagram-worker', 'sosiolab-threads-worker']:
                subprocess.run(['systemctl', 'stop', unit], stdout=r.log, stderr=r.log, timeout=360)
        failure = {'completed': False, 'failed_step': r.step, 'rollback_completed': recovered, 'error_type': type(error).__name__}
        if isinstance(error, QuietWindowError) and not r.switched:
            r.report('blocked-' + phase, {**failure, **error.counts})
            print('Ada antrean aktif/review atau jadwal kurang dari 60 menit. Pemasangan ditahan; minta agen membaca laporan window.')
            sys.exit(2)
        if not (r.state / 'failure.json').exists():
            r.save('failure.json', failure)
        r.report('failed-' + phase, failure)
        print('Pemasangan belum selesai pada ' + phase + '/' + r.step + '. Jangan ulang helper; beri tahu agen pesan ini.')
        sys.exit(1)


if __name__ == '__main__':
    main()
