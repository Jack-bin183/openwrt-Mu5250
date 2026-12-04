"""Regression tests for NAS labels presented in the signaling list and detail view."""
import runpy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'rootfs-overlay/usr'
sys.path.insert(0, str(ROOT / 'lib/u60-signaling/pycrate.zip'))
DECODER = runpy.run_path(str(ROOT / 'libexec/u60-signaling-decode.py'))


class SignalingDecodeTest(unittest.TestCase):
    def test_n1_sm_transport(self):
        for direction, payload, inner in [
            ('uplink', '7e00670100062e0101c10000', 'request'),
            ('downlink', '7e00680100172e0101c211000901000631310101ff0906060001060001', 'accept'),
        ]:
            with self.subTest(direction=direction):
                record = dict(rat='NR', layer='NAS', direction=direction, payload_hex=payload)
                detail, _ = DECODER['decode_record_cached'](record)
                self.assertTrue(detail['decoded'])
                self.assertEqual(detail['inner_name'].lower(), 'pdu session establishment ' + inner)
                self.assertIn('nas transport', detail['outer_name'].lower())

    def test_inference_requires_valid_5gsm_epd(self):
        record = dict(rat='NR', channel='5GSM', direction='unknown', payload_hex='2e0101c1')
        self.assertEqual(DECODER['inferred_nas_direction'](record), 'uplink')
        record['payload_hex'] = '7e0101c1'
        self.assertIsNone(DECODER['inferred_nas_direction'](record))

    def test_lte_emm_status(self):
        detail = DECODER['decode_nas'](dict(rat='LTE', direction='uplink', payload_hex='076011'))
        self.assertTrue(detail['decoded'])
        self.assertIn('status', detail['name'].lower())


if __name__ == '__main__':
    unittest.main()
