#!/usr/bin/env python3
"""Decode U60 4G/5G RRC & NAS signalling JSONL records on demand or as a warm worker.

The C capture engine owns raw framing and de-duplication. This helper performs
3GPP ASN.1 UPER RRC & NAS decoding via pycrate without ever discarding raw PDUs.
"""
import hashlib
import importlib
import json
import os
import re
import socket
import sys
import time
import warnings
import stat
import tempfile
import threading
from queue import PriorityQueue
from itertools import count
from itertools import islice
from contextlib import redirect_stdout

warnings.filterwarnings("ignore", category=SyntaxWarning)

NR_RRC_TYPES = {
    "BCCH_BCH": ["BCCH_BCH_Message"],
    "BCCH_DL_SCH": ["BCCH_DL_SCH_Message"],
    "DL_CCCH": ["DL_CCCH_Message"],
    "DL_DCCH": ["DL_DCCH_Message"],
    "MCCH": ["MCCH_Message"],
    "PCCH": ["PCCH_Message"],
    "UL_CCCH": ["UL_CCCH_Message"],
    "UL_CCCH1": ["UL_CCCH1_Message"],
    "UL_DCCH": ["UL_DCCH_Message"],
    "RRC_RECONF": ["RRCReconfiguration", "DL_DCCH_Message"],
    "RRC_RECONF_COMPLETE": ["RRCReconfigurationComplete", "UL_DCCH_Message"],
    "RADIO_BEARER_CONFIG": ["RadioBearerConfig"],
}

LTE_RRC_TYPES = {
    "BCCH_BCH": ["BCCH_BCH_Message"],
    "BCCH_DL_SCH": ["BCCH_DL_SCH_Message"],
    "MCCH": ["MCCH_Message"],
    "PCCH": ["PCCH_Message"],
    "DL_CCCH": ["DL_CCCH_Message"],
    "DL_DCCH": ["DL_DCCH_Message"],
    "UL_CCCH": ["UL_CCCH_Message"],
    "UL_DCCH": ["UL_DCCH_Message"],
}

# 3GPP TS 24.501 Table 9.7.2: infer direction for B800 5GSM when vendor slot has none.
NAS_5GSM_DIRECTIONS = {
    0xC1: "uplink", 0xC6: "uplink", 0xC9: "uplink",
    0xCC: "uplink", 0xCD: "uplink", 0xD1: "uplink", 0xD4: "uplink",
    0xC2: "downlink", 0xC3: "downlink", 0xC5: "downlink",
    0xC7: "downlink", 0xCA: "downlink", 0xCB: "downlink",
    0xD2: "downlink", 0xD3: "downlink",
}

SEC_HDR_NAMES = {
    1: "Integrity protected",
    2: "Integrity protected and ciphered",
    3: "Integrity protected with new security context",
    4: "Integrity protected and ciphered with new security context",
}

WORKER_SOCKET = '/tmp/u60-signaling-worker.sock'
CAPTURE_PATH = '/tmp/u60-signaling.jsonl'
MAX_COMMAND = 32
MAX_RESPONSE = 4 * 1024 * 1024
MAX_RECORD = 256 * 1024
INDEX_BATCH = 2 * 1024 * 1024
INDEX_LIMIT = 20000
WORKER_IDLE_SEC = 600
WORKER_STATUS = "/tmp/u60-signaling-decoder-status.json"
WORKER_LOCK = "/tmp/u60-signaling-decoder.lock"
CACHE_LIMIT = 512
CACHE_BYTES_LIMIT = 4 * 1024 * 1024
DETAIL_CACHE = {}  # compact JSON bytes, one writer (DecodeLane)
DETAIL_CACHE_BYTES = 0
CACHE_LOCK = threading.Lock()
INDEX_LOCK = threading.Lock()
STATE_LOCK = threading.RLock()
IPC_CLIENTS = 6
DETAIL_SLOTS = 3
PREWARM_MODULES = {'NAS5G': 'pycrate_mobile.NAS5G', 'NASLTE': 'pycrate_mobile.NASLTE',
                   'NR_RRC': 'pycrate_asn1dir.RRCNR', 'LTE_RRC': 'pycrate_asn1dir.RRCLTE'}
NAME_CACHE = {}
NAME_CACHE_LIMIT = 2048
NAMES_DECODE_BUDGET = 8
NAMES_RRC_CHANNELS = (
    "DL_DCCH",
    "UL_DCCH",
    "DL_CCCH",
    "UL_CCCH",
    "UL_CCCH1",
    "PCCH",
    "BCCH_DL_SCH",
    "BCCH_BCH",
    "RRC_RECONF",
    "RRC_RECONF_COMPLETE",
)
WORKER_STATE = {
    "pid": 0,
    "state": "stopped",
    "loaded": [],
    "requests": 0,
    "decoded_records": 0,
    "cache_hits": 0,
    "cache_entries": 0,
}


def json_value(value):
    """Convert pycrate values without leaking byte objects into JSON."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (bytes, bytearray)):
        return {"hex": bytes(value).hex()}
    if isinstance(value, tuple):
        if len(value) == 2 and isinstance(value[0], str):
            return {"choice": value[0], "value": json_value(value[1])}
        if (
            len(value) == 2
            and isinstance(value[0], int)
            and isinstance(value[1], int)
            and not isinstance(value[0], bool)
            and not isinstance(value[1], bool)
            and value[0] >= 0
            and value[1] >= 0
        ):
            number, bits = value
            if bits == 0:
                if number == 0:
                    return {"value": 0, "bits": 0, "hex": ""}
                return [json_value(item) for item in value]
            width = (bits + 7) // 8
            if number.bit_length() <= width * 8:
                return {
                    "value": number,
                    "bits": bits,
                    "hex": number.to_bytes(width, "big", signed=False).hex(),
                }
        return [json_value(item) for item in value]
    if isinstance(value, list):
        return [json_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): json_value(item) for key, item in value.items()}
    return str(value)


def rrc_message_name(value):
    if not isinstance(value, dict):
        return None
    message = value.get("message")
    if isinstance(message, tuple) and len(message) == 2:
        branch, inner = message
        if branch == "c1" and isinstance(inner, tuple) and len(inner) == 2:
            return inner[0]
        if branch == "messageClassExtension" and isinstance(inner, tuple) and len(inner) == 2:
            if inner[0] == "c2" and isinstance(inner[1], tuple) and len(inner[1]) == 2:
                return inner[1][0]
            return inner[0]
        return branch
    if isinstance(message, dict):
        return "MasterInformationBlock"
    crit = value.get("criticalExtensions")
    if isinstance(crit, tuple) and len(crit) == 2:
        branch, inner = crit
        if branch in ("c1", "c2") and isinstance(inner, tuple) and len(inner) == 2:
            return inner[0]
        if branch != "criticalExtensionsFuture":
            return branch
    return None


def ciphered_nas(payload):
    # TS 24.501 / 24.301 security header types 2 and 4 include ciphering.
    if len(payload) >= 8 and payload[0] == 0x7E and (payload[1] & 0x0F) in (2, 4):
        return True
    return len(payload) >= 7 and (payload[0] & 0x0F) == 7 and ((payload[0] >> 4) & 0x0F) in (2, 4)


def parse_ciphered_nas_header(payload, rat):
    """Decode the unencrypted outer 3GPP TS 24.501 / TS 24.301 security header."""
    if rat == "NR" and len(payload) >= 8 and payload[0] == 0x7E:
        sht = payload[1] & 0x0F
        mac_hex = payload[2:6].hex()
        sqn = payload[6]
        enc_body = payload[7:]
        sht_desc = "%d (%s)" % (sht, SEC_HDR_NAMES.get(sht, "Ciphered"))
        tree = {
            "name": "5GS Security Protected NAS Message",
            "children": [
                {"name": "EPD", "value": "126 (5GS mobility management)"},
                {"name": "SecurityHeaderType", "value": sht_desc},
                {"name": "MessageAuthenticationCode", "value": "0x" + mac_hex},
                {"name": "SequenceNumber", "value": str(sqn)},
                {"name": "CipheredNASMessage", "value": "%d B (%s)" % (len(enc_body), enc_body.hex())},
            ],
        }
        text = (
            "### 5GS Security Protected NAS Message ###\n"
            "  <EPD : 126 (5GS mobility management)>\n"
            "  <SecurityHeaderType : %s>\n"
            "  <MessageAuthenticationCode : 0x%s>\n"
            "  <SequenceNumber : %d>\n"
            "  <CipheredNASMessage : %d bytes (%s)>"
        ) % (sht_desc, mac_hex, sqn, len(enc_body), enc_body.hex())
        return tree, text
    if len(payload) >= 7 and (payload[0] & 0x0F) == 7:
        sht = (payload[0] >> 4) & 0x0F
        mac_hex = payload[1:5].hex()
        sqn = payload[5]
        enc_body = payload[6:]
        sht_desc = "%d (%s)" % (sht, SEC_HDR_NAMES.get(sht, "Ciphered"))
        tree = {
            "name": "EPS Security Protected EMM NAS Message",
            "children": [
                {"name": "ProtocolDiscriminator", "value": "7 (EPS mobility management)"},
                {"name": "SecurityHeaderType", "value": sht_desc},
                {"name": "MessageAuthenticationCode", "value": "0x" + mac_hex},
                {"name": "SequenceNumber", "value": str(sqn)},
                {"name": "CipheredNASMessage", "value": "%d B (%s)" % (len(enc_body), enc_body.hex())},
            ],
        }
        text = (
            "### EPS Security Protected EMM NAS Message ###\n"
            "  <ProtocolDiscriminator : 7 (EPS mobility management)>\n"
            "  <SecurityHeaderType : %s>\n"
            "  <MessageAuthenticationCode : 0x%s>\n"
            "  <SequenceNumber : %d>\n"
            "  <CipheredNASMessage : %d bytes (%s)>"
        ) % (sht_desc, mac_hex, sqn, len(enc_body), enc_body.hex())
        return tree, text
    return None, ""


NAS_FIELD_PREFIXES = ("dedicatednas", "dedicatedinfonas", "nas-pdu", "nas-container")


def carries_ciphered_nas(value, in_nas=False):
    if isinstance(value, dict):
        return any(carries_ciphered_nas(v, in_nas or k.lower().startswith(NAS_FIELD_PREFIXES))
                   for k, v in value.items())
    if isinstance(value, (tuple, list)):
        if isinstance(value, tuple) and len(value) == 2 and isinstance(value[0], str):
            return carries_ciphered_nas(value[1], in_nas or value[0].lower().startswith(NAS_FIELD_PREFIXES))
        return any(carries_ciphered_nas(v, in_nas) for v in value)
    return in_nas and isinstance(value, (bytes, bytearray)) and ciphered_nas(value)


def decode_rrc(record):
    rat = record.get("rat")
    channel = record.get("channel")
    candidates = {"NR": NR_RRC_TYPES, "LTE": LTE_RRC_TYPES}.get(rat, {}).get(channel)
    if not candidates:
        return {
            "decoded": False,
            "reason": "unsupported_rrc_channel",
            "message": "当前 RRC 信道或 PDU 暂不支持 ASN.1 解码，已保留原始数据。",
        }

    payload = bytes.fromhex(record.get("payload_hex", ""))
    if rat == "NR":
        definitions = decoder_module("NR_RRC", "pycrate_asn1dir.RRCNR").NR_RRC_Definitions
    else:
        definitions = decoder_module("LTE_RRC", "pycrate_asn1dir.RRCLTE").EUTRA_RRC_Definitions
    errors = []
    for type_name in candidates:
        try:
            pdu = getattr(definitions, type_name)
            pdu.from_uper(payload)
            value = pdu()
            result = {
                "decoded": True,
                "decoder": "pycrate",
                "asn1_type": type_name,
                "value": json_value(value),
                "text": pdu.to_asn1(),
            }
            name = rrc_message_name(value)
            if name:
                result["name"] = name
            if carries_ciphered_nas(value):
                result.update(
                    name=(name or type_name) + " / NAS（已加密）",
                    nas_encrypted=True,
                    message="外层 RRC ASN.1 已完整解码；内嵌 dedicatedNAS-Message 载荷受安全加密保护。",
                )
            return result
        except Exception as exc:
            errors.append({"asn1_type": type_name, "error": "%s: %s" % (type(exc).__name__, exc)})
    return {
        "decoded": False,
        "reason": "rrc_decode_failed",
        "message": "RRC ASN.1 解码失败，已保留原始数据。",
        "errors": errors,
    }


def nas_text_tree(text):
    """Turn pycrate's consistently indented NAS representation into a tree."""
    root = {"name": "NAS", "children": []}
    stack = [(-1, root)]
    for line in text.splitlines():
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        stripped = line.strip()
        container = re.match(r"^###\s*(.*?)\s*###$", stripped)
        field = re.match(r"^<([^:>]+?)(?:\s*:\s*(.*))?>$", stripped)
        if container:
            node = {"name": container.group(1), "children": []}
        elif field:
            node = {"name": field.group(1).strip(), "value": field.group(2) or ""}
        else:
            node = {"name": stripped}
        while len(stack) > 1 and stack[-1][0] >= indent:
            stack.pop()
        stack[-1][1].setdefault("children", []).append(node)
        if container:
            stack.append((indent, node))
    return root["children"][0] if len(root["children"]) == 1 else root


def gsm_metadata(msg):
    """Inspect only a parsed 5GSM message or N1 SM NAS transport container."""
    if msg._name in ('5GMMULNASTransport', '5GMMDLNASTransport'):
        if msg['PayloadContainerType']['V'].get_val() != 1:
            return {}
        # A successfully parsed N1 message replaces the raw V buffer in this IE.
        msg = next((item for item in msg['PayloadContainer']
                    if item._name.startswith('5GSM')), None)
    if msg is None or not msg._name.startswith('5GSM'):
        return {}
    fields = {item._name: item for item in msg}  # skips transparent (absent) IEs
    header = fields.get('5GSMHeader')
    if header is None:
        return {}
    metadata = {'psi': header['PDUSessID'].get_val(), 'pti': header['PTI'].get_val()}
    if '5GSMCause' in fields:
        for field in fields['5GSMCause']:
            if field._name == '5GSMCause':
                code = field.get_val()
                metadata['cause_code'] = code
                label = field.get_dic().get(code)
                if label:
                    metadata['cause_text'] = label
    return metadata


def decode_nas(record):
    payload = bytes.fromhex(record.get("payload_hex", ""))
    if ciphered_nas(payload):
        hdr_tree, hdr_text = parse_ciphered_nas_header(payload, record.get("rat"))
        return {
            "decoded": bool(hdr_tree is not None),
            "decoder": "3gpp-sec-hdr",
            "name": "NAS（已加密）",
            "nas_encrypted": True,
            "reason": "ciphered_nas",
            "value": hdr_tree,
            "text": hdr_text,
            "message": "NAS 安全头指示内层载荷已加密（内层消息类型不可见），以下展示外层明文安全头（MAC / SQN）与原始字节。",
        }
    if record.get("rat") == "NR":
        nas = decoder_module("NAS5G", "pycrate_mobile.NAS5G")
        msg, err = nas.parse_NAS5G(payload)
    elif record.get("rat") == "LTE":
        nas = decoder_module("NASLTE", "pycrate_mobile.NASLTE")
        pd = payload[0] & 15 if payload else None
        direction = record.get("direction")
        if pd == 2:
            msg, err = nas.parse_NASLTE_MO(payload, sec_hdr=False)
        elif pd != 7:
            msg, err = None, 97
        elif direction == "downlink":
            msg, err = nas.parse_NASLTE_MT(payload)
        else:
            msg, err = nas.parse_NASLTE_MO(payload)
            if direction != "uplink":
                other, other_err = nas.parse_NASLTE_MT(payload)
                if not err and not other_err and msg.show() != other.show():
                    return {"decoded": False, "reason": "ambiguous_lte_nas_direction"}
                if err and not other_err:
                    msg, err = other, other_err
    else:
        return {"decoded": False, "reason": "unsupported_nas_rat"}
    text = msg.show() if msg is not None else ""
    result = {
        "decoded": bool(msg is not None and not err),
        "decoder": "pycrate",
        "decoder_class": type(msg).__name__ if msg is not None else None,
        "decode_error": err,
        "value": nas_text_tree(text) if text else None,
        "text": text,
    }
    if result['decoded'] and record.get('rat') == 'NR':
        result.update(gsm_metadata(msg))
    labels = []

    def header_names(node):
        children = node.get("children", [])
        if node["name"] in ("5GMMHeader", "5GSMHeader", "EMMHeader", "ESMHeader"):
            for field in children:
                if field["name"] == "Type":
                    match = re.fullmatch(r"\d+\s*\((.+)\)", field.get("value", ""))
                    if match:
                        labels.append(match.group(1))
        for child in children:
            header_names(child)

    if text and result["value"]:
        header_names(result["value"])
    if labels:
        result["name"] = " / ".join(labels)
        if len(labels) > 1:
            result.update(outer_name=labels[0], inner_name=labels[-1])
    elif result["decoded"] and type(msg).__name__ == "EMMServiceRequest":
        result["name"] = "Service request"
    if not result["decoded"]:
        result["reason"] = "nas_decode_incomplete"
        result["message"] = "NAS 未能完整解码；安全保护或不支持的字段将以原始数据保留。"
    return result


def inferred_nas_direction(record):
    """Infer only missing B800 5GSM direction; preserve known source direction."""
    if record.get("direction") not in (None, "", "unknown"):
        return None
    if record.get("rat") != "NR" or record.get("channel") != "5GSM":
        return None
    try:
        payload = bytes.fromhex(record.get("payload_hex", ""))
    except (TypeError, ValueError):
        return None
    if len(payload) < 4 or payload[0] != 0x2E:
        return None
    return NAS_5GSM_DIRECTIONS.get(payload[3])


class CaptureIndex:
    """Index complete JSONL records from one capture, advancing in bounded batches."""
    def __init__(self):
        self.identity = None
        self.offset = self.size = 0
        self.discard_line = False
        self.prefix = b''
        self.mtime = None
        self.entries = {}
        self.pending = False

    def refresh(self, handle):
        info = os.fstat(handle.fileno())
        identity = (info.st_dev, info.st_ino)
        # The producer may truncate and regrow the same inode between polls.
        # Its first record begins with capture_id. Appending preserves this prefix.
        handle.seek(0)
        prefix = handle.read(min(info.st_size, 256))
        if (self.identity != identity or info.st_size < self.size or not prefix.startswith(self.prefix)
                or (info.st_size == self.size and self.mtime != info.st_mtime_ns)):
            self.__init__()
            self.identity = identity
        self.prefix, self.mtime = prefix, info.st_mtime_ns
        self.size = info.st_size
        handle.seek(self.offset)
        stop = min(self.size, self.offset + INDEX_BATCH)
        scanned = 0
        while self.offset < stop and scanned < 2048:
            scanned += 1
            start = self.offset
            line = handle.readline(min(MAX_RECORD + 1, self.size - start))
            if not line:
                break
            complete = line.endswith(b'\n')
            if self.discard_line or len(line) > MAX_RECORD:
                self.discard_line = not complete
                self.offset = handle.tell()
                continue
            if not complete:
                break
            self.offset = handle.tell()
            try:
                record = json.loads(line)
                seq = record.get('seq') if isinstance(record, dict) else None
                if type(seq) is not int or seq <= 0:
                    continue
                key = detail_cache_key(record)
            except (ValueError, TypeError, RecursionError):
                continue
            eligible = record.get('layer') != 'RRC' or record.get('channel') in NAMES_RRC_CHANNELS
            self.entries[seq] = (start, len(line), key, eligible)
            if len(self.entries) > INDEX_LIMIT:
                self.entries.pop(next(iter(self.entries)))
        self.pending = (self.offset >= stop or scanned == 2048) and self.offset < self.size

    def read(self, handle, seq):
        entry = self.entries.get(seq)
        if entry:
            handle.seek(entry[0])
            record = json.loads(handle.read(entry[1]))
            if isinstance(record, dict) and record.get('seq') == seq:
                return record
        return None


CAPTURE_INDEX = CaptureIndex()


def lookup_record(path, sequence):
    # Open under the lock: an fd from before a rotation must never switch the
    # shared index back to the old generation. Release between scan batches.
    deadline = time.monotonic() + 10
    while True:
        with INDEX_LOCK:
            try:
                with open(path, 'rb') as handle:
                    CAPTURE_INDEX.refresh(handle)
                    record = CAPTURE_INDEX.read(handle, sequence)
            except FileNotFoundError:
                CAPTURE_INDEX.__init__()
                return None, False
            if record is not None or not CAPTURE_INDEX.pending or time.monotonic() >= deadline:
                return record, CAPTURE_INDEX.pending


def load_record(path, sequence):
    return lookup_record(path, sequence)[0]


def update_worker_state(**changes):
    with STATE_LOCK:
        WORKER_STATE.update(changes)
        WORKER_STATE["cache_entries"] = len(DETAIL_CACHE)
        WORKER_STATE["updated_ts"] = int(time.time())
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=os.path.dirname(WORKER_STATUS),
                                         prefix='.decoder-status-', delete=False) as handle:
            json.dump(WORKER_STATE, handle, ensure_ascii=False)
            handle.write('\n')
        os.replace(handle.name, WORKER_STATUS)


def detail_cache_key(record):
    parts = [
        6,
        record.get("direction"),
        record.get("rat"),
        record.get("layer"),
        record.get("channel"),
        record.get("version"),
        record.get("pdu_id"),
        record.get("payload_hex", ""),
    ]
    raw = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def cached_detail(key):
    with CACHE_LOCK:
        encoded = DETAIL_CACHE.get(key)
    if encoded is not None:
        with STATE_LOCK:
            WORKER_STATE["cache_hits"] += 1
        return json.loads(encoded)


def decode_record_cached(record):
    global DETAIL_CACHE_BYTES
    key = detail_cache_key(record)
    cached = cached_detail(key)
    if cached is not None:
        return cached, True
    try:
        with redirect_stdout(sys.stderr):
            if record.get("layer") == "RRC":
                detail = decode_rrc(record)
            elif record.get("layer") == "NAS" or record.get("layer") in ("5GMM", "5GSM", "EMM", "ESM"):
                detail = decode_nas(record)
            else:
                detail = {"decoded": False, "reason": "unsupported_layer"}
    except Exception as exc:
        detail = {
            "decoded": False,
            "reason": "decoder_exception",
            "message": "解码器异常，原始信令仍可查看。",
            "error": "%s: %s" % (type(exc).__name__, exc),
        }
    direction = inferred_nas_direction(record)
    if direction:
        detail["direction"] = direction
    encoded = json.dumps(detail, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    with CACHE_LOCK:
        if len(encoded) <= CACHE_BYTES_LIMIT:
            while (len(DETAIL_CACHE) >= CACHE_LIMIT or
                   DETAIL_CACHE_BYTES + len(encoded) > CACHE_BYTES_LIMIT):
                DETAIL_CACHE_BYTES -= len(DETAIL_CACHE.pop(next(iter(DETAIL_CACHE))))
            DETAIL_CACHE[key] = encoded
            DETAIL_CACHE_BYTES += len(encoded)
        NAME_CACHE[key] = (detail.get('name'), detail.get('direction'),
                           {k: detail[k] for k in ('psi', 'pti', 'cause_code', 'cause_text') if k in detail})
        if len(NAME_CACHE) > NAME_CACHE_LIMIT:
            NAME_CACHE.pop(next(iter(NAME_CACHE)))
    with STATE_LOCK:
        WORKER_STATE["decoded_records"] += 1
    return detail, False


class DecodeLane:
    """One pycrate owner. The IPC slots bound detail waiters and each queued record."""
    def __init__(self):
        self.jobs = PriorityQueue(maxsize=DETAIL_SLOTS + NAMES_DECODE_BUDGET + 2)
        self.order = count()
        self.detail_slots = threading.BoundedSemaphore(DETAIL_SLOTS)
        self.names = set()
        self.names_lock = threading.Lock()
        self.thread = threading.Thread(target=self.run, name='pycrate')
        self.thread.start()

    def submit(self, priority, function, *args):
        done, outcome = threading.Event(), []
        self.jobs.put_nowait((priority, next(self.order), done, outcome, function, args))
        return done, outcome

    def run(self):
        while True:
            _, _, done, outcome, function, args = self.jobs.get()
            if function is None:
                return
            try:
                outcome.append(function(*args))
            except Exception as exc:
                outcome.append(exc)
            finally:
                done.set()
            del done, outcome, function, args

    def enqueue_name(self, key, record):
        with self.names_lock:
            if key in self.names or len(self.names) >= NAMES_DECODE_BUDGET:
                return
            self.names.add(key)
        self.submit(1, self.decode_name, key, record)

    def decode_name(self, key, record):
        try:
            decode_record_cached(record)
        finally:
            with self.names_lock:
                self.names.remove(key)

    def close(self):
        self.submit(2, None)
        self.thread.join()


def decode_names(path, limit, lane=None):
    names, directions, metadata = {}, {}, {}
    misses = []
    with INDEX_LOCK:
        try:
            with open(path, 'rb') as handle:
                CAPTURE_INDEX.refresh(handle)
                rows = [(seq, CAPTURE_INDEX.entries[seq]) for seq in islice(reversed(CAPTURE_INDEX.entries), limit)]
                for seq, (_, _, key, eligible) in rows:
                    if eligible and key not in NAME_CACHE and len(misses) < NAMES_DECODE_BUDGET:
                        record = CAPTURE_INDEX.read(handle, seq)
                        if record is not None:
                            misses.append((key, record))
        except FileNotFoundError:
            CAPTURE_INDEX.__init__()
            rows = []
        pending = CAPTURE_INDEX.pending
    for key, record in misses:
        if lane is None:
            decode_record_cached(record)
        else:
            lane.enqueue_name(key, record)
    with CACHE_LOCK:
        for seq, (_, _, key, _) in rows:
            name, direction, fields = NAME_CACHE.get(key, (None, None, None))
            if name:
                names[str(seq)] = name
            if direction:
                directions[str(seq)] = direction
            if fields:
                metadata[str(seq)] = fields
    return {'ok': True, 'names': names, 'directions': directions, 'metadata': metadata,
            'records': len(rows), 'index_pending': pending, 'cache_entries': len(DETAIL_CACHE)}


def decoder_module(label, module_name):
    if label in WORKER_STATE["loaded"]:
        return sys.modules[module_name]
    worker = WORKER_STATE["pid"] != 0
    if worker:
        update_worker_state(state="loading", loading=label)
    try:
        module = importlib.import_module(module_name)
    except Exception as exc:
        error = '%s: %s' % (type(exc).__name__, exc)
        with STATE_LOCK:
            WORKER_STATE.setdefault('import_errors', {})[label] = error
            if worker:
                update_worker_state(state='error', loading=None, last_error=error)
        raise
    with STATE_LOCK:
        WORKER_STATE['loaded'].append(label)
        errors = WORKER_STATE.get('import_errors', {})
        errors.pop(label, None)
        if worker:
            update_worker_state(state='error' if errors else 'ready', loading=None,
                                last_error=next(iter(errors.values()), None))
    return module


def parse_command(frame):
    if len(frame) > MAX_COMMAND or not re.fullmatch(
            rb'(?:PING|NAMES(?: [1-9][0-9]{0,3})?|[1-9][0-9]{0,9})\n', frame):
        raise ValueError('invalid_command')
    command = frame[:-1].decode('ascii')
    if command.startswith('NAMES ') and int(command[6:]) > 2000:
        raise ValueError('invalid_limit')
    return command


def worker_response(command, lane):
    if command == 'PING':
        with STATE_LOCK:
            state = dict(WORKER_STATE)
            state['loaded'] = list(state['loaded'])
            if 'import_errors' in state:
                state['import_errors'] = dict(state['import_errors'])
            return {'ok': True, 'worker': state}
    if command.startswith('NAMES'):
        return decode_names(CAPTURE_PATH, int(command[6:]) if ' ' in command else 500, lane)
    sequence = int(command)
    record, pending = lookup_record(CAPTURE_PATH, sequence)
    if record is None:
        return {'ok': False, 'error': 'index_pending' if pending else 'record_not_found',
                'seq': sequence}
    detail = cached_detail(detail_cache_key(record))
    cache_hit = detail is not None
    if not cache_hit:
        if not lane.detail_slots.acquire(blocking=False):
            return {'ok': False, 'error': 'worker_busy', 'seq': sequence}
        try:
            done, outcome = lane.submit(0, decode_record_cached, record)
            done.wait()
            if isinstance(outcome[0], Exception):
                raise outcome[0]
            detail, cache_hit = outcome[0]
        finally:
            lane.detail_slots.release()
    if detail.get("name"):
        record["name"] = detail["name"]
    if detail.get("direction"):
        record["direction"] = detail["direction"]
    return {
        "ok": True,
        "record": record,
        "detail": detail,
        "worker": {"cache_hit": cache_hit, "pid": os.getpid()},
    }


def receive_frame(conn, limit, timeout):
    """One frame per connection: require the sender to finish its write side."""
    deadline = time.monotonic() + timeout
    data = bytearray()
    while len(data) <= limit:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('frame_timeout')
        conn.settimeout(remaining)
        chunk = conn.recv(min(65536, limit + 1 - len(data)))
        if not chunk:
            if data.endswith(b'\n') and data.count(b'\n') == 1:
                return bytes(data)
            raise ValueError('incomplete_frame')
        data.extend(chunk)
    raise ValueError('oversized_frame')


def client_main():
    try:
        frame = sys.stdin.buffer.read(MAX_COMMAND + 1)
        parse_command(frame)
        info = os.lstat(WORKER_SOCKET)
        if (not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError('invalid_worker_socket')
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(2)
            conn.connect(WORKER_SOCKET)
            conn.sendall(frame)
            conn.shutdown(socket.SHUT_WR)
            response = receive_frame(conn, MAX_RESPONSE, 45)
        sys.stdout.buffer.write(response)
        return 0
    except (OSError, ValueError) as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}))
        return 1


def serve_client(conn, lane, slots):
    try:
        with conn:
            try:
                frame = receive_frame(conn, MAX_COMMAND, 2)
                response = worker_response(parse_command(frame), lane)
            except Exception as exc:
                response = {'ok': False, 'error': '%s: %s' % (type(exc).__name__, exc)}
            with STATE_LOCK:
                update_worker_state(requests=WORKER_STATE['requests'] + 1, last_request_ts=int(time.time()))
            wire = json.dumps(response, ensure_ascii=False).encode('utf-8') + b'\n'
            if len(wire) > MAX_RESPONSE:
                wire = b'{"ok":false,"error":"response_too_large"}\n'
            conn.settimeout(2)
            conn.sendall(wire)
    except OSError:
        pass
    finally:
        slots.release()


def serve_connections(server):
    lane = DecodeLane()
    slots = threading.BoundedSemaphore(IPC_CLIENTS)
    clients = []
    try:
        prewarm = os.environ.get('U60_SIGNALING_PREWARM', '')
        if prewarm in PREWARM_MODULES:
            lane.submit(1, decoder_module, prewarm, PREWARM_MODULES[prewarm])
        server.settimeout(1.0)
        last_active = time.monotonic()
        while time.monotonic() - last_active < WORKER_IDLE_SEC:
            try:
                conn, _ = server.accept()
            except socket.timeout:
                continue
            last_active = time.monotonic()
            if not slots.acquire(blocking=False):
                with conn:
                    try:
                        conn.settimeout(0.05)
                        conn.sendall(b'{"ok":false,"error":"worker_busy"}\n')
                    except OSError:
                        pass
                continue
            clients = [client for client in clients if client.is_alive()]
            client = threading.Thread(target=serve_client, args=(conn, lane, slots))
            clients.append(client)
            client.start()
    finally:
        for client in clients:
            client.join()
        lane.close()


def worker_main():
    import fcntl
    os.umask(0o077)
    fd = os.open(WORKER_LOCK, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
        os.close(fd)
        raise ValueError('invalid_worker_lock')
    lock_file = os.fdopen(fd, 'r+')
    try:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock_file.close()
        return 0

    WORKER_STATE["pid"] = os.getpid()
    update_worker_state(state="starting", started_ts=int(time.time()), last_error=None)
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    bound = False
    try:
        try:
            stale = os.lstat(WORKER_SOCKET)
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISSOCK(stale.st_mode) or stale.st_uid != os.geteuid():
                raise ValueError('invalid_stale_socket')
            os.unlink(WORKER_SOCKET)
        server.bind(WORKER_SOCKET)
        bound = True
        os.chmod(WORKER_SOCKET, 0o600)
        server.listen(8)
        update_worker_state(state="ready", loading=None)
        serve_connections(server)
        update_worker_state(state="idle_timeout")
        return 0
    except Exception as exc:
        error = "%s: %s" % (type(exc).__name__, exc)
        print("worker failed: %s" % error, file=sys.stderr)
        update_worker_state(state="error", last_error=error)
        return 1
    finally:
        server.close()
        if bound:
            os.unlink(WORKER_SOCKET)
        lock_file.close()


def main():
    if len(sys.argv) == 2 and sys.argv[1] == "--worker":
        return worker_main()
    if len(sys.argv) == 2 and sys.argv[1] == '--client':
        return client_main()
    if len(sys.argv) != 3:
        print(json.dumps({'ok': False, 'error': 'usage: u60-signaling-decode.py JSONL SEQ | --worker | --client'}))
        return 2
    try:
        sequence = int(sys.argv[2], 10)
        if sequence <= 0:
            raise ValueError("sequence must be positive")
        record = load_record(sys.argv[1], sequence)
        while record is None and CAPTURE_INDEX.pending:
            record = load_record(sys.argv[1], sequence)
        if record is None:
            print(json.dumps({"ok": False, "error": "record_not_found", "seq": sequence}))
            return 3
        detail, _ = decode_record_cached(record)
        if detail.get("name"):
            record["name"] = detail["name"]
        if detail.get("direction"):
            record["direction"] = detail["direction"]
        print(json.dumps({"ok": True, "record": record, "detail": detail}, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
