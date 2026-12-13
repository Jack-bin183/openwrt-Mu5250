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

    def test_truncated_error_dedup(self):
        """Item 7: a repeatedly-fetched truncated B821 record must count as a
        single error (signature dedup), not one error per poll. The fixture
        returns the same truncated signature on every zlog fetch for the full
        2 s window, so without dedup errors would climb into the hundreds."""
        with tempfile.TemporaryDirectory() as root:
            r = self.invoke(root, 'trunc_dedup')
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            status = json.loads(Path(root, 'status').read_text())
            self.assertEqual(status['reason'], 'duration')
            self.assertTrue(status['ok'])
            # The same truncated record is fetched hundreds of times but must
            # collapse to exactly one truncated_errors and one contributing error.
            self.assertEqual(status['truncated_errors'], 1)
            self.assertLessEqual(status['errors'], 1)
            self.assertEqual(status['count'], 0)
            self.assertIn('truncated_errors', status)

    def test_session_metadata_in_jsonl(self):
        def transport(pdu, mt='68', ies=''):
            return f'7e00{mt}01{len(bytes.fromhex(pdu)):04x}{pdu}{ies}'

        session = dict(psi=3, pti=7)
        reject = '2e0307c31b'
        reject_fields = dict(session, cause_code=27, cause_text='Missing or unknown DNN')
        accept = '2e0307c211000901000631310101ff0906060001060001'
        # Two flows, including a non-5QI parameter whose content resembles an IE.
        flows = '7900110120420203007901010109026041010150'
        dnn = '250803696d73036e6574'
        request = '2e0307c1ffff'
        protected = '7e01aabbccdd05'
        cases = [
            (request, session),
            (transport(request, '67', '590881' + dnn), dict(session, dnn='ims.net')),
            (accept + '5927' + flows + dnn, dict(session, cause_code=39,
                cause_text='Reactivation requested', five_qi=[9, 80], dnn='ims.net')),
            ('2e0307c955025913ffff' + flows, dict(session, five_qi=[9, 80])),
            (protected + transport('2e0307cb5601593b' + flows), dict(session,
                cause_code=59, cause_text='Unsupported 5QI value', five_qi=[9, 80])),
            (reject, reject_fields), (transport(reject), reject_fields),
            ('7e030000000001' + reject, reject_fields),
            ('2e0307caff', dict(session, cause_code=255)),
            ('2e0307cd26', dict(session, cause_code=38, cause_text='Network failure')),
            ('2e0307d1', session),
            ('2e0307d15927', dict(session, cause_code=39, cause_text='Reactivation requested')),
            ('2e0307d324', dict(session, cause_code=36, cause_text='Regular deactivation')),
            ('2e0307d47b00055927790101', session),
            ('2e0307c3', {}), ('7e00680100062e0307c31b', {}),
            ('7e00680100042e0307c31b', {}), ('7e0068020005' + reject, {}),
            ('7e020000000001' + transport(reject), {}), ('7e040000000001' + reject, {}),
            ('2e0307cb5927790006012041010209', {}),  # parameter exceeds IE
            ('2e0307cb' + flows + '79', {}),  # no partial publication
            ('2e0307cb79000701204101010900', {}),  # incomplete second flow
            (accept + '250503696d7303', {}),  # partial second DNN label
            ('2e0307c211ffff' + dnn, {}), (accept[:-2] + dnn, {}),
            ('2e0307d1' + flows, {}), ('2e0307cb' + dnn, {}),  # wrong message
            (transport(reject) + '250503696d7303', {}),  # illegal DL transport IE
            (transport(request, '67', '250603696d73'), {}),  # truncated UL IE
        ]
        keys = {'psi', 'pti', 'cause_code', 'cause_text', 'five_qi', 'dnn'}
        for pdu, expected in cases:
            with self.subTest(pdu=pdu), tempfile.TemporaryDirectory() as root:
                Path(root, 'nas').write_bytes(bytes.fromhex(pdu))
                result = self.invoke(root, 'session')
                self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
                line = json.loads(Path(root, 'records').read_text())
                self.assertEqual(line['payload_hex'].lower(), pdu)
                self.assertEqual({k: line[k] for k in keys & line.keys()}, expected)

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

    def test_capture_modes_and_invalid_mode(self):
        for mode in ('all', 'nas', 'rrc', 'nr', 'lte'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as root:
                r = self.invoke(root, f'mode_{mode}')
                self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
                status = json.loads(Path(root, 'status').read_text())
                self.assertEqual(status['capture_mode'], mode)
                self.assertTrue(status['ok'])
        with tempfile.TemporaryDirectory() as root:
            r = self.invoke(root, 'mode_bogus')
            self.assertNotEqual(r.returncode, 0)
            err = json.loads(r.stdout)
            self.assertFalse(err['ok'])
            self.assertEqual(err['error'], 'invalid_capture_mode')


if __name__ == '__main__':
    unittest.main()
