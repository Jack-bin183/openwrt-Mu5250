"""Replay the same NR trace through the production parser and JSONL writer."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class RetentionTest(unittest.TestCase):
    def test_message_kinds(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / 'kinds'
            subprocess.run([os.environ.get('CC', 'cc'), '-std=c99', '-Wall', '-Wextra', '-Werror',
                            str(Path(__file__).with_name('signaling-kind.c').resolve()),
                            '-o', binary], check=True)
            subprocess.run([binary], check=True)

    def test_strategies(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            binary = root / 'retention'
            subprocess.run([os.environ.get('CC', 'cc'), '-std=gnu11', '-Wall', '-O1',
                            str(Path(__file__).with_name('signaling-retention.c').resolve()),
                            '-o', binary, '-pthread', '-ldl', '-lm'], check=True)
            for mode, saved in [('raw', 11), ('smart', 8), ('priority', 4)]:
                with self.subTest(mode=mode):
                    subprocess.run([binary, mode], cwd=root, check=True)
                    state = json.loads((root / 'status').read_text())
                    final = json.loads((root / 'final').read_text())
                    rows = [json.loads(s) for s in (root / 'records').read_text().splitlines()]
                    self.assertEqual(state['count'], saved)
                    self.assertEqual(state['strategy'], mode)
                    self.assertEqual(state['filtered'], 11 - saved)
                    if mode == 'raw':
                        self.assertNotIn('retention_v2', state)
                    else:
                        cats = state['retention_v2']['categories'].values()
                        self.assertEqual(sum(c['saved'] for c in cats), saved)
                        self.assertEqual(sum(c['bytes'] for c in cats), state['output_bytes'])
                        self.assertEqual(sum(c['filtered'] for c in cats), 11 - saved)
                        self.assertEqual(final['retention_v2']['aux_by_log']['B821']['aggregated'], 1)
                    self.assertEqual(state['sources']['zlog']['records'], 11)
                    self.assertEqual(state['sources']['dci']['state'], 'waiting')
                    self.assertEqual(state['sources']['aux']['state'], 'waiting')
                    self.assertEqual(state['cell_capture'][1]['index'], 2)
                    self.assertEqual(state['cell_capture'][0]['plmn'], '46000')
                    self.assertAlmostEqual(state['capacity_eta_sec'], 10*(20-saved)/saved, delta=1)
                    self.assertEqual(final['sources']['dci']['reason'], 'no_records')
                    self.assertEqual(final['sources']['zlog']['reason'], 'poll_errors')
                    self.assertEqual(final['sources']['aux']['reason'], 'queue_overflow')
                    self.assertIsNone(final['capacity_eta_sec'])
                    self.assertEqual(final['unmatched'], int(mode != 'raw'))
                    self.assertEqual(final['app_dropped'], 5)
                    self.assertEqual(final['truncated'], 2)
                    self.assertEqual(final['output_bytes'], (root / 'records').stat().st_size)
                    self.assertEqual([s['seq'] for s in rows], list(range(1, final['count']+1)))


if __name__ == '__main__':
    unittest.main()
