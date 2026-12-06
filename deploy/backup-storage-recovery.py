"""One owner-approved cleanup of proven temporary copies, then an operations-only release."""
import fcntl
import hashlib
import importlib.util
import json
import os
import pathlib
import shutil
import stat
import subprocess
import sys
import tarfile

ROOT=pathlib.Path('/var/lib/sosiolab')
CURRENT=pathlib.Path('/opt/sosiolab/current')
RELEASES=pathlib.Path('/opt/sosiolab/releases')
UNITS=['sosiolab-web','sosiolab-threads-worker','sosiolab-instagram-routine-worker','sosiolab-facebook-worker']
sha=lambda b:hashlib.sha256(b).hexdigest()


def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value


def lock(path):
    fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);s=os.fstat(fd)
    assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o600
    fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);return fd


class Recovery:
    def __init__(self,archive,digest):
        self.digest=digest;self.admin=pathlib.Path(__file__).parent
        self.storage=module('storage',self.admin/'backup-storage.py')
        self.verifier=module('release_verify',self.admin/'invitations-release.py')
        assert self.storage.sha_file(archive)==digest
        with tarfile.open(archive,'r:gz') as tar:
            members=tar.getmembers();assert len(members)==3 and all(m.isfile() and m.size<200000 for m in members)
            assert {m.name for m in members}=={'manifest.json','deploy/backup-operations.sh','deploy/backup-storage.py'}
            self.manifest=json.load(tar.extractfile('manifest.json'));assert self.manifest['kind']=='backup-storage-recovery-v1'
            assert set(self.manifest['files'])=={'deploy/backup-operations.sh','deploy/backup-storage.py'}
            self.payload={n:tar.extractfile(n).read() for n in self.manifest['files']}
            assert all(sha(b)==self.manifest['files'][n] for n,b in self.payload.items())
        assert sha((self.admin/'backup-storage.py').read_bytes())==self.manifest['files']['deploy/backup-storage.py']
        self.base=pathlib.Path(self.manifest['base']);self.new=RELEASES/('20261206-backup-stream-'+digest[:16])
        self.report_path=ROOT/'operations'/('storage-recovery-'+digest[:16]+'.json')
        assert not self.report_path.exists() and not self.report_path.is_symlink(),'inspect_existing_outcome'
        self.step='verify';self.switched=False

    def pids(self):
        result={}
        for unit in UNITS:
            r=subprocess.run(['systemctl','show',unit,'-p','MainPID','--value'],capture_output=True,text=True,timeout=10)
            assert r.returncode==0 and r.stdout.strip().isdigit() and int(r.stdout.strip())>0
            result[unit]=int(r.stdout.strip())
        return result

    def report(self,value):
        import grp
        self.storage.write_json(self.report_path,value,grp.getgrnam('moni').gr_gid)

    def clone(self,proof):
        assert self.new.parent==RELEASES and not self.new.exists() and not self.new.is_symlink()
        self.new.mkdir(mode=0o755);self.new.chmod(0o755);files={}
        for name in proof:
            out=self.new.joinpath(*self.verifier.safe_name(name).parts);out.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(self.base/name,out);out.chmod(0o644);files[name]=sha(out.read_bytes())
        for name,data in self.payload.items():
            out=self.new/name;out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(data);out.chmod(0o644);files[name]=sha(data)
        for path in self.new.rglob('*'):
            if path.is_dir() and not path.is_symlink():path.chmod(0o755)
        (self.new/'node_modules').symlink_to(self.base/'node_modules',target_is_directory=True)
        p=self.new/'release-proof.json';p.write_text(json.dumps(files,sort_keys=True));p.chmod(0o644)
        self.verifier.verify_release(self.new)

    def run(self):
        assert CURRENT.is_symlink() and CURRENT.lstat().st_uid==0 and CURRENT.resolve()==self.base
        proof=self.verifier.verify_release(self.base,self.manifest['base_proof_sha256'])
        audit_path=ROOT/'operations/invitations-disk-audit.json';s=audit_path.lstat()
        assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022 and sha(audit_path.read_bytes())==self.manifest['audit_sha256']
        audit=json.loads(audit_path.read_text());assert audit['current']==str(self.base)
        initial=self.pids();backup_lock=lock(str(ROOT/'private/operations-backup.lock'))
        self.step='validate_temporary_copies';print('Memverifikasi setiap salinan sementara. Media, DB dan backup valid dipertahankan.',flush=True)
        plan=self.storage.cleanup_plan(audit)
        assert 0<plan['planned_bytes']<=26*1024**3,'cleanup_scope_invalid'
        assert all(item['reason'] in ['published_byte_identical_cache','data_cache_with_complete_plaintext_retained','failed_snapshot_media_identical_to_primary'] for item in plan['items'])
        safe={'planned_bytes':plan['planned_bytes'],'targets':len(plan['items']),'retained_complete_plaintext':plan['retained_complete_plaintext'],'canonical_backup_generations_removed':0,'unique_vault_archives_removed':0,'old_database_dumps_removed':0}
        self.report({'completed':False,'step':'validated_cleanup_plan',**safe})
        private_plan=ROOT/'private'/('storage-recovery-'+self.digest[:16]+'.plan.json')
        fd=os.open(private_plan,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'w') as stream:json.dump(plan,stream)
        assert CURRENT.resolve()==self.base
        self.step='cleanup_verified_temporary_copies';print('Membersihkan hanya target yang lolos pemeriksaan duplikat.',flush=True)
        self.storage.apply_cleanup(plan)
        self.step='prepare_operations_release';self.clone(proof)
        assert CURRENT.resolve()==self.base
        link=CURRENT.with_name('current-storage-next');assert not link.exists() and not link.is_symlink()
        link.symlink_to(self.new,target_is_directory=True);link.replace(CURRENT);self.switched=True
        assert self.pids()==initial,'application_process_changed'
        os.close(backup_lock)
        self.step='verify_capacity';space=self.storage.capacity()
        self.step='fresh_backup';print('Perbaikan operasi aktif tanpa restart aplikasi. Membuat backup baru dan memeriksa restore scratch.',flush=True)
        latest=ROOT/'operations-backups/latest.json';before=latest.read_bytes()
        result=subprocess.run(['systemctl','start','sosiolab-operations-backup'],capture_output=True,timeout=960)
        assert result.returncode==0,'backup_unconfirmed'
        regular=self.storage.regular(latest);assert regular.st_uid==0 and not regular.st_mode&0o022
        data=latest.read_bytes();assert data!=before
        report=json.loads(data);assert report['restore_tables']==55 and report['schema']=='022_resumable_video_upload.sql' and report['main_mfa_after_restore']=='valid'
        self.step='operations_check';result=subprocess.run(['systemctl','start','sosiolab-operations-check'],capture_output=True,timeout=180);assert result.returncode==0
        assert self.pids()==initial;self.verifier.verify_release(self.new)
        f=os.statvfs(ROOT)
        self.report({'completed':True,'release':str(self.new),'backup_generation':report['generation'],'schema':22,'restore_tables':55,'mfa_valid':True,'application_pids_unchanged':True,'available_bytes':f.f_bavail*f.f_frsize,'capacity_before_backup':space,'offsite_pending':True,**safe})
        print('Pemulihan ruang dan backup selesai. Aplikasi tidak direstart dan tidak ada migrasi. Minta agen memverifikasi laporan, offsite dan paket undangan baru.',flush=True)


def main():
    assert os.geteuid()==0 and os.environ.get('SUDO_USER')=='moni' and os.isatty(0)
    os.umask(0o077);archive,digest=sys.argv[1:]
    assert len(digest)==64 and all(c in '0123456789abcdef' for c in digest)
    common=lock(str(ROOT/'operations/scheduled-release.lock'))
    recovery=Recovery(pathlib.Path(archive),digest)
    try:recovery.run()
    except BaseException:
        recovery.report({'completed':False,'step':recovery.step,'release':str(CURRENT.resolve()),'operations_fix_switched':recovery.switched,'database_migrated':False,'do_not_retry':True})
        print('Pemulihan belum terkonfirmasi. Jangan ulang helper; minta agen membaca laporan aman. Tidak ada migrasi dijalankan.',flush=True);raise SystemExit(1)
    finally:os.close(common)


if __name__=='__main__':main()
