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

if sys.platform=='win32':
    sys.modules.setdefault('grp',types.SimpleNamespace())
    sys.modules.setdefault('fcntl',types.SimpleNamespace())
DEPLOY=pathlib.Path(__file__).resolve().parents[1]/'deploy'
spec=importlib.util.spec_from_file_location('storage_recovery',DEPLOY/'backup-storage-recovery.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class RecoveryBoundary(unittest.TestCase):
    def package(self,changed_helper=False,extra=False):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);archive=pathlib.Path(temp.name)/'candidate.tar.gz'
        files={'deploy/backup-storage.py':(DEPLOY/'backup-storage.py').read_bytes(),'deploy/backup-operations.sh':b'#!/bin/bash\nset -euo pipefail\n'}
        if changed_helper:files['deploy/backup-storage.py']=b'changed helper'
        manifest={'kind':'backup-storage-recovery-v1','base':'/opt/sosiolab/releases/fixture','files':{n:hashlib.sha256(b).hexdigest() for n,b in files.items()}}
        if extra:manifest['files']['manifest.json']='0'*64
        with tarfile.open(archive,'w:gz') as tar:
            for name,data in [('manifest.json',json.dumps(manifest).encode()),*files.items()]:
                item=tarfile.TarInfo(name);item.size=len(data);tar.addfile(item,io.BytesIO(data))
        return archive,hashlib.sha256(archive.read_bytes()).hexdigest()

    def test_valid_package_remains_operations_only(self):
        p,h=self.package();r=m.Recovery(p,h)
        self.assertEqual(set(r.payload),{'deploy/backup-storage.py','deploy/backup-operations.sh'})
        self.assertFalse(r.switched)

    def test_wrong_hash_or_helper_cannot_be_used(self):
        p,h=self.package()
        with self.assertRaises(AssertionError):m.Recovery(p,'0'*64)
        p,h=self.package(changed_helper=True)
        with self.assertRaises(AssertionError):m.Recovery(p,h)

    def test_extra_manifest_scope_is_rejected(self):
        p,h=self.package(extra=True)
        with self.assertRaises(AssertionError):m.Recovery(p,h)


if __name__=='__main__':unittest.main()
