#define SIG_ENABLE_DIAG_AUX
#define main collector_main
#include "../src/u60-qmi-diag.c"
#undef main
#include <assert.h>
#include <limits.h>

static uint8_t g_mock_mode = 0;

static int fake_qmi_send(qmi_client_type client, unsigned int id, void *req, unsigned int req_len,
                         void *reply, unsigned int reply_len, unsigned int timeout) {
    (void)client; (void)id; (void)req; (void)req_len; (void)timeout;
    assert(reply_len == 0x40c);
    uint8_t *r = reply;
    memset(r, 0, reply_len);
    if (g_mock_mode == 1) {
        /* 0xB821 v28 (0x1c), off=35, len_off=29, stored_len=1022, byte at 0x404 non-zero payload spill */
        r[4] = 0xfe; r[5] = 0x03;
        r[8] = 0x20; r[9] = 0x06;   /* rec_len = 0x620 = 1568 */
        r[10] = 0x21; r[11] = 0xb8; /* B821 */
        r[12] = 0x11;               /* ts */
        r[20] = 0x1c;               /* version 28 (raw+12 -> resp+20) */
        r[27] = 100;                /* pci */
        r[44] = 11;                 /* pdu_id */
        r[49] = 0xf1; r[50] = 0x05; /* decl = 0x620 - 47 = 1521 (0x5f1) */
        r[54] = 0;                  /* segment_id = 0 */
        r[55] = 0x48;
        r[0x404] = 0x99;            /* spilled ASN.1 payload byte */
    } else if (g_mock_mode == 2) {
        /* 0xB821 v20 (0x14), off=32, len_off=29, stored_len=1022 */
        r[4] = 0xfe; r[5] = 0x03;
        r[8] = 0x00; r[9] = 0x05;   /* rec_len = 0x500 = 1280 */
        r[10] = 0x21; r[11] = 0xb8;
        r[12] = 0x22;
        r[20] = 0x14;               /* version 20 */
        r[44] = 4;                  /* pdu_id */
        r[49] = 0xd4; r[50] = 0x04; /* decl = 1280 - 44 = 1236 (0x4d4) */
        r[0x404] = 0xaa;
    } else if (g_mock_mode == 3) {
        /* 0xB0C0 v30, off=24, len_off=19, stored_len=1020 */
        r[4] = 0xfc; r[5] = 0x03;   /* 1020 */
        r[8] = 0x10; r[9] = 0x05;   /* rec_len = 1296 */
        r[10] = 0xc0; r[11] = 0xb0; /* B0C0 */
        r[12] = 0x33;
        r[20] = 30;                 /* LTE version 30 */
        r[34] = 9;                  /* pdu_id = DL_DCCH */
        r[39] = 0xec; r[40] = 0x04; /* decl = 1296 - 12 - 24 = 1260 */
        r[44] = 0x12;
    } else {
        /* Invalid version 0 truncated B821 (must keep returning -2 for trunc_dedup) */
        r[4] = 0xfc; r[5] = 0x03;
        r[8] = 0xfc; r[9] = 0x03;
        r[10] = 0x21; r[11] = 0xb8;
        r[12] = 0x44; r[13] = 0x33; r[14] = 0x22; r[15] = 0x11;
        r[20] = 0;
    }
    return 0;
}

static size_t build_b821_v26(uint8_t *buf, uint16_t pci, uint32_t arfcn, uint8_t pdu_id,
                             uint8_t seg_id, const uint8_t *payload, uint16_t plen,
                             uint16_t decl_override) {
    memset(buf, 0, 47 + plen);
    uint16_t decl = decl_override ? decl_override : plen;
    uint16_t rlen = (uint16_t)(47 + plen);
    buf[0] = (uint8_t)(rlen & 0xff);
    buf[1] = (uint8_t)(rlen >> 8);
    buf[2] = 0x21; buf[3] = 0xb8;
    buf[4] = 1; /* qxdm_ts */
    uint8_t *b = buf + 12;
    b[0] = 26; /* version 26 */
    b[7] = (uint8_t)(pci & 0xff); b[8] = (uint8_t)(pci >> 8);
    b[17] = (uint8_t)(arfcn & 0xff); b[18] = (uint8_t)((arfcn >> 8) & 0xff);
    b[19] = (uint8_t)((arfcn >> 16) & 0xff); b[20] = (uint8_t)((arfcn >> 24) & 0xff);
    b[24] = pdu_id;
    b[29] = (uint8_t)(decl & 0xff); b[30] = (uint8_t)(decl >> 8);
    b[34] = seg_id;
    memcpy(b + 35, payload, plen);
    return rlen;
}

static void test_multi_slot_assembler(void) {
    SigAssembler *asm_nr = calloc(1, sizeof(SigAssembler));
    assert(asm_nr);
    SigSource src = { 0xB821, 0, "NR", "RRC", "downlink", 0, {0} };
    uint8_t raw[512];
    SigParsed p;

    const uint8_t a1[3] = {0x11, 0x12, 0x13}, a2[3] = {0x14, 0x15, 0x16}, a7[2] = {0x17, 0x18};
    const uint8_t b1[2] = {0x21, 0x22}, b2[2] = {0x23, 0x24}, b7[2] = {0x25, 0x26};
    const uint8_t tpad[10] = {0};

    /* Start PDU A seg 1, interleave PDU B seg 1, inject truncated PDU C, finish both! */
    size_t n = build_b821_v26(raw, 10, 627264, 4, 1, a1, sizeof(a1), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(!p.emit);

    n = build_b821_v26(raw, 20, 633984, 9, 1, b1, sizeof(b1), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(!p.emit);

    /* Truncated packet must NOT wipe PDU A or PDU B slots */
    n = build_b821_v26(raw, 30, 640000, 9, 0, tpad, sizeof(tpad), 1500);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(p.emit && p.truncated);

    n = build_b821_v26(raw, 10, 627264, 4, 2, a2, sizeof(a2), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(!p.emit);

    n = build_b821_v26(raw, 20, 633984, 9, 2, b2, sizeof(b2), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(!p.emit);

    n = build_b821_v26(raw, 10, 627264, 4, 7, a7, sizeof(a7), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(p.emit && !p.incomplete_segments && p.missing_mask == 0 && p.seg_mask == 0x03);
    assert(p.payload_len == 8);
    assert(memcmp(p.payload, "\x11\x12\x13\x14\x15\x16\x17\x18", 8) == 0);

    n = build_b821_v26(raw, 20, 633984, 9, 7, b7, sizeof(b7), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(p.emit && !p.incomplete_segments && p.missing_mask == 0 && p.seg_mask == 0x03);
    assert(p.payload_len == 6);
    assert(memcmp(p.payload, "\x21\x22\x23\x24\x25\x26", 6) == 0);

    /* Gap detection: seg 1 + seg 3 (missing seg 2) + seg 7 */
    n = build_b821_v26(raw, 50, 627264, 4, 1, a1, sizeof(a1), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p); assert(!p.emit);
    n = build_b821_v26(raw, 50, 627264, 4, 3, a2, sizeof(a2), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p); assert(!p.emit);
    n = build_b821_v26(raw, 50, 627264, 4, 7, a7, sizeof(a7), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(p.emit && p.incomplete_segments && p.seg_mask == 0x05 && p.missing_mask == 0x02);
    assert(p.payload_len == 2 && memcmp(p.payload, a7, 2) == 0);

    /* Missing leading segment: seg 2 + seg 7 */
    n = build_b821_v26(raw, 60, 627264, 4, 2, a2, sizeof(a2), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p); assert(!p.emit);
    n = build_b821_v26(raw, 60, 627264, 4, 7, a7, sizeof(a7), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(p.emit && p.incomplete_segments && p.seg_mask == 0x02 && p.missing_mask == 0x01);

    /* 5-context LRU eviction check */
    memset(asm_nr, 0, sizeof(*asm_nr));
    for (uint16_t pci = 1; pci <= 5; pci++) {
        n = build_b821_v26(raw, pci, 627264, 4, 1, a1, sizeof(a1), 0);
        memset(&p, 0, sizeof(p)); p.emit = true;
        sig_parse_rrc(&src, raw, n, asm_nr, &p); assert(!p.emit);
    }
    n = build_b821_v26(raw, 1, 627264, 4, 7, a7, sizeof(a7), 0);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&src, raw, n, asm_nr, &p);
    assert(p.emit && p.incomplete_segments && p.missing_mask == 0x01);
    for (uint16_t pci = 2; pci <= 5; pci++) {
        n = build_b821_v26(raw, pci, 627264, 4, 7, a7, sizeof(a7), 0);
        memset(&p, 0, sizeof(p)); p.emit = true;
        sig_parse_rrc(&src, raw, n, asm_nr, &p);
        assert(p.emit && !p.incomplete_segments && p.payload_len == 5);
    }
    free(asm_nr);
}

static void test_truncated_prefixes(void) {
    uint8_t resp[0x40c];
    SigSource nr_src = { 0xB821, 0, "NR", "RRC", "unknown", 0, {0} };
    SigSource lte_src = { 0xB0C0, 0, "LTE", "RRC", "unknown", 0, {0} };
    SigAssembler *a = calloc(1, sizeof(SigAssembler));
    assert(a);

    g_mock_mode = 1;
    int len = sig_fetch_zlog(NULL, fake_qmi_send, 0xB821, 0, resp);
    assert(len == SIG_ZLOG_MAX);
    SigParsed p = { .emit = true };
    sig_parse_rrc(&nr_src, resp + 8, (size_t)len, a, &p);
    assert(p.truncated && p.version == 0x1c && p.pci == 100 && p.pdu_id == 11);
    assert(p.declared_payload_len == 1521 && p.payload_len == SIG_ZLOG_MAX - 47);

    g_mock_mode = 2;
    len = sig_fetch_zlog(NULL, fake_qmi_send, 0xB821, 0, resp);
    assert(len == SIG_ZLOG_MAX);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&nr_src, resp + 8, (size_t)len, a, &p);
    assert(p.truncated && p.version == 0x14 && p.pdu_id == 4);
    assert(p.declared_payload_len == 1236 && p.payload_len == SIG_ZLOG_MAX - 44);

    g_mock_mode = 3;
    len = sig_fetch_zlog(NULL, fake_qmi_send, 0xB0C0, 0, resp);
    assert(len == SIG_ZLOG_MAX);
    memset(&p, 0, sizeof(p)); p.emit = true;
    sig_parse_rrc(&lte_src, resp + 8, (size_t)len, a, &p);
    assert(p.truncated && p.version == 30 && p.pdu_id == 9);
    assert(p.declared_payload_len == 1260 && p.payload_len == SIG_ZLOG_MAX - 36);

    g_mock_mode = 4;
    len = sig_fetch_zlog(NULL, fake_qmi_send, 0xB821, 0, resp);
    assert(len == -2);
    free(a);
}

typedef struct {
    SigWakeState *wake;
    bool woken;
    bool prefer_ambr;
} WakeArg;

static void *wake_waiter(void *arg) {
    WakeArg *wa = arg;
    wa->woken = sig_wake_wait_us(wa->wake, 500000, &wa->prefer_ambr);
    return NULL;
}

static void test_diag_aux_and_correlation(const char *out_jsonl, const char *status_json) {
    SigDiagAuxCtx *ctx = calloc(1, sizeof(SigDiagAuxCtx));
    assert(ctx);
    pthread_mutex_init(&ctx->lock, NULL);

    /* 1. O(1) hash dedup + FIFO 1024-entry eviction stress + 1024-entry queue capacity */
    for (uint32_t seq = 1; seq <= 5000; seq++) {
        sig_diag_aux_enqueue(ctx, 0xB821, (uint16_t)(40 + (seq % 200)), seq);
        if (ctx->count >= 512) {
            ctx->head = (ctx->head + 256) % SIG_DIAG_QUEUE_CAP;
            ctx->count -= 256;
        }
    }
    size_t before = ctx->count;
    for (uint32_t seq = 5000 - SIG_DIAG_EMIT_CAP + 1; seq <= 5000; seq++) {
        sig_diag_aux_enqueue(ctx, 0xB821, (uint16_t)(40 + (seq % 200)), seq);
    }
    assert(ctx->count == before); /* All recent 1024 deduplicated */
    sig_diag_aux_enqueue(ctx, 0xB821, (uint16_t)(40 + (1 % 200)), 1);
    assert(ctx->count == before + 1); /* Evicted seq=1 treated as fresh */

    /* Queue cap 1024 check */
    ctx->head = 0; ctx->count = 0; ctx->dropped = 0;
    for (uint32_t seq = 10001; seq <= 11024; seq++) {
        sig_diag_aux_enqueue(ctx, 0xB80B, 52, seq);
    }
    assert(ctx->count == 1024 && ctx->dropped == 0);
    sig_diag_aux_enqueue(ctx, 0xB80B, 52, 11025);
    assert(ctx->count == 1024 && ctx->dropped == 1);

    /* 2. Non-HDLC callback + wake signal + 0x7e payload inside encrypted 0x9e */
    memset(ctx, 0, sizeof(*ctx));
    pthread_mutex_init(&ctx->lock, NULL);
    SigWakeState wake;
    sig_wake_init(&wake);
    ctx->wake = &wake;

    WakeArg wa = { .wake = &wake, .woken = false, .prefer_ambr = false };
    pthread_t wtid;
    assert(pthread_create(&wtid, NULL, wake_waiter, &wa) == 0);
    usleep(10000);

    uint8_t batch[16 + 28 + 28];
    memset(batch, 0, sizeof(batch));
    uint8_t ack[16] = {0x73, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0x0b};
    uint8_t f1[28] = {0};
    f1[0] = 0x9e; f1[12] = 77; f1[20] = 8; f1[22] = 0x0b; f1[23] = 0xb8; f1[24] = 0x7e;
    uint8_t f2[28] = {0};
    f2[0] = 0x9e; f2[12] = 78; f2[20] = 8; f2[22] = 0x00; f2[23] = 0xb8; /* B800 AMBR */
    memcpy(batch, ack, 16);
    memcpy(batch + 16, f1, 28);
    memcpy(batch + 44, f2, 28);
    sig_diag_aux_cb(batch, sizeof(batch), ctx);
    pthread_join(wtid, NULL);
    assert(wa.woken && wa.prefer_ambr);
    assert(ctx->valid_frames == 3 && ctx->mask_acks == 1 && ctx->count == 2);
    assert(ctx->batch_max == 2); /* ACK is not a log observation. */

    /* 3. 0x98 + 0x10 LTE plaintext unwrapping pushes to SigRawRing */
    SigRawRing ring;
    assert(sig_ring_init(&ring, &wake));
    ctx->ring = &ring;
    ctx->include_lte = true;
    uint8_t ext[8 + 20] = {0};
    ext[0] = 0x98; ext[1] = 1;
    uint8_t *p10 = ext + 8;
    p10[0] = 0x10;
    p10[2] = 16; p10[4] = 16;   /* item_len = 16 */
    p10[6] = 0xec; p10[7] = 0xb0; /* B0EC LTE EMM */
    p10[8] = 1;                   /* qxdm_ts */
    sig_diag_aux_cb(ext, sizeof(ext), ctx);
    assert(ring.count == 1 && ring.slots[ring.head].kind == SIG_SLOT_AUX_RECORD);
    assert(ring.slots[ring.head].log_id == 0xB0EC);
    ring.count = 0; ring.head = 0;

    /* 4. Consumer thread ZLOG <-> DIAG_AUX correlation + dropped_in_zlog marking */
    memset(ctx, 0, sizeof(*ctx));
    pthread_mutex_init(&ctx->lock, NULL);
    ctx->wake = &wake;
    ctx->ring = &ring;
    static SigSource sources[] = {
        { 0xB80A, 0, "NR", "5GMM", "downlink", 0, {0} },
        { 0xB821, 0, "NR", "RRC",  "downlink", 0, {0} },
    };
    SigCapture cap = { .id = "corr-test", .capture_mode = "nr", .max_records = 20, .ready = true, .diag_enabled = true };
    cap.metrics = calloc(1, sizeof(*cap.metrics));
    assert(cap.metrics);
    FILE *out = fopen(out_jsonl, "w");
    assert(out);
    SigConsumerCtx cons = {
        .ring = &ring, .cap = &cap, .sources = sources, .nsrc = 2, .out = out,
        .status_json = status_json, .started = time(NULL), .duration_sec = 5,
        .want_nr = true, .want_lte = false, .want_nas = true, .want_rrc = true,
        .aux_ctx = ctx, .reason = "completed",
    };
    pthread_t ctid;
    assert(pthread_create(&ctid, NULL, sig_consumer_thread, &cons) == 0);

    uint8_t zbuf[120];
    uint8_t asn[2] = {0x00, 0x00}; /* BCCH_DL_SCH SIB1 short prefix */
    size_t zlen = build_b821_v26(zbuf, 12, 627264, 2, 0, asn, sizeof(asn), 0);
    zlen = 49; /* pad exact zlen = 49 */
    zbuf[0] = (uint8_t)zlen; zbuf[1] = 0;
    uint64_t now = monotonic_ms();
    assert(sig_ring_push_us(&ring, SIG_SLOT_ZLOG_RECORD, 0, 0xB821, 0, 1, now * 1000 + 347, 1000891, zbuf, zlen));
    usleep(30000);
    /* Push matching 0x9e (same B821, len 49, diag_seq=101) and dropped 0x9e (B80A, len 30, diag_seq=102) */
    pthread_mutex_lock(&ctx->lock);
    sig_diag_aux_enqueue(ctx, 0xB821, (uint16_t)zlen, 101);
    sig_diag_aux_enqueue(ctx, 0xB80A, 30, 102);
    pthread_mutex_unlock(&ctx->lock);

    usleep(120000);
    pthread_mutex_lock(&ring.lock);
    ring.producer_done = true;
    pthread_cond_signal(&ring.not_empty);
    pthread_mutex_unlock(&ring.lock);
    pthread_join(ctid, NULL);
    fclose(out);

    assert(cap.diag_observed == 2 && cap.zlog_matched == 1 && cap.zlog_missed == 1);
    assert(sig_id_stats(cap.metrics, 0xB821)->matched == 1);
    assert(sig_id_stats(cap.metrics, 0xB821)->zlog == 1);
    assert(sig_id_stats(cap.metrics, 0xB80A)->missed == 1);
    assert(cap.count == 2);
    assert(sig_write_status(&cap, status_json, false, time(NULL), 1, cap.count, cons.fragments,
                            cons.errors, cons.truncated_errors, cons.raw_bytes, cons.reason));
    free(cap.metrics);
    sig_ring_destroy(&ring);
    sig_wake_destroy(&wake);
    pthread_mutex_destroy(&ctx->lock);
    free(ctx);
}

static SigParsed parse_lte_part(SigAssembler *a, uint8_t *raw, uint8_t pci,
                                uint8_t id, uint16_t len, bool truncated) {
    const SigSource src = { .log_id = 0xB0C0, .rat = "LTE" };
    const uint16_t rlen = 36 + len;
    const uint16_t declared = len + truncated;
    memset(raw, 0, 36);
    raw[0] = (uint8_t)rlen; raw[1] = (uint8_t)(rlen >> 8);
    raw[2] = 0xc0; raw[3] = 0xb0;
    raw[12] = 30; raw[18] = pci; raw[26] = 9;
    raw[31] = (uint8_t)declared; raw[32] = (uint8_t)(declared >> 8);
    raw[35] = id;
    memset(raw + 36, id, len);
    SigParsed p = { .emit = true };
    sig_parse_rrc(&src, raw, rlen, a, &p);
    return p;
}

static void test_large_segments(void) {
    SigAssembler *a = calloc(1, sizeof(*a));
    assert(a);
    uint8_t raw[36 + SIG_SEGMENT_MAX + 1];
    SigParsed p;
    for (unsigned i = 1; i <= 7; ++i) {
        p = parse_lte_part(a, raw, 1, i, SIG_SEGMENT_MAX, false);
        assert(p.emit == (i == 7) && !p.incomplete_segments && !p.truncated);
    }
    assert(p.seg_mask == 0x3f && !p.missing_mask && p.payload_len == SIG_JOIN_MAX);
    for (size_t i = 0; i < p.payload_len; ++i)
        assert(p.payload[i] == 1 + i / SIG_SEGMENT_MAX);

    /* Reject invalid fragments without losing a second context or joining stale bytes. */
    p = parse_lte_part(a, raw, 2, 1, 2000, false);
    assert(!p.emit);
    const struct { uint8_t id; uint16_t len; bool truncated; } bad[] = {
        {1, SIG_SEGMENT_MAX + 1, false}, {2, SIG_SEGMENT_MAX + 1, false},
        {7, SIG_SEGMENT_MAX + 1, false}, {2, 4, true}, {7, 4, true},
        {2, 0, false}, {7, 0, false}, {8, 3, false}
    };
    for (size_t i = 0; i < sizeof(bad) / sizeof(*bad); ++i) {
        p = parse_lte_part(a, raw, 1, 1, 1500, false);
        assert(!p.emit);
        p = parse_lte_part(a, raw, 1, bad[i].id, bad[i].len, bad[i].truncated);
        assert(p.emit && p.incomplete_segments && p.truncated == bad[i].truncated);
        if (bad[i].len > SIG_SEGMENT_MAX) assert(strstr(p.name, "segment overflow"));
        assert(p.payload == raw + 36 && p.payload_len == bad[i].len);
        p = parse_lte_part(a, raw, 1, 7, 3, false);
        assert(p.emit && p.incomplete_segments && p.missing_mask == 1 && p.payload_len == 3);
    }
    p = parse_lte_part(a, raw, 2, 7, 1200, false);
    assert(p.emit && !p.incomplete_segments && p.payload_len == 3200);
    assert(p.payload[1999] == 1 && p.payload[2000] == 7);
    p = parse_lte_part(a, raw, 1, 0, SIG_SEGMENT_MAX + 1, false);
    assert(p.emit && !p.incomplete_segments && p.payload_len == SIG_SEGMENT_MAX + 1);
    free(a);
}

static void test_consumer_extra(void) {
    SigRawRing ring;
    assert(sig_ring_init(&ring, NULL));
    SigDiagAuxCtx *aux = calloc(1, sizeof(*aux));
    assert(aux && pthread_mutex_init(&aux->lock, NULL) == 0);
    aux->include_lte = true;
    aux->ring = &ring;
    static SigSource sources[] = {{ 0xB0EC, 0, "LTE", "EMM", "downlink", 0, {0} }};
    SigCapture cap = { .id = "aux-lte", .capture_mode = "lte", .max_records = 4, .diag_enabled = true };
    FILE *out = tmpfile();
    assert(out);
    SigConsumerCtx c = {
        .ring = &ring, .cap = &cap, .sources = sources, .nsrc = 1, .out = out,
        .want_lte = true, .want_nas = true, .aux_ctx = aux, .reason = "completed",
    };
    uint8_t pkt[23] = {0x10, 0, 19, 0, 19, 0, 0xec, 0xb0, 1};
    pkt[20] = 7; pkt[21] = 0x42;
    /* AUX first, including a repeated callback; then ZLOG first. */
    sig_diag_aux_cb(pkt, sizeof(pkt), aux);
    sig_diag_aux_cb(pkt, sizeof(pkt), aux);
    assert(ring.slots[0].kind == SIG_SLOT_AUX_RECORD);
    assert(sig_ring_push_us(&ring, SIG_SLOT_ZLOG_RECORD, 0, 0xB0EC, 0, 1, 1, 1, pkt + 4, 19));
    pkt[8] = 2;
    assert(sig_ring_push_us(&ring, SIG_SLOT_ZLOG_RECORD, 0, 0xB0EC, 0, 2, 2, 2, pkt + 4, 19));
    sig_diag_aux_cb(pkt, sizeof(pkt), aux);
    pkt[22] = 1; /* Same timestamp and length, different bytes. */
    sig_diag_aux_cb(pkt, sizeof(pkt), aux);
    assert(sig_ring_push_us(&ring, SIG_SLOT_DCI_RECORD, 0, 0xB0EC, 0, 2, 3, 3, pkt + 4, 19));
    /* Record limit leaves heap payloads both inside the batch and on the ring.
     * LeakSanitizer checks ownership of both groups after destruction. */
    uint8_t large[SIG_ZLOG_MAX + 1] = {0};
    for (unsigned i = 0; i < 65; i++)
        assert(sig_ring_push_us(&ring, SIG_SLOT_DCI_RECORD, 0, 0xB0EC, 0, i, 4, 4, large, sizeof(large)));
    ring.producer_done = true;
    pthread_attr_t attr;
    pthread_t tid;
    size_t stack_sz = 64u * 1024u;
#ifdef PTHREAD_STACK_MIN
    if (stack_sz < (size_t)PTHREAD_STACK_MIN)
        stack_sz = (size_t)PTHREAD_STACK_MIN;
#endif
    assert(pthread_attr_init(&attr) == 0);
    assert(pthread_attr_setstacksize(&attr, stack_sz) == 0);
    assert(pthread_create(&tid, &attr, sig_consumer_thread, &c) == 0);
    pthread_attr_destroy(&attr);
    assert(pthread_join(tid, NULL) == 0);
    assert(!strcmp(c.reason, "record_limit") && !c.errors && !cap.failed);
    assert(cap.count == 4 && cap.dci_records == 1 && c.raw_bytes == 4 * 19);
    rewind(out);
    char line[2048];
    assert(fgets(line, sizeof(line), out) && strstr(line, "\"source\":\"diag_aux\""));
    assert(fgets(line, sizeof(line), out) && !strstr(line, "\"source\":\"diag_"));
    assert(fgets(line, sizeof(line), out) && strstr(line, "\"source\":\"diag_aux\""));
    assert(fgets(line, sizeof(line), out) && strstr(line, "\"source\":\"diag_dci\""));
    assert(!fgets(line, sizeof(line), out));
    fclose(out);
    sig_ring_destroy(&ring);
    pthread_mutex_destroy(&aux->lock);
    free(aux);
}

static unsigned arm_calls;
static bool reject_reset;
static int check_arm(qmi_client_type cli, unsigned id, void *req, unsigned n,
                     void *resp, unsigned size, unsigned timeout) {
    (void)cli; (void)timeout;
    const uint8_t *b = req;
    assert(id == 0x0d && n == 0x408 && size == 0x40c && b[0] == 0x12);
    memset(resp, 0, size);
    if (++arm_calls == 1) {
        assert(b[8] == 0);
        return reject_reset ? -1 : 0;
    }
    assert(arm_calls == 2 && b[8] == 2 && sig_le16(b + 9) == 0xB800 && sig_le16(b + 11) == 0xB0E2);
    return 0;
}

static void test_arm(void) {
    assert(zte_arm_zlog_switch_cli(NULL, check_arm) == 0 && arm_calls == 2);
    arm_calls = 0;
    reject_reset = true;
    assert(zte_arm_zlog_switch_cli(NULL, check_arm) != 0 && arm_calls == 1);
}

static void test_large_dci(void) {
    SigRawRing ring;
    assert(sig_ring_init(&ring, NULL));
    SigDciCtx dci = { .ring = &ring, .want_rrc = true, .active = true,
                      .dedup_lock = PTHREAD_MUTEX_INITIALIZER };
    uint8_t raw[36 + 2048] = {0};
    raw[0] = (uint8_t)sizeof(raw); raw[1] = sizeof(raw) >> 8;
    raw[2] = 0xc0; raw[3] = 0xb0; raw[4] = 1;
    raw[12] = 30; raw[26] = 9; raw[32] = 8;
    for (size_t i = 36; i < sizeof(raw); i++) raw[i] = (uint8_t)i;
    g_sig_dci_ctx = &dci;
    sig_dci_log_cb(raw, sizeof(raw));
    sig_dci_log_cb(raw, sizeof(raw));
    g_sig_dci_ctx = NULL;
    assert(ring.count == 1 && ring.slots[0].heap_data);
    assert(!memcmp(ring.slots[0].heap_data, raw, sizeof(raw)));
    ring.producer_done = true;
    SigSource src = { .log_id = 0xB0C0, .rat = "LTE", .layer = "RRC" };
    SigCapture cap = { .id = "large-dci", .max_records = 10, .dci_enabled = true };
    FILE *out = tmpfile();
    assert(out);
    SigConsumerCtx c = { .ring = &ring, .cap = &cap, .sources = &src, .nsrc = 1,
                         .out = out, .want_lte = true, .want_rrc = true };
    sig_consumer_thread(&c);
    assert(cap.count == 1 && cap.dci_records == 1 && !cap.ring_dropped && !c.errors);
    rewind(out);
    char *line = NULL;
    size_t size = 0;
    assert(getline(&line, &size, out) > 0);
    assert(strstr(line, "\"source\":\"diag_dci\"") && !strstr(line, "truncated"));
    assert(strstr(line, "\"record_len\":2084,\"length\":2048"));
    const char *payload = strstr(line, "\"payload_hex\":\"");
    assert(payload);
    payload += strlen("\"payload_hex\":\"");
    assert(strcspn(payload, "\"") == 4096);
    for (size_t i = 0; i < 2048; i++) {
        unsigned byte;
        assert(sscanf(payload + i * 2, "%2x", &byte) == 1 && byte == raw[36 + i]);
    }
    free(line);
    fclose(out);
    pthread_mutex_destroy(&dci.dedup_lock);
    sig_ring_destroy(&ring);
}

static void test_cross_prefix(void) {
    SigConsumerCtx c = {0};
    c.cross = calloc(1, sizeof(*c.cross));
    assert(c.cross);
    uint8_t raw[2048] = {0, 8, 0xc0, 0xb0, 1};
    SigRawSlot slot = { .kind = SIG_SLOT_AUX_RECORD, .len = sizeof(raw),
                        .log_id = 0xB0C0, .qxdm_ts = 1 };
    assert(!sig_cross_seen(&c, &slot, raw));
    slot.kind = SIG_SLOT_ZLOG_RECORD;
    slot.len = SIG_ZLOG_MAX;
    assert(sig_cross_seen(&c, &slot, raw));
    raw[SIG_ZLOG_MAX - 1] = 1;
    assert(!sig_cross_seen(&c, &slot, raw)); /* same time, distinct content */
    slot.kind = SIG_SLOT_AUX_RECORD;
    slot.len = sizeof(raw);
    assert(!sig_cross_seen(&c, &slot, raw)); /* never discard a later full copy */
    raw[4] = slot.qxdm_ts = 0;
    assert(!sig_cross_seen(&c, &slot, raw));
    slot.kind = SIG_SLOT_ZLOG_RECORD;
    slot.len = SIG_ZLOG_MAX;
    assert(!sig_cross_seen(&c, &slot, raw));
    memset(c.cross, 0, sizeof(*c.cross));
    assert(SIG_DEDUP_RING == 32 && SIG_CROSS_DEDUP_CAP == 128);
    /* 127 interleaved records must not evict the first full record yet. */
    slot.kind = SIG_SLOT_AUX_RECORD;
    slot.len = sizeof(raw);
    for (unsigned i = 1; i <= SIG_CROSS_DEDUP_CAP; i++) {
        raw[4] = (uint8_t)i;
        slot.qxdm_ts = i;
        assert(!sig_cross_seen(&c, &slot, raw));
    }
    raw[4] = slot.qxdm_ts = 1;
    assert(sig_cross_seen(&c, &slot, raw));
    slot.kind = SIG_SLOT_ZLOG_RECORD;
    slot.len = SIG_ZLOG_MAX;
    assert(sig_cross_seen(&c, &slot, raw));
    raw[4] = slot.qxdm_ts = 129;
    assert(!sig_cross_seen(&c, &slot, raw));
    raw[4] = slot.qxdm_ts = 1;
    assert(!sig_cross_seen(&c, &slot, raw)); /* first entry now overwritten */
    free(c.cross);
}

static void test_burst_wake(void) {
    SigWakeState w;
    sig_wake_init(&w);
    bool ambr = false;
    assert(sig_in_burst(1200, 1, 1000));
    sig_wake_signal(&w, true); /* 200 ms echo coalesced with a regular hint */
    sig_wake_signal(&w, false);
    sig_wake_before_burst_poll(&w, &ambr);
    assert(ambr);
    sig_wake_before_burst_poll(&w, &ambr);
    assert(ambr); /* a prior AMBR query must not be canceled */
    assert(!sig_in_burst(1300, 1, 1000));
    assert(!sig_wake_wait_us(&w, 0, &ambr) && !ambr);
    sig_wake_signal(&w, false); /* new hint during the last poll */
    assert(sig_wake_wait_us(&w, 0, &ambr) && !ambr);
    sig_wake_destroy(&w);

    /* Simulate the default clock and complete condition-init failure. */
    memset(&w, 0, sizeof(w));
    assert(pthread_mutex_init(&w.lock, NULL) == 0);
    assert(pthread_cond_init(&w.cond, NULL) == 0);
    w.cond_inited = true;
    w.cond_clock = CLOCK_REALTIME;
    uint64_t start = monotonic_ms();
    assert(!sig_wake_wait_us(&w, 10000, &ambr));
    assert(monotonic_ms() - start >= 5);
    assert(pthread_cond_destroy(&w.cond) == 0);
    w.cond_inited = false;
    start = monotonic_ms();
    assert(!sig_wake_wait_us(&w, 10000, &ambr));
    assert(monotonic_ms() - start >= 5);
    sig_wake_signal(&w, true);
    assert(sig_wake_wait_us(&w, 0, &ambr) && ambr);
    sig_wake_destroy(&w);
}

static void test_sentinel(void) {
    SigSentinel s = {0};
    assert(!sig_sentinel_due(&s, 3, 3000, 1, 3000, 1, false));
    assert(!sig_sentinel_due(&s, 3, 3000, 1, 3079, 1, false));
    assert(!s.misses && !s.seen);
    assert(!sig_sentinel_due(&s, 3, 3000, 1, 3080, 1, false));
    assert(!sig_sentinel_due(&s, 3, 3000, 1, 3180, 1, false));
    assert(s.misses == 1);
    assert(!sig_sentinel_due(&s, 6, 3200, 1, 3280, 1, true));
    assert(!s.misses && s.seen == 6);
    assert(!sig_sentinel_due(&s, 9, 3400, 3280, 3500, 1, false));
    assert(!s.misses);
    assert(!sig_sentinel_due(&s, 12, 4000, 3280, 4100, 1, false));
    assert(!sig_sentinel_due(&s, 13, 4200, 3280, 4300, 1, false));
    assert(sig_sentinel_due(&s, 17, 4400, 3280, 4500, 1, false));
    /* New callbacks every 20 ms must not starve recovery indefinitely. */
    for (unsigned i = 0; i < 15; i++) {
        uint64_t now = 7000 + i * 20;
        assert(sig_sentinel_due(&s, 18 + i, now, 3280, now, 4500, false) == (i == 14));
    }
    assert(!sig_sentinel_due(&s, 33, 8000, 3280, 8000, 4500, false));
    assert(!sig_sentinel_due(&s, 34, 8060, 8060, 8060, 4500, true));
    assert(!s.grace_since && !s.misses);
}

static void test_p0_metrics(void) {
    SigMetrics *m = calloc(1, sizeof(*m));
    assert(m);
    sig_measure_query(m, 0, 0, 100, 200);
    sig_measure_query(m, 1, 50, 210, 410);
    sig_measure_query(m, 0, 80, 420, 520);
    m->waited = true;
    sig_measure_query(m, 0, -1, 2020, 2120);
    sig_measure_query(m, 0, 80, 4120, 4220);
    assert(m->times[T_GLOBAL].count == 4 && m->times[T_GLOBAL].errors == 1);
    assert(m->times[T_GLOBAL].empty == 1 && m->times[T_DEDICATED].count == 1);
    assert(m->times[T_GAP].count == 2 && m->times[T_BURST].max_us == 320);
    assert(m->times[T_IDLE].max_us == 3700 && m->times[T_GAP].max_us == 3700);
    sig_note_match(m, 0xB821, 900, 1000);
    sig_note_match(m, 0xB821, 1600, 1000);
    sig_note_match(m, 0xB821, 1601, 1000);
    assert(m->total.matched == 2);
    for (unsigned i = 0; i < SIG_TIME_WINDOW; i++) sig_sample(&m->times[T_GAP], 234);
    char *line = NULL;
    size_t len = 0;
    FILE *f = open_memstream(&line, &len);
    assert(f);
    sig_metrics_json(f, m);
    assert(fclose(f) == 0);
    assert(strstr(line, "\"global_gap_p99_us\":234,") && strstr(line, "\"global_gap_max_us\":3700,"));
    assert(strstr(line, "\"diag_delay_p50_ms\":-100,") && strstr(line, "\"diag_delay_p99_ms\":600"));
    free(line);
    free(m);
}

static void test_profile_and_prewarm(void) {
    SigCapture cap = {0};
    assert(sig_configure_poll(&cap, NULL, NULL) && cap.idle_us == 10);
    assert(sig_configure_poll(&cap, "eco", "") && cap.idle_us == 1500);
    assert(sig_configure_poll(&cap, "balanced", NULL) && cap.idle_us == 750);
    assert(sig_configure_poll(&cap, "performance", NULL) && cap.idle_us == 10);
    assert(sig_configure_poll(&cap, "performance", "0") && !cap.idle_us);
    assert(sig_configure_poll(&cap, "eco", "5000") && cap.idle_us == 5000);
    assert(!sig_configure_poll(&cap, "other", NULL));
    assert(!sig_configure_poll(&cap, "eco", "5001"));
    assert(!sig_configure_poll(&cap, "eco", "-1"));
    assert(!sig_configure_poll(&cap, "eco", "1.5"));
    assert(!sig_configure_poll(&cap, "eco", "1e3"));
    FILE *f = tmpfile();
    assert(f);
    SigPrewarm w = {0};
    int fd = fileno(f);
    assert(!sig_prewarm(&w, &cap, fd, 100)); /* stale lock timestamp */
    struct timespec ts[2] = {{1, 0}, {2, 0}};
    assert(futimens(fd, ts) == 0);
    assert(!sig_prewarm(&w, &cap, fd, 101)); /* throttle */
    assert(sig_prewarm(&w, &cap, fd, 110));
    assert(sig_prewarm(&w, &cap, fd, 6100));
    assert(!sig_prewarm(&w, &cap, fd, 6110));
    assert(cap.prewarm_count == 1 && !cap.prewarm_active);
    ts[1].tv_sec++;
    assert(futimens(fd, ts) == 0 && sig_prewarm(&w, &cap, fd, 6200));
    assert(cap.prewarm_count == 2 && cap.prewarm_active);
    fclose(f);
}

static void test_poll_plan(void) {
    SigQuery q[7];
    SigPollPlan p = sig_poll_plan(true, true, true, true);
    SigPollPlan control = p;
    control.sequential = true;
    assert(sig_poll_queries(&control, q, 0, true, false) == 7);
    assert(sig_poll_queries(&control, q, 100, false, true) == 3);
    assert(q[0].type == 0 && q[1].type == 1 && q[2].type == 2);
    assert(sig_poll_queries(&control, q, 110, false, false) == 2 && q[1].type == 1);
    assert(sig_poll_queries(&p, q, 0, true, false) == 7);
    for (size_t i = 0; i < 7; i += 2) assert(q[i].type == 0 && q[i].id == 0xB80B);
    assert(q[1].type == 1 && q[3].type == 2 && q[5].type == 5);
    assert(sig_poll_queries(&p, q, 100, false, true) == 5);
    assert(!q[0].type && q[1].type == 1 && !q[2].type && q[3].type == 2 && !q[4].type);
    assert(sig_poll_queries(&p, q, 101, false, false) == 1);
    for (size_t i = 1; i <= 3; i++) {
        assert(sig_poll_queries(&p, q, 100 + 10*i, false, false) == 3);
        assert(!q[0].type && q[1].type == (i == 3 ? 5 : i) && !q[2].type);
    }
    p = sig_poll_plan(true, false, false, true);
    assert(sig_poll_queries(&p, q, 100, false, true) == 1 && q[0].id == 0xB821);
    p = sig_poll_plan(false, true, true, false);
    assert(sig_poll_queries(&p, q, 100, false, true) == 3 && q[1].type == 5);
    SigDiagAuxCtx *aux = calloc(1, sizeof(*aux));
    assert(aux);
    aux->filter_mode = aux->want_nr = aux->want_nas = true;
    for (size_t k = 0; k < SIG_METRIC_IDS; k++) {
        uint16_t id = sig_metric_ids[k];
        assert(sig_diag_aux_id_valid(aux, id) == ((id >> 8) == 0xb8 && id != 0xb821));
    }
    aux->want_nas = false; aux->want_rrc = true;
    for (size_t k = 0; k < SIG_METRIC_IDS; k++)
        assert(sig_diag_aux_id_valid(aux, sig_metric_ids[k]) == (sig_metric_ids[k] == 0xb821));
    free(aux);
}

static void test_ordered_match(void) {
    SigMatcher *m = calloc(1, sizeof(*m));
    SigDiagAuxCtx *a = calloc(1, sizeof(*a));
    assert(m && a && pthread_mutex_init(&a->lock, NULL) == 0);
    SigCapture cap = { .diag_enabled = true, .max_records = 30, .id = "ordered" };
    SigConsumerCtx c = { .cap = &cap, .aux_ctx = a, .out = tmpfile() };
    assert(c.out);
    const char *reason = "completed";
    uint64_t t = monotonic_ms() + 1000;
    SigRawSlot z[3] = {
        { .log_id = 0xB821, .len = 40, .recv_mono_ms = t },
        { .log_id = 0xB80A, .len = 40, .recv_mono_ms = t + 10 },
        { .log_id = 0xB821, .len = 40, .recv_mono_ms = t + 100 }
    };
    /* A greedy 200 ms preference consumes the later record first and
     * strands the second observation. The unrelated NAS ID is independent. */
    a->queued[0] = (SigDiagObservation){0xB821, 40, UINT32_MAX, t + 300, 1000, 0};
    a->queued[1] = (SigDiagObservation){0xB821, 40, 0, t + 650, 1000, 0};
    a->queued[2] = (SigDiagObservation){0xB80A, 40, 1, t + 200, 1000, 0};
    a->count = 3;
    sig_align_batch(m, &c, NULL, 0);
    sig_expire_pending(m, &c, false, &reason);
    assert(m->np == 3 && cap.diag_pending == 3);
    sig_align_batch(m, &c, z, 3);
    assert(m->pairs[0].matched && m->pairs[0].seq == UINT32_MAX && m->pairs[0].ambiguous);
    assert(m->pairs[2].matched && !m->pairs[2].seq && m->pairs[2].ambiguous);
    assert(m->pairs[1].matched && m->pairs[1].seq == 1 && !m->pairs[1].ambiguous);
    for (size_t i = 0; i < 3; i++) sig_commit_pair(&cap, z[i].log_id, z[i].recv_mono_ms, m->pairs[i]);
    sig_expire_pending(m, &c, true, &reason);
    assert(!m->np && !m->nz && cap.zlog_matched == 3 && cap.diag_ambiguous == 2);
    /* Earlier zlog may not cross an already committed later match. */
    z[2].len = 41;
    sig_align_batch(m, &c, z, 3);
    a->head = 0; a->count = 1;
    a->queued[0] = (SigDiagObservation){0xB821, 41, 2, t + 300, 1000, 0};
    sig_align_batch(m, &c, NULL, 0);
    sig_expire_pending(m, &c, false, &reason);
    a->head = 0; a->count = 1;
    a->queued[0] = (SigDiagObservation){0xB821, 40, 3, t + 320, 1000, 0};
    sig_align_batch(m, &c, NULL, 0);
    sig_expire_pending(m, &c, true, &reason);
    assert(cap.zlog_matched == 4 && cap.zlog_missed == 1 && cap.count == 1);
    SigZlogRecent raw = {.log_id=0xB821, .rlen=1016, .decl_len=4252, .mono_ms=t};
    SigDiagObservation obs = {0xB821, 4252, 4, t - 100, 1000, 0};
    assert(sig_pair_cost(&obs, &raw) == 0);
    obs.mono_ms--; assert(sig_pair_cost(&obs, &raw) < 0);
    obs.mono_ms = t+600; obs.item_len = 1016; assert(sig_pair_cost(&obs, &raw) == 1);
    obs.item_len = 1600; assert(sig_pair_cost(&obs, &raw) < 0);
    obs.item_len = 4252; obs.mono_ms++; assert(sig_pair_cost(&obs, &raw) < 0);
    /* Exercise maximum traceback dimensions, stale-row reuse and many ties. */
    memset(m, 0, sizeof(*m));
    m->np = SIG_DIAG_PEND_CAP; m->nz = SIG_ZLOG_RECENT_CAP;
    assert(sig_metric_ids[0] == 0xB821);
    for (size_t i = 0; i < m->np; i++) m->pending[i] = (SigDiagObservation){0xB821, 40, i, t+200, 1000, 0};
    for (size_t j = 0; j < m->nz; j++) m->recent[j] = (SigZlogRecent){0xB821, 40, 40, t, NULL};
    sig_align_id(m, &cap, 0);
    assert(cap.zlog_matched == 4 + SIG_ZLOG_RECENT_CAP);
    assert(!m->pending[255].log_id && m->pending[256].log_id);
    fclose(c.out);
    pthread_mutex_destroy(&a->lock);
    free(a); free(m);
}

static void test_slow_chain(void) {
    SigTrace *tr = calloc(1, sizeof(*tr));
    assert(tr);
    sig_trace_read(tr, 0xb80b, 0, 0, 0, 400, false);
    sig_trace_read(tr, 0xb800, 1, 12, 410, 20410, false);
    sig_trace_read(tr, 0xb80b, 0, -1, 20420, 20520, true);
    tr->current.wait_us = 250;
    sig_trace_read(tr, 0xb80b, 0, 0, 20780, 40780, true);
    assert(tr->used == 1 && tr->slow == 1);
    const SigTraceGap *g = &tr->gaps[0];
    assert(g->from == 400 && g->gap == 40380 && g->query_us == 40100);
    assert(g->count == 3 && g->steps[0].type == 1 && g->steps[1].result == -1);
    assert(g->warm && g->wait_us == 250 && tr->current.wait_us == 0);
    for (unsigned i = 0; i < SIG_TRACE_CAP + 4; i++) {
        uint64_t start = tr->current.from;
        sig_trace_read(tr, 0xb80b, 0, 0, start, start + SIG_SLOW_GAP_US, false);
    }
    assert(tr->used == SIG_TRACE_CAP && tr->slow == SIG_TRACE_CAP + 5 && g->gap == 40380);
    free(tr);
}

static void test_native_p3(void) {
    SigCapture cap = {0};
    sig_check_scheduler(&cap, false);
    assert(atomic_load(&cap.sched_published) && cap.get_rc == 0 && cap.set_rc == -1);
    SigRawSlot s = {.kind = SIG_SLOT_ZLOG_RECORD, .recv_mono_us = 1234567, .qxdm_ts = 100, .log_id = 0xB821};
    sig_note_clock(&cap, &s, "UL_DCCH");
    s.recv_mono_us += 198000; s.qxdm_ts--;
    sig_note_clock(&cap, &s, "DL_DCCH");
    s.recv_mono_us += 202000; s.qxdm_ts++;
    sig_note_clock(&cap, &s, "PCCH");
    s.recv_mono_us += 202001;
    sig_note_clock(&cap, &s, "UL_DCCH");
    assert(cap.b821_pairs == 3 && cap.b821_200 == 2);
    assert(cap.nonpcch_pairs == 1 && cap.nonpcch_200 == 1);
    assert(cap.b821_back == 1 && cap.zlog_back == 1);
    s.kind = SIG_SLOT_DCI_RECORD; s.qxdm_ts--;
    sig_note_clock(&cap, &s, "UL_DCCH");
    assert(cap.b821_pairs == 3 && cap.b821_back == 1);
}

int main(int argc, char **argv) {
    assert(argc == 3);
    test_native_p3();
    test_slow_chain();
    test_poll_plan();
    test_ordered_match();
    test_profile_and_prewarm();
    test_p0_metrics();
    test_arm();
    test_large_dci();
    test_cross_prefix();
    test_burst_wake();
    test_sentinel();
    test_large_segments();
    test_consumer_extra();
    test_multi_slot_assembler();
    test_truncated_prefixes();
    test_diag_aux_and_correlation(argv[1], argv[2]);
    puts("signaling-improvements-regression passed");
    return 0;
}
