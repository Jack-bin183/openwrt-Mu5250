/* Consumer-owned retention state. No parsing, hashing or allocations in callbacks. */
#ifndef U60_SIGNALING_RETENTION_H
#define U60_SIGNALING_RETENTION_H
#include "u60-signaling-kind.h"

enum SigStorageClass { STORE_AUX, STORE_PAGING, STORE_SIB, STORE_MIB,
                       STORE_MEASUREMENT, STORE_CRITICAL, STORE_OTHER, STORE_CLASSES };
typedef struct {
    unsigned saved, filtered;
    uint64_t bytes;
} SigStorageCost;

typedef struct {
    unsigned saved, aggregated;
    uint64_t last_ms;
} SigAuxSamples;

enum SigStrategy { SIG_RAW, SIG_SMART, SIG_PRIORITY };
typedef struct {
    unsigned saved, repeats, changes, quota_filtered;
    uint64_t bytes;
} SigBudget;

typedef struct {
    const char *rat;
    unsigned pci, arfcn, seen, saved, filtered, truncated, dropped;
    uint64_t context;
    unsigned index;
    char plmn[7];
    uint64_t paging_ms, system_saved;
} SigRadioStats;

typedef struct {
    SigRadioStats *cell;
    const char *channel;
    unsigned kind;
    size_t length;
    uint8_t *payload;
    /* The last observation may have been rate-limited, not committed. */
    size_t saved_length;
    uint8_t *saved_payload;
} SigLastContent;

typedef struct {
    enum SigStrategy strategy;
    unsigned reserve, quota, common, filtered, protected_out, cross_duplicates;
    unsigned truncated, dropped, ungrouped, ncells, next, comparison_skipped, contexts;
    uint64_t reserve_bytes, quota_bytes, common_bytes, start_ms;
    SigBudget paging, sib;
    SigRadioStats cells[128];
    SigLastContent last[64];
    SigStorageCost cost[STORE_CLASSES];
    SigAuxSamples aux[SIG_METRIC_IDS + 1];
    unsigned paging_ms, sampled_out, aux_ms, aux_limit, measurement_limit;
    unsigned hold, first_saved, first_blocked;
    uint64_t aux_bytes, measurement_bytes, hold_bytes, first_bytes;
} SigRetention;

typedef struct {
    SigRadioStats *cell;
    SigBudget *budget;
    bool dedicated, repeat;
    enum SigStorageClass group;
    unsigned kind;
    bool first;
    uint64_t mono_ms;
    SigAuxSamples *samples;
    SigLastContent *paging_slot;
} SigCandidate;

static bool sig_retention_init(SigRetention *r, const char *name, unsigned limit) {
    if (!name || !*name || !strcmp(name, "raw")) r->strategy = SIG_RAW;
    else if (!strcmp(name, "smart")) r->strategy = SIG_SMART;
    else if (!strcmp(name, "priority")) r->strategy = SIG_PRIORITY;
    else return false;
    unsigned reserve = r->strategy == SIG_PRIORITY ? 80 : r->strategy == SIG_SMART ? 40 : 0;
    unsigned quota = r->strategy == SIG_PRIORITY ? 5 : r->strategy == SIG_SMART ? 20 : 100;
    r->reserve = (limit * reserve + 99) / 100;
    r->reserve_bytes = (uint64_t)SIG_BYTE_LIMIT * reserve / 100;
    r->quota = (limit * quota + 99) / 100;
    r->quota_bytes = (uint64_t)SIG_BYTE_LIMIT * quota / 100;
    if (r->strategy != SIG_RAW) {
        bool priority = r->strategy == SIG_PRIORITY;
        r->paging_ms = priority ? 5000 : 2000;
        r->aux_ms = priority ? 10000 : 3000;
        unsigned aux_pct = priority ? 3 : 10;
        r->aux_limit = (limit * aux_pct + 99) / 100;
        r->aux_bytes = SIG_BYTE_LIMIT * aux_pct / 100;
        r->measurement_limit = limit * (priority ? 3 : 10) / 100;
        r->measurement_bytes = SIG_BYTE_LIMIT * (priority ? 3 : 10) / 100;
        /* Only first complete SI can spend this slice of common capacity. */
        r->hold = (limit - r->reserve + 2) / 3;
        r->hold_bytes = (SIG_BYTE_LIMIT - r->reserve_bytes) / 3;
    }
    return true;
}

static void sig_retention_free(SigRetention *r) {
    for (size_t i = 0; i < sizeof(r->last)/sizeof(*r->last); i++) {
        free(r->last[i].payload);
        free(r->last[i].saved_payload);
    }
}

/* Mirror _nr_cell_context for B821 v26 only. Keep the packed ID private. */
static uint64_t sig_context(const SigParsed *p, char plmn[7]) {
    uint64_t key = p->radio_key;
    if (!key || key >> 60 || p->arfcn > 3279165) return 0;
    char bcd[7];
    snprintf(bcd, sizeof(bcd), "%06x", (unsigned)(key >> 36));
    char digits[7] = { bcd[1], bcd[0], bcd[3], bcd[5], bcd[4], bcd[2] == 'f' ? 0 : bcd[2], 0 };
    if (!strncmp(digits, "000", 3) || strspn(digits, "0123456789") != strlen(digits)) return 0;
    memcpy(plmn, digits, sizeof(digits));
    return key;
}

/* These are physical RRC coordinates, not a claim about the serving PLMN.
 * Do not assign NAS, opaque observations or unparsed headers to a nearby cell. */
static SigRadioStats *sig_retention_cell(SigRetention *r, const SigParsed *p) {
    bool nr = !strcmp(p->rat, "NR");
    if (!p->version || !p->arfcn || p->arfcn > (nr ? 3279165u : 262143u) ||
        p->pci > (nr ? 1007u : 503u)) return NULL;
    char plmn[7] = {0};
    uint64_t key = sig_context(p, plmn);
    for (unsigned i = 0; i < r->ncells; i++) {
        SigRadioStats *c = &r->cells[i];
        if (c->context == key && c->pci == p->pci && c->arfcn == p->arfcn && !strcmp(c->rat, p->rat)) return c;
    }
    if (r->ncells == sizeof(r->cells)/sizeof(*r->cells)) return NULL;
    SigRadioStats *c = &r->cells[r->ncells++];
    c->rat = p->rat;
    c->context = key;
    memcpy(c->plmn, plmn, sizeof(plmn));
    c->pci = p->pci;
    c->arfcn = p->arfcn;
    return c;
}

/* Compare full assembled payloads, not source timestamps, raw headers or
 * partial prefixes. A -> B -> A denotes two changes. Eviction fails open. */
static bool sig_content_repeat(SigRetention *r, SigCandidate *item, const SigParsed *p) {
    size_t n = sizeof(r->last)/sizeof(*r->last);
    if (!item->cell || !p->payload_len || p->truncated || p->incomplete_segments) {
        r->comparison_skipped++;
        return false;
    }
    SigLastContent *last = NULL;
    for (size_t i = 0; i < n; i++) {
        if (r->last[i].cell == item->cell && r->last[i].kind == item->kind &&
            !strcmp(r->last[i].channel, p->channel)) {
            last = &r->last[i];
            break;
        }
    }
    bool repeat = false;
    if (!last) {
        last = &r->last[r->next++ % n];
        free(last->payload);
        free(last->saved_payload);
        *last = (SigLastContent){.cell=item->cell, .channel=p->channel, .kind=item->kind};
    } else if (last->payload) {
        repeat = last->length == p->payload_len && !memcmp(last->payload, p->payload, last->length);
        if (repeat) item->budget->repeats++;
        else item->budget->changes++;
    }
    if (!repeat) {
        free(last->payload);
        last->payload = p->payload_len <= SIG_JOIN_MAX ? malloc(p->payload_len) : NULL;
        if (!last->payload) {
            r->comparison_skipped++;
            return false;
        }
        memcpy(last->payload, p->payload, p->payload_len);
        last->length = p->payload_len;
    }
    if (r->strategy != SIG_RAW && item->group == STORE_PAGING) {
        item->paging_slot = last;
        return last->saved_payload && last->saved_length == p->payload_len &&
               !memcmp(last->saved_payload, p->payload, p->payload_len);
    }
    return repeat;
}

static SigCandidate sig_classify(SigRetention *r, const SigParsed *p, uint64_t mono_ms) {
    SigCandidate item = {.mono_ms = mono_ms};
    bool rrc = !strcmp(p->layer, "RRC");
    item.dedicated = !rrc || strstr(p->channel, "DCCH") || strstr(p->channel, "CCCH") ||
                     !strncmp(p->channel, "RRC_RECONF", 10) || !strcmp(p->channel, "RADIO_BEARER_CONFIG");
    if (p->truncated) r->truncated++;
    if (rrc) {
        item.cell = sig_retention_cell(r, p);
        if (item.cell) {
            item.cell->seen++;
            item.cell->truncated += p->truncated;
        } else r->ungrouped++;
        if (!strncmp(p->channel, "PCCH", 4)) item.budget = &r->paging;
        if (!strncmp(p->channel, "BCCH_DL_SCH", 11) || !strcmp(p->channel, "SIB5")) item.budget = &r->sib;
    }
    item.group = item.dedicated ? STORE_CRITICAL : item.budget == &r->paging ? STORE_PAGING :
                 item.budget == &r->sib ? STORE_SIB : !strncmp(p->channel, "BCCH_BCH", 8) ? STORE_MIB : STORE_OTHER;
    if (r->strategy != SIG_RAW && rrc && !p->truncated && !p->incomplete_segments && p->payload_len) {
        if (item.group == STORE_SIB || item.group == STORE_MIB) {
            item.kind = sig_system_kind(p);
            if (item.cell && item.kind && item.kind < 64)
                item.first = !(item.cell->system_saved & (1ULL << item.kind));
        } else if (item.dedicated && sig_is_measurement(p)) item.group = STORE_MEASUREMENT;
    }
    if (item.budget) item.repeat = sig_content_repeat(r, &item, p);
    return item;
}

#ifdef SIG_ENABLE_DIAG_AUX
static SigCandidate sig_opaque_candidate(SigRetention *r, uint16_t id, uint64_t mono_ms) {
    size_t i = 0;
    while (i < SIG_METRIC_IDS && sig_metric_ids[i] != id) i++;
    return (SigCandidate){.group = STORE_AUX, .samples = &r->aux[i], .mono_ms = mono_ms};
}
#endif

static bool sig_sample_early(uint64_t now, uint64_t last, unsigned interval) {
    return now && last && (now <= last || now - last < interval);
}

/* Charge only committed JSONL bytes. The reserve limits aggregate common
 * use, not total use: a dedicated record can always take the last slot. */
static bool sig_filter(SigRetention *r, unsigned limit, SigCandidate item, size_t len) {
    if (r->strategy == SIG_RAW || item.group == STORE_CRITICAL) return false;
    SigStorageCost *cost = &r->cost[item.group];
    SigBudget *b = item.budget;
    unsigned common_limit = limit - r->reserve;
    uint64_t common_bytes = SIG_BYTE_LIMIT - r->reserve_bytes;
    if (!item.first) {
        if (r->first_saved < r->hold) common_limit -= r->hold - r->first_saved;
        if (r->first_bytes < r->hold_bytes) common_bytes -= r->hold_bytes - r->first_bytes;
    }
    if (item.group == STORE_MEASUREMENT) {
        if (cost->saved < r->measurement_limit && cost->bytes + len <= r->measurement_bytes) return false;
    } else if (item.repeat && !item.first) {
        /* Identical complete content, not a sample/quota rejection. */
    } else if (item.group == STORE_PAGING && item.cell &&
               sig_sample_early(item.mono_ms, item.cell->paging_ms, r->paging_ms)) {
        r->sampled_out++;
    } else if (item.samples && (cost->saved >= r->aux_limit || cost->bytes + len > r->aux_bytes ||
               sig_sample_early(item.mono_ms, item.samples->last_ms, r->aux_ms))) {
        /* Counted by log ID below, including headers blocked by the reserve. */
    } else if (!item.first && b && (b->saved >= r->quota || b->bytes + len > r->quota_bytes)) {
        b->quota_filtered++;
    } else if (r->common >= common_limit || r->common_bytes + len > common_bytes) {
        r->protected_out++;
    } else return false;
    if (item.samples) item.samples->aggregated++;
    if (item.first) r->first_blocked++;
    cost->filtered++;
    r->filtered++;
    if (item.cell) item.cell->filtered++;
    return true;
}

static void sig_account(SigRetention *r, SigCandidate item, size_t len, bool saved) {
    if (!saved) {
        r->dropped++;
        if (item.cell) item.cell->dropped++;
        return;
    }
    if (r->strategy != SIG_RAW) {
        r->cost[item.group].saved++;
        r->cost[item.group].bytes += len;
        if (item.samples) {
            item.samples->saved++;
            item.samples->last_ms = item.mono_ms;
        }
        if (item.cell && item.group == STORE_PAGING) item.cell->paging_ms = item.mono_ms;
        if (item.paging_slot) {
            SigLastContent *slot = item.paging_slot;
            free(slot->saved_payload);
            slot->saved_payload = malloc(slot->length);
            if (slot->saved_payload) memcpy(slot->saved_payload, slot->payload, slot->length);
            else r->comparison_skipped++;
            slot->saved_length = slot->length;
        }
        if (item.first) {
            item.cell->system_saved |= 1ULL << item.kind;
            r->first_saved++;
            r->first_bytes += len;
        }
    }
    if (item.cell) {
        item.cell->saved++;
        /* A full table may have missed a new context; never guess its ordinal. */
        if (item.cell->context && !item.cell->index && r->ncells < sizeof(r->cells)/sizeof(*r->cells))
            item.cell->index = ++r->contexts;
    }
    if (!item.dedicated) {
        r->common++;
        r->common_bytes += len;
    }
    if (item.budget) {
        item.budget->saved++;
        item.budget->bytes += len;
    }
}

static void sig_budget_json(FILE *fp, const SigRetention *r, const char *key, const SigBudget *b) {
    fprintf(fp, ",\"%s\":{\"saved\":%u,\"bytes\":%llu,\"quota_records\":%u,\"quota_bytes\":%llu,"
                "\"repeats\":%u,\"changes\":%u,\"quota_filtered\":%u}", key, b->saved,
            (unsigned long long)b->bytes, r->quota, (unsigned long long)r->quota_bytes,
            b->repeats, b->changes, b->quota_filtered);
}

static void sig_cost_json(FILE *fp, const SigRetention *r, uint64_t now) {
    static const char *const names[STORE_CLASSES] = {
        "aux", "paging", "sib", "mib", "measurement", "critical", "other"
    };
    fprintf(fp, ",\"retention_v2\":{\"paging_interval_ms\":%u,\"paging_sampled_out\":%u,"
                "\"aux_interval_ms\":%u,\"aux_aggregated\":%u,\"aux_quota_records\":%u,\"aux_quota_bytes\":%llu,"
                "\"measurement_filtered\":%u,\"measurement_quota_records\":%u,\"measurement_quota_bytes\":%llu,"
                "\"first_system_saved\":%u,\"first_system_blocked\":%u,\"system_hold_records\":%u,"
                "\"system_hold_bytes\":%llu,\"aux_by_log\":{",
            r->paging_ms, r->sampled_out, r->aux_ms, r->cost[STORE_AUX].filtered,
            r->aux_limit, (unsigned long long)r->aux_bytes, r->cost[STORE_MEASUREMENT].filtered,
            r->measurement_limit, (unsigned long long)r->measurement_bytes,
            r->first_saved, r->first_blocked, r->hold, (unsigned long long)r->hold_bytes);
    bool comma = false;
    for (size_t i = 0; i <= SIG_METRIC_IDS; ++i) {
        const SigAuxSamples *a = &r->aux[i];
        if (!a->saved && !a->aggregated) continue;
        fprintf(fp, "%s\"%04X\":{\"saved\":%u,\"aggregated\":%u}", comma ? "," : "",
                i < SIG_METRIC_IDS ? sig_metric_ids[i] : 0, a->saved, a->aggregated);
        comma = true;
    }
    fputs("},\"categories\":{", fp);
    for (unsigned i = 0; i < STORE_CLASSES; ++i) {
        const SigStorageCost *c = &r->cost[i];
        fprintf(fp, "%s\"%s\":{\"saved\":%u,\"filtered\":%u,\"bytes\":%llu,\"bytes_per_sec\":",
                i ? "," : "", names[i], c->saved, c->filtered, (unsigned long long)c->bytes);
        if (r->start_ms && now >= r->start_ms + 1000)
            fprintf(fp, "%.2f", 1000.0 * c->bytes / (now - r->start_ms));
        else fputs("null", fp);
        fputc('}', fp);
    }
    fputs("}}", fp);
}

static void sig_retention_json(FILE *fp, const SigRetention *r, unsigned limit, unsigned count,
                               uint64_t bytes, bool running) {
    fprintf(fp, ",\"strategy\":\"%s\",\"max_records\":%u,\"byte_limit\":%llu,\"reserve_records\":%u,"
                "\"reserve_bytes\":%llu,\"reserve_filtered\":%u,\"filtered\":%u,\"cross_duplicates\":%u,"
                "\"comparison_skipped\":%u,\"capacity_eta_sec\":",
            r->strategy == SIG_PRIORITY ? "priority" : r->strategy == SIG_SMART ? "smart" : "raw",
            limit, (unsigned long long)SIG_BYTE_LIMIT, r->reserve, (unsigned long long)r->reserve_bytes,
            r->protected_out, r->filtered, r->cross_duplicates, r->comparison_skipped);
    uint64_t now = monotonic_ms();
    if (!running || !r->start_ms || now < r->start_ms + 1000 || !count || !bytes) fputs("null", fp);
    else {
        double seconds = (double)(now - r->start_ms) / 1000;
        double by_count = seconds * (limit - count) / count;
        double by_bytes = seconds * (SIG_BYTE_LIMIT - bytes) / bytes;
        fprintf(fp, "%.0f", by_count < by_bytes ? by_count : by_bytes);
    }
    sig_budget_json(fp, r, "paging", &r->paging);
    sig_budget_json(fp, r, "sib", &r->sib);
    if (r->strategy != SIG_RAW) sig_cost_json(fp, r, now);
    fprintf(fp, ",\"ungrouped_rrc\":%u,\"cell_capture\":[", r->ungrouped);
    for (unsigned i = 0; i < r->ncells; i++) {
        const SigRadioStats *c = &r->cells[i];
        fprintf(fp, "%s{\"rat\":\"%s\",\"pci\":%u,\"arfcn\":%u,\"seen\":%u,\"saved\":%u,"
                    "\"filtered\":%u,\"truncated\":%u,\"dropped\":%u", i ? "," : "", c->rat,
                c->pci, c->arfcn, c->seen, c->saved, c->filtered, c->truncated, c->dropped);
        if (c->plmn[0]) fprintf(fp, ",\"plmn\":\"%s\"", c->plmn);
        if (c->index) fprintf(fp, ",\"index\":%u", c->index);
        fputc('}', fp);
    }
    fputc(']', fp);
}
#endif
