"""Run the capture bridge against local synthetic QMI responses on Linux."""
import json
import os
from pathlib import Path
import shlex
import stat
import subprocess
import tempfile
import unittest


class CaptureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.build = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.build.cleanup)
        cls.program = Path(cls.build.name) / 'fixture'
        src = Path(__file__).with_name('capture_fixture.c').resolve()
        subprocess.run([os.environ.get('CC', 'cc'), '-std=gnu11', '-Wall',
                        *shlex.split(os.environ.get('CFLAGS', '')), str(src),
                        '-o', str(cls.program), '-ldl', '-lm', '-pthread'], check=True)

    def invoke(self, directory, case):
        return subprocess.run([self.program, case], cwd=directory, capture_output=True,
                              text=True, timeout=10)

    def test_lifetime_and_parsers(self):
        r = self.invoke(self.build.name, 'helpers')
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_ambr_output(self):
        for case, kind, valid in [('ambr_data', 'data', True), ('ambr_unknown', 'unknown', True),
                                  ('ambr_ims', 'ims', False), ('ambr_qmi_error', 'unknown', False)]:
            with self.subTest(case=case):
                r = self.invoke(self.build.name, case)
                self.assertEqual(r.returncode, 0, r.stderr)
                report = json.loads(r.stdout)
                self.assertEqual(report['ok'], valid)
                self.assertEqual(report['metrics_valid'], valid)
                self.assertEqual(report['dnn_kind'], kind)
                self.assertEqual(report['dl_mbps'], 7 if valid else 0)
                self.assertEqual(report['ul_mbps'], 4 if valid else 0)

    def test_capture(self):
        for case, reason in [('normal', 'record_limit'), ('byte_limit', 'byte_limit'),
                             ('short_write', 'output_write_failed')]:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as root:
                record = Path(root, 'records')
                record.write_text('previous capture')
                with record.open() as old:
                    r = self.invoke(root, case)
                    self.assertEqual(r.returncode, int(case == 'short_write'), r.stderr + r.stdout)
                    self.assertEqual(old.read(), 'previous capture')
                status = json.loads(Path(root, 'status').read_text())
                self.assertEqual(status['reason'], reason)
                self.assertEqual(status['ok'], case != 'short_write')
                self.assertFalse(status['capture_ready'])
                self.assertFalse(status['running'])
                self.assertEqual(status['capture_id'], 'fixture-id')
                self.assertEqual(status['output_bytes'], record.stat().st_size)
                self.assertLessEqual(status['output_bytes'], 1500)
                lines = [json.loads(line) for line in record.read_text().splitlines()]
                self.assertEqual(len(lines), status['count'])
                if case == 'short_write':
                    self.assertFalse(lines)
                else:
                    self.assertTrue(lines)
                    for seq, line in enumerate(lines, 1):
                        self.assertEqual(line['seq'], seq)
                        self.assertEqual(line['capture_id'], status['capture_id'])
                        self.assertGreater(line['recv_mono_ms'], 0)
                        self.assertEqual(len(line['qxdm_ts']), 16)
                for name in ('records', 'status', 'capture.lock'):
                    self.assertEqual(stat.S_IMODE(Path(root, name).stat().st_mode), 0o600)

    def test_setup_failures(self):
        for case in ('missing_symbol', 'notifier_failure', 'client_failure', 'arm_failure', 'prime_failure'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as root:
                r = self.invoke(root, case)
                self.assertEqual(r.returncode, 1, r.stderr)
                status = json.loads(Path(root, 'status').read_text())
                self.assertFalse(status['capture_ready'])
                self.assertFalse(status['ok'])
                self.assertFalse(Path(root, 'records').exists())

    def test_unsafe_files(self):
        for name in ('status', 'records', 'capture.lock'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as root:
                target = Path(root, 'untouched')
                target.write_text('keep')
                Path(root, name).symlink_to(target)
                r = self.invoke(root, 'normal')
                self.assertEqual(r.returncode, 1, r.stderr)
                self.assertEqual(target.read_text(), 'keep')
                self.assertTrue(Path(root, name).is_symlink())


if __name__ == '__main__':
    unittest.main()
