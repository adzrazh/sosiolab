"""Owner-TTY installer, exact-current proof, additive schema023, no content sends."""
import fcntl
import hashlib
import json
import os
import pathlib
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import time
import urllib.request
from urllib.parse import urlparse

RELEASES = pathlib.Path('/opt/sosiolab/releases')
CURRENT = pathlib.Path('/opt/sosiolab/current')
NODE = '/opt/sosiolab/runtime/bin/node'
APPS = ['sosiolab-web', 'sosiolab-threads-worker', 'sosiolab-instagram-routine-worker', 'sosiolab-facebook-worker']
TIMERS = ['sosiolab-threads-maintenance.timer', 'sosiolab-operations-check.timer', 'sosiolab-operations-backup.timer']
sha = lambda data: hashlib.sha256(data).hexdigest()


def safe_name(name):
    p = pathlib.PurePosixPath(name)
    assert not p.is_absolute() and p.parts and all(x not in ('', '.', '..') for x in p.parts)
    return p


def verify_release(root, expected_proof=None):
    assert root.parent == RELEASES and root.resolve() == root
    for p in [RELEASES, root]:
        s = p.lstat()
        assert stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022
    p = root / 'release-proof.json'
    s = p.lstat()
    assert stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022
    data = p.read_bytes()
    if expected_proof:
        assert sha(data) == expected_proof
    proof = json.loads(data)
    for name, digest in proof.items():
        p = root.joinpath(*safe_name(name).parts)
        assert p.resolve() == p and p.is_file() and p.stat().st_uid == 0 and not p.stat().st_mode & 0o022
        assert sha(p.read_bytes()) == digest
    return proof


def read_package(path, expected_hash):
    assert path.is_file() and not path.is_symlink() and path.stat().st_size < 8*1024*1024
    assert sha(path.read_bytes()) == expected_hash
    with tarfile.open(path, 'r:gz') as archive:
        members = archive.getmembers()
        assert 10 < len(members) < 100 and all(m.isfile() and m.size < 4*1024*1024 for m in members)
        names = [m.name for m in members]
        assert len(names) == len(set(names)) and 'manifest.json' in names
        manifest = json.load(archive.extractfile('manifest.json'))
        assert manifest['kind'] == 'invited-workspaces-v1'
        assert set(names) == {'manifest.json', *('payload/'+n for n in manifest['files'])}
        payload = {}
        for name, digest in manifest['files'].items():
            safe_name(name)
            assert name.startswith(('apps/', 'packages/', 'scripts/', 'deploy/', 'dist/client/'))
            assert pathlib.PurePosixPath(name).suffix in ['.ts', '.tsx', '.mjs', '.mts', '.css', '.js', '.html', '.sql', '.sh']
            if '/migrations/' in name:
                assert name == 'packages/database/migrations/023_invited_workspaces.sql'
            data = archive.extractfile('payload/'+name).read()
            assert sha(data) == digest
            payload[name] = data
        assert 'packages/database/migrations/023_invited_workspaces.sql' in payload
        assert 'dist/client/index.html' in payload
        return manifest, payload


class Release:
    def __init__(self, archive, digest):
        self.manifest, self.payload = read_package(archive, digest)
        self.base = pathlib.Path(self.manifest['base'])
        self.new = RELEASES / ('invitations023-'+digest[:16])
        self.rollback = RELEASES / ('invitations023-compat-'+digest[:16])
        parent = pathlib.Path('/var/lib/sosiolab/invitation-releases')
        parent.mkdir(mode=0o755,exist_ok=True)
        s=parent.lstat()
        assert parent.resolve()==parent and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
        parent.chmod(0o755)
        self.state = parent / digest
        assert not self.state.exists() and not self.state.is_symlink(), 'inspect_existing_outcome_before_retry'
        self.state.mkdir(mode=0o700)
        self.log = (self.state/'private.log').open('xb')
        self.active, self.timers, self.stopped, self.switched, self.migrated = [], [], False, False, False
        self.step = 'preflight'

    def run(self, args, cwd=None, capture=False, timeout=120):
        r = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE if capture else self.log, stderr=self.log, timeout=timeout)
        assert r.returncode == 0, 'operation_failed'
        return r.stdout if capture else None

    def active_unit(self, unit):
        return subprocess.run(['systemctl','is-active','--quiet',unit], stdout=self.log, stderr=self.log).returncode == 0

    def guard(self, root, mode):
        helper = self.state/'invitations-guard.mjs'
        return json.loads(self.run(['/usr/sbin/runuser','-u','sosiolab','--',NODE,'--env-file=/etc/sosiolab/sosiolab.env','--import','tsx',str(helper),mode,str(root)],cwd=root,capture=True,timeout=120))

    def switch(self, root):
        link = CURRENT.with_name('current-invitations-next')
        assert not link.exists() and not link.is_symlink()
        link.symlink_to(root, target_is_directory=True)
        link.replace(CURRENT)

    def clone(self, target, proof, payload, keep_assets=False):
        assert not target.exists() and target.parent == RELEASES
        target.mkdir(mode=0o755)
        target.chmod(0o755)
        files = {}
        for name in proof:
            if name.startswith('dist/client/') and not keep_assets:
                continue
            out = target.joinpath(*safe_name(name).parts)
            out.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            shutil.copyfile(self.base/name, out)
            out.chmod(0o644)
            files[name] = sha(out.read_bytes())
        for name, data in payload.items():
            out = target.joinpath(*safe_name(name).parts)
            out.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            out.write_bytes(data); out.chmod(0o644); files[name] = sha(data)
        # Applied SQL comes exclusively from the verified baseline, preserving exact checksums.
        (target/'release-proof.json').write_text(json.dumps(files,sort_keys=True))
        (target/'release-proof.json').chmod(0o644)
        for parent in sorted((p for p in target.rglob('*') if p.is_dir() and not p.is_symlink()),key=lambda p:len(p.parts)):
            parent.chmod(0o755)
        (target/'node_modules').symlink_to(self.base/'node_modules', target_is_directory=True)
        verify_release(target)

    def backup(self, count):
        latest = pathlib.Path('/var/lib/sosiolab/operations-backups/latest.json')
        if latest.exists():
            s=latest.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
        old = latest.read_bytes() if latest.exists() else b''
        self.run(['systemctl','start','sosiolab-operations-backup'], timeout=960)
        s=latest.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
        data = latest.read_bytes(); assert data != old
        report = json.loads(data)
        assert report['restore_tables'] == count and report['main_mfa_after_restore'] == 'valid'
        return {'generation':report['generation'],'restore_tables':count}

    def health(self, origin):
        for _ in range(30):
            try:
                request = urllib.request.Request('http://127.0.0.1:4310/health',headers={'Host':urlparse(origin).netloc})
                with urllib.request.urlopen(request,timeout=3) as r:
                    if r.status == 200: return
            except Exception:
                pass
            time.sleep(1)
        raise RuntimeError('web_readiness_timeout')

    def activate(self):
        assert CURRENT.is_symlink() and CURRENT.lstat().st_uid == 0 and CURRENT.resolve() == self.base
        proof = verify_release(self.base,self.manifest['base_proof_sha256'])
        for name,digest in self.manifest['dependencies'].items(): assert sha((self.base/name).read_bytes()) == digest
        # Helper must be traversable by the app user; its directory remains root-controlled.
        self.state.chmod(0o755)
        helper = self.state/'invitations-guard.mjs'
        helper.write_bytes(self.payload['deploy/invitations-guard.mjs']); helper.chmod(0o644)
        state = self.guard(self.base,'inspect'); assert state['schema'] == 22 and state['ready'], 'quiet_window_unavailable'
        self.active = [u for u in APPS if self.active_unit(u)]
        assert all(u in self.active for u in APPS[:3])
        self.timers = [u for u in TIMERS if self.active_unit(u)]
        self.step = 'pre_migration_backup'; print('Memverifikasi backup produksi sebelum migrasi.',flush=True)
        before_backup = self.backup(55)
        assert self.guard(self.base,'inspect')['ready'], 'quiet_window_unavailable'
        self.clone(self.new,proof,self.payload)
        compatible = {n:b for n,b in self.payload.items() if not n.startswith(('dist/client/','apps/web/client/'))}
        self.clone(self.rollback,proof,compatible,keep_assets=True)
        self.step = 'drain_maintenance'
        for unit in self.timers:self.run(['systemctl','stop',unit])
        for _ in range(90):
            if not any(self.active_unit(u) for u in ['sosiolab-threads-maintenance','sosiolab-operations-backup','sosiolab-operations-check']): break
            time.sleep(2)
        else: raise RuntimeError('maintenance_still_active')
        assert CURRENT.resolve()==self.base
        verify_release(self.base,self.manifest['base_proof_sha256'])
        assert self.guard(self.base,'inspect')['ready'], 'quiet_window_unavailable'
        self.step = 'stop_apps'; self.stopped = True
        for unit in self.active:self.run(['systemctl','stop',unit],timeout=360)
        assert self.guard(self.base,'inspect')['ready'], 'inflight_after_stop'
        before = self.guard(self.base,'snapshot')
        assert CURRENT.resolve()==self.base
        self.step = 'migrate023'; print('Memasang schema023 dan rilis undangan; konten serta jadwal dipertahankan.',flush=True)
        self.switch(self.rollback); self.switched = True
        assert self.guard(self.new,'migrate')['schema'] == 23; self.migrated = True
        after = self.guard(self.new,'snapshot'); assert before['immutable_sha256'] == after['immutable_sha256'], 'existing_data_changed'
        assert self.guard(self.new,'ready')['auth_ready']
        self.switch(self.new)
        for unit in self.active:self.run(['systemctl','start',unit],timeout=180)
        self.stopped = False
        self.health(state['origin'])
        for unit in self.timers:self.run(['systemctl','start',unit])
        self.step = 'post_migration_backup'; fresh = self.backup(57)
        self.run(['systemctl','start','sosiolab-operations-check'],timeout=180)
        assert all(self.active_unit(u) for u in self.active)
        verify_release(self.new); verify_release(self.rollback)
        self.report({'completed':True,'release':str(self.new),'schema':23,'backup_before':before_backup,'backup_after':fresh,'existing_data_unchanged_at_cutover':True,'running_units':self.active,'offsite_pending':True})
        print('Rilis undangan aktif. Minta agen memverifikasi endpoint publik dan hasil backup/offsite.',flush=True)

    def report(self, value):
        path=self.state/'report.json'; path.write_text(json.dumps(value,indent=2)); path.chmod(0o640)
        # Owner can read the safe report, never the private command log.
        import pwd
        os.chown(path,0,pwd.getpwnam('moni').pw_gid)
        os.fchmod(self.log.fileno(),0o600)

    def recover(self):
        assert CURRENT.resolve() in [self.base,self.new,self.rollback], 'concurrent_release_change'
        if self.stopped or self.switched:
            for unit in self.active: self.run(['systemctl','stop',unit],timeout=360)
            # Even after schema023 committed, the compatibility release supports MFA/multiowner.
            self.switch(self.rollback if self.switched else self.base)
            for unit in self.active:self.run(['systemctl','start',unit],timeout=180)
        for unit in self.timers:self.run(['systemctl','start',unit])
        return {'release':str(CURRENT.resolve()),'schema_not_downgraded':True,'database_not_restored':True}


def main():
    assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
    os.umask(0o077)
    archive,digest=sys.argv[1:]
    assert len(digest)==64 and all(c in '0123456789abcdef' for c in digest)
    lock=os.open('/var/lib/sosiolab/invitations-release.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    s=os.fstat(lock);assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o600
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    common=os.open('/var/lib/sosiolab/operations/scheduled-release.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    s=os.fstat(common);assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o600
    fcntl.flock(common,fcntl.LOCK_EX|fcntl.LOCK_NB)
    release=Release(pathlib.Path(archive),digest)
    def interrupted(_signum,_frame):raise InterruptedError('owner_terminal_interrupted')
    for sig in [signal.SIGINT,signal.SIGTERM,signal.SIGHUP]:signal.signal(sig,interrupted)
    try:release.activate()
    except BaseException:
        for sig in [signal.SIGINT,signal.SIGTERM,signal.SIGHUP]:signal.signal(sig,signal.SIG_IGN)
        try:recovery=release.recover()
        except BaseException:recovery={'unconfirmed':True}
        release.report({'completed':False,'step':release.step,'recovery':recovery,'do_not_retry':True})
        print('Pemasangan belum terkonfirmasi. Jangan ulang helper; minta agen memeriksa laporan aman.',flush=True)
        raise SystemExit(1)


if __name__=='__main__':main()
