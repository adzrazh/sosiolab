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
NEW = pathlib.Path('/opt/sosiolab/releases/20261109-content020')
RB = pathlib.Path('/opt/sosiolab/releases/20261109-operations020')
PREVIOUS_ADMIN = pathlib.Path('/opt/sosiolab/admin/simple-content-d2c0f75170a3')
PREVIOUS_HASH = 'd2c0f75170a337df2a30c5dd8695ff9c5dd5b16bf136ddbfd28c201f9eefda4a'
OPS_FILES = {'deploy/backup-operations.sh', 'deploy/check-operations.sh', 'deploy/verify-operations-release.py'}
BASE_PROOF = '33a16948eaf82a174057613f9e85b1dcaeb034d4fa697f79ca5d1b77d1c50253'
CORE_SHA = 'e3def34c57bed3a0cc0ee7f245cf99a19f62b35d78910d214a1658eb2e1731c7'
SOURCE = {'apps/web/client/ThreadsGuide.tsx', 'apps/web/client/Editorial.tsx', 'apps/web/client/InstagramPublishing.tsx', 'apps/web/client/ThreadsPublishing.tsx', 'apps/web/server/f2-routes.ts', 'packages/domain/publishing-calendar.ts', 'apps/web/client/ChannelWorkspace.tsx', 'apps/web/client/Calendar.tsx', 'apps/web/client/PostComposer.tsx', 'apps/web/client/InstagramConnections.tsx', 'apps/web/client/ContentActions.tsx', 'packages/domain/editorial.ts', 'apps/web/client/Dialog.tsx', 'apps/web/client/Panel.tsx'}
SOURCE |= OPS_FILES
HELPERS = ['content-ops-release.py', 'scheduled-release-base.py', 'scheduled-release-guard.mjs', 'release-public-check.mjs', 'video-ui-public-check.mjs']
base_file = pathlib.Path(__file__).with_name('scheduled-release-base.py')
assert hashlib.sha256(base_file.read_bytes()).hexdigest() == CORE_SHA
spec = importlib.util.spec_from_file_location('scheduled_release_base', base_file)
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)
# Only in-process constants change. The frozen original installer/files stay untouched.
core.BASE, core.NEW, core.RB = BASE, NEW, RB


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
            assert manifest['kind'] == 'content-ops-web-v1' and manifest['base'] == str(BASE)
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

    def classify_previous(self):
        p = PREVIOUS_ADMIN / 'report-failed.json'; st = p.lstat()
        assert stat.S_ISREG(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o640 and not p.is_symlink()
        assert json.loads(p.read_bytes()) == {'phase':'failed','archive_sha256':PREVIOUS_HASH,'completed':False,'step':'preflight','code':'unconfirmed','guard':None,'recovery':{'current':str(BASE),'automatic_scheduling_preserved':True,'no_migration_or_restore':True}}, 'previous_failure_mismatch'
        assert not (PREVIOUS_ADMIN / 'report-activated.json').exists()
        needle = 'case "$(readlink -f /opt/sosiolab/current)" in /opt/sosiolab/releases/20261030-workspace019|/opt/sosiolab/releases/20261108-scheduled020|/opt/sosiolab/releases/20261108-rollback019-compat020) ;; *) exit 1;; esac'
        for name in ['deploy/backup-operations.sh','deploy/check-operations.sh']:
            assert needle in (BASE/name).read_text(), 'previous_operations_guard_mismatch'
            # Reproduce ONLY the path condition; never execute backup or check here.
            import subprocess
            result = subprocess.run(['/bin/bash','-c',needle],capture_output=True,timeout=10)
            assert result.returncode == 1, 'previous_operations_rejection_not_reproduced'
        self.report('diagnosed', {'completed':True,'previous_archive_sha256':PREVIOUS_HASH,'category':'operations_release_allowlist_rejected_current','services_not_stopped':True})

    def verify_operations_candidate(self, root):
        link = self.state / 'guard-current'
        assert not link.exists() and not link.is_symlink()
        link.symlink_to(root, target_is_directory=True)
        try:
            for name in ['backup-operations.sh','check-operations.sh']:
                self.run(['/bin/bash','-n',str(root/'deploy'/name)])
                code = "import pathlib,runpy;v=runpy.run_path(" + repr(str(root/'deploy/verify-operations-release.py')) + ");v['verify'](" + repr(str(root/'deploy'/name)) + ",current=pathlib.Path(" + repr(str(link)) + "),releases=pathlib.Path(" + repr(str(root.parent)) + "))"
                self.run(['/usr/bin/python3','-c',code], timeout=30)
        finally:
            link.unlink()

    def activate(self):
        self.ops_switched = False
        self.step = 'current_source_and_previous_failure'
        assert core.CURRENT.resolve() == BASE and not NEW.exists() and not RB.exists()
        manifest, payload = self.artifact()
        self.classify_previous()
        self.step = 'read_only_snapshot'
        before = self.guard(BASE, 'snapshot'); assert before['schema'] == 20
        self.step = 'protected_host_snapshot'
        self.save('host.json', self.host()); self.save('baseline.json', before)
        backup = json.loads((core.BACKUPS / 'latest.json').read_bytes())
        assert backup['schema'] == '020_owner_scheduled_publishing.sql' and backup['restore_tables'] == 55 and backup['main_mfa_after_restore'] == 'valid'
        self.step = 'prepare_candidates'
        self.clone(RB, manifest['base_files'], {n:payload[n] for n in OPS_FILES})
        self.clone(NEW, manifest['base_files'], payload)
        for root in [RB,NEW]:
            self.verify_operations_candidate(root)
            self.run(['/usr/sbin/runuser','-u','sosiolab','--',core.NODE,'--import','tsx','--input-type=module','-e',"await import('./apps/web/server/app.ts'); await import('./packages/domain/editorial.ts'); await import('./packages/domain/publishing-calendar.ts');"],cwd=root,timeout=60)
            self.same(before,self.guard(root,'snapshot'))
        for n in payload:
            if n.endswith('.js'): self.run([core.NODE,'--check',str(core.safe(NEW,n))])
        self.check_host()
        self.step = 'repair_operations_without_service_restart'
        self.switch(RB); self.ops_switched = True
        self.step = 'verify_existing_signed_offsite_receipt'
        self.receipt(RB, backup)
        self.same(before,self.guard(RB,'snapshot')); self.check_host()
        self.step = 'web_cutover'; self.stopped = True
        self.run(['systemctl','stop','sosiolab-web'],timeout=120)
        self.same(before,self.guard(RB,'snapshot'))
        self.switch(NEW); self.switched = True
        self.run(['systemctl','start','sosiolab-web'],timeout=180); self.stopped = False
        self.step = 'public_readiness_and_assets'
        public=json.loads(self.run([core.NODE,str(self.admin/'video-ui-public-check.mjs')],cwd=NEW,capture=True,timeout=300))
        self.step = 'automatic_process_verification'
        pid=self.run(['systemctl','show','-p','MainPID','--value','sosiolab-web'],capture=True).decode().strip()
        assert int(pid)>0 and b'SOSIOLAB_AUTOMATIC_SCHEDULING=true' in (core.PROC/pid/'environ').read_bytes().split(b'\0'), 'automatic_process_flag_required'
        self.step = 'fresh_backup_restore55'
        fresh=self.backup(20)
        self.same(before,self.guard(NEW,'snapshot')); self.check_host()
        self.step = 'source_host_verification'
        self.proof(NEW); self.proof(RB); self.artifact()
        self.save('activated.json',{'completed':True})
        self.report('activated',{'completed':True,'schema':20,'automatic_scheduling':True,'current':str(NEW),'web_pid':pid,'worker_pids_unchanged':True,'content_controls_schedule_unchanged':True,'database_migrated':False,'operations_guard_repaired':True,'existing_offsite_generation_verified':backup['generation'],'fresh_backup_generation':fresh['generation'],'fresh_offsite_pending':True,'public':public,'immutable_sha256':before['immutable_sha256']})

    def recover(self):
        if self.stopped or self.switched:
            self.run(['systemctl','stop','sosiolab-web'],timeout=120)
            self.switch(RB)
            self.run(['systemctl','start','sosiolab-web'],timeout=180)
        if (self.state/'host.json').exists(): self.check_host()
        return {'current':str(core.CURRENT.resolve()),'automatic_scheduling_preserved':True,'operations_repair_preserved':getattr(self,'ops_switched',False),'no_migration_or_restore':True}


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
        print('Perbaikan operasi dan pengelolaan konten selesai. Backup baru siap disalin ke PC. Minta agen memverifikasi laporan.', flush=True)
    except Exception as error:
        for sig in [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]:
            signal.signal(sig, signal.SIG_IGN)
        try:
            recovery = release.recover()
        except Exception:
            recovery = {'unconfirmed': True}
        allowed = ['previous_failure_mismatch', 'previous_operations_guard_mismatch', 'previous_operations_rejection_not_reproduced', 'automatic_process_flag_required', 'protected_host_changed', 'content_or_controls_changed', 'inspect_existing_outcome']
        code = str(error) if str(error) in allowed else 'unconfirmed'
        import traceback
        frames = traceback.extract_tb(error.__traceback__)
        location = [{'file': pathlib.Path(f.filename).name, 'line': f.lineno, 'function': f.name} for f in frames if pathlib.Path(f.filename).name in ['content-ops-release.py','scheduled-release-base.py']]
        value = {'completed': False, 'step': release.step, 'code': code, 'exception_type':type(error).__name__, 'location':location, 'guard': getattr(release, 'guard_failure', None), 'recovery': recovery}
        release.save('failure.json', value); release.report('failed', value)
        print('Pembaruan belum terkonfirmasi. Jangan ulang helper; agen perlu membaca laporan aman.', flush=True)
        raise SystemExit(1)


if __name__ == '__main__':
    main()
