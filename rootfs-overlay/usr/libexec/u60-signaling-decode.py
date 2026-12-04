#!/usr/bin/env python3
"""Decode one U60 signalling JSONL record on demand.

The capture agent owns raw framing and de-duplication. This helper only performs
protocol decoding, so an unsupported or malformed PDU never discards raw data.
"""
import hashlib
import importlib
import json
import os
import re
import socket
import sys
import time
from collections import deque
from contextlib import redirect_stdout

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

# 3GPP TS 24.501 Table 9.7.2. B800 has no direction in the vendor
# framing, so infer it from the 5GSM message type without overriding B801.
NAS_5GSM_DIRECTIONS = {
    0xC1: "uplink", 0xC6: "uplink", 0xC9: "uplink",
    0xCC: "uplink", 0xCD: "uplink", 0xD1: "uplink", 0xD4: "uplink",
    0xC2: "downlink", 0xC3: "downlink", 0xC5: "downlink",
    0xC7: "downlink", 0xCA: "downlink", 0xCB: "downlink",
    0xD2: "downlink", 0xD3: "downlink",
}


WORKER_HOST = "127.0.0.1"
WORKER_PORT = 59525
WORKER_IDLE_SEC = 600
WORKER_STATUS = "/tmp/u60-signaling-decoder-status.json"
CACHE_LIMIT = 512
DETAIL_CACHE = {}
NAME_CACHE = {}  # Small summaries survive eviction of large detail trees.
NAME_CACHE_LIMIT = 2048
NAMES_DECODE_BUDGET = 8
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
        if len(value) == 2 and isinstance(value[0], int) and isinstance(value[1], int):
            number, bits = value
            width = max(1, (bits + 7) // 8)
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
    if not (isinstance(message, tuple) and len(message) == 2):
        return None
    branch, inner = message
    if branch == "c1" and isinstance(inner, tuple) and len(inner) == 2:
        return inner[0]
    return branch


def ciphered_nas(payload):
    # TS 24.501/24.301 security header types 2 and 4 include ciphering.
    if len(payload) >= 8 and payload[:2] in (b'\x7e\x02', b'\x7e\x04'):
        return True
    return len(payload) >= 7 and payload[0] in (0x27, 0x47)


def carries_ciphered_nas(value, in_nas=False):
    if isinstance(value, dict):
        return any(carries_ciphered_nas(v, in_nas or k.lower().startswith(('dedicatednas', 'nas-pdu')))
                   for k, v in value.items())
    if isinstance(value, (tuple, list)):
        if isinstance(value, tuple) and len(value) == 2 and isinstance(value[0], str):
            return carries_ciphered_nas(value[1], in_nas or value[0].lower().startswith(('dedicatednas', 'nas-pdu')))
        return any(carries_ciphered_nas(v, in_nas) for v in value)
    return in_nas and isinstance(value, bytes) and ciphered_nas(value)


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
                result.update(name=(name or type_name) + " / NAS（已加密）", nas_encrypted=True)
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


def decode_nas(record):
    payload = bytes.fromhex(record.get("payload_hex", ""))
    if ciphered_nas(payload):
        return {"decoded": False, "name": "NAS（已加密）", "nas_encrypted": True,
                "reason": "ciphered_nas", "message": "NAS 安全头指示加密，内层消息类型未知。"}
    if record.get("rat") == "NR":
        nas = decoder_module("NAS5G", "pycrate_mobile.NAS5G")
        msg, err = nas.parse_NAS5G(payload)
    elif record.get("rat") == "LTE":
        nas = decoder_module("NASLTE", "pycrate_mobile.NASLTE")
        pd = payload[0] & 15 if payload else None
        direction = record.get("direction")
        if pd == 2:
            # ESM uses the high nibble for bearer identity, not EMM security.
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
    # Only decoded NAS headers carry names. Ignore unrelated nested Type IEs
    # and leave opaque (e.g. ciphered) payload containers alone.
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
    if text:
        header_names(result["value"])
    if labels:
        result["name"] = " / ".join(labels)
        if len(labels) > 1:
            result.update(outer_name=labels[0], inner_name=labels[-1])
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


def load_record(path, sequence):
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            record = json.loads(line)
            if int(record.get("seq", -1)) == sequence:
                return record
    return None


def update_worker_state(**changes):
    WORKER_STATE.update(changes)
    WORKER_STATE["cache_entries"] = len(DETAIL_CACHE)
    WORKER_STATE["updated_ts"] = int(time.time())
    tmp_path = "%s.tmp.%d" % (WORKER_STATUS, os.getpid())
    with open(tmp_path, "w", encoding="utf-8") as handle:
        json.dump(WORKER_STATE, handle, ensure_ascii=False)
        handle.write("\n")
    os.replace(tmp_path, WORKER_STATUS)


def detail_cache_key(record):
    parts = [
        4,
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


def decode_record_cached(record):
    key = detail_cache_key(record)
    if key in DETAIL_CACHE:
        WORKER_STATE["cache_hits"] += 1
        return DETAIL_CACHE[key], True
    try:
        # Optional pycrate dependencies can print diagnostics during import.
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
    DETAIL_CACHE[key] = detail
    NAME_CACHE[key] = (detail.get("name"), detail.get("direction"))
    if len(NAME_CACHE) > NAME_CACHE_LIMIT:
        NAME_CACHE.pop(next(iter(NAME_CACHE)))
    while len(DETAIL_CACHE) > CACHE_LIMIT:
        DETAIL_CACHE.pop(next(iter(DETAIL_CACHE)))
    WORKER_STATE["decoded_records"] += 1
    return detail, False


def decode_names(path, limit):
    records = deque(maxlen=limit)
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except Exception:
                continue
            if int(record.get("seq", 0) or 0) > 0:
                records.append(record)
    names = {}
    directions = {}
    budget = NAMES_DECODE_BUDGET
    for record in reversed(records):
        key = detail_cache_key(record)
        if key not in NAME_CACHE:
            # Defer ASN.1 imports and full RRC trees until a detail is opened.
            if budget <= 0 or (record.get("layer") == "RRC" and
                               record.get("channel") not in ("DL_DCCH", "UL_DCCH")):
                continue
            detail, _ = decode_record_cached(record)
            budget -= 1
            name, direction = detail.get("name"), detail.get("direction")
        else:
            name, direction = NAME_CACHE[key]
        if name:
            names[str(record["seq"])] = name
        if direction:
            directions[str(record["seq"])] = direction
    return {
        "ok": True,
        "names": names,
        "directions": directions,
        "records": min(len(records), limit),
        "cache_entries": len(DETAIL_CACHE),
    }


def decoder_module(label, module_name):
    if label in WORKER_STATE["loaded"]:
        return sys.modules[module_name]
    worker = WORKER_STATE["pid"] != 0
    if worker:
        update_worker_state(state="loading", loading=label)
    try:
        module = importlib.import_module(module_name)
        WORKER_STATE["loaded"].append(label)
        return module
    finally:
        if worker:
            update_worker_state(state="ready", loading=None)


def worker_response(command):
    if command == "PING":
        return {"ok": True, "worker": dict(WORKER_STATE)}
    if command.startswith("NAMES"):
        parts = command.split()
        limit = 500
        if len(parts) > 1:
            limit = max(1, min(2000, int(parts[1], 10)))
        return decode_names("/tmp/u60-signaling.jsonl", limit)
    sequence = int(command, 10)
    if sequence <= 0:
        raise ValueError("sequence must be positive")
    record = load_record("/tmp/u60-signaling.jsonl", sequence)
    if record is None:
        return {"ok": False, "error": "record_not_found", "seq": sequence}
    detail, cache_hit = decode_record_cached(record)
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


def worker_main():
    WORKER_STATE["pid"] = os.getpid()
    update_worker_state(state="starting", started_ts=int(time.time()), last_error=None)
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind((WORKER_HOST, WORKER_PORT))
        server.listen(8)
        update_worker_state(state="ready", loading=None)
        server.settimeout(1.0)
        last_active = time.monotonic()
        while time.monotonic() - last_active < WORKER_IDLE_SEC:
            try:
                conn, _ = server.accept()
            except socket.timeout:
                continue
            last_active = time.monotonic()
            try:
                conn.settimeout(45.0)
                data = bytearray()
                while len(data) < 128 and not data.endswith(b"\n"):
                    chunk = conn.recv(128 - len(data))
                    if not chunk:
                        break
                    data.extend(chunk)
                command = bytes(data).decode("ascii", "strict").strip()
                try:
                    response = worker_response(command)
                except Exception as exc:
                    response = {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}
                WORKER_STATE["requests"] += 1
                WORKER_STATE["last_request_ts"] = int(time.time())
                update_worker_state()
                conn.sendall(json.dumps(response, ensure_ascii=False).encode("utf-8") + b"\n")
            except (BrokenPipeError, ConnectionError, socket.timeout):
                pass
            finally:
                conn.close()
        update_worker_state(state="idle_timeout")
        return 0
    except Exception as exc:
        error = "%s: %s" % (type(exc).__name__, exc)
        print("worker failed: %s" % error, file=sys.stderr)
        update_worker_state(state="error", last_error=error)
        return 1
    finally:
        server.close()


def main():
    if len(sys.argv) == 2 and sys.argv[1] == "--worker":
        return worker_main()
    if len(sys.argv) != 3:
        print(json.dumps({"ok": False, "error": "usage: u60-signaling-decode.py JSONL SEQ | --worker"}))
        return 2
    try:
        sequence = int(sys.argv[2], 10)
        if sequence <= 0:
            raise ValueError("sequence must be positive")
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
