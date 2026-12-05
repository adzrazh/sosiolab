"""Execute the exact frozen sudo bootstrap in private temp paths with mocked identity/exec."""
import ast
import hashlib
import json
import os
import pathlib
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

PACKAGE = pathlib.Path(sys.argv.pop(1)).resolve()
CONFIG = json.loads((PACKAGE / 'owner.json').read_text())
prefix = 'sudo -- /usr/bin/python3 -c '
assert CONFIG['command'].startswith(prefix)
quoted = CONFIG['command'][len(prefix):]
CODE = quoted[1:-1].replace("'\\''", "'")
ast.parse(CODE)


class BootstrapFixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='sosiolab-scheduled-bootstrap-')
        self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.stage = self.root / 'stage'; self.stage.mkdir(mode=0o700)
        self.parent = self.root / 'admin'; self.parent.mkdir(); self.parent.chmod(0o755)
        self.admin = self.parent / 'owner'
        for name in CONFIG['files']:
            shutil.copyfile(PACKAGE / name, self.stage / name)
        shutil.copyfile(PACKAGE / 'candidate.tar.gz', self.stage / 'candidate.tar.gz')
        replacements = {CONFIG['stage']: str(self.stage), CONFIG['admin']: str(self.admin)}
        class Rewrite(ast.NodeTransformer):
            def visit_Constant(self, node):
                if isinstance(node.value, str) and node.value in replacements:
                    return ast.copy_location(ast.Constant(replacements[node.value]), node)
                return node
        self.tree = ast.fix_missing_locations(Rewrite().visit(ast.parse(CODE)))

    def run_bootstrap(self, extra=False):
        real_stat = pathlib.Path.stat
        def fake_stat(p, *args, **kwargs):
            s = real_stat(p, *args, **kwargs)
            if p == self.parent or self.parent in p.parents:
                fields = list(s); fields[4] = 0
                return os.stat_result(fields)
            return s
        mask = os.umask(0o077)
        try:
            with patch('os.geteuid', return_value=0), patch('os.isatty', return_value=True), patch.dict(os.environ, {'SUDO_USER': 'moni'}), patch.object(pathlib.Path, 'stat', fake_stat), patch.object(sys, 'argv', ['bootstrap'] + (['unexpected'] if extra else [])), patch('os.execv') as execute:
                exec(compile(self.tree, '<frozen-sudo-bootstrap>', 'exec'), {})
                self.assertEqual(execute.call_args[0][0], '/usr/bin/python3')
                self.assertEqual(execute.call_args[0][1], ['python3', str(self.admin / 'calendar-video-release.py'), str(self.admin), str(self.stage), CONFIG['archive_sha256']])
        finally:
            os.umask(mask)

    def test_explicit_modes_make_all_helpers_service_readable_under_umask077(self):
        self.run_bootstrap()
        self.assertEqual(self.admin.stat().st_mode & 0o777, 0o755)
        for name, entry in CONFIG['files'].items():
            p = self.admin / name
            self.assertEqual(p.stat().st_mode & 0o777, 0o644)
            self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), entry['sha256'])
        self.run_bootstrap()
        self.run_bootstrap()

    def test_changed_staged_helper_is_not_executed(self):
        (self.stage / 'calendar-video-release.py').write_text('changed')
        with self.assertRaises(AssertionError):
            self.run_bootstrap()

    def test_changed_archive_is_not_executed(self):
        (self.stage / 'candidate.tar.gz').write_bytes(b'changed')
        with self.assertRaises(AssertionError):
            self.run_bootstrap()

    def test_unknown_phase_is_not_executed(self):
        with self.assertRaises(AssertionError):
            self.run_bootstrap('retry-anything')


unittest.main()
