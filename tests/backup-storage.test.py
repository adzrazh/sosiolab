"""Real fixture archives, no service/DB/root access; prevent large read_bytes regression."""
import hashlib
import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

if sys.platform=='win32':sys.modules.setdefault('grp',types.SimpleNamespace())
spec=importlib.util.spec_from_file_location('backup_storage',pathlib.Path(__file__).resolve().parents[1]/'deploy/backup-storage.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class BackupStorage(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup);self.root=pathlib.Path(temp.name).resolve()
        self.private=self.root/'private';self.published=self.root/'published';self.backups=self.root/'backups';self.scratch=self.root/'scratch'/'media'
        for p in [self.private,self.published,self.backups,self.scratch]:p.mkdir(parents=True)
        self.base='sosiolab-2026-12-06T01-00-00-123-'
        self.manifest={'version':2,'media_directory':self.base+'.media','assets':[]}
        (self.private/'summary.json').write_text(json.dumps({'manifest':self.base+'.manifest.json','main_mfa_after_restore':'valid','restore_tables':55}))
        (self.backups/(self.base+'.dump')).write_bytes(b'PGDMP-fixture')
        (self.backups/(self.base+'.manifest.json')).write_text(json.dumps(self.manifest))
        (self.backups/(self.base+'.media')).mkdir()
        for kind in ['data','vault']:(self.private/f'sosiolab-{kind}-20261206.tar.age').write_bytes((kind.encode()+b'-')*600000)
        for name in ['chown','fchown']+(['fchmod'] if os.name=='nt' else []):
            p=patch.object(m.os,name,create=True);p.start();self.addCleanup(p.stop)

    def test_publication_streams_and_moves_archives_without_retaining_copies(self):
        expected={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in self.private.glob('*.tar.age')}
        with patch.object(pathlib.Path,'read_bytes',side_effect=AssertionError('whole-file read forbidden')):
            result=m.publish(self.private,'20261206T010000Z',self.base,False,False,published=self.published,backups=self.backups,gid=0)
        self.assertTrue(result['atomic_move']);self.assertEqual(list(self.private.glob('*.tar.age')),[])
        report=json.loads((self.published/'latest.json').read_text());self.assertEqual(report['encrypted_files'],expected)
        for name,digest in expected.items():self.assertEqual(m.sha_file(self.published/'20261206T010000Z'/name),digest)
        if os.name!='nt':
            self.assertEqual((self.published/'20261206T010000Z').stat().st_mode&0o777,0o750)
            self.assertEqual((self.published/'latest.json').stat().st_mode&0o777,0o640)
        self.assertFalse((self.backups/(self.base+'.media')).exists())

    def test_report_not_published_if_either_archive_is_missing(self):
        (self.private/'sosiolab-vault-20261206.tar.age').unlink()
        with self.assertRaises(AssertionError):m.publish(self.private,'20261206T010000Z',self.base,False,False,published=self.published,backups=self.backups,gid=0)
        self.assertFalse((self.published/'latest.json').exists());self.assertTrue((self.backups/(self.base+'.dump')).exists())

    def test_scratch_only_removed_after_all_assets_match_and_canonical_backup_retained(self):
        source=self.backups/(self.base+'.media')/'workspace'/'asset.bin';source.parent.mkdir();source.write_bytes(b'fixture')
        target=self.scratch/'workspace'/'asset.bin';target.parent.mkdir();target.write_bytes(b'fixture')
        self.manifest['assets']=[{'storage_key':'workspace/asset.bin','bytes':'7','checksum':hashlib.sha256(b'fixture').hexdigest()}]
        (self.backups/(self.base+'.manifest.json')).write_text(json.dumps(self.manifest))
        result=m.clear_verified_scratch(self.private,backups=self.backups,scratch=self.scratch)
        self.assertEqual(result['scratch_bytes_released'],7);self.assertFalse(target.exists());self.assertEqual(source.read_bytes(),b'fixture')

    def test_bad_scratch_hash_prevents_any_deletion(self):
        source=self.backups/(self.base+'.media')/'asset.bin';source.write_bytes(b'good')
        target=self.scratch/'asset.bin';target.write_bytes(b'bad')
        self.manifest['assets']=[{'storage_key':'asset.bin','bytes':4,'checksum':hashlib.sha256(b'good').hexdigest()}]
        (self.backups/(self.base+'.manifest.json')).write_text(json.dumps(self.manifest))
        with self.assertRaises(AssertionError):m.clear_verified_scratch(self.private,backups=self.backups,scratch=self.scratch)
        self.assertTrue(target.exists());self.assertTrue(source.exists())

    def test_capacity_fails_before_creating_backup_data(self):
        media=self.root/'media';media.mkdir();(media/'asset').write_bytes(b'fixture')
        with patch.object(m.os,'statvfs',create=True,return_value=types.SimpleNamespace(f_bavail=1,f_frsize=4096)):
            with self.assertRaisesRegex(AssertionError,'insufficient_backup_workspace'):m.capacity(media,self.backups)
        self.assertEqual((media/'asset').read_bytes(),b'fixture')

    def test_cleanup_retains_primary_media_complete_snapshots_and_unique_vault(self):
        media=self.root/'primary';media.mkdir();(media/'asset.bin').write_bytes(b'fixture')
        copied=self.backups/(self.base+'.media')/'asset.bin';copied.write_bytes(b'fixture')
        self.manifest.update(database_file=self.base+'.dump',tables={'table':'a'*64},assets=[{'storage_key':'asset.bin','bytes':7,'checksum':hashlib.sha256(b'fixture').hexdigest()}])
        (self.backups/(self.base+'.manifest.json')).write_text(json.dumps(self.manifest))
        run=self.private/'run.ABC123';run.mkdir();(run/'summary.json').write_text(json.dumps({'manifest':self.base+'.manifest.json','restore_tables':1,'main_mfa_after_restore':'valid'}))
        data=run/'sosiolab-data-20261206.tar.age';data.write_bytes(b'unpublished-encrypted-data')
        vault=run/'sosiolab-vault-20261206.tar.age';vault.write_bytes(b'unique-older-vault')
        failed='sosiolab-2026-12-05T19-00-00-000-';partial=self.backups/(failed+'.media');partial.mkdir();(partial/'asset.bin').write_bytes(b'fixture')
        dump=self.backups/(failed+'.dump');dump.write_bytes(b'PGDMP-partial-fixture')
        audit={'application_read_only':True,'deletions_performed':0,'plaintext_generations':[{'generation':failed,'has_manifest':False,'dump_bytes':dump.stat().st_size}]}
        plan=m.cleanup_plan(audit,backups=self.backups,private=self.private,published=self.published,media=media)
        self.assertEqual(len(plan['items']),2)
        m.apply_cleanup(plan,backups=self.backups,private=self.private)
        self.assertFalse(data.exists());self.assertTrue(vault.exists());self.assertFalse(partial.exists());self.assertTrue(dump.exists())
        self.assertEqual(copied.read_bytes(),b'fixture');self.assertTrue((self.backups/(self.base+'.manifest.json')).exists());self.assertEqual((media/'asset.bin').read_bytes(),b'fixture')

    def test_cleanup_refuses_if_retained_copy_changes(self):
        media=self.root/'primary';media.mkdir()
        run=self.private/'run.ABC123';run.mkdir()
        archive=run/'sosiolab-data-20261206.tar.age';archive.write_bytes(b'identical')
        published=self.published/'20261206T010000Z';published.mkdir();target=published/archive.name;target.write_bytes(b'identical')
        (published/'backup-report.json').write_text(json.dumps({'generation':published.name,'main_mfa_after_restore':'valid','encrypted_files':{archive.name:hashlib.sha256(b'identical').hexdigest()}}))
        plan=m.cleanup_plan({'application_read_only':True,'deletions_performed':0,'plaintext_generations':[]},backups=self.backups,private=self.private,published=self.published,media=media)
        target.write_bytes(b'changed-canonical')
        with self.assertRaises(AssertionError):m.apply_cleanup(plan,backups=self.backups,private=self.private)
        self.assertTrue(archive.exists())


if __name__=='__main__':unittest.main()
