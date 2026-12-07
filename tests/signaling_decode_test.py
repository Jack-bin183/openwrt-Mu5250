"""Regression tests for NAS & RRC labels and security-header decoding."""
import json
import os
import runpy
import socket
from unittest.mock import patch
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "rootfs-overlay/usr"
sys.path.insert(0, str(ROOT / "lib/u60-signaling/pycrate.zip"))
DECODER = runpy.run_path(str(ROOT / "libexec/u60-signaling-decode.py"))


class SignalingDecodeTest(unittest.TestCase):
    def test_n1_sm_transport(self):
        for direction, payload, inner in [
            ("uplink", "7e00670100062e0101c10000", "request"),
            ("downlink", "7e00680100172e0101c211000901000631310101ff0906060001060001", "accept"),
        ]:
            with self.subTest(direction=direction):
                record = dict(rat="NR", layer="NAS", direction=direction, payload_hex=payload)
                detail, _ = DECODER["decode_record_cached"](record)
                self.assertTrue(detail["decoded"])
                self.assertEqual(detail["inner_name"].lower(), "pdu session establishment " + inner)
                self.assertIn("nas transport", detail["outer_name"].lower())

    def test_bundled_5gsm_session_fields(self):
        for pdu, code, label in [('2e0307c31b', 27, 'Missing or unknown DNN'),
                                 ('2e0307d324', 36, 'Regular deactivation'),
                                 ('2e0307d15927', 39, 'Reactivation requested'),
                                 ('2e0307c3ff', 255, None)]:
            for payload in [pdu, '7e006801%04x' % (len(pdu) // 2) + pdu]:
                with self.subTest(payload=payload):
                    result = DECODER['decode_nas'](dict(rat='NR', payload_hex=payload))
                    self.assertTrue(result['decoded'])
                    self.assertEqual((result['psi'], result['pti'], result['cause_code']), (3, 7, code))
                    self.assertEqual(result.get('cause_text'), label)
        optional = DECODER['decode_nas'](dict(rat='NR', payload_hex='2e0307d1'))
        self.assertEqual(optional['psi'], 3)
        self.assertNotIn('cause_code', optional)

    def test_opaque_containers_do_not_supply_session_fields(self):
        for payload in ['7e00680200052e0307c31b', '7e02aabbccdd052e0307c31b',
                        '7e00680100022e03', '2e0307c3']:
            with self.subTest(payload=payload):
                result = DECODER['decode_nas'](dict(rat='NR', payload_hex=payload))
                self.assertFalse({'psi', 'pti', 'cause_code', 'cause_text'}.intersection(result))

    def test_inference_requires_valid_5gsm_epd(self):
        record = dict(rat="NR", channel="5GSM", direction="unknown", payload_hex="2e0101c1")
        self.assertEqual(DECODER["inferred_nas_direction"](record), "uplink")
        record["payload_hex"] = "7e0101c1"
        self.assertIsNone(DECODER["inferred_nas_direction"](record))

    def test_lte_emm_status(self):
        detail = DECODER["decode_nas"](dict(rat="LTE", direction="uplink", payload_hex="076011"))
        self.assertTrue(detail["decoded"])
        self.assertIn("status", detail["name"].lower())

    def test_lte_emm_service_request_fallback_name(self):
        detail = DECODER["decode_nas"](dict(rat="LTE", direction="uplink", payload_hex="c7000102"))
        self.assertTrue(detail["decoded"])
        self.assertEqual(detail["name"], "Service request")

    def test_ciphered_5gmm_exposes_outer_security_header(self):
        detail = DECODER["decode_nas"](dict(rat="NR", direction="uplink", payload_hex="7e02aabbccdd05998877"))
        self.assertTrue(detail["nas_encrypted"])
        self.assertTrue(detail["decoded"])
        self.assertEqual(detail["name"], "NAS（已加密）")
        self.assertIn("aabbccdd", detail["text"])

    def test_ciphered_nas_security_header_parsing_masks_upper_nibble(self):
        # Upper nibble in byte 1 (e.g. 0x12 -> SHT=2, 0x34 -> SHT=4) must still be detected & parsed
        self.assertTrue(DECODER["ciphered_nas"](bytes.fromhex("7e12aabbccdd071122")))
        self.assertTrue(DECODER["ciphered_nas"](bytes.fromhex("7e34aabbccdd081122")))
        self.assertFalse(DECODER["ciphered_nas"](bytes.fromhex("7e11aabbccdd071122")))
        tree, text = DECODER["parse_ciphered_nas_header"](bytes.fromhex("7e12aabbccdd071122"), "NR")
        self.assertIsNotNone(tree)
        self.assertIn("2 (Integrity protected and ciphered)", text)
        lte_tree, lte_text = DECODER["parse_ciphered_nas_header"](bytes.fromhex("271122334409aabb"), "LTE")
        self.assertIsNotNone(lte_tree)
        self.assertIn("0x11223344", lte_text)

    def test_lte_dedicated_info_nas_ciphered_detection(self):
        ciphered_eps = bytes.fromhex("27deadbeef01aa55")
        lte_dl_info = {
            "message": (
                "c1",
                (
                    "dlInformationTransfer",
                    {
                        "rrc-TransactionIdentifier": 0,
                        "criticalExtensions": (
                            "c1",
                            (
                                "dlInformationTransfer-r8",
                                {"dedicatedInfoType": ("dedicatedInfoNAS", ciphered_eps)},
                            ),
                        ),
                    },
                ),
            )
        }
        self.assertTrue(DECODER["carries_ciphered_nas"](lte_dl_info))
        self.assertTrue(DECODER["carries_ciphered_nas"]({"nas-Container-r15": ciphered_eps}))
        self.assertFalse(DECODER["carries_ciphered_nas"]({"otherOctets": ciphered_eps}))

    def test_json_value_bool_and_bitstring_tuples(self):
        json_value = DECODER["json_value"]
        self.assertEqual(json_value((True, 5)), [True, 5])
        self.assertEqual(json_value((1, False)), [1, False])
        self.assertEqual(json_value((-1, 8)), [-1, 8])
        self.assertEqual(json_value((0, 0)), {"value": 0, "bits": 0, "hex": ""})
        self.assertEqual(json_value((1000, 2)), [1000, 2])
        self.assertEqual(json_value((0xAB, 8)), {"value": 0xAB, "bits": 8, "hex": "ab"})

    def test_rrc_message_name_extensions_and_mib(self):
        rrc_name = DECODER["rrc_message_name"]
        self.assertEqual(
            rrc_name({"message": ("messageClassExtension", ("c2", ("ueAssistanceInformation-r11", {})))}),
            "ueAssistanceInformation-r11",
        )
        self.assertEqual(
            rrc_name({"rrc-TransactionIdentifier": 1, "criticalExtensions": ("rrcReconfiguration", {})}),
            "rrcReconfiguration",
        )
        self.assertEqual(
            rrc_name({"message": {"dl-Bandwidth": "n50", "systemFrameNumber": (0, 8)}}),
            "MasterInformationBlock",
        )

    def test_load_record_ignores_partial_trailing_line_and_missing_file(self):
        load_record = DECODER["load_record"]
        self.assertIsNone(load_record("/tmp/u60-nonexistent-test-file-99999.jsonl", 1))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'capture.jsonl'
            path.write_bytes(b'{"seq":1,"rat":"NR"}\n{corrupt json line\n{"seq":2,"rat":"LTE"}')
            self.assertEqual(load_record(path, 1), {'seq': 1, 'rat': 'NR'})
            self.assertIsNone(load_record(path, 2))
            with path.open('ab') as out:
                out.write(b'\n')
            self.assertEqual(load_record(path, 2)['rat'], 'LTE')
            replacement = path.with_suffix('.new')
            replacement.write_bytes(b'{"seq":1,"rat":"LTE"}\n')
            replacement.replace(path)
            self.assertIsNone(load_record(path, 2))
            self.assertEqual(load_record(path, 1)['rat'], 'LTE')

    def test_index_skips_oversized_records_and_does_not_rescan(self):
        index = DECODER['CaptureIndex']()
        with tempfile.TemporaryFile() as tmp:
            tmp.write(b'x' * (DECODER['MAX_RECORD'] + 100) + b'\n{"seq":3}\n')
            tmp.flush()
            index.refresh(tmp)
            self.assertEqual(index.read(tmp, 3), {'seq': 3})
            with patch.dict(index.refresh.__globals__, detail_cache_key=lambda _: self.fail('rescan')):
                index.refresh(tmp)

    def test_names_returns_bundled_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'capture.jsonl'
            path.write_text(json.dumps(dict(seq=7, rat='NR', layer='NAS', payload_hex='2e0307d324')) + '\n')
            result = DECODER['decode_names'](path, 4)
            self.assertEqual(result['metadata']['7'], dict(psi=3, pti=7, cause_code=36,
                                                            cause_text='Regular deactivation'))

    def test_command_framing(self):
        parse = DECODER['parse_command']
        for frame in [b'PING\n', b'1\n', b'NAMES 2000\n', b'NAMES\n']:
            self.assertEqual(parse(frame), frame[:-1].decode('ascii'))
        for frame in [b'PING', b'PING\r\n', b'1\n2\n', b'NAMES 0\n', b'NAMES 2001\n',
                      b'NAMESx\n', b'1' * 33 + b'\n', b'+1\n', b'\xff\n']:
            with self.subTest(frame=frame), self.assertRaises(ValueError):
                parse(frame)
        for frame, valid in [(b'PING\n', True), (b'PING', False), (b'A' * 33, False),
                             (b'PING\n1\n', False)]:
            with self.subTest(frame=frame):
                sender, receiver = socket.socketpair()
                with sender, receiver:
                    sender.sendall(frame)
                    sender.shutdown(socket.SHUT_WR)
                    if valid:
                        self.assertEqual(DECODER['receive_frame'](receiver, 32, 1), frame)
                    else:
                        with self.assertRaises(ValueError):
                            DECODER['receive_frame'](receiver, 32, 1)

    def test_concurrent_late_sequence_and_same_inode_regrowth(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'capture.jsonl'
            rows = [dict(capture_id='first', seq=i) for i in range(1, 800)]
            path.write_bytes(b''.join(json.dumps(row).encode() + b'\n' for row in rows))
            load = DECODER['load_record']
            with patch.dict(load.__globals__, CAPTURE_INDEX=DECODER['CaptureIndex'](), INDEX_BATCH=1024):
                with patch.dict(load.__globals__, detail_cache_key=lambda row: visited.append(row['seq'])):
                    visited = []
                    with ThreadPoolExecutor(3) as pool:
                        hits = list(pool.map(lambda i: load(path, i)['seq'], [799, 710, 500]))
                    self.assertEqual(hits, [799, 710, 500])
                    self.assertEqual(visited, list(range(1, 800)))
                with path.open('wb') as out:
                    out.write(json.dumps(dict(seq=800, capture_id='second', pad='x' * 40000)).encode() + b'\n')
                self.assertIsNone(load(path, 710))
                self.assertEqual(load(path, 800)['capture_id'], 'second')

    def test_detail_cache_byte_limit(self):
        decode = DECODER['decode_record_cached']
        cache = {}
        def fake(record):
            return dict(name='test', text='x' * record['pdu_id'])
        with patch.dict(decode.__globals__, DETAIL_CACHE=cache, NAME_CACHE={}, DETAIL_CACHE_BYTES=0,
                        decode_rrc=fake, CACHE_BYTES_LIMIT=150):
            for size in (50, 60, 200):
                self.assertFalse(decode(dict(layer='RRC', pdu_id=size))[1])
            self.assertEqual(len(cache), 1)
            self.assertEqual(decode.__globals__['DETAIL_CACHE_BYTES'], sum(map(len, cache.values())))
            self.assertTrue(decode(dict(layer='RRC', pdu_id=60))[1])

    def test_concurrent_socket_requests(self):
        # Use an isolated Unix socket on POSIX. Windows builds without AF_UNIX
        # exercise the identical accept, framing, scheduling and response paths.
        family = getattr(socket, 'AF_UNIX', socket.AF_INET)
        serve = DECODER['serve_connections']
        cold, release, detail_queued = threading.Event(), threading.Event(), threading.Event()
        order, owners = [], set()

        def fake_decode(row):
            owners.add(threading.get_ident())
            order.append(row['seq'])
            if row['seq'] == 2:
                cold.set()
                if not release.wait(5):
                    raise RuntimeError('cold detail timed out')
            return {'name': 'message-%d' % row['seq']}

        submit = DECODER['DecodeLane'].submit

        def observe_submit(lane, priority, function, *args):
            job = submit(lane, priority, function, *args)
            if priority == 0 and args[0]['seq'] == 3:
                detail_queued.set()
            return job

        with tempfile.TemporaryDirectory() as tmp, socket.socket(family, socket.SOCK_STREAM) as listener:
            path = Path(tmp) / 'capture'
            path.write_bytes(b''.join(json.dumps(dict(seq=i, layer='RRC', channel='DL_DCCH',
                                                      payload_hex='%02x' % i)).encode() + b'\n'
                                      for i in range(1, 7)))
            listener.bind(str(Path(tmp) / 'ipc') if family != socket.AF_INET else ('127.0.0.1', 0))
            addr = listener.getsockname()
            listener.listen(8)

            def request(command):
                with socket.socket(family, socket.SOCK_STREAM) as sock:
                    sock.settimeout(3)
                    sock.connect(addr)
                    sock.sendall(command.encode() + b'\n')
                    sock.shutdown(socket.SHUT_WR)
                    return json.loads(DECODER['receive_frame'](sock, 65536, 3))

            with patch.dict(serve.__globals__, CAPTURE_PATH=str(path), WORKER_STATUS=str(Path(tmp) / 'status'),
                            WORKER_IDLE_SEC=1, CAPTURE_INDEX=DECODER['CaptureIndex'](), decode_rrc=fake_decode,
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={}, DETAIL_SLOTS=2), \
                    patch.dict(os.environ, U60_SIGNALING_PREWARM=''), \
                    patch.object(DECODER['DecodeLane'], 'submit', observe_submit), ThreadPoolExecutor(3) as pool:
                server = pool.submit(serve, listener)
                try:
                    self.assertTrue(request('1')['ok'])
                    detail = pool.submit(request, '2')
                    self.assertTrue(cold.wait(2))
                    self.assertTrue(request('PING')['ok'])
                    self.assertTrue(request('1')['worker']['cache_hit'])
                    self.assertEqual(request('NAMES 6')['names'], {'1': 'message-1'})
                    second = pool.submit(request, '3')
                    self.assertTrue(detail_queued.wait(2))
                    self.assertEqual(request('4')['error'], 'worker_busy')
                finally:
                    release.set()
                self.assertEqual(detail.result(3)['detail']['name'], 'message-2')
                self.assertEqual(second.result(3)['detail']['name'], 'message-3')
                server.result(5)
            self.assertEqual(order[:3], [1, 2, 3])
            self.assertEqual(len(owners), 1)

    def test_import_error_status(self):
        state = {'pid': 12, 'loaded': []}
        func = DECODER['decoder_module']
        with patch.dict(func.__globals__, WORKER_STATE=state, update_worker_state=state.update):
            with self.assertRaises(ModuleNotFoundError):
                func('test', 'missing_signaling_test_module')
        self.assertEqual(state['state'], 'error')
        self.assertIn('ModuleNotFoundError', state['import_errors']['test'])


if __name__ == "__main__":
    unittest.main()
