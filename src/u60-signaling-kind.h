#ifndef U60_SIGNALING_KIND_H
#define U60_SIGNALING_KIND_H

/* Include after SigParsed. UPER discriminators only, not an ASN.1 validator.
 * Source: pycrate RRCLTE (EUTRA/NBIOT) and RRCNR, BCCH and UL-DCCH. */
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

static bool sig_kind_rrc(const SigParsed *p, const char *direction) {
    return p && p->layer && !strcmp(p->layer, "RRC") && p->rat && p->channel &&
           p->direction && !strcmp(p->direction, direction) && p->payload &&
           p->payload_len && !p->truncated && !p->incomplete_segments &&
           (p->segment_id == 0 || (p->segment_id == 7 && p->seg_mask && !p->missing_mask));
}

/* 0 = unknown, 1 = MIB, n+1 = SIBn. Only the first list item is used. */
static unsigned sig_system_kind(const SigParsed *p) {
    if (!sig_kind_rrc(p, "downlink")) return 0;
    const bool nr = !strcmp(p->rat, "NR");
    if (!nr && strcmp(p->rat, "LTE")) return 0;
    const uint8_t *b = p->payload;
    const size_t n = p->payload_len;
    if (!strcmp(p->channel, "BCCH_BCH")) {
        /* NR messageClassExtension and invalid LTE dl-Bandwidth are not MIBs. */
        return n == 3 && b[0] < (nr ? 0x80 : 0xc0);
    }
    if (!nr && !strcmp(p->channel, "BCCH_BCH_NB")) return n == 5;
    if (nr && !strcmp(p->channel, "SIB5")) return 6;
    const bool nb = !nr && !strcmp(p->channel, "BCCH_DL_SCH_NB");
    if (!nb && strcmp(p->channel, "BCCH_DL_SCH")) return 0;
    if (n < 2 || (b[0] & 0x80)) return 0;
    if (b[0] & 0x40) return n >= (nr ? 10u : nb ? 15u : 13u) ? 2 : 0;
    if (b[0] & 0x20) return 0; /* criticalExtensionsFuture */

    /* 000, presence map (LTE:1, NR/NB:2), 5-bit count minus one,
     * extensible CHOICE (extension flag, then LTE:4 or NR/NB:3 root bits). */
    const bool lte = !nr && !nb;
    if (!(b[1] & (lte ? 0x40 : 0x20))) {
        static const uint8_t nb_sib[] = { 2, 3, 4, 5, 14, 16 };
        const unsigned i = (b[1] >> 2) & (lte ? 15u : 7u);
        if (nb) return i < sizeof(nb_sib) ? nb_sib[i] + 1u : 0;
        return i < (lte ? 10u : 8u) ? i + 3u : 0;
    }

    /* Only known normally-small extension indices and short, nonempty
     * open types. SIB26a has no distinct numeric code, so leave it unknown. */
    static const uint8_t lte_ext[] = { 12,13,14,15,16,17,18,19,20,21,24,25,26,0,27,28,29,30,31,32 };
    static const uint8_t nb_ext[] = { 15,20,22,23,27,31,32 };
    if (n < 5) return 0;
    const unsigned shift = lte ? 1u : 2u;
    const unsigned idx = ((b[1] << shift) | (b[2] >> (8 - shift))) & 0x7fu;
    const unsigned len = ((b[2] << shift) | (b[3] >> (8 - shift))) & 0xffu;
    if (!len || len >= 128 || len > n - 4) return 0;
    if (nr) return idx < 12 ? idx + 11 : 0;
    const unsigned sib = nb ? (idx < sizeof(nb_ext) ? nb_ext[idx] : 0)
                            : (idx < sizeof(lte_ext) ? lte_ext[idx] : 0);
    return sib ? sib + 1 : 0;
}

static bool sig_is_measurement(const SigParsed *p) {
    if (!sig_kind_rrc(p, "uplink") || strcmp(p->channel, "UL_DCCH")) return false;
    const uint8_t *b = p->payload;
    if (!strcmp(p->rat, "NR")) {
        /* c1(0), measurementReport(0000), criticalExtensions.measurementReport(0). */
        return p->payload_len >= 5 && !(b[0] & 0xfc);
    }
    /* LTE c1(0), measurementReport(0001), c1(0), measurementReport-r8(000).
     * Mandatory PCell RSRP/RSRQ are 7/6 bits starting at bit 17 (zero-based). */
    return !strcmp(p->rat, "LTE") && p->payload_len >= 4 && b[0] == 0x08 &&
           !(b[1] & 0x80) && (b[2] & 0x7f) <= 97 && (b[3] >> 2) <= 34;
}

#endif
