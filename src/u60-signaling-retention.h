/* Consumer-owned retention state. No parsing, hashing or allocations in callbacks. */
#ifndef U60_SIGNALING_RETENTION_H
#define U60_SIGNALING_RETENTION_H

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
} SigRadioStats;

typedef struct {
    SigRadioStats *cell;
    const char *channel;
    size_t length;
    uint8_t *payload;
} SigLastContent;

typedef struct {
    enum SigStrategy strategy;
    unsigned reserve, quota, common, filtered, protected_out, cross_duplicates;
    unsigned truncated, dropped, ungrouped, ncells, next, comparison_skipped, contexts;
    uint64_t reserve_bytes, quota_bytes, common_bytes, start_ms;
    SigBudget paging, sib;
    SigRadioStats cells[128];
    SigLastContent last[64];
} SigRetention;

typedef struct {
    SigRadioStats *cell;
    SigBudget *budget;
    bool dedicated, repeat;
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
    return true;
}

static void sig_retention_free(SigRetention *r) {
    for (size_t i = 0; i < sizeof(r->last)/sizeof(*r->last); i++) free(r->last[i].payload);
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
static bool sig_content_repeat(SigRetention *r, SigCandidate item, const SigParsed *p) {
    size_t n = sizeof(r->last)/sizeof(*r->last);
    if (!item.cell || !p->payload_len || p->truncated || p->incomplete_segments) {
        r->comparison_skipped++;
        return false;
    }
    SigLastContent *last = NULL;
    for (size_t i = 0; i < n; i++) {
        if (r->last[i].cell == item.cell && !strcmp(r->last[i].channel, p->channel)) {
            last = &r->last[i];
            break;
        }
    }
    if (last) {
        if (last->length == p->payload_len && !memcmp(last->payload, p->payload, last->length)) {
            item.budget->repeats++;
            return true;
        }
        item.budget->changes++;
    } else last = &r->last[r->next++ % n];
    free(last->payload);
    *last = (SigLastContent){0};
    if (p->payload_len > SIG_JOIN_MAX || !(last->payload = malloc(p->payload_len))) {
        r->comparison_skipped++;
        return false;
    }
    memcpy(last->payload, p->payload, p->payload_len);
    last->cell = item.cell;
    last->channel = p->channel;
    last->length = p->payload_len;
    return false;
}

static SigCandidate sig_classify(SigRetention *r, const SigParsed *p) {
    SigCandidate item = {0};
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
        if (item.budget) item.repeat = sig_content_repeat(r, item, p);
    }
    return item;
}

/* Charge only committed JSONL bytes. The reserve limits aggregate common
 * use, not total use: a dedicated record can always take the last slot. */
static bool sig_filter(SigRetention *r, unsigned limit, SigCandidate item, size_t len) {
    if (r->strategy == SIG_RAW || item.dedicated) return false;
    SigBudget *b = item.budget;
    if (!item.repeat) {
        if (b && (b->saved >= r->quota || len > r->quota_bytes - b->bytes)) b->quota_filtered++;
        else if (r->common >= limit - r->reserve || len > SIG_BYTE_LIMIT - r->reserve_bytes - r->common_bytes)
            r->protected_out++;
        else return false;
    }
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
