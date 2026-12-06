"""Verify root-audit parsing and its command allowlist without SSH or filesystem writes."""
import ast
import importlib.util
import pathlib
import re
import unittest

spec=importlib.util.spec_from_file_location('audit_owner',pathlib.Path(__file__).resolve().parents[1]/'scripts/inspect-invitations-owner.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class AuditContract(unittest.TestCase):
    def test_real_backup_generation_names_are_recognized(self):
        tree=ast.parse(m.AUDIT)
        calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr=='fullmatch']
        self.assertEqual(len(calls),1)
        pattern=ast.literal_eval(calls[0].args[0])
        for suffix in ['.dump','.manifest.json','.media']:
            self.assertIsNotNone(re.fullmatch(pattern,'sosiolab-2026-12-06T00-21-47-123-'+suffix))

    def test_du_output_splits_on_a_real_tab(self):
        tree=ast.parse(m.AUDIT)
        call=next(n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr=='split' and n.args)
        separator=ast.literal_eval(call.args[0])
        self.assertEqual('12345\t/var/lib/sosiolab'.split(separator,1),['12345','/var/lib/sosiolab'])

    def test_audit_has_no_destructive_commands(self):
        tree=ast.parse(m.AUDIT)
        forbidden={'unlink','rmtree','remove','rmdir','truncate','chmod','chown','rename'}
        # fchmod/fchown apply only to the new safe report and are intentionally permitted.
        self.assertFalse(any(isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr in forbidden for n in ast.walk(tree)))
        commands=[]
        for n in ast.walk(tree):
            if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr=='run':
                commands.append(ast.literal_eval(n.args[0].elts[0]))
        self.assertTrue(commands);self.assertEqual(set(commands),{'du','journalctl'})


if __name__=='__main__':unittest.main()
