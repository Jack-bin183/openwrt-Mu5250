/* Standalone: cc -std=c99 -Wall -Wextra -Werror tests/signaling-kind.c && ./a.out */
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

typedef struct {
    const char *rat, *layer, *direction, *channel;
    const uint8_t *payload;
    size_t payload_len;
    int segment_id;
    bool truncated, incomplete_segments;
    uint8_t seg_mask, missing_mask;
} SigParsed;
#include "../src/u60-signaling-kind.h"

int main(void) {
    /* pycrate RRCLTE/RRCNR UPER encodings using minimum values, zeros implicit. */
    uint8_t b[32] = {0};
    SigParsed p = {.rat="LTE", .layer="RRC", .direction="downlink", .payload=b};
    static const struct {
        const char *rat, *channel;
        unsigned kind, len;
        uint8_t bytes[32];
    } cases[] = {
        {"LTE", "BCCH_BCH", 1, 3, {0}}, {"NR", "BCCH_BCH", 1, 3, {0}},
        {"LTE", "BCCH_BCH_NB", 1, 5, {0}}, {"NR", "SIB5", 6, 1, {0}},
        {"LTE", "BCCH_DL_SCH", 2, 13, {0x40}}, {"NR", "BCCH_DL_SCH", 2, 10, {0x40}},
        {"LTE", "BCCH_DL_SCH_NB", 2, 15, {0x40}},
        {"LTE", "BCCH_DL_SCH", 3, 24, {0}}, {"NR", "BCCH_DL_SCH", 3, 8, {0}},
        {"LTE", "BCCH_DL_SCH", 12, 8, {0,0x24}}, {"NR", "BCCH_DL_SCH", 10, 3, {0,0x1c}},
        {"LTE", "BCCH_DL_SCH_NB", 15, 3, {0,0x10}}, {"LTE", "BCCH_DL_SCH_NB", 17, 3, {0,0x14}},
        {"LTE", "BCCH_DL_SCH", 25, 5, {0,0x45,0,0x80}},
        {"LTE", "BCCH_DL_SCH", 33, 5, {0,0x49,0x80,0x80}},
        {"NR", "BCCH_DL_SCH", 22, 5, {0,0x22,0xc0,0x40}},
        {"LTE", "BCCH_DL_SCH_NB", 23, 5, {0,0x20,0x80,0x40}},
        /* LTE two-item list, SIB9 followed by SIB4. */
        {"LTE", "BCCH_DL_SCH", 10, 4, {0,0x9c,0x10}},
        {"LTE", "BCCH_DL_SCH", 0, 7, {0,0x46,0x81,0x80}}, /* 26a */
        {"NR", "BCCH_BCH", 0, 3, {0x80}}, {"LTE", "BCCH_BCH", 0, 3, {0xc0}},
        {"LTE", "BCCH_DL_SCH", 0, 8, {0,0x28}}, {"LTE", "BCCH_DL_SCH_NB", 0, 8, {0,0x18}},
        {"NR", "BCCH_DL_SCH", 0, 8, {0,0x23,0,0x40}},
        {"NR", "BCCH_DL_SCH", 0, 5, {0,0x20,0,0x80}},
        {"NR", "BCCH_DL_SCH", 0, 8, {0x20}}, {"LTE", "BCCH_DL_SCH", 0, 8, {0x80}},
        {"NR", "BCCH_DL_SCH", 0, 1, {0}}, {"LTE", "DL_DCCH", 0, 8, {0}}
    };
    for (size_t i = 0; i < sizeof(cases)/sizeof(*cases); ++i) {
        p.rat = cases[i].rat; p.channel = cases[i].channel; p.payload_len = cases[i].len;
        memcpy(b, cases[i].bytes, sizeof b);
        assert(sig_system_kind(&p) == cases[i].kind && !sig_is_measurement(&p));
        p.truncated = true; assert(!sig_system_kind(&p)); p.truncated = false;
    }
    p.direction = "uplink"; p.channel = "UL_DCCH";
    for (unsigned i = 0; i < 65536; ++i) {
        b[0] = i >> 8; b[1] = i;
        p.rat = "LTE";
        assert(sig_is_measurement(&p) == (i >= 0x0800 && i <= 0x087f));
        p.rat = "NR";
        assert(sig_is_measurement(&p) == (i >> 10 == 0));
    }
    /* NR test_radio_measurement_uper_quantization in signaling_decode_test.py. */
    const uint8_t nr[] = {0,0x42,0,4,0,0xdd,0xc9,0x4b,0x70,0x11,0x63,0x40,0x40,0x32,0x7f,0x80};
    p.payload = nr; p.payload_len = sizeof nr; assert(sig_is_measurement(&p));
    p.payload_len = 4; assert(!sig_is_measurement(&p));
    p.rat = "LTE"; p.payload = b; memcpy(b, "\x08\x0f\xe1\x88", 4);
    assert(sig_is_measurement(&p));
    p.payload_len = 3; assert(!sig_is_measurement(&p)); p.payload_len = 4;
    b[2]++; assert(!sig_is_measurement(&p)); b[2]--;
    p.incomplete_segments = true; assert(!sig_is_measurement(&p)); p.incomplete_segments = false;
    p.truncated = true; assert(!sig_is_measurement(&p)); p.truncated = false;
    p.segment_id = 1; assert(!sig_is_measurement(&p));
    p.segment_id = 7; p.seg_mask = 1; assert(sig_is_measurement(&p));
    p.channel = "UL_DCCH_NB"; assert(!sig_is_measurement(&p));
    p.channel = "UL_DCCH"; p.direction = "downlink"; assert(!sig_is_measurement(&p));
    assert(!sig_is_measurement(NULL) && !sig_system_kind(NULL));
    puts("signaling-kind: OK");
}
