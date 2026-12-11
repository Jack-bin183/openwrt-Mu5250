"""Regression tests for NAS & RRC labels and security-header decoding."""
import io
import json
import os
import runpy
import socket
import struct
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


    def test_nas_hints_follow_capture_time_and_ignore_authentication(self):
        from unittest.mock import patch
        globals_ = DECODER['decode_names'].__globals__
        with tempfile.NamedTemporaryFile('w+', encoding='utf-8') as f:
            rows = []
            def row(seq, t, payload, layer='NAS', capture='a', **kwargs):
                rows.append(dict(seq=seq, recv_mono_ms=t, capture_id=capture,
                                 payload_hex=payload, rat='NR', layer=layer, **kwargs))
            row(1, 100, '7e005601', direction='downlink')
            row(2, 101, '00', 'RRC', direction='uplink', channel='UL_DCCH')
            row(3, 102, '2e0101c200', direction='downlink')
            row(4, 103, '00', 'RRC', direction='uplink', channel='UL_DCCH')
            row(5, 200, '7e0355667788027e005d01', direction='downlink')
            row(6, 201, '', direction='uplink', diag_observed=True, diag_seq=19)
            row(7, 2200, '3a053f02555de66e82ccc43b80', 'RRC', direction='uplink', channel='UL_DCCH')
            row(8, 2201, rows[6]['payload_hex'], 'RRC', direction='uplink', channel='UL_DCCH')
            row(9, 2300, '7e004201', direction='downlink')
            row(10, 2301, '00', 'RRC', capture='b', direction='uplink', channel='UL_DCCH')
            for r in rows:
                f.write(json.dumps(r) + '\n')
            f.flush()
            index = DECODER['CaptureIndex']()
            with open(f.name, 'rb') as handle:
                index.refresh(handle)
            detail = DECODER['decode_rrc'](rows[6])
            self.assertTrue(detail['decoded'])
            self.assertEqual(detail['nas_security_types'], [4])
            key = DECODER['detail_cache_key'](rows[6])
            with patch.dict(globals_, CAPTURE_INDEX=index, NAME_CACHE={key: (detail['name'], None, detail)},
                            DETAIL_CACHE={key: json.dumps(detail).encode()}, CAPTURE_PATH=f.name):
                for seq in (2, 4, 8, 10):
                    self.assertNotIn('inferred_name', DECODER['with_nas_hint'](rows[seq - 1], detail))
                self.assertNotIn('inferred_name', DECODER['with_nas_hint'](
                    rows[6], dict(detail, nas_security_types=[2])))
                result = DECODER['worker_response']('7', None)
                self.assertEqual(result['record']['name'], detail['name'])
                self.assertEqual(result['detail']['inferred_name'], '可能是 Security Mode Complete')
                self.assertEqual(result['detail']['inference_seq'], 5)
                self.assertEqual(result['detail']['inference_delay_ms'], 2000)
                self.assertNotIn('inferred_name', detail)
                class Lane:
                    def enqueue_name(self, key, record):
                        self_arg.assertFalse(record.get('diag_observed', False))
                self_arg = self
                result = DECODER['decode_names'](f.name, 20, Lane())
                self.assertEqual(result['metadata']['7']['inferred_name'], '可能是 Security Mode Complete')
                self.assertNotIn('inferred_name', result['metadata']['8'])
                diag = DECODER['worker_response']('6', None)
                self.assertEqual(diag['record']['diag_seq'], 19)
                self.assertEqual(diag['detail']['reason'], 'diag_metadata_only')
                self.assertFalse(diag['detail']['decoded'])
                self.assertNotIn('nas_encrypted', diag['detail'])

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

    def test_embedded_nr_rrc_nas_and_hints(self):
        # rrcSetupComplete carrying plaintext 5GMM Registration request
        sc_rec = dict(rat="NR", layer="RRC", channel="UL_DCCH", direction="uplink",
                      payload_hex="1000065f80105e400340593c044000000000000004004b813c3c3c3c00")
        sc_detail = DECODER["decode_rrc"](sc_rec)
        self.assertTrue(sc_detail["decoded"])
        self.assertEqual(sc_detail["name"], "rrcSetupComplete / Registration request")
        self.assertIn("_embeddedNAS", sc_detail["value"])
        self.assertIn("=== Embedded NAS #1: Registration request ===", sc_detail["text"])

        # DL_DCCH Security Mode Command (SHT=3) + Registration Accept (SHT=3) + subsequent ciphered UL hint
        from pycrate_asn1dir import RRCNR
        ul_pdu = RRCNR.NR_RRC_Definitions.UL_DCCH_Message
        ul_pdu.set_val({"message": ("c1", ("ulInformationTransfer", {"criticalExtensions": (
            "ulInformationTransfer", {"dedicatedNAS-Message": bytes.fromhex("7e041122334401aa")})}))})
        ul_smc_hex = ul_pdu.to_uper().hex()
        ul_pdu.set_val({"message": ("c1", ("ulInformationTransfer", {"criticalExtensions": (
            "ulInformationTransfer", {"dedicatedNAS-Message": bytes.fromhex("7e021122334402aa")})}))})
        ul_reg_hex = ul_pdu.to_uper().hex()

        records = [
            dict(seq=1, capture_id="c-nr", recv_mono_ms=100, rat="NR", layer="RRC",
                 channel="DL_DCCH", direction="downlink",
                 payload_hex="2881efc07bd5b7dde00fc00ba44000400000"),
            dict(seq=2, capture_id="c-nr", recv_mono_ms=120, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", payload_hex=ul_smc_hex),
            dict(seq=3, capture_id="c-nr", recv_mono_ms=200, rat="NR", layer="RRC",
                 channel="DL_DCCH", direction="downlink",
                 payload_hex="28818fc07bd5b7dde02fc008402020"),
            dict(seq=4, capture_id="c-nr", recv_mono_ms=250, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", payload_hex=ul_reg_hex),
        ]
        dl_smc = DECODER["decode_rrc"](records[0])
        self.assertTrue(dl_smc["decoded"])
        self.assertIn("Security mode command", dl_smc["name"])
        dl_reg = DECODER["decode_rrc"](records[2])
        self.assertTrue(dl_reg["decoded"])
        self.assertIn("Registration accept", dl_reg["name"])

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "records.jsonl")
            path.write_text("".join(json.dumps(r) + "\n" for r in records))
            lane = DECODER["DecodeLane"]()
            try:
                with patch.dict(DECODER["decode_names"].__globals__,
                                CAPTURE_INDEX=DECODER["CaptureIndex"](),
                                DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={},
                                CAPTURE_PATH=str(path)):
                    res = DECODER["worker_response"]("NAMES 10", None)
                    self.assertTrue(res["ok"])
                    self.assertEqual(res["metadata"]["2"]["inferred_name"], "可能是 Security Mode Complete")
                    self.assertEqual(res["metadata"]["4"]["inferred_name"], "可能是 Registration Complete")
            finally:
                lane.close()

    def test_embedded_lte_rrc_nas_and_hints(self):
        from pycrate_asn1dir import RRCLTE
        att_req = bytes.fromhex("07417108091010103254769802e0e000050201d011d1")
        sc_pdu = RRCLTE.EUTRA_RRC_Definitions.UL_DCCH_Message
        sc_pdu.set_val({"message": ("c1", ("rrcConnectionSetupComplete", {
            "rrc-TransactionIdentifier": 0,
            "criticalExtensions": ("c1", ("rrcConnectionSetupComplete-r8", {
                "selectedPLMN-Identity": 1, "dedicatedInfoNAS": att_req})),
        }))})
        sc_rec = dict(rat="LTE", layer="RRC", channel="UL_DCCH", direction="uplink",
                      payload_hex=sc_pdu.to_uper().hex())
        sc_detail = DECODER["decode_rrc"](sc_rec)
        self.assertTrue(sc_detail["decoded"])
        self.assertEqual(sc_detail["name"], "rrcConnectionSetupComplete / Attach request / PDN connectivity request")
        self.assertIn("_embeddedNAS", sc_detail["value"])

        ul_pdu = RRCLTE.EUTRA_RRC_Definitions.UL_DCCH_Message
        ul_pdu.set_val({"message": ("c1", ("ulInformationTransfer", {"criticalExtensions": (
            "c1", ("ulInformationTransfer-r8", {"dedicatedInfoType": (
                "dedicatedInfoNAS", bytes.fromhex("471122334401aa"))}))}))})
        records = [
            dict(seq=1, capture_id="c-lte", recv_mono_ms=100, rat="LTE", layer="RRC",
                 channel="DL_DCCH", direction="downlink",
                 payload_hex="080069bef56df778003ae91010170700"),
            dict(seq=2, capture_id="c-lte", recv_mono_ms=130, rat="LTE", layer="RRC",
                 channel="UL_DCCH", direction="uplink",
                 payload_hex=ul_pdu.to_uper().hex()),
        ]
        dl_detail = DECODER["decode_rrc"](records[0])
        self.assertTrue(dl_detail["decoded"])
        self.assertIn("Security mode command", dl_detail["name"])

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "records.jsonl")
            path.write_text("".join(json.dumps(r) + "\n" for r in records))
            lane = DECODER["DecodeLane"]()
            try:
                with patch.dict(DECODER["decode_names"].__globals__,
                                CAPTURE_INDEX=DECODER["CaptureIndex"](),
                                DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={},
                                CAPTURE_PATH=str(path)):
                    res = DECODER["worker_response"]("NAMES 10", None)
                    self.assertTrue(res["ok"])
                    self.assertEqual(res["metadata"]["2"]["inferred_name"], "可能是 Security Mode Complete")
            finally:
                lane.close()

    def test_crypto_3gpp_vectors(self):
        nc = DECODER["NAS_CRYPTO"]
        self.assertIsNotNone(nc)
        # FIPS-197 AES-128 ECB
        self.assertEqual(
            nc.aes128_ecb_block(bytes.fromhex("2b7e151628aed2a6abf7158809cf4f3c"),
                                bytes.fromhex("3243f6a8885a308d313198a2e0370734")).hex(),
            "3925841d02dc09fbdc118597196a0b32",
        )
        # TS 35.207 Milenage Test Set 1
        k = bytes.fromhex("465b5ce8b199b49faa5f0a2ee238a6bc")
        op = bytes.fromhex("cdc202d5123e20f62b6d676ac72cb318")
        rand = bytes.fromhex("23553cbe9637a89d218ae64dae47bf35")
        opc = nc.compute_opc(k, op)
        self.assertEqual(opc.hex(), "cd63cb71954a9f4e48a5994e37a02baf")
        res, ck, ik, ak, _ = nc.milenage_f2345(k, opc, rand)
        self.assertEqual((res.hex(), ck.hex(), ik.hex(), ak.hex()), (
            "a54211d5e3ba50bf",
            "b40ba9a3c58b2a05bbf0d987b21bf8cb",
            "f769bcd751044604127672711c6d3441",
            "aa689c648370",
        ))
        # TS 35.217 128-EEA1 Set 1 (253 bits)
        ct1 = nc.nea1_eea1_crypt(
            bytes.fromhex("d3c5d592327fb11c4035c6680af8c6d1"), 0x398A59B4, 0x15, 1,
            bytes.fromhex("981ba6824c1bfb1ab485472029b71d808ce33e2cc3c0b5fc1f3de8a6dc66b1f0"),
        )
        self.assertEqual((ct1[:-1] + bytes([ct1[-1] & 0xF8])).hex(),
                         "5d5bfe75eb04f68ce0a12377ea00b37d47c6a0ba06309155086a859c4341b378")
        # TS 33.401 128-EEA2 Set 4
        ct2 = nc.nea2_eea2_crypt(
            bytes.fromhex("d3c5d592327fb11c4035c6680af8c6d1"), 0x398A59B4, 0x15, 1,
            bytes.fromhex("981ba6824c1bfb1ab485472029b71d808ce33e2cc3c0b5fc1f3de8a6dc66b1f0"),
        )
        self.assertEqual(ct2.hex(), "e9fed8a63d155304d71df20bf3e82214b20ed7dad2f233dc3c22d7bdeeed8e78")
        # TS 35.221 ZUC Set 1 & TS 35.223 128-EEA3 Set 1
        self.assertEqual(nc.zuc_keystream(b"\x00" * 16, b"\x00" * 16, 2), [0x27BEDE74, 0x018082DA])
        ct3 = nc.nea3_eea3_crypt(
            bytes.fromhex("173d14ba5003731d7a60049470f00a29"), 0x66035492, 0x0F, 0,
            bytes.fromhex("6cf65340735552ab0c9752fa6f9025fe0bd675d9005875b2"),
        )
        self.assertEqual(ct3[:-1].hex(), "a6c85fc66afb8533aafc2518dfe784940ee1e4b030238c")
        self.assertEqual(ct3[-1] & 0x80, 0xC8 & 0x80)

    def test_nas_decryption_direct_and_embedded(self):
        from pycrate_asn1dir import RRCNR
        nc = DECODER["NAS_CRYPTO"]
        k_nr = bytes.fromhex("00112233445566778899aabbccddeeff")
        k_lte = bytes.fromhex("ffeeddccbbaa99887766554433221100")
        plain_smc = bytes.fromhex("7e005e")
        plain_lte_att_cmp = bytes.fromhex("074300035200c2")
        with tempfile.TemporaryDirectory() as tmp:
            for alg, alg_name, fn in [
                (1, "128-NEA1", nc.nea1_eea1_crypt),
                (2, "128-NEA2", nc.nea2_eea2_crypt),
                (3, "128-NEA3", nc.nea3_eea3_crypt),
            ]:
                key_path = Path(tmp, f"keys-{alg}.json")
                key_path.write_text(json.dumps({
                    "k_nas_enc_5g": k_nr.hex(), "nea": alg,
                    "k_nas_enc_lte": k_lte.hex(), "eea": 2,
                }))
                ct = fn(k_nr, 7, 1, 0, plain_smc)
                wrapped = bytes.fromhex("7e021122334407") + ct
                ul_pdu = RRCNR.NR_RRC_Definitions.UL_DCCH_Message
                ul_pdu.set_val({"message": ("c1", ("ulInformationTransfer", {
                    "criticalExtensions": ("ulInformationTransfer", {"dedicatedNAS-Message": wrapped})}))})
                with patch.dict(os.environ, U60_SIGNALING_KEYS=str(key_path)), \
                        patch.dict(DECODER["decode_record_cached"].__globals__,
                                   DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={}):
                    nc.reset_session_cache()
                    nas_det = DECODER["decode_nas"](dict(rat="NR", layer="NAS", direction="uplink",
                                                         payload_hex=wrapped.hex()))
                    self.assertTrue(nas_det["decoded"])
                    self.assertTrue(nas_det["nas_decrypted"])
                    self.assertFalse(nas_det["nas_encrypted"])
                    self.assertEqual(nas_det["cipher_alg"], alg_name)
                    self.assertIn("Security mode complete", nas_det["name"])
                    self.assertIn("已解密", nas_det["name"])

                    rrc_det = DECODER["decode_rrc"](dict(rat="NR", layer="RRC", channel="UL_DCCH",
                                                         direction="uplink", payload_hex=ul_pdu.to_uper().hex()))
                    self.assertTrue(rrc_det["decoded"])
                    self.assertTrue(rrc_det["nas_decrypted"])
                    self.assertFalse(rrc_det["nas_encrypted"])
                    self.assertIn("ulInformationTransfer / Security mode complete", rrc_det["name"])

                if alg == 2:
                    ct_lte = nc.nea2_eea2_crypt(k_lte, 4, 0, 0, plain_lte_att_cmp)
                    wrapped_lte = bytes.fromhex("27aabbccdd04") + ct_lte
                    with patch.dict(os.environ, U60_SIGNALING_KEYS=str(key_path)):
                        nc.reset_session_cache()
                        lte_det = DECODER["decode_nas"](dict(rat="LTE", layer="NAS", direction="uplink",
                                                             payload_hex=wrapped_lte.hex()))
                        self.assertTrue(lte_det["decoded"])
                        self.assertTrue(lte_det["nas_decrypted"])
                        self.assertEqual(lte_det["cipher_alg"], "128-EEA2")
                        self.assertIn("Attach complete", lte_det["name"])
        nc.reset_session_cache()

    def test_nas_decryption_milenage_chain_via_capture_index(self):
        from pycrate_asn1dir import RRCNR
        nc = DECODER["NAS_CRYPTO"]
        ki = bytes.fromhex("465b5ce8b199b49faa5f0a2ee238a6bc")
        op = bytes.fromhex("cdc202d5123e20f62b6d676ac72cb318")
        rand_b = bytes.fromhex("23553cbe9637a89d218ae64dae47bf35")
        autn_b = bytes.fromhex("11223344556677889900aabbccddeeff")
        opc = nc.compute_opc(ki, op)
        _, ck, ik, _, _ = nc.milenage_f2345(ki, opc, rand_b)
        k_ausf = nc.derive_k_ausf(ck, ik, "5G:mnc011.mcc460.3gppnetwork.org", autn_b[:6])
        k_seaf = nc.derive_k_seaf(k_ausf, "5G:mnc011.mcc460.3gppnetwork.org")
        k_amf = nc.derive_k_amf(k_seaf, "460110000000001", b"\x00\x00")
        k_enc = nc.derive_k_nas_5g(k_amf, 1, 2)  # NEA2 selected by nr_dl_smc (0x22)

        nr_auth_req = "7e00560102000021" + rand_b.hex() + "2010" + autn_b.hex()
        ct_smc_cmp = nc.nea2_eea2_crypt(k_enc, 1, 1, 0, bytes.fromhex("7e005e"))
        wrapped_smc_cmp = bytes.fromhex("7e021122334401") + ct_smc_cmp
        ct_reg_cmp = nc.nea2_eea2_crypt(k_enc, 2, 1, 0, bytes.fromhex("7e0043"))
        wrapped_reg_cmp = bytes.fromhex("7e025566778802") + ct_reg_cmp
        ul_pdu = RRCNR.NR_RRC_Definitions.UL_DCCH_Message
        ul_pdu.set_val({"message": ("c1", ("ulInformationTransfer", {
            "criticalExtensions": ("ulInformationTransfer", {"dedicatedNAS-Message": wrapped_reg_cmp})}))})

        records = [
            dict(seq=1, capture_id="cap-mil", recv_mono_ms=100, rat="NR", layer="NAS",
                 channel="5GMM", direction="downlink", payload_hex=nr_auth_req),
            dict(seq=2, capture_id="cap-mil", recv_mono_ms=120, rat="NR", layer="RRC",
                 channel="DL_DCCH", direction="downlink",
                 payload_hex="2881efc07bd5b7dde00fc00ba44000400000"),
            dict(seq=3, capture_id="cap-mil", recv_mono_ms=140, rat="NR", layer="NAS",
                 channel="5GMM", direction="uplink", payload_hex=wrapped_smc_cmp.hex()),
            dict(seq=4, capture_id="cap-mil", recv_mono_ms=200, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", payload_hex=ul_pdu.to_uper().hex()),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            key_path = Path(tmp, "sim-keys.json")
            key_path.write_text(json.dumps({
                "ki": ki.hex(), "op": op.hex(), "supi": "460110000000001", "plmn": "460-11",
            }))
            jsonl = Path(tmp, "records.jsonl")
            jsonl.write_text("".join(json.dumps(r) + "\n" for r in records))
            lane = DECODER["DecodeLane"]()
            try:
                with patch.dict(os.environ, U60_SIGNALING_KEYS=str(key_path)), \
                        patch.dict(DECODER["decode_names"].__globals__,
                                   CAPTURE_INDEX=DECODER["CaptureIndex"](),
                                   DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={},
                                   CAPTURE_PATH=str(jsonl)):
                    nc.reset_session_cache()
                    names = DECODER["worker_response"]("NAMES 10", None)
                    self.assertTrue(names["ok"])
                    self.assertIn("Security mode complete", names["names"]["3"])
                    self.assertIn("已解密", names["names"]["3"])
                    self.assertIn("Registration complete", names["names"]["4"])
                    self.assertTrue(names["metadata"]["4"].get("nas_decrypted"))
                    self.assertNotIn("inferred_name", names["metadata"]["4"])

                    d3 = DECODER["worker_response"]("3", lane)
                    self.assertTrue(d3["detail"]["nas_decrypted"])
                    self.assertEqual(d3["detail"]["cipher_alg"], "128-NEA2")
                    d4 = DECODER["worker_response"]("4", lane)
                    self.assertTrue(d4["detail"]["nas_decrypted"])
                    self.assertFalse(d4["detail"]["nas_encrypted"])
            finally:
                lane.close()
                nc.reset_session_cache()

    def test_null_cipher_sht2_sht4_lte_and_nr(self):
        # Exact captured #32 (LTE UL_DCCH with SHT=4 EEA0 plaintext Security mode complete)
        lte_det = DECODER["decode_rrc"](dict(
            rat="LTE", layer="RRC", channel="UL_DCCH", direction="uplink",
            payload_hex="480268e33602d96000ebc461306cc000a0ec2f211e00",
        ))
        self.assertTrue(lte_det["decoded"])
        self.assertTrue(lte_det["nas_decrypted"])
        self.assertFalse(lte_det["nas_encrypted"])
        self.assertEqual(lte_det["name"], "ulInformationTransfer / Security mode complete（空加密明文）")
        self.assertIn("EMMSecurityModeComplete", lte_det["text"])

        # Synthetic NR NEA0 (SHT=4 + plaintext 5GMM Security mode complete 7e005e)
        nr_det = DECODER["decode_nas"](dict(
            rat="NR", layer="NAS", direction="uplink",
            payload_hex="7e0411223344057e005e",
        ))
        self.assertTrue(nr_det["decoded"])
        self.assertTrue(nr_det["nas_decrypted"])
        self.assertFalse(nr_det["nas_encrypted"])
        self.assertEqual(nr_det["cipher_alg"], "NEA0")
        self.assertEqual(nr_det["name"], "Security mode complete（空加密明文）")

    def test_truncated_dl_dcch_and_lte_prefixes(self):
        # Exact captured #41 (NR DL_DCCH rrcReconfiguration truncated at 969/1025 B)
        nr_dl = DECODER["decode_rrc"](dict(
            rat="NR", version=26, pdu_id=4, channel="DL_DCCH", segment_id=0,
            truncated=True, payload_hex="02aa8145",
        ))
        self.assertFalse(nr_dl["decoded"])
        self.assertEqual(nr_dl["reason"], "truncated_rrc")
        self.assertEqual(nr_dl["rrc_prefix_type"], "rrcReconfiguration")
        self.assertEqual(nr_dl["name"], "rrcReconfiguration (truncated)")

        lte_dl = DECODER["decode_rrc"](dict(
            rat="LTE", version=30, pdu_id=9, channel="DL_DCCH", segment_id=0,
            truncated=True, payload_hex="2000",
        ))
        self.assertEqual(lte_dl["rrc_prefix_type"], "rrcConnectionReconfiguration")

        lte_ul = DECODER["decode_rrc"](dict(
            rat="LTE", version=30, pdu_id=11, channel="UL_DCCH", segment_id=0,
            truncated=True, payload_hex="3c01",
        ))
        self.assertEqual(lte_ul["rrc_prefix_type"], "ueCapabilityInformation")

    def test_paired_plain_nas_with_adjacent_encrypted_rrc(self):
        # Captured #45 (NR DL_DCCH rrcReconfiguration w/ encrypted NAS) + #47 (+13ms B80A Accept)
        r45_hex = (
            "0288804d0150010ef5f8601c00c0501daa00592119031be809067ee00873bb8e0c64c6a8e0040201"
            "10b24044b33a411b84370c6e20dc51bafc034435b633a411b84370c6e20dc51bafc0000202c1f80a"
            "e8b0aea01601f1289ca28dc8a6131cb8c0f294a2b5e80c2d85a0c152d6ae3f013e2e70b37156682d"
            "36bd3aabc59b6a001de02e502041747b333d4fd7c7a195cbb95a7adb2e3056d325961c8ac09701f7"
            "7a440d7371699f4c488f2afa59c7a159bfa26050fbcf093d3f49809bb7d570b6f42cc7a8a40440d4"
            "c3da83a9a85cbf41818a2486155d1e77da94b27e68a8a4cbe775747bc3656846992031f63041363a"
            "76ed1ebdbb81cd322138fcf5f614"
        )
        r47_hex = "7e00680100172e0101c211000901000631310101ff0906060001060001"
        records = [
            dict(seq=45, capture_id="cap-pair", recv_mono_ms=22919755, rat="NR", layer="RRC",
                 channel="DL_DCCH", direction="downlink", payload_hex=r45_hex),
            dict(seq=47, capture_id="cap-pair", recv_mono_ms=22919768, rat="NR", layer="NAS",
                 channel="5GMM", direction="downlink", name="DL NAS transport", payload_hex=r47_hex),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "pair.jsonl")
            jsonl.write_text("".join(json.dumps(r) + "\n" for r in records))
            with patch.dict(DECODER["decode_names"].__globals__,
                            CAPTURE_INDEX=DECODER["CaptureIndex"](),
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={},
                            CAPTURE_PATH=str(jsonl)):
                names = DECODER["worker_response"]("NAMES 10", None)
                self.assertTrue(names["ok"])
                meta45 = names["metadata"]["45"]
                self.assertTrue(meta45["paired_plain_nas"])
                self.assertEqual(meta45["inference_seq"], 47)
                self.assertEqual(meta45["inference_delay_ms"], 13)
                self.assertIn("关联明文 NAS #47:", meta45["inferred_name"])
                self.assertIn("PDU session establishment accept", meta45["inferred_name"])

                det45 = DECODER["worker_response"]("45", None)
                self.assertTrue(det45["detail"]["paired_plain_nas"])
                self.assertIn("PDU session establishment accept", det45["detail"]["inferred_name"])

    def test_causal_pairing_rejects_late_uplink_nas(self):
        # UL RRC #20 precedes UL B80B #24 by 315ms -> must NOT falsely pair #20 with #24,
        # while UL RRC #25 (+1ms after #24) MUST pair with #24.
        ul_enc_hex = "3a0e3f011e5369460786e4a914590000000000000000000000000000000000"
        dereg_hex = "7e0045a9000bf264f0114407453768eecd"
        records = [
            dict(seq=20, capture_id="cap-causal", recv_mono_ms=27153858, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", payload_hex=ul_enc_hex),
            dict(seq=24, capture_id="cap-causal", recv_mono_ms=27154173, rat="NR", layer="NAS",
                 channel="5GMM", direction="uplink", name="MO Deregistration request", payload_hex=dereg_hex),
            dict(seq=25, capture_id="cap-causal", recv_mono_ms=27154174, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", payload_hex=ul_enc_hex),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "causal.jsonl")
            jsonl.write_text("".join(json.dumps(r) + "\n" for r in records))
            with patch.dict(DECODER["decode_names"].__globals__,
                            CAPTURE_INDEX=DECODER["CaptureIndex"](),
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={},
                            CAPTURE_PATH=str(jsonl)):
                names = DECODER["worker_response"]("NAMES 10", None)
                self.assertTrue(names["ok"])
                meta20 = names["metadata"].get("20", {})
                self.assertNotIn("paired_plain_nas", meta20)
                meta25 = names["metadata"]["25"]
                self.assertTrue(meta25["paired_plain_nas"])
                self.assertEqual(meta25["inference_seq"], 24)
                self.assertEqual(meta25["inference_delay_ms"], 1)

    def test_export_decoded_jsonl_enriches_rrc_and_nas(self):
        r85_hex = (
            "10c00880e8a3e7e00417a000bf264f011440106f21625ba2e02f0702b0103770"
            "00bf264f0114407453768eecd7000151796b9e6f6050748100bf664f01144010"
            "6f21625ba0"
        )
        r44_hex = "1359cbd5a326"
        r24_hex = "7e0045a9000bf264f0114407453768eecd"
        ul_enc_hex = "3a0e3f011e5369460786e4a914590000000000000000000000000000000000"
        records = [
            dict(seq=1, capture_id="cap-exp", recv_mono_ms=1000, ts_ms=1796890870000, rat="NR", layer="RRC",
                 channel="UL_CCCH", direction="uplink", name="UL_CCCH", version=26, pdu_id=7, segment_id=0, payload_hex=r44_hex),
            dict(seq=2, capture_id="cap-exp", recv_mono_ms=1010, ts_ms=1796890870010, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", name="UL_DCCH", version=26, pdu_id=9, segment_id=0, payload_hex=r85_hex),
            dict(seq=3, capture_id="cap-exp", recv_mono_ms=1020, ts_ms=1796890870020, rat="NR", layer="NAS",
                 channel="5GMM", direction="uplink", name="MO Deregistration request", payload_hex=r24_hex),
            dict(seq=4, capture_id="cap-exp", recv_mono_ms=1021, ts_ms=1796890870021, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", name="UL_DCCH", version=26, pdu_id=9, segment_id=0, payload_hex=ul_enc_hex),
            dict(seq=5, capture_id="cap-exp", recv_mono_ms=1030, ts_ms=1796890870030, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", name="RRC OTA (truncated)", version=26, pdu_id=9, segment_id=0,
                 truncated=True, declared_payload_len=3907, payload_hex="4a842357"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "in.jsonl")
            jsonl.write_text("".join(json.dumps(r) + "\n" for r in records))
            buf = io.StringIO()
            with patch.dict(DECODER["export_decoded_jsonl"].__globals__,
                            CAPTURE_INDEX=DECODER["CaptureIndex"](),
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={}):
                cnt = DECODER["export_decoded_jsonl"](str(jsonl), buf)
            self.assertEqual(cnt, 5)
            out_rows = [json.loads(ln) for ln in buf.getvalue().splitlines() if ln.strip()]
            self.assertEqual(out_rows[0]["name"], "rrcSetupRequest")
            self.assertEqual(out_rows[0]["raw_name"], "UL_CCCH")
            self.assertTrue(out_rows[0]["decoded"])
            self.assertEqual(out_rows[1]["name"], "rrcSetupComplete / Registration request")
            self.assertEqual(out_rows[1]["embedded_nas"][0]["name"], "Registration request")
            self.assertEqual(out_rows[3]["name"], "ulInformationTransfer / NAS（已加密）")
            self.assertIn("关联明文 NAS #3:", out_rows[3]["inferred_name"])
            self.assertEqual(out_rows[4]["name"], "ueCapabilityInformation (truncated)")
            self.assertEqual(out_rows[4]["rrc_prefix_type"], "ueCapabilityInformation")

    def test_export_pcap_wireshark_exported_pdu(self):
        records = [
            dict(seq=1, ts_ms=1796890870123, rat="NR", layer="RRC", channel="UL_DCCH", direction="uplink", payload_hex="0a00"),
            dict(seq=2, ts_ms=1796890870456, rat="LTE", layer="RRC", channel="UL_CCCH", direction="uplink", payload_hex="5bd64c30761c"),
            dict(seq=3, ts_ms=1796890870789, rat="NR", layer="NAS", channel="5GMM", direction="downlink", payload_hex="7e00441b"),
            dict(seq=4, ts_ms=1796890871000, rat="LTE", layer="NAS", channel="ESM", direction="", payload_hex="5205c101"),
            dict(seq=5, ts_ms=1796890871500, rat="NR", layer="NAS", channel="5GMM", direction="uplink", diag_observed=True, payload_hex=""),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "pcap.jsonl")
            jsonl.write_text("".join(json.dumps(r) + "\n" for r in records))
            buf = io.BytesIO()
            cnt = DECODER["export_pcap"](str(jsonl), buf)
            self.assertEqual(cnt, 4)
            data = buf.getvalue()
            magic, vmaj, vmin, _, _, snaplen, linktype = struct.unpack_from("<IHHiIII", data, 0)
            self.assertEqual((magic, vmaj, vmin, snaplen, linktype), (0xA1B2C3D4, 2, 4, 65535, 252))
            off = 24
            parsed = []
            while off < len(data):
                ts_s, ts_us, incl_len, orig_len = struct.unpack_from("<IIII", data, off)
                self.assertEqual(incl_len, orig_len)
                off += 16
                pkt = data[off:off + incl_len]
                off += incl_len
                p = 0
                tags = {}
                while p + 4 <= len(pkt):
                    tag, tlen = struct.unpack_from(">HH", pkt, p)
                    p += 4
                    if tag == 0 and tlen == 0:
                        break
                    tags[tag] = pkt[p:p + tlen]
                    p += tlen
                dname = tags.get(0x000C).rstrip(b"\x00").decode("ascii")
                self.assertEqual(len(tags.get(0x000C)) % 4, 0)
                parsed.append((ts_s, ts_us, dname, tags.get(0x0023), pkt[p:].hex()))
            self.assertEqual(parsed, [
                (1796890870, 123000, "nr-rrc.ul.dcch", b"\x00\x00\x00\x00", "0a00"),
                (1796890870, 456000, "lte-rrc.ul.ccch", b"\x00\x00\x00\x00", "5bd64c30761c"),
                (1796890870, 789000, "nas-5gs", b"\x00\x00\x00\x01", "7e00441b"),
                (1796890871, 0, "nas-eps", None, "5205c101"),
            ])

    def test_nr_sib5_pdu22_and_unknown_roundtrip_fallback(self):
        sib5_hex = (
            "4e3800c95531897ea530e039d554c625fa94c280e4314c625fa94c380ce55131"
            "897ea530e0096540c625fa94c381328ed31897ea530e02f1430c625fa94c381d38c831897ea531"
        )
        # 1) Legacy UNKNOWN + pdu_id=22 (also verifies direction inference & PCAP export)
        legacy_rec = dict(
            seq=12, rat="NR", layer="RRC", direction="unknown", channel="UNKNOWN",
            version=26, pdu_id=22, ts_ms=1796950315594, payload_hex=sib5_hex,
        )
        det_legacy, _ = DECODER["decode_record_cached"](legacy_rec)
        self.assertTrue(det_legacy["decoded"])
        self.assertEqual(det_legacy["asn1_type"], "SIB5")
        self.assertEqual(det_legacy["name"], "sib5")
        self.assertEqual(det_legacy["direction"], "downlink")
        self.assertIn("carrierFreqListEUTRA", det_legacy["value"])

        # 2) New C mapping channel="SIB5"
        mapped_rec = dict(
            seq=12, rat="NR", layer="RRC", direction="downlink", channel="SIB5",
            version=26, pdu_id=22, ts_ms=1796950315594, payload_hex=sib5_hex,
        )
        det_mapped, _ = DECODER["decode_record_cached"](mapped_rec)
        self.assertTrue(det_mapped["decoded"])
        self.assertEqual(det_mapped["name"], "sib5")

        # 3) Round-trip fallback even without pdu_id=22 (e.g. generic UNKNOWN)
        rt_rec = dict(
            seq=99, rat="NR", layer="RRC", direction="unknown", channel="UNKNOWN",
            version=28, pdu_id=99, payload_hex=sib5_hex,
        )
        det_rt, _ = DECODER["decode_record_cached"](rt_rec)
        self.assertTrue(det_rt["decoded"])
        self.assertEqual(det_rt["asn1_type"], "SIB5")
        self.assertEqual(det_rt["direction"], "downlink")

        # 4) PCAP export maps legacy #12 to nr-rrc.sib5 with downlink direction
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "sib5.jsonl")
            jsonl.write_text(json.dumps(legacy_rec) + "\n")
            buf = io.BytesIO()
            self.assertEqual(DECODER["export_pcap"](str(jsonl), buf), 1)
            pkt = buf.getvalue()[40:]
            self.assertIn(b"nr-rrc.sib5\x00", pkt)
            self.assertIn(b"\x00\x23\x00\x04\x00\x00\x00\x01", pkt)

    def test_sht_labels_exclusive_pairing_and_pcapng_export(self):
        # Captured #22/#23/#24/#26 and #56/#58 sequence verifying Bug 1, Bug 2, Bug 3 + PCAPNG comments
        r22_hex = "7e00572d101dc3b62bbd1ec97ee3b6afcb59185763"
        r23_hex = "3a0e3f013030f511847e2b557c83f4d73be09cfb22019c461492da25f31600"
        r24_hex = "3a0b3f027ad65ed1002d460ce66a8374ce0fbacb256f18cb80"
        r26_hex = "3a053f0177d2185600a29f3600"
        r56_hex = (
            "0088804d0150010ef5f8601c00c0501daa00592119031be809067ee00873bb8e0c6497a8c0040201"
            "10b24044b33a411b84370c6e20dc51bafc034435b633a411b84370c6e20dc51bafc00002026df80"
            "b38ee2d0411f236d48ffeab588fba620aaa9547c18a266c8d0df36e5e81fe79c4fabff8e631305"
            "48c57df692626965010d425d5338826d82cf71f3ef4ad8516a2b514add7c395b87ed4db4d2217b63"
            "89bbe69d078b70d3ede91823ff611bb40c44b1c85bb0a3364ff8073975d777b3d9eadc66ead5c051"
            "52666a782c69654c3d3bd2aded3d2c7599cf889b61a7e26bcf6b0c4a2ab451a94cd88"
        )
        r58_hex = (
            "7e006801008c2e022fc212000901000631200101ff0106060190060190593329090218f00f243ea7"
            "9f2c2204010000007900060120410101057b005080000310240e001f000100000000000000000001"
            "000310240e001f000100000000000000000033000200000110240e00f8f805000000000000000000"
            "28000110240e00f8f80500000000000000000034250403494d531202"
        )
        records = [
            dict(seq=22, capture_id="cap-bug", recv_mono_ms=41401823, ts_ms=1796952885000, rat="NR", layer="NAS",
                 channel="5GMM", direction="uplink", name="Authentication response", pci=660, arfcn=620640, payload_hex=r22_hex),
            dict(seq=23, capture_id="cap-bug", recv_mono_ms=41401858, ts_ms=1796952885035, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", name="UL_DCCH", version=26, pdu_id=9, segment_id=0, pci=660, arfcn=620640, payload_hex=r23_hex),
            dict(seq=24, capture_id="cap-bug", recv_mono_ms=41401859, ts_ms=1796952885036, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", name="UL_DCCH", version=26, pdu_id=9, segment_id=0, pci=660, arfcn=620640, payload_hex=r24_hex),
            dict(seq=26, capture_id="cap-bug", recv_mono_ms=41401908, ts_ms=1796952885085, rat="NR", layer="RRC",
                 channel="UL_DCCH", direction="uplink", name="UL_DCCH", version=26, pdu_id=9, segment_id=0, pci=660, arfcn=620640, payload_hex=r26_hex),
            dict(seq=56, capture_id="cap-bug", recv_mono_ms=41406603, ts_ms=1796952889000, rat="NR", layer="RRC",
                 channel="DL_DCCH", direction="downlink", name="DL_DCCH", version=26, pdu_id=4, segment_id=0, pci=660, arfcn=620640, payload_hex=r56_hex),
            dict(seq=58, capture_id="cap-bug", recv_mono_ms=41406623, ts_ms=1796952889020, rat="NR", layer="NAS",
                 channel="5GMM", direction="downlink", name="DL NAS transport", payload_hex=r58_hex),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "bugs.jsonl")
            jsonl.write_text("".join(json.dumps(r) + "\n" for r in records))
            jbuf = io.StringIO()
            with patch.dict(DECODER["export_decoded_jsonl"].__globals__,
                            CAPTURE_INDEX=DECODER["CaptureIndex"](),
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={}):
                cnt = DECODER["export_decoded_jsonl"](str(jsonl), jbuf)
            self.assertEqual(cnt, 6)
            by_seq = {r["seq"]: r for r in (json.loads(ln) for ln in jbuf.getvalue().splitlines() if ln.strip())}

            # Bug 3: SHT integers and descriptions
            self.assertEqual(by_seq[22]["security_header_type"], 0)
            self.assertIn("SHT=0", by_seq[22]["security_header_label"])
            self.assertEqual(by_seq[23]["embedded_nas"][0]["security_header_type"], 2)
            self.assertIn("SHT=2", by_seq[23]["security_header_label"])
            self.assertEqual(by_seq[24]["embedded_nas"][0]["security_header_type"], 4)
            self.assertIn("Security Mode Complete", by_seq[24]["security_header_label"])

            # Bug 1: #22 pairs ONLY with #23; #24 (SHT=4) and #26 (too short) do NOT falsely pair with #22
            self.assertIn("关联明文 NAS #22: Authentication response", by_seq[23]["inferred_name"])
            self.assertIsNone(by_seq[24].get("inferred_name"))
            self.assertIsNone(by_seq[26].get("inferred_name"))

            # Bug 2: forward-paired #56 includes full inner PDU session establishment accept name from #58
            self.assertEqual(
                by_seq[56]["inferred_name"],
                "关联明文 NAS #58: DL NAS transport / PDU session establishment accept",
            )

            # PCAPNG export validates SHB, IDB(DLT=252), and EPB comments
            pbuf = io.BytesIO()
            with patch.dict(DECODER["export_pcapng"].__globals__,
                            CAPTURE_INDEX=DECODER["CaptureIndex"](),
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={}):
                pcnt = DECODER["export_pcapng"](str(jsonl), pbuf)
            self.assertEqual(pcnt, 6)
            pdata = pbuf.getvalue()
            off = 0
            blocks = []
            while off < len(pdata):
                btype, blen = struct.unpack_from("<II", pdata, off)
                self.assertEqual(blen % 4, 0)
                trailer, = struct.unpack_from("<I", pdata, off + blen - 4)
                self.assertEqual(blen, trailer)
                blocks.append((btype, pdata[off + 8:off + blen - 4]))
                off += blen
            self.assertEqual(off, len(pdata))
            self.assertEqual(blocks[0][0], 0x0A0D0D0A)  # SHB
            self.assertEqual(blocks[1][0], 0x00000001)  # IDB
            idb_linktype, = struct.unpack_from("<H", blocks[1][1], 0)
            self.assertEqual(idb_linktype, 252)
            epbs = [body for btype, body in blocks[2:] if btype == 0x00000006]
            self.assertEqual(len(epbs), 6)
            comments = []
            for epb in epbs:
                _, _, _, cap_len, orig_len = struct.unpack_from("<IIIII", epb, 0)
                self.assertEqual(cap_len, orig_len)
                opt_off = 20 + cap_len + ((-cap_len) % 4)
                epb_opts = {}
                while opt_off + 4 <= len(epb):
                    ocode, olen = struct.unpack_from("<HH", epb, opt_off)
                    opt_off += 4
                    if ocode == 0 and olen == 0:
                        break
                    epb_opts[ocode] = epb[opt_off:opt_off + olen]
                    opt_off += olen + ((-olen) % 4)
                comments.append(epb_opts.get(1, b"").decode("utf-8"))
            self.assertIn("#24", comments[2])
            self.assertIn("PCI=660", comments[2])
            self.assertIn("SHT=4", comments[2])
            self.assertIn("PDU session establishment accept", comments[4])

    def test_truncated_nr_ue_capability_partial_decode_and_pcapng(self):
        cap_hex = (
            "4a822351b86914e015fa09001c039e80d59200f16a0002c08a000008003a0102"
            "418f4047b003c1326439f22d7a0abd825e819f604f81e3c471e479f63cfb024c"
            "8f7e83bf60dfb048d8d3ec81f6093b069d835ec59f6127b0b458b5e47af10010"
            "18093170099c3d20d400c48340008080260300c4702ea8d89bac1184341020e9"
            "08c00a2d95454245af4157b04bc639f30c7942c0e071f004200000610180e0801"
            "70015f001c0057c001c20801b2800028000000502a0f801ac1184341020f108c"
            "0082d95454045af18e7cc33e50b0381c7c004200000610180e0804ffc000003f"
            "f0000003801000a0541f013582308682041e21180105b2a8a808b5e31cf9867ca"
            "1607038f8008400000c20301c1009fc0000007f0000000700200140a83e03eb04"
            "610d04083c4230020b655150116bc639f30cf942c0e071f00108000018406038"
            "2013f8000000fe0000000e00400281507c1bd608c21a08107884600416caa2a0"
            "22d78c73e619f28581c0e3e0021000003080c0704027fc000001ff0000001c00"
            "800502a0f805ac1184341020f108c0082d95454045af18e7cc33e50b0381c7c0"
            "04200000610180e0804ffc000003ff0000003801000a0551b097582308682041"
            "d21180145b2a8a848b5e82af60978c73e618f28581c0e3e008400000c20301c1"
            "004e002b0003800ac0003801000a0551b133582308682041d21180145b2a8a84"
            "8b5e82af60978c73e618f28581c0e3e008400000c20301c1002e002be003800a"
            "f800384100365000050000000a0541f04f582308682041e21180105b2a8a808b"
            "5e31cf9867ca1607038f8008400000c20301c1009fc0000007f0000000700200"
            "140ea3614606b04610d04083a4230028b655150916bd055ec12f18e7cc31e50b"
            "0381c7c01080000184060382005c0057c0070015f0007082006ca0000a000000"
            "140aa36276b04610d04083a4230028b655150916bd055ec12f18e7cc31e50b03"
            "81c7c01080000184060382005c0003c0070000f0007082006ca0000a00000014"
            "0aa3613eb04610d04083a4230028b655150916bd055ec12f18e7cc31e50b0381"
            "c7c01080000184060382005c0057c0070015f0007082006ca4000a4000001403"
            "20038000000a940e0002002908122a1700000300807134000029cc24542e0000"
            "060000c02000082048a85c00000c038181b00140409158b8000018070389a000"
            "02ce6132a170000030000601c00041024542e00000606c0e2680000e3984ea85"
            "c00000c000181b001384091587800001c4d0800247309d587800001c4d000022"
            "7309f50b8000018000389a000000e6122a1700000389a00184d00039cc27542c"
            "0001c04000e2680"
        )
        rec = dict(
            seq=34, rat="NR", layer="RRC", direction="uplink", channel="UL_DCCH",
            name="RRC OTA (truncated)", version=26, pdu_id=9, segment_id=0,
            pci=660, arfcn=620640, ts_ms=1796956057299, truncated=True,
            declared_payload_len=3403, payload_hex=cap_hex,
        )
        det = DECODER["decode_rrc"](rec)
        self.assertFalse(det["decoded"])
        self.assertEqual(det["reason"], "truncated_rrc")
        self.assertEqual(det["rrc_prefix_type"], "ueCapabilityInformation")
        self.assertTrue(det["partial_decoded"])
        self.assertEqual(det["ue_nr_release"], "rel17")
        self.assertEqual(det["ue_nr_bands"], [78, 1, 5, 8, 28, 3, 38, 77, 20, 41, 79, 40])
        self.assertIn("phy-Parameters", det["value"]["ue-NR-Capability"])
        self.assertIn("n78", det["text"])

        with tempfile.TemporaryDirectory() as tmp:
            jsonl = Path(tmp, "trunc_cap.jsonl")
            jsonl.write_text(json.dumps(rec) + "\n")
            pbuf = io.BytesIO()
            with patch.dict(DECODER["export_pcapng"].__globals__,
                            CAPTURE_INDEX=DECODER["CaptureIndex"](),
                            DETAIL_CACHE={}, DETAIL_CACHE_BYTES=0, NAME_CACHE={}):
                cnt = DECODER["export_pcapng"](str(jsonl), pbuf)
            self.assertEqual(cnt, 2)
            pdata = pbuf.getvalue()
            off, epbs = 0, []
            while off < len(pdata):
                btype, blen = struct.unpack_from("<II", pdata, off)
                body = pdata[off + 8:off + blen - 4]
                if btype == 0x00000006:
                    _, _, _, cap_len, orig_len = struct.unpack_from("<IIIII", body, 0)
                    frame = body[20:20 + cap_len]
                    o = 20 + cap_len + ((-cap_len) % 4)
                    cmt = ""
                    while o + 4 <= len(body):
                        oc, ol = struct.unpack_from("<HH", body, o)
                        o += 4
                        if oc == 0 and ol == 0:
                            break
                        if oc == 1:
                            cmt = body[o:o + ol].decode("utf-8")
                        o += ol + ((-ol) % 4)
                    epbs.append((cap_len, orig_len, frame, cmt))
                off += blen
            self.assertEqual(len(epbs), 2)
            self.assertEqual(epbs[0][1] - epbs[0][0], 3403 - 969)
            self.assertIn(b"nr-rrc.ul.dcch", epbs[0][2])
            self.assertIn("截断 969/3403 B", epbs[0][3])
            self.assertEqual(epbs[1][1] - epbs[1][0], 3398 - 964)
            self.assertIn(b"nr-rrc.ue_nr_cap", epbs[1][2])
            self.assertIn("UE-NR-Capability", epbs[1][3])
            self.assertIn("rel17", epbs[1][3])
            self.assertIn("n78", epbs[1][3])


if __name__ == "__main__":
    unittest.main()
