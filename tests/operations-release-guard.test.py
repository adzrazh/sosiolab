"""No services or production data; verify trust checks for arbitrary release names."""
import hashlib
import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('operations_release',pathlib.Path(sys.argv.pop(1)).resolve())
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class GuardFixture(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);self.root=pathlib.Path(temp.name)
        self.releases=self.root/'releases';self.releases.mkdir(mode=0o755)
        self.release=self.releases/'any-future-release020';self.release.mkdir(mode=0o755)
        self.current=self.root/'current';self.current.symlink_to(self.release)
        (self.release/'deploy').mkdir(mode=0o755)
        self.files={'deploy/backup-operations.sh':b'fixture backup','deploy/check-operations.sh':b'fixture check','deploy/verify-operations-release.py':pathlib.Path(m.__file__).read_bytes(),'apps/web/server/app.ts':b'fixture web'}
        for n,data in self.files.items():
            p=self.release/n;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data);p.chmod(0o644)
            for parent in p.parents:
                if parent==self.releases:break
                parent.chmod(0o755)
        self.proof=self.release/'release-proof.json';self.proof.write_text(json.dumps({n:hashlib.sha256(d).hexdigest() for n,d in self.files.items()}));self.proof.chmod(0o644)
        real_stat=pathlib.Path.stat
        def owned(p,*args,**kwargs):
            v=real_stat(p,*args,**kwargs)
            if self.root==p or self.root in p.parents:
                fields=list(v);fields[4]=0;return os.stat_result(fields)
            return v
        p=patch.object(pathlib.Path,'stat',owned);p.start();self.addCleanup(p.stop)
        p=patch.object(os,'geteuid',return_value=0);p.start();self.addCleanup(p.stop)
    def verify(self):return m.verify(str(self.release/'deploy/backup-operations.sh'),self.current,self.releases)
    def test_future_release_names_work_without_editing_operation_scripts(self):self.assertEqual(self.verify(),self.release)
    def test_wrong_script_rejected(self):
        with self.assertRaises(AssertionError):m.verify(str(self.release/'apps/web/server/app.ts'),self.current,self.releases)
    def test_changed_business_source_rejected(self):
        (self.release/'apps/web/server/app.ts').write_text('tampered')
        with self.assertRaises(AssertionError):self.verify()
    def test_group_writable_release_rejected(self):
        self.release.chmod(0o775)
        with self.assertRaises(AssertionError):self.verify()
    def test_symlink_source_rejected(self):
        p=self.release/'apps/web/server/app.ts';p.unlink();p.symlink_to(self.release/'deploy/check-operations.sh')
        with self.assertRaises(AssertionError):self.verify()
    def test_release_outside_trusted_parent_rejected(self):
        self.current.unlink();self.current.symlink_to(self.root)
        with self.assertRaises(AssertionError):self.verify()
    def test_required_helper_missing_rejected(self):
        v=json.loads(self.proof.read_text());del v['deploy/verify-operations-release.py'];self.proof.write_text(json.dumps(v))
        with self.assertRaises(AssertionError):self.verify()
    def test_non_root_invocation_rejected(self):
        with patch.object(os,'geteuid',return_value=1001):
            with self.assertRaises(AssertionError):self.verify()
unittest.main()
