"""Exact UI package in private Linux temp paths; DB/systemd/HTTP and root identity mocked."""
import importlib.util
import json
import os
import pathlib
import pwd
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

PACKAGE = pathlib.Path(sys.argv.pop(1)).resolve()
CONFIG = json.loads((PACKAGE / 'owner.json').read_text())
spec = importlib.util.spec_from_file_location('video_ui_release', PACKAGE / 'content-ops-release.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
c = m.core


class VideoFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='sosiolab-video-ui-test-'); self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.dirs = {n: self.root / n for n in ['ops','units','proc','nginx','backups','releases','stage','admin']}
        for p in self.dirs.values():
            p.mkdir(); p.chmod(0o755)
        self.dirs['stage'].chmod(0o700)
        self.env = self.root / 'fixture.env'; self.env.write_text('fixture only'); self.env.chmod(0o600)
        self.current = self.dirs['releases'] / 'current'; self.current.symlink_to(m.BASE)
        self.new = self.dirs['releases'] / 'new'
        self.rb=self.dirs['releases']/'compat'
        self.calls, self.immutable, self.fail_public, self.mutate_on_stop, self.fail_receipt, self.fail_start = [], 'unchanged', False, False, False, False
        self.pids = {'sosiolab-postgres':'200','nginx':'201','pm2-moni':'202','sosiolab-web':'300','sosiolab-threads-worker':'301','sosiolab-instagram-routine-worker':'302'}
        for pid, parent in [('200','1'),('201','1'),('202','1'),('203','202'),('300','1'),('301','1'),('302','1'),('304','1')]:
            p=self.dirs['proc']/pid; p.mkdir(); fields=['S',parent]+['0']*17+['12345']; (p/'stat').write_text(pid+' (fixture) '+' '.join(fields)); (p/'environ').write_bytes(b'SOSIOLAB_AUTOMATIC_SCHEDULING=true\0')
        values={'NEW':self.new,'RB':self.rb,'CURRENT':self.current,'OPS':self.dirs['ops'],'SYSTEMD':self.dirs['units'],'PROC':self.dirs['proc'],'NGINX':self.dirs['nginx'],'ENV':self.env,'BACKUPS':self.dirs['backups']}
        for n,v in values.items():
            p=patch.object(c,n,v); p.start(); self.addCleanup(p.stop)
        p=patch.object(m,'NEW',self.new);p.start();self.addCleanup(p.stop)
        p=patch.object(m,'RB',self.rb);p.start();self.addCleanup(p.stop)
        for unit in c.FLAG_UNITS:
            p=c.Release.flag_path(unit); p.parent.mkdir(); p.write_bytes(c.FLAG); p.chmod(0o644)
        (self.dirs['nginx']/'other.conf').write_text('unchanged')
        (self.dirs['units']/'other.service').write_text('unchanged')
        for n in m.HELPERS:
            shutil.copyfile(PACKAGE/n,self.dirs['admin']/n); (self.dirs['admin']/n).chmod(0o644)
        shutil.copyfile(PACKAGE/'candidate.tar.gz',self.dirs['stage']/'candidate.tar.gz')
        self.backup={'generation':'fixture20','schema':'020_owner_scheduled_publishing.sql','restore_tables':55,'main_mfa_after_restore':'valid','instagram_secret_included':True,'facebook_secret_included':True}
        (self.dirs['backups']/'latest.json').write_text(json.dumps(self.backup))
        real_stat=pathlib.Path.stat; service_uid=pwd.getpwnam('sosiolab').pw_uid
        def fake_stat(p,*args,**kwargs):
            value=real_stat(p,*args,**kwargs)
            if p==self.root or self.root in p.parents:
                fields=list(value);fields[4]=service_uid if p==self.env else 0;return os.stat_result(fields)
            return value
        p=patch.object(pathlib.Path,'stat',fake_stat);p.start();self.addCleanup(p.stop)
        p=patch('os.fchown');p.start();self.addCleanup(p.stop)
        old=os.umask(0o077);self.addCleanup(lambda:os.umask(old))
        self.release=m.ContentRelease(self.dirs['admin'],self.dirs['stage'],CONFIG['archive_sha256']);self.addCleanup(self.release.log.close)
        self.release.run=self.run_command;self.release.guard=self.guard;self.release.receipt=self.receipt
        def verify_candidate(root):
            subprocess.run(['/bin/bash','-n',str(root/'deploy/backup-operations.sh')],check=True,capture_output=True)
            subprocess.run(['/bin/bash','-n',str(root/'deploy/check-operations.sh')],check=True,capture_output=True)
            import runpy
            link=self.root/'candidate-current';link.symlink_to(root)
            try:
                with patch.object(os,'geteuid',return_value=0):
                    guard=runpy.run_path(str(root/'deploy/verify-operations-release.py'))['verify']
                    for name in ['backup-operations.sh','check-operations.sh']:guard(str(root/'deploy'/name),link,root.parent)
            finally:link.unlink()
        self.release.verify_operations_candidate=verify_candidate
        self.calls=[];self.fail_backup=False

    def guard(self,root,mode,arg=None):
        self.assertEqual(mode,'snapshot')
        return {'schema':20,'immutable_sha256':self.immutable,'deliveries':200,'attempts':10}

    def receipt(self,root,expected):
        self.assertEqual(root,self.rb);self.assertEqual(expected['generation'],'fixture20')
        if self.fail_receipt:
            raise AssertionError('fixture no receipt')

    def run_command(self,args,cwd=None,capture=False,timeout=180):
        self.calls.append(args)
        if args[0]=='systemctl':
            if args[1:4]==['show','-p','MainPID']:
                return self.pids[args[-1]].encode()
            if args==['systemctl','start','sosiolab-operations-backup']:
                if self.fail_backup:raise RuntimeError('fixture backup failure')
                import datetime
                self.backup={**self.backup,'generation':'freshfixture20','created_at':datetime.datetime.now(datetime.timezone.utc).isoformat()}
                (self.dirs['backups']/'latest.json').write_text(json.dumps(self.backup));return b''
            self.assertIn(args[1],['stop','start']);self.assertEqual(args[2:],['sosiolab-web'])
            if args[1]=='stop' and self.mutate_on_stop:
                self.immutable='owner changed a control'
            if args[1]=='start':
                if self.fail_start:
                    self.fail_start=False;raise RuntimeError('fixture start failure')
                self.pids['sosiolab-web']='304'
            return b''
        if args[:4]==['/usr/sbin/runuser','-u','sosiolab','--']:
            subprocess.run(args[4:],cwd=cwd,check=True,capture_output=True,timeout=60);return b''
        if args[0] in ['/bin/bash','/usr/bin/python3']:
            subprocess.run(args,check=True,capture_output=True);return b''
        if args[:2]==[c.NODE,'--check']:
            subprocess.run(args,check=True,capture_output=True);return b''
        if args==[c.NODE,str(self.dirs['admin']/'video-ui-public-check.mjs')]:
            if self.fail_public:
                raise RuntimeError('fixture public failure')
            (self.dirs['proc']/'304'/'environ').write_bytes(b'SOSIOLAB_AUTOMATIC_SCHEDULING=true\0')
            return json.dumps({'assets':32,'health':True,'startup':{'ready':True,'attempts':3}}).encode()
        self.fail('unexpected command')

    def test_exact_package_changes_only_ui_and_restarts_only_web(self):
        self.release.activate();self.assertEqual(self.current.resolve(),self.new)
        report=json.loads((self.dirs['admin']/'report-activated.json').read_bytes())
        self.assertTrue(report['operations_guard_repaired']);self.assertTrue(report['fresh_offsite_pending']);self.assertEqual(report['fresh_backup_generation'],'freshfixture20')
        self.assertTrue(report['automatic_scheduling']);self.assertFalse(report['database_migrated']);self.assertTrue(report['worker_pids_unchanged'])
        self.assertEqual(self.pids['sosiolab-threads-worker'],'301');self.assertEqual(self.pids['sosiolab-instagram-routine-worker'],'302')
        self.assertEqual(self.new.stat().st_mode&0o777,0o755)
        base=self.release.proof(m.BASE);now=self.release.proof(self.new)
        changed={n for n,h in now.items() if base.get(n)!=h}
        self.assertTrue(m.SOURCE.issubset(changed));self.assertTrue(all(n in m.SOURCE or n.startswith('dist/client/') for n in changed))
        for unit in c.FLAG_UNITS:
            self.assertEqual(c.Release.flag_path(unit).read_bytes(),c.FLAG)

    def test_failed_public_check_rolls_back_only_web_preserving_automatic_mode(self):
        self.fail_public=True
        with self.assertRaises(RuntimeError):self.release.activate()
        self.assertTrue(self.release.recover()['automatic_scheduling_preserved']);self.assertEqual(self.current.resolve(),self.rb)

    def test_fresh_backup_failure_returns_to_guard_repaired_compatible_release(self):
        self.fail_backup=True
        with self.assertRaises(RuntimeError):self.release.activate()
        self.assertTrue(self.release.recover()['operations_repair_preserved']);self.assertEqual(self.current.resolve(),self.rb)

    def test_partial_web_start_failure_is_recovered(self):
        self.fail_start=True
        with self.assertRaises(RuntimeError):self.release.activate()
        self.release.recover();self.assertEqual(self.current.resolve(),self.rb)

    def test_owner_change_during_stop_aborts_without_overwriting_controls(self):
        self.mutate_on_stop=True
        with self.assertRaises(AssertionError):self.release.activate()
        self.release.recover();self.assertEqual(self.current.resolve(),self.rb);self.assertEqual(self.immutable,'owner changed a control')

    def test_missing_receipt_never_stops_web(self):
        self.fail_receipt=True
        with self.assertRaises(AssertionError):self.release.activate()
        self.assertFalse(any(a[:2]==['systemctl','stop'] for a in self.calls))

    def test_changed_automatic_flag_is_rejected(self):
        c.Release.flag_path(c.FLAG_UNITS[0]).write_text('changed')
        with self.assertRaises(AssertionError):self.release.activate()
        self.assertFalse(any(a[:2]==['systemctl','stop'] for a in self.calls))

    def test_corrupted_archive_is_rejected(self):
        (self.dirs['stage']/'candidate.tar.gz').write_bytes(b'wrong')
        with self.assertRaises(AssertionError):self.release.activate()
        self.assertEqual(self.current.resolve(),m.BASE)
        self.assertFalse(any(a[:2]==['systemctl','stop'] for a in self.calls))

    def test_http_readiness_precedes_process_environment_verification(self):
        (self.dirs['proc']/'304'/'environ').write_bytes(b'')
        self.release.activate();self.assertEqual(self.current.resolve(),self.new)

    def test_base_source_is_verified_before_any_web_stop(self):
        with patch.object(m,'BASE_PROOF','0'*64):
            with self.assertRaises(AssertionError):self.release.activate()
        self.assertFalse(any(a[:2]==['systemctl','stop'] for a in self.calls))

    def test_automatic_worker_restart_is_detected(self):
        self.release.save('host.json',self.release.host())
        self.pids['sosiolab-threads-worker']='304'
        with self.assertRaises(AssertionError):self.release.check_host()

    def test_completed_release_cannot_run_twice(self):
        self.release.activate()
        handles=[];original_open=open
        def tracked(*a,**kw):
            f=original_open(*a,**kw);handles.append(f);return f
        try:
            with patch('builtins.open',side_effect=tracked):
                with self.assertRaises(AssertionError):m.ContentRelease(self.dirs['admin'],self.dirs['stage'],CONFIG['archive_sha256'])
        finally:
            for f in handles:f.close()



unittest.main()
