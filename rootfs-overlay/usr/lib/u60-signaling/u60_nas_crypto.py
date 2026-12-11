# SPDX-License-Identifier: GPL-3.0-or-later
"""3GPP 4G/5G NAS cryptographic helpers (Milenage, TS 33.501/33.401 KDF, NEA1/2/3).

Pure-Python implementation with optional OpenSSL libcrypto acceleration for AES-128.
Used only when the operator supplies local test-SIM or session keys via
U60_SIGNALING_KEYS or /data/openwrt-custom/state/signaling-keys.json.
"""
import base64
import ctypes
import base64
import ctypes.util
import hashlib
import hmac
import json
import os
import struct
import threading

DEFAULT_KEYS_PATH = "/data/openwrt-custom/state/signaling-keys.json"

_LOCK = threading.Lock()
_OPENSSL_LIB = None
_OPENSSL_TRIED = False
_CACHE_KEY_FP = None
_DERIVED_SESSIONS = {}  # (capture_id, rat) -> dict(k_nas_enc, cipher_alg, abba, auth_key_tag)


# -------------------- GF(2^8) algebraic S-boxes & AES-128 --------------------

def _rotl8(x, n):
    return ((x << n) | (x >> (8 - n))) & 0xFF


def _gf_mul(a, b, poly):
    res = 0
    for _ in range(8):
        if b & 1:
            res ^= a
        hi = a & 0x80
        a = (a << 1) & 0xFF
        if hi:
            a ^= poly & 0xFF
        b >>= 1
    return res


def _gf_pow(x, exp, poly):
    r = 1
    base = x & 0xFF
    while exp > 0:
        if exp & 1:
            r = _gf_mul(r, base, poly)
        base = _gf_mul(base, base, poly)
        exp >>= 1
    return r


def _build_aes_sbox():
    sbox = [0] * 256
    for x in range(256):
        q = 0 if x == 0 else _gf_pow(x, 254, 0x11B)
        sbox[x] = q ^ _rotl8(q, 1) ^ _rotl8(q, 2) ^ _rotl8(q, 3) ^ _rotl8(q, 4) ^ 0x63
    return tuple(sbox)


def _build_snow_sq():
    sq = [0] * 256
    for x in range(256):
        # 3GPP TS 35.216 Dickson polynomial g49(x) over GF(2^8) mod 0x169 + 0x25
        acc = 0
        for e in (1, 9, 13, 15, 33, 41, 45, 47, 49):
            acc ^= _gf_pow(x, e, 0x169)
        sq[x] = acc ^ 0x25
    return tuple(sq)


_AES_SBOX = _build_aes_sbox()
_SNOW_SQ = _build_snow_sq()
_RCON = (0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36)


def _load_openssl():
    global _OPENSSL_LIB, _OPENSSL_TRIED
    with _LOCK:
        if _OPENSSL_TRIED:
            return _OPENSSL_LIB
        _OPENSSL_TRIED = True
        candidates = []
        for path in ("/usr/lib/libcrypto.so.3", "/proc/1/root/usr/lib/libcrypto.so.3",
                     "/lib/x86_64-linux-gnu/libcrypto.so.3", "/usr/lib/x86_64-linux-gnu/libcrypto.so.3"):
            if os.path.exists(path):
                candidates.append(path)
        found = ctypes.util.find_library("crypto")
        if found:
            candidates.append(found)
        for path in candidates:
            try:
                lib = ctypes.CDLL(path)
                lib.EVP_CIPHER_CTX_new.restype = ctypes.c_void_p
                lib.EVP_CIPHER_CTX_free.argtypes = [ctypes.c_void_p]
                lib.EVP_aes_128_ecb.restype = ctypes.c_void_p
                lib.EVP_EncryptInit_ex.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                                                   ctypes.c_char_p, ctypes.c_char_p]
                lib.EVP_EncryptInit_ex.restype = ctypes.c_int
                lib.EVP_CIPHER_CTX_set_padding.argtypes = [ctypes.c_void_p, ctypes.c_int]
                lib.EVP_EncryptUpdate.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int),
                                                  ctypes.c_char_p, ctypes.c_int]
                lib.EVP_EncryptUpdate.restype = ctypes.c_int
                _OPENSSL_LIB = lib
                return lib
            except OSError:
                continue
        return None


def _aes128_expand(key):
    rk = list(key)
    for i in range(10):
        t = [rk[-3], rk[-2], rk[-1], rk[-4]]
        t = [_AES_SBOX[b] for b in t]
        t[0] ^= _RCON[i]
        for j in range(4):
            rk.append(rk[-16] ^ t[j])
        for _ in range(12):
            rk.append(rk[-16] ^ rk[-4])
    return rk


def _aes128_block_py(key, block):
    rk = _aes128_expand(key)
    s = [block[i] ^ rk[i] for i in range(16)]
    for rnd in range(1, 11):
        s = [_AES_SBOX[b] for b in s]
        # ShiftRows (column-major 4x4 state)
        s = [
            s[0], s[5], s[10], s[15],
            s[4], s[9], s[14], s[3],
            s[8], s[13], s[2], s[7],
            s[12], s[1], s[6], s[11],
        ]
        if rnd < 10:
            ns = []
            for c in range(0, 16, 4):
                a0, a1, a2, a3 = s[c], s[c + 1], s[c + 2], s[c + 3]
                ns.append(_gf_mul(a0, 2, 0x11B) ^ _gf_mul(a1, 3, 0x11B) ^ a2 ^ a3)
                ns.append(a0 ^ _gf_mul(a1, 2, 0x11B) ^ _gf_mul(a2, 3, 0x11B) ^ a3)
                ns.append(a0 ^ a1 ^ _gf_mul(a2, 2, 0x11B) ^ _gf_mul(a3, 3, 0x11B))
                ns.append(_gf_mul(a0, 3, 0x11B) ^ a1 ^ a2 ^ _gf_mul(a3, 2, 0x11B))
            s = ns
        off = rnd * 16
        s = [s[i] ^ rk[off + i] for i in range(16)]
    return bytes(s)


def aes128_ecb_block(key, block):
    if len(key) != 16 or len(block) != 16:
        raise ValueError("AES-128 requires 16-byte key and 16-byte block")
    lib = _load_openssl()
    if lib is not None:
        ctx = lib.EVP_CIPHER_CTX_new()
        if ctx:
            try:
                out = ctypes.create_string_buffer(32)
                outl = ctypes.c_int(0)
                if (lib.EVP_EncryptInit_ex(ctx, lib.EVP_aes_128_ecb(), None, key, None) == 1
                        and lib.EVP_CIPHER_CTX_set_padding(ctx, 0) == 1
                        and lib.EVP_EncryptUpdate(ctx, out, ctypes.byref(outl), block, 16) == 1
                        and outl.value == 16):
                    return out.raw[:16]
            finally:
                lib.EVP_CIPHER_CTX_free(ctx)
    return _aes128_block_py(key, block)


def _xor_bytes(a, b):
    return bytes(x ^ y for x, y in zip(a, b))


# -------------------- Milenage (3GPP TS 35.206) --------------------

def compute_opc(k, op):
    return _xor_bytes(aes128_ecb_block(k, op), op)


def _rot128(b, r_bytes):
    if r_bytes == 0:
        return b
    return b[r_bytes:] + b[:r_bytes]


def milenage_f2345(k, opc, rand):
    """Compute (res, ck, ik, ak) from 16-byte K, OPc, and RAND."""
    temp = aes128_ecb_block(k, _xor_bytes(rand, opc))
    base = _xor_bytes(temp, opc)

    def _round(rot_bytes, c_byte):
        buf = bytearray(_rot128(base, rot_bytes))
        buf[15] ^= c_byte
        return _xor_bytes(aes128_ecb_block(k, bytes(buf)), opc)

    out2 = _round(0, 1)
    out3 = _round(4, 2)
    out4 = _round(8, 4)
    out5 = _round(12, 8)
    return out2[8:16], out3, out4, out2[0:6], out5[0:6]


# -------------------- 3GPP KDF (TS 33.501 / TS 33.401) --------------------

def kdf_3gpp(key, fc, *params):
    parts = [bytes([fc])]
    for p in params:
        parts.append(p)
        parts.append(struct.pack(">H", len(p)))
    return hmac.new(key, b"".join(parts), hashlib.sha256).digest()


def derive_k_ausf(ck, ik, snn, sqn_xor_ak):
    return kdf_3gpp(ck + ik, 0x6A, snn.encode("ascii"), sqn_xor_ak)


def derive_k_seaf(k_ausf, snn):
    return kdf_3gpp(k_ausf, 0x6C, snn.encode("ascii"))


def derive_k_amf(k_seaf, supi, abba=b"\x00\x00"):
    return kdf_3gpp(k_seaf, 0x6D, supi.encode("ascii"), abba)


def derive_k_nas_5g(k_amf, alg_type, alg_id):
    return kdf_3gpp(k_amf, 0x69, bytes([alg_type]), bytes([alg_id]))[16:]


def derive_k_asme(ck, ik, plmn_id_3b, sqn_xor_ak):
    return kdf_3gpp(ck + ik, 0x10, plmn_id_3b, sqn_xor_ak)


def derive_k_nas_lte(k_asme, alg_type, alg_id):
    return kdf_3gpp(k_asme, 0x15, bytes([alg_type]), bytes([alg_id]))[16:]


# -------------------- 128-NEA2 / 128-EEA2 (AES-128-CTR) --------------------

def nea2_eea2_crypt(key, count, bearer, direction, data):
    """Encrypt or decrypt using 128-NEA2 / 128-EEA2 (AES-128-CTR)."""
    if len(key) != 16:
        raise ValueError("NEA2/EEA2 requires 16-byte key")
    prefix = struct.pack(">IB", count & 0xFFFFFFFF, ((bearer & 0x1F) << 3) | ((direction & 1) << 2)) + b"\x00" * 3
    out = bytearray(len(data))
    blk_idx = 0
    for off in range(0, len(data), 16):
        iv = prefix + struct.pack(">Q", blk_idx)
        ks = aes128_ecb_block(key, iv)
        chunk = data[off:off + 16]
        for j, b in enumerate(chunk):
            out[off + j] = b ^ ks[j]
        blk_idx += 1
    return bytes(out)


# -------------------- 128-NEA1 / 128-EEA1 (SNOW 3G, TS 35.216) --------------------

def _snow_mul_x(v, c):
    if v & 0x80:
        return ((v << 1) ^ c) & 0xFF
    return (v << 1) & 0xFF


def _snow_mul_x_pow(v, i, c):
    for _ in range(i):
        v = _snow_mul_x(v, c)
    return v


def _snow_mul_alpha(c):
    return (
        (_snow_mul_x_pow(c, 23, 0xA9) << 24)
        | (_snow_mul_x_pow(c, 245, 0xA9) << 16)
        | (_snow_mul_x_pow(c, 48, 0xA9) << 8)
        | _snow_mul_x_pow(c, 239, 0xA9)
    )


def _snow_div_alpha(c):
    return (
        (_snow_mul_x_pow(c, 16, 0xA9) << 24)
        | (_snow_mul_x_pow(c, 39, 0xA9) << 16)
        | (_snow_mul_x_pow(c, 6, 0xA9) << 8)
        | _snow_mul_x_pow(c, 64, 0xA9)
    )


def _snow_s1(w):
    w0, w1, w2, w3 = (w >> 24) & 0xFF, (w >> 16) & 0xFF, (w >> 8) & 0xFF, w & 0xFF
    s0, s1, s2, s3 = _AES_SBOX[w0], _AES_SBOX[w1], _AES_SBOX[w2], _AES_SBOX[w3]
    r0 = _snow_mul_x(s0, 0x1B) ^ s1 ^ s2 ^ _snow_mul_x(s3, 0x1B) ^ s3
    r1 = _snow_mul_x(s0, 0x1B) ^ s0 ^ _snow_mul_x(s1, 0x1B) ^ s2 ^ s3
    r2 = s0 ^ _snow_mul_x(s1, 0x1B) ^ s1 ^ _snow_mul_x(s2, 0x1B) ^ s3
    r3 = s0 ^ s1 ^ _snow_mul_x(s2, 0x1B) ^ s2 ^ _snow_mul_x(s3, 0x1B)
    return (r0 << 24) | (r1 << 16) | (r2 << 8) | r3


def _snow_s2(w):
    w0, w1, w2, w3 = (w >> 24) & 0xFF, (w >> 16) & 0xFF, (w >> 8) & 0xFF, w & 0xFF
    s0, s1, s2, s3 = _SNOW_SQ[w0], _SNOW_SQ[w1], _SNOW_SQ[w2], _SNOW_SQ[w3]
    r0 = _snow_mul_x(s0, 0x69) ^ s1 ^ s2 ^ _snow_mul_x(s3, 0x69) ^ s3
    r1 = _snow_mul_x(s0, 0x69) ^ s0 ^ _snow_mul_x(s1, 0x69) ^ s2 ^ s3
    r2 = s0 ^ _snow_mul_x(s1, 0x69) ^ s1 ^ _snow_mul_x(s2, 0x69) ^ s3
    r3 = s0 ^ s1 ^ _snow_mul_x(s2, 0x69) ^ s2 ^ _snow_mul_x(s3, 0x69)
    return (r0 << 24) | (r1 << 16) | (r2 << 8) | r3


def snow3g_keystream(key, iv, n_words):
    """Generate n_words 32-bit keystream words per 3GPP TS 35.216."""
    k3, k2, k1, k0 = struct.unpack(">4I", key)
    k = (k0, k1, k2, k3)
    s = [0] * 16
    s[15] = k[3] ^ iv[0]
    s[14] = k[2]
    s[13] = k[1]
    s[12] = k[0] ^ iv[1]
    s[11] = k[3] ^ 0xFFFFFFFF
    s[10] = k[2] ^ 0xFFFFFFFF ^ iv[2]
    s[9] = k[1] ^ 0xFFFFFFFF ^ iv[3]
    s[8] = k[0] ^ 0xFFFFFFFF
    s[7] = k[3]
    s[6] = k[2]
    s[5] = k[1]
    s[4] = k[0]
    s[3] = k[3] ^ 0xFFFFFFFF
    s[2] = k[2] ^ 0xFFFFFFFF
    s[1] = k[1] ^ 0xFFFFFFFF
    s[0] = k[0] ^ 0xFFFFFFFF
    r1 = r2 = r3 = 0

    def clock_fsm():
        nonlocal r1, r2, r3
        f = ((s[15] + r1) & 0xFFFFFFFF) ^ r2
        r = (r2 + (r3 ^ s[5])) & 0xFFFFFFFF
        r3 = _snow_s2(r2)
        r2 = _snow_s1(r1)
        r1 = r
        return f

    def clock_lfsr(f_in):
        v = ((s[0] << 8) & 0xFFFFFFFF) ^ _snow_mul_alpha(s[0] >> 24) ^ s[2] ^ ((s[11] >> 8) & 0xFFFFFF) ^ _snow_div_alpha(s[11] & 0xFF) ^ f_in
        s[:-1] = s[1:]
        s[15] = v

    for _ in range(32):
        f = clock_fsm()
        clock_lfsr(f)
    clock_fsm()
    clock_lfsr(0)
    words = []
    for _ in range(n_words):
        f = clock_fsm()
        words.append(f ^ s[0])
        clock_lfsr(0)
    return words


def nea1_eea1_crypt(key, count, bearer, direction, data):
    """Encrypt or decrypt using 128-NEA1 / 128-EEA1 (SNOW 3G)."""
    if len(key) != 16:
        raise ValueError("NEA1/EEA1 requires 16-byte key")
    iv3 = count & 0xFFFFFFFF
    iv2 = ((bearer & 0x1F) << 27) | ((direction & 1) << 26)
    iv = (iv2, iv3, iv2, iv3)
    n_words = (len(data) + 3) // 4
    ks_bytes = b"".join(struct.pack(">I", w) for w in snow3g_keystream(key, iv, n_words))
    return _xor_bytes(data, ks_bytes[:len(data)])


# -------------------- 128-NEA3 / 128-EEA3 (ZUC-128, TS 35.221) --------------------

def _build_zuc_s1():
    # S1(x) = A * inv(x) ^ 0x55 in GF(2^8) mod 0x18B (x^8 + x^7 + x^3 + x + 1)
    a_rows = (0x79, 0xBC, 0xD6, 0xE3, 0x7E, 0xB7, 0xDB, 0xED)
    s1 = [0] * 256
    for x in range(256):
        inv = 0 if x == 0 else _gf_pow(x, 254, 0x18B)
        v = 0
        for r in range(8):
            if (bin(inv & a_rows[r]).count("1") & 1) != 0:
                v |= 1 << (7 - r)
        s1[x] = v ^ 0x55
    return tuple(s1)


_ZUC_S0 = tuple(base64.b85decode(
    "K5|<}%HRMq1kqHO3At^{dmH&Oubpb8xGnr02vY-)O-_WF<j&cV-L{2Diz#lb&B6E{b3<vywY~j0V<6Nxc73v^&+S*m^"
    "DMg*AqG{O<L_QEPk&mZ4T4cgU%FTvN*2`@sFEZfjQ`lKE&<c6J4@O|>&f1lkB8SffNw9zv9ve$3L+CIe9SzF$HSIZ"
    "2fu#s3oDmWH9>h{rc4n2ye5^1im;>mz!;SB;pORF(A*JbWL)f7LUj`LbeyUq4u-3~Dgx(c=0u`w!jqrz_WCx`P-vc"
    "FaTPt*K*Zt?j)Qk=B?UhWFzRr(q3Ee)jVBu0fwQ3WMS2<E?szm{"
))
_ZUC_S1 = _build_zuc_s1()
_ZUC_D = (
    0x44D7, 0x26BC, 0x626B, 0x135E, 0x5789, 0x35E2, 0x7135, 0x09AF,
    0x4D78, 0x2F13, 0x6BC4, 0x1AF1, 0x5E26, 0x3C4D, 0x789A, 0x47AC,
)


def _rotl32(x, k):
    return ((x << k) | (x >> (32 - k))) & 0xFFFFFFFF


def _zuc_mul2_p(x, k):
    return ((x << k) | (x >> (31 - k))) & 0x7FFFFFFF


def _zuc_add_p(a, b):
    v = a + b
    return (v & 0x7FFFFFFF) + (v >> 31)


def _zuc_make_u32(a, b, c, d):
    return ((a & 0xFF) << 24) | ((b & 0xFF) << 16) | ((c & 0xFF) << 8) | (d & 0xFF)


def zuc_keystream(key, iv, n_words):
    """Generate n_words 32-bit keystream words per 3GPP TS 35.221 (ZUC-128)."""
    if len(key) != 16 or len(iv) != 16:
        raise ValueError("ZUC-128 requires 16-byte key and 16-byte IV")
    s = [(key[i] << 23) | (_ZUC_D[i] << 8) | iv[i] for i in range(16)]
    r1 = 0
    r2 = 0

    def bit_reorg():
        x0 = (((s[15] & 0x7FFF8000) << 1) | (s[14] & 0xFFFF)) & 0xFFFFFFFF
        x1 = (((s[11] & 0xFFFF) << 16) | (s[9] >> 15)) & 0xFFFFFFFF
        x2 = (((s[7] & 0xFFFF) << 16) | (s[5] >> 15)) & 0xFFFFFFFF
        x3 = (((s[2] & 0xFFFF) << 16) | (s[0] >> 15)) & 0xFFFFFFFF
        return x0, x1, x2, x3

    def f_func(x0, x1, x2):
        nonlocal r1, r2
        w = ((x0 ^ r1) + r2) & 0xFFFFFFFF
        w1 = (r1 + x1) & 0xFFFFFFFF
        w2 = r2 ^ x2
        u1 = ((w1 & 0xFFFF) << 16) | ((w2 >> 16) & 0xFFFF)
        u2 = ((w2 & 0xFFFF) << 16) | ((w1 >> 16) & 0xFFFF)
        u1 = u1 ^ _rotl32(u1, 2) ^ _rotl32(u1, 10) ^ _rotl32(u1, 18) ^ _rotl32(u1, 24)
        u2 = u2 ^ _rotl32(u2, 8) ^ _rotl32(u2, 14) ^ _rotl32(u2, 22) ^ _rotl32(u2, 30)
        r1 = _zuc_make_u32(
            _ZUC_S0[(u1 >> 24) & 0xFF],
            _ZUC_S1[(u1 >> 16) & 0xFF],
            _ZUC_S0[(u1 >> 8) & 0xFF],
            _ZUC_S1[u1 & 0xFF],
        )
        r2 = _zuc_make_u32(
            _ZUC_S0[(u2 >> 24) & 0xFF],
            _ZUC_S1[(u2 >> 16) & 0xFF],
            _ZUC_S0[(u2 >> 8) & 0xFF],
            _ZUC_S1[u2 & 0xFF],
        )
        return w

    def lfsr_step(u_in):
        v = _zuc_add_p(s[0], _zuc_mul2_p(s[0], 8))
        v = _zuc_add_p(v, _zuc_mul2_p(s[4], 20))
        v = _zuc_add_p(v, _zuc_mul2_p(s[10], 21))
        v = _zuc_add_p(v, _zuc_mul2_p(s[13], 17))
        v = _zuc_add_p(v, _zuc_mul2_p(s[15], 15))
        if u_in is not None:
            v = _zuc_add_p(v, u_in)
        if v == 0:
            v = 0x7FFFFFFF
        s[:-1] = s[1:]
        s[15] = v

    for _ in range(32):
        x0, x1, x2, _ = bit_reorg()
        w = f_func(x0, x1, x2)
        lfsr_step(w >> 1)

    x0, x1, x2, _ = bit_reorg()
    f_func(x0, x1, x2)
    lfsr_step(None)

    words = []
    for _ in range(n_words):
        x0, x1, x2, x3 = bit_reorg()
        w = f_func(x0, x1, x2)
        words.append((w ^ x3) & 0xFFFFFFFF)
        lfsr_step(None)
    return words


def nea3_eea3_crypt(key, count, bearer, direction, data):
    """Encrypt or decrypt using 128-NEA3 / 128-EEA3 (ZUC-128)."""
    if len(key) != 16:
        raise ValueError("NEA3/EEA3 requires 16-byte key")
    iv0 = struct.pack(">IB", count & 0xFFFFFFFF, ((bearer & 0x1F) << 3) | ((direction & 1) << 2)) + b"\x00\x00\x00"
    iv = iv0 + iv0
    n_words = (len(data) + 3) // 4
    ks_bytes = b"".join(struct.pack(">I", w) for w in zuc_keystream(key, iv, n_words))
    return _xor_bytes(data, ks_bytes[:len(data)])


# -------------------- NAS Key Store & Automatic Decryption --------------------

_ALG_NAMES_NR = {0: "NEA0", 1: "128-NEA1", 2: "128-NEA2", 3: "128-NEA3"}
_ALG_NAMES_LTE = {0: "EEA0", 1: "128-EEA1", 2: "128-EEA2", 3: "128-EEA3"}
_CONFIG_STAT_CACHE = None  # (path, mtime_ns, size, fingerprint, config_dict)
_OVF_TRACKER = {}  # (capture_id, rat, direction) -> int overflow


def reset_session_cache():
    """Clear derived session keys and tracked sequence overflows (mostly for tests)."""
    with _LOCK:
        _DERIVED_SESSIONS.clear()
        _OVF_TRACKER.clear()


def _keys_path():
    return os.environ.get("U60_SIGNALING_KEYS") or DEFAULT_KEYS_PATH


def _clean_hex(val, expected_len=None):
    if not isinstance(val, str):
        return None
    s = "".join(ch for ch in val.strip() if ch not in " :-\t\r\n")
    if not s:
        return None
    try:
        raw = bytes.fromhex(s)
    except ValueError:
        return None
    if expected_len is not None and len(raw) != expected_len:
        return None
    return raw


def _parse_alg_id(val):
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val if 0 <= val <= 3 else None
    if isinstance(val, str):
        s = val.strip().upper()
        for prefix in ("128-", "NEA", "EEA"):
            if prefix in s and prefix != "128-":
                idx = s.find(prefix)
                tail = s[idx + len(prefix):]
                if tail.isdigit():
                    n = int(tail)
                    return n if 0 <= n <= 3 else None
        if s.isdigit():
            n = int(s)
            return n if 0 <= n <= 3 else None
    return None


def _parse_plmn_and_snn(plmn_val, snn_val):
    plmn_bytes = None
    auto_snn = snn_val.strip() if isinstance(snn_val, str) and snn_val.strip() else None
    if isinstance(plmn_val, str) and plmn_val.strip():
        raw_p = plmn_val.strip()
        hex_p = _clean_hex(raw_p, expected_len=3)
        if hex_p is not None and "-" not in raw_p:
            plmn_bytes = hex_p
            if auto_snn is None:
                mcc = f"{hex_p[0] & 0x0F}{(hex_p[0] >> 4) & 0x0F}{hex_p[1] & 0x0F}"
                mnc_d3 = (hex_p[1] >> 4) & 0x0F
                mnc_d1 = hex_p[2] & 0x0F
                mnc_d2 = (hex_p[2] >> 4) & 0x0F
                mnc = f"{mnc_d1}{mnc_d2}" + (f"{mnc_d3}" if mnc_d3 != 0x0F else "")
                auto_snn = f"5G:mnc{int(mnc):03d}.mcc{int(mcc):03d}.3gppnetwork.org"
        elif "-" in raw_p:
            parts = raw_p.split("-", 1)
            mcc, mnc = parts[0].strip(), parts[1].strip()
            if mcc.isdigit() and len(mcc) == 3 and mnc.isdigit() and len(mnc) in (2, 3):
                d = [int(c) for c in mcc]
                m = [int(c) for c in mnc]
                m3 = 0x0F if len(m) == 2 else m[2]
                plmn_bytes = bytes([(d[1] << 4) | d[0], (m3 << 4) | d[2], (m[1] << 4) | m[0]])
                if auto_snn is None:
                    auto_snn = f"5G:mnc{int(mnc):03d}.mcc{int(mcc):03d}.3gppnetwork.org"
    return plmn_bytes, auto_snn


def _load_key_state():
    global _CONFIG_STAT_CACHE, _CACHE_KEY_FP
    path = _keys_path()
    try:
        st = os.stat(path)
    except OSError:
        with _LOCK:
            if _CACHE_KEY_FP:
                _CACHE_KEY_FP = None
                _CONFIG_STAT_CACHE = None
                _DERIVED_SESSIONS.clear()
                _OVF_TRACKER.clear()
        return "", None

    if st.st_size <= 0 or st.st_size > 262144:
        return "", None

    with _LOCK:
        cached = _CONFIG_STAT_CACHE
        if cached is not None and cached[0] == path and cached[1] == st.st_mtime_ns and cached[2] == st.st_size:
            return cached[3], cached[4]

    try:
        with open(path, "rb") as f:
            raw = f.read()
        data = json.loads(raw.decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return "", None
    if not isinstance(data, dict) or not data:
        return "", None

    fp = hashlib.sha256(raw).hexdigest()[:16]
    ki = _clean_hex(data.get("ki"), 16)
    opc = _clean_hex(data.get("opc"), 16)
    op = _clean_hex(data.get("op"), 16)
    if opc is None and ki is not None and op is not None:
        opc = compute_opc(ki, op)
    plmn_bytes, snn = _parse_plmn_and_snn(data.get("plmn"), data.get("snn"))
    supi = data.get("supi").strip() if isinstance(data.get("supi"), str) and data.get("supi").strip() else None
    cfg = {
        "k_nas_enc_5g": _clean_hex(data.get("k_nas_enc_5g"), 16),
        "nea": _parse_alg_id(data.get("nea")),
        "k_nas_enc_lte": _clean_hex(data.get("k_nas_enc_lte"), 16),
        "eea": _parse_alg_id(data.get("eea")),
        "k_amf": _clean_hex(data.get("k_amf"), 32),
        "k_asme": _clean_hex(data.get("k_asme"), 32),
        "ki": ki,
        "opc": opc,
        "op": op,
        "supi": supi,
        "snn": snn,
        "plmn_bytes": plmn_bytes,
    }
    has_any = any(cfg.get(k) is not None for k in ("k_nas_enc_5g", "k_nas_enc_lte", "k_amf", "k_asme", "ki"))
    if not has_any:
        return "", None

    with _LOCK:
        if _CACHE_KEY_FP != fp:
            _CACHE_KEY_FP = fp
            _DERIVED_SESSIONS.clear()
            _OVF_TRACKER.clear()
        _CONFIG_STAT_CACHE = (path, st.st_mtime_ns, st.st_size, fp, cfg)
    return fp, cfg


def active_key_fingerprint():
    """Return non-empty key config fingerprint when valid decryption keys are configured."""
    fp, _ = _load_key_state()
    return fp


def load_key_config():
    """Return parsed key config dict or None."""
    _, cfg = _load_key_state()
    return cfg


def _unwrap_nas_for_observe(rat, raw_bytes):
    if not raw_bytes or len(raw_bytes) < 3:
        return None
    if rat == "NR":
        if raw_bytes[0] != 0x7E:
            return None
        sht = raw_bytes[1] & 0x0F
        if sht == 0:
            return raw_bytes
        if sht in (1, 3) and len(raw_bytes) >= 10:
            return raw_bytes[7:]
        return None
    if rat == "LTE":
        pd = raw_bytes[0] & 0x0F
        sht = (raw_bytes[0] >> 4) & 0x0F
        if sht == 0:
            return raw_bytes if pd == 0x07 else None
        if sht in (1, 3) and pd == 0x07 and len(raw_bytes) >= 8:
            return raw_bytes[6:]
        return None
    return None


def _parse_nr_auth_req(inner):
    if len(inner) < 22 or inner[0] != 0x7E or inner[1] != 0x00 or inner[2] != 0x56:
        return None
    abba_len = inner[4]
    pos = 5 + abba_len
    if pos > len(inner):
        return None
    abba = inner[5:pos] or b"\x00\x00"
    rand = None
    autn = None
    while pos < len(inner):
        iei = inner[pos]
        if iei == 0x21 and pos + 17 <= len(inner):
            rand = inner[pos + 1:pos + 17]
            pos += 17
        elif iei == 0x20 and pos + 2 <= len(inner):
            ln = inner[pos + 1]
            if pos + 2 + ln > len(inner):
                break
            autn = inner[pos + 2:pos + 2 + ln]
            pos += 2 + ln
        elif iei == 0x78 and pos + 3 <= len(inner):
            ln = struct.unpack(">H", inner[pos + 1:pos + 3])[0]
            pos += 3 + ln
        else:
            break
    if rand is not None and autn is not None and len(autn) >= 6:
        return abba, rand, autn
    return None


def _parse_lte_auth_req(inner):
    if len(inner) < 36 or (inner[0] & 0x0F) != 0x07 or (inner[0] >> 4) != 0x00 or inner[1] != 0x52:
        return None
    rand = inner[3:19]
    autn_len = inner[19]
    if autn_len < 6 or 20 + autn_len > len(inner):
        return None
    return rand, inner[20:20 + autn_len]


def observe_nas_bytes(capture_id, rat, raw_bytes):
    """Inspect plaintext or SHT=1/3 NAS PDUs to derive NR/LTE NAS session keys."""
    fp, cfg = _load_key_state()
    if not fp or cfg is None or rat not in ("NR", "LTE"):
        return
    inner = _unwrap_nas_for_observe(rat, raw_bytes)
    if not inner or len(inner) < 3:
        return

    with _LOCK:
        sess = _DERIVED_SESSIONS.setdefault((capture_id, rat), {})

    if rat == "NR" and inner[0] == 0x7E and inner[1] == 0x00:
        msg_type = inner[2]
        if msg_type == 0x56:
            parsed = _parse_nr_auth_req(inner)
            if parsed and cfg.get("ki") and cfg.get("opc") and cfg.get("snn") and cfg.get("supi"):
                abba, rand, autn = parsed
                _, ck, ik, _, _ = milenage_f2345(cfg["ki"], cfg["opc"], rand)
                k_ausf = derive_k_ausf(ck, ik, cfg["snn"], autn[:6])
                k_seaf = derive_k_seaf(k_ausf, cfg["snn"])
                k_amf = derive_k_amf(k_seaf, cfg["supi"], abba)
                with _LOCK:
                    sess = _DERIVED_SESSIONS.setdefault((capture_id, "NR"), {})
                    sess["k_amf"] = k_amf
                    sess["abba"] = abba
                    sess["auth_key_tag"] = "milenage"
                    if "cipher_alg" in sess:
                        sess["k_nas_enc"] = derive_k_nas_5g(k_amf, 1, sess["cipher_alg"])
        elif msg_type == 0x5D and len(inner) >= 5:
            cipher_alg = (inner[3] >> 4) & 0x07
            if cipher_alg <= 3:
                with _LOCK:
                    sess = _DERIVED_SESSIONS.setdefault((capture_id, "NR"), {})
                    sess["cipher_alg"] = cipher_alg
                    k_amf = sess.get("k_amf") or cfg.get("k_amf")
                    if k_amf is not None:
                        sess["k_nas_enc"] = b"\x00" * 16 if cipher_alg == 0 else derive_k_nas_5g(k_amf, 1, cipher_alg)

    elif rat == "LTE" and (inner[0] & 0x0F) == 0x07 and (inner[0] >> 4) == 0x00:
        msg_type = inner[1]
        if msg_type == 0x52:
            parsed = _parse_lte_auth_req(inner)
            if parsed and cfg.get("ki") and cfg.get("opc") and cfg.get("plmn_bytes"):
                rand, autn = parsed
                _, ck, ik, _, _ = milenage_f2345(cfg["ki"], cfg["opc"], rand)
                k_asme = derive_k_asme(ck, ik, cfg["plmn_bytes"], autn[:6])
                with _LOCK:
                    sess = _DERIVED_SESSIONS.setdefault((capture_id, "LTE"), {})
                    sess["k_asme"] = k_asme
                    sess["auth_key_tag"] = "milenage"
                    if "cipher_alg" in sess:
                        sess["k_nas_enc"] = derive_k_nas_lte(k_asme, 1, sess["cipher_alg"])
        elif msg_type == 0x5D and len(inner) >= 4:
            cipher_alg = (inner[2] >> 4) & 0x07
            if cipher_alg <= 3:
                with _LOCK:
                    sess = _DERIVED_SESSIONS.setdefault((capture_id, "LTE"), {})
                    sess["cipher_alg"] = cipher_alg
                    k_asme = sess.get("k_asme") or cfg.get("k_asme")
                    if k_asme is not None:
                        sess["k_nas_enc"] = b"\x00" * 16 if cipher_alg == 0 else derive_k_nas_lte(k_asme, 1, cipher_alg)


def _plausible_inner_nas(rat, plain):
    if len(plain) < 2:
        return False
    if rat == "NR":
        return len(plain) >= 3 and plain[0] == 0x7E and plain[1] == 0x00 and 0x41 <= plain[2] <= 0x6B
    if rat == "LTE":
        if plain[0] == 0x07 and 0x41 <= plain[1] <= 0x64:
            return True
        if (plain[0] & 0x0F) == 0x02 and 0xC1 <= plain[1] <= 0xE8:
            return True
    return False


def _crypt_by_alg(alg_id, key, count, bearer, dir_bit, ct):
    if alg_id == 0:
        return ct
    if alg_id == 1:
        return nea1_eea1_crypt(key, count, bearer, dir_bit, ct)
    if alg_id == 2:
        return nea2_eea2_crypt(key, count, bearer, dir_bit, ct)
    if alg_id == 3:
        return nea3_eea3_crypt(key, count, bearer, dir_bit, ct)
    raise ValueError(f"Unsupported algorithm id: {alg_id}")


def try_decrypt_nas(payload, rat, direction, capture_id=None, validator=None):
    """Attempt to decrypt ciphered SHT=2/4 5G or LTE NAS PDU using configured/derived keys."""
    fp, cfg = _load_key_state()
    if not fp or cfg is None or rat not in ("NR", "LTE"):
        return None
    if rat == "NR":
        if len(payload) < 8 or payload[0] != 0x7E or (payload[1] & 0x0F) not in (2, 4):
            return None
        bearer = 1
        alg_names = _ALG_NAMES_NR
        sqn = payload[6]
        ct = payload[7:]
    else:
        if len(payload) < 7 or (payload[0] & 0x0F) != 0x07 or ((payload[0] >> 4) & 0x0F) not in (2, 4):
            return None
        bearer = 0
        alg_names = _ALG_NAMES_LTE
        sqn = payload[5]
        ct = payload[6:]

    if direction in ("UL", "uplink"):
        dir_bits = (0,)
    elif direction in ("DL", "downlink"):
        dir_bits = (1,)
    else:
        dir_bits = (0, 1)

    candidates = []
    seen_cands = set()

    def _add_cand(key_bytes, alg_id, source):
        if key_bytes is None or alg_id not in (0, 1, 2, 3):
            return
        sig = (key_bytes, alg_id)
        if sig not in seen_cands:
            seen_cands.add(sig)
            candidates.append((key_bytes, alg_id, source))

    with _LOCK:
        sess = dict(_DERIVED_SESSIONS.get((capture_id, rat)) or {})
        if capture_id is not None and not sess:
            sess = dict(_DERIVED_SESSIONS.get((None, rat)) or {})
        ovf_by_dir = {db: _OVF_TRACKER.get((capture_id, rat, db), 0) for db in dir_bits}

    if "k_nas_enc" in sess and "cipher_alg" in sess:
        _add_cand(sess["k_nas_enc"], sess["cipher_alg"], "derived_session")

    direct_key = cfg.get("k_nas_enc_5g") if rat == "NR" else cfg.get("k_nas_enc_lte")
    direct_alg = cfg.get("nea") if rat == "NR" else cfg.get("eea")
    if direct_key is not None:
        algs = [direct_alg] if direct_alg is not None else [2, 1, 3]
        for a in algs:
            _add_cand(direct_key, a, "direct_k_nas_enc")

    root_key = cfg.get("k_amf") if rat == "NR" else cfg.get("k_asme")
    if root_key is not None:
        algs = [sess["cipher_alg"]] if "cipher_alg" in sess else ([direct_alg] if direct_alg is not None else [2, 1, 3])
        derive_fn = derive_k_nas_5g if rat == "NR" else derive_k_nas_lte
        for a in algs:
            if a in (0, 1, 2, 3):
                dk = b"\x00" * 16 if a == 0 else derive_fn(root_key, 1, a)
                _add_cand(dk, a, "derived_root")

    if not candidates:
        return None

    for key_bytes, alg_id, source in candidates:
        for dir_bit in dir_bits:
            cur_ovf = ovf_by_dir[dir_bit]
            ovf_list = []
            for o in (cur_ovf, 0, cur_ovf + 1):
                if o not in ovf_list and o >= 0:
                    ovf_list.append(o)
            for ovf in ovf_list:
                count = (ovf << 8) | sqn
                plain = _crypt_by_alg(alg_id, key_bytes, count, bearer, dir_bit, ct)
                if not _plausible_inner_nas(rat, plain):
                    continue
                if validator is not None:
                    try:
                        if not validator(plain):
                            continue
                    except Exception:
                        continue
                with _LOCK:
                    _OVF_TRACKER[(capture_id, rat, dir_bit)] = ovf
                return {
                    "plaintext": plain,
                    "alg_id": alg_id,
                    "alg_name": alg_names.get(alg_id, str(alg_id)),
                    "count": count,
                    "bearer": bearer,
                    "direction_bit": dir_bit,
                    "key_source": source,
                }
    return None

