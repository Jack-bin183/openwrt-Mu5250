#define SIG_ENABLE_DIAG_AUX 1
#define main diag_main
#include "../src/u60-qmi-diag.c"
#undef main
#include <assert.h>

static void emit(SigConsumerCtx *c, int pdu, int value, int cell, int declared) {
    SigRawSlot s = {.kind=SIG_SLOT_ZLOG_RECORD, .log_id=0xB821, .len=48};
    s.data[0] = 48; s.data[2] = 0x21; s.data[3] = 0xb8;
    s.data[12] = 26; s.data[19] = 42;
    uint64_t key = (0x64f000ULL << 36) | cell;
    memcpy(s.data + 21, &key, 8);
    s.data[29] = 90; s.data[36] = pdu; s.data[41] = declared; s.data[47] = value;
    const char *reason = NULL;
    assert(sig_emit_consumer_slot(c, NULL, NULL, NULL, &s, &reason));
}

static bool keep(SigRetention *r, SigCandidate item, size_t bytes) {
    if (sig_filter(r, 200, item, bytes)) return false;
    sig_account(r, item, bytes, true);
    return true;
}

static void policy_edges(const char *mode) {
    SigRetention r = {0};
    assert(sig_retention_init(&r, mode, 200));
    uint8_t b[16] = {1};
    SigParsed p = {.layer="RRC", .rat="NR", .version=26, .arfcn=620640, .pci=0,
                   .direction="downlink", .channel="PCCH", .payload=b, .payload_len=sizeof(b)};
    assert(keep(&r, sig_classify(&r, &p, 100), 100));
    b[0] = 2;
    assert(!keep(&r, sig_classify(&r, &p, 99 + r.paging_ms), 100));
    p.pci = 1;
    assert(keep(&r, sig_classify(&r, &p, 100), 100));
    p.pci = 0;
    assert(keep(&r, sig_classify(&r, &p, 100 + r.paging_ms), 100));
    assert(!keep(&r, sig_classify(&r, &p, 100 + 2*r.paging_ms), 100));
    assert(r.sampled_out == 1 && r.paging.repeats == 2);
    assert(keep(&r, sig_opaque_candidate(&r, 0xB821, 10), 100));
    assert(!keep(&r, sig_opaque_candidate(&r, 0xB821, 9 + r.aux_ms), 100));
    assert(keep(&r, sig_opaque_candidate(&r, 0xB80A, 11), 100));
    assert(keep(&r, sig_opaque_candidate(&r, 0xB821, 10 + r.aux_ms), 100));
    assert(!keep(&r, sig_opaque_candidate(&r, 0xB821, 10 + 2*r.aux_ms), r.aux_bytes));
    r.common = 200 - r.reserve - r.hold;
    assert(!keep(&r, sig_opaque_candidate(&r, 0xB80B, 20), 100));
    p.channel = "BCCH_DL_SCH";
    b[0] = 0x40;
    assert(keep(&r, sig_classify(&r, &p, 1), 100));
    b[0] = 0;
    assert(keep(&r, sig_classify(&r, &p, 2), 100));
    b[0] = 0x40;
    assert(!keep(&r, sig_classify(&r, &p, 3), 100));
    assert(r.sib.repeats == 1 && r.sib.changes == 0);
    p.pci = 1;
    assert(keep(&r, sig_classify(&r, &p, 4), 100));
    assert(r.first_saved == 3);
    r.common = 200 - r.reserve;
    p.channel = "BCCH_BCH"; p.payload_len = 3;
    assert(!keep(&r, sig_classify(&r, &p, 5), 100) && r.first_blocked == 1);
    p.channel = "UL_DCCH"; p.direction = "uplink"; p.payload_len = sizeof(b);
    b[0] = 0;
    for (unsigned i=0; i<r.measurement_limit; ++i) assert(keep(&r, sig_classify(&r, &p, 6), 100));
    assert(!keep(&r, sig_classify(&r, &p, 7), 100));
    b[0] = 0x10;
    assert(keep(&r, sig_classify(&r, &p, 8), 100));
    p.layer = "NAS";
    assert(keep(&r, sig_classify(&r, &p, 9), 100));
    assert(r.cost[STORE_CRITICAL].saved == 2);
    sig_retention_free(&r);
    SigRetention tiny = {0};
    assert(sig_retention_init(&tiny, mode, 1));
    assert(sig_filter(&tiny, 1, sig_opaque_candidate(&tiny, 0xB821, 1), 10));
    assert(!sig_filter(&tiny, 1, sig_classify(&tiny, &p, 2), 10));
}

int main(int argc, char **argv) {
    assert(argc == 2);
    SigCapture cap = {.id="test", .max_records=20, .ready=true, .zlog_requested=true,
                      .dci_requested=true, .dci_enabled=true, .aux_requested=true};
    SigRetention *r = &cap.retention;
    assert(!sig_retention_init(r, "bad", 20));
    assert(sig_retention_init(r, argv[1], 20));
    r->start_ms = monotonic_ms() - 10000;
    SigSource src = {.log_id=0xB821, .rat="NR", .layer="RRC", .direction="unknown"};
    SigConsumerCtx c = {.cap=&cap, .out=fopen("records", "w"), .sources=&src, .nsrc=1,
                        .want_nr=true, .want_rrc=true};
    assert(c.out);
    emit(&c,6,1,1,1); emit(&c,6,1,1,1); emit(&c,6,2,1,1); emit(&c,6,1,1,1);
    emit(&c,6,1,2,1); emit(&c,6,3,2,1);
    emit(&c,2,3,2,1); emit(&c,2,3,2,1); emit(&c,2,3,2,2);
    emit(&c,4,4,2,1); emit(&c,4,4,2,1);
    assert(r->paging.changes == 3 && r->paging.repeats == 1 && r->sib.repeats == 1);
    assert(r->ncells == 2 && r->cells[1].index == 2 && !strcmp(r->cells[1].plmn, "46000"));
    assert(r->truncated == 1 && r->comparison_skipped == 1);
    assert(r->filtered + cap.count == 11);
    assert(sig_write_status(&cap, "status", true, time(NULL)-10, 60, cap.count,0,0,0,0,"running"));
    if (r->strategy != SIG_RAW) {
        policy_edges(argv[1]);
        /* An opaque observation is unmatched even if it cannot use the reserve. */
        r->common = cap.max_records - r->reserve;
        SigDiagObservation o = {.log_id=0xB821};
        unsigned count = cap.count;
        assert(sig_diag_write_observation(&cap, c.out, &o, true) == SIG_WRITE_OK);
        assert(cap.zlog_missed == 1 && cap.count == count && r->protected_out == 1);
        emit(&c,11,1,1,1);
        assert(cap.count == count + 1);
        r->common = 0;
        r->common_bytes = SIG_BYTE_LIMIT - r->reserve_bytes - 1;
        emit(&c,1,1,1,1);
        assert(cap.count == count + 1 && r->protected_out == 2);
        r->common_bytes = 0;
        r->sib.saved = 0;
        r->sib.bytes = r->quota_bytes - 1;
        unsigned prev = r->sib.quota_filtered;
        emit(&c,22,1,1,1); /* first SIB5 may spend the system hold */
        assert(cap.count == count + 2 && r->sib.quota_filtered == prev);
        emit(&c,22,2,1,1);
        assert(r->sib.quota_filtered == prev + 1);
        emit(&c,9,1,1,1);
        assert(cap.count == count + 3);
    }
    cap.ring_dropped = 2; cap.diag_queue_dropped = 3; cap.poll_errors = 1;
    assert(sig_write_status(&cap, "final", false, time(NULL), 60, cap.count,0,0,1,0,"completed"));
    fclose(c.out);
    sig_retention_free(r);
    return 0;
}
