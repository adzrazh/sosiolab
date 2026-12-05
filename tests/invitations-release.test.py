"""Package boundary and code rollback tests; no server, sudo or DB access."""
import hashlib
import importlib.util
import io
import json
import pathlib
import sys
import tarfile
import tempfile
import types
import unittest

try:
    import fcntl
except ImportError:
    sys.modules['fcntl']=types.SimpleNamespace()
spec=importlib.util.spec_from_file_location('invitation_release',pathlib.Path(__file__).resolve().parents[1]/'deploy/invitations-release.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class PackageBoundary(unittest.TestCase):
    def package(self,mutate=None,member_type=None):
        files={f'apps/fixture{i}.ts':b'fixture' for i in range(10)}
        files['packages/database/migrations/023_invited_workspaces.sql']=b'SELECT 1;'
        files['dist/client/index.html']=b'<html>fixture</html>'
        manifest={'kind':'invited-workspaces-v1','files':{n:hashlib.sha256(b).hexdigest() for n,b in files.items()}}
        if mutate:mutate(files,manifest)
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);p=pathlib.Path(temp.name)/'package.tar.gz'
        with tarfile.open(p,'w:gz') as tar:
            for name,data in [('manifest.json',json.dumps(manifest).encode()),*[('payload/'+n,b) for n,b in files.items()]]:
                item=tarfile.TarInfo(name);item.size=len(data)
                if member_type and name.startswith('payload/apps/fixture0'):item.type=member_type;item.linkname='/etc/passwd';item.size=0;data=b''
                tar.addfile(item,io.BytesIO(data))
        return p,hashlib.sha256(p.read_bytes()).hexdigest()

    def test_exact_package_is_read_without_extraction(self):
        p,digest=self.package();manifest,payload=m.read_package(p,digest)
        self.assertEqual(len(payload),12);self.assertEqual(manifest['kind'],'invited-workspaces-v1')
        self.assertEqual(list(p.parent.iterdir()),[p])

    def test_archive_hash_and_member_type_are_required(self):
        p,digest=self.package()
        with self.assertRaises(AssertionError):m.read_package(p,'0'*64)
        p,digest=self.package(member_type=tarfile.SYMTYPE)
        with self.assertRaises(AssertionError):m.read_package(p,digest)

    def test_payload_hash_and_existing_migrations_cannot_be_changed(self):
        def bad_hash(files,manifest):files['apps/fixture0.ts']=b'changed'
        p,digest=self.package(bad_hash)
        with self.assertRaises(AssertionError):m.read_package(p,digest)
        def old_migration(files,manifest):
            name='packages/database/migrations/022_resumable_video_upload.sql';files[name]=b'changed';manifest['files'][name]=hashlib.sha256(files[name]).hexdigest()
        p,digest=self.package(old_migration)
        with self.assertRaises(AssertionError):m.read_package(p,digest)

    def test_path_traversal_is_rejected(self):
        for name in ['/etc/passwd','../outside','apps/../../outside']:
            with self.assertRaises(AssertionError):m.safe_name(name)

    def test_rollback_after_schema_commit_uses_multiowner_compatible_code_without_restore(self):
        r=m.Release.__new__(m.Release);r.stopped=False;r.switched=True;r.migrated=True
        r.base=pathlib.Path('/opt/sosiolab/releases/old');r.rollback=pathlib.Path('/opt/sosiolab/releases/compat')
        r.new=pathlib.Path('/opt/sosiolab/releases/new')
        r.active=['sosiolab-web','sosiolab-threads-worker'];r.timers=['sosiolab-operations-backup.timer']
        calls=[];r.run=lambda args,**kwargs:calls.append(args);r.switch=lambda p:calls.append(['switch',str(p)])
        from unittest.mock import patch
        with patch.object(pathlib.Path,'resolve',return_value=r.new):r.recover()
        self.assertIn(['switch',str(r.rollback)],calls)
        self.assertNotIn(['switch',str(r.base)],calls)
        self.assertFalse(any('pg_restore' in str(c) or 'DROP ' in str(c) for c in calls))
        self.assertEqual(calls[-1],['systemctl','start','sosiolab-operations-backup.timer'])


if __name__=='__main__':unittest.main()
