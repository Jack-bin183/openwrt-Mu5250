/* Standalone field diagnostic for arbitrary Qualcomm DCI log subscriptions.
 * Never linked into u60-qmi-diag. Build with the same toolchain as u60-qmi-diag:
 *   $CC -std=c11 -O2 -Wall -Wextra -ffunction-sections -fdata-sections -D_GNU_SOURCE \
 *       -DSIG_ENABLE_DIAG_AUX tests/dci-log-probe.c -Wl,--gc-sections -ldl -lpthread -lm \
 *       -o /tmp/dci-log-probe
 * Run on the U60 Pro with the stock-rootfs loader so libdiag resolves:
 *   /proc/1/root/lib/ld-musl-aarch64.so.1 --library-path /proc/1/root/usr/lib:/proc/1/root/lib \
 *       /tmp/dci-log-probe <seconds> <id1,id2,...> [--group]
 * It only counts and prints small samples; it never writes payloads to disk. */
#ifndef SIG_ENABLE_DIAG_AUX
#define SIG_ENABLE_DIAG_AUX
#endif
#define main collector_main
#include "../src/u60-qmi-diag.c"
#undef main

#define PROBE_MAX_CODES 24
#define PROBE_SAMPLE_LEN 64

static struct {
    uint16_t id;
    int config_rc;
    unsigned records, secure, max_record;
    uint8_t sample[PROBE_SAMPLE_LEN];
    size_t sample_len;
} probes[PROBE_MAX_CODES];
static size_t nprobes;
static unsigned callbacks, unknown, malformed;
static bool accepting;
static pthread_mutex_t probe_gate = PTHREAD_MUTEX_INITIALIZER;

static int probe_index(uint16_t id) {
    for (size_t i = 0; i < nprobes; i++)
        if (probes[i].id == id) return (int)i;
    return -1;
}

static void probe_take_sample(int index, const uint8_t *p, size_t len) {
    if (probes[index].sample_len || !p) return;
    size_t n = len < PROBE_SAMPLE_LEN ? len : PROBE_SAMPLE_LEN;
    memcpy(probes[index].sample, p, n);
    probes[index].sample_len = n;
}

static void probe_record(int index, const uint8_t *p, size_t size) {
    probes[index].records++;
    if (size > probes[index].max_record) probes[index].max_record = (unsigned)size;
    probe_take_sample(index, p, size);
}

static void probe_cb(unsigned char *buf, int len) {
    pthread_mutex_lock(&probe_gate);
    if (!accepting || !buf || len <= 0) goto out;
    callbacks++;
    const uint8_t *p = buf;
    size_t left = (size_t)len;
    while (left) {
        if (left < 12) { malformed++; break; }
        size_t size = sig_le16(p);
        int index = probe_index(sig_le16(p + 2));
        if (index < 0) {
            if (left >= 24 && p[0] == 0x9e) {
                size_t n = sig_le16(p + 20);
                uint16_t sid = sig_le16(p + 22);
                if (n < 4 || n + 20 > left) { malformed++; break; }
                int k = probe_index(sid);
                if (k >= 0) probes[k].secure++;
                else unknown++;
                p += n + 20; left -= n + 20;
                continue;
            }
            size_t off = (left >= 24 && p[0] == 0x98) ? 8 : 0;
            if (left < off + 16 || p[off] != 0x10) { unknown++; break; }
            p += off; left -= off;
            uint16_t inner = sig_le16(p + 4), inner_id = sig_le16(p + 6);
            if (inner != sig_le16(p + 2) || inner < 12 || (size_t)inner + 4u > left) {
                malformed++; break;
            }
            p += 4; left -= 4;
            index = probe_index(inner_id);
            if (index < 0) { unknown++; p += inner; left -= inner; continue; }
            probe_record(index, p, inner);
            p += inner; left -= inner;
            continue;
        }
        if (size < 12 || size > left) { malformed++; break; }
        probe_record(index, p, size);
        p += size; left -= size;
    }
out:
    pthread_mutex_unlock(&probe_gate);
    return;
}

static bool parse_codes(const char *arg) {
    const char *s = arg;
    while (*s && nprobes < PROBE_MAX_CODES) {
        char *end = NULL;
        unsigned long v = strtoul(s, &end, 16);
        if (end == s || v == 0 || v > 0xffff) return false;
        if (probe_index((uint16_t)v) < 0) probes[nprobes++].id = (uint16_t)v;
        if (!*end) { s = end; break; }
        if (*end != ',') return false;
        s = end + 1;
        if (!*s) return false;
    }
    return nprobes > 0 && !*s;
}

static void print_hex(const uint8_t *p, size_t n) {
    static const char h[] = "0123456789abcdef";
    for (size_t i = 0; i < n; i++) { fputc(h[p[i] >> 4], stdout); fputc(h[p[i] & 15], stdout); }
}

int main(int argc, char **argv) {
    int seconds = argc >= 3 ? atoi(argv[1]) : 0;
    bool group = argc >= 4 && !strcmp(argv[3], "--group");
    if (seconds < 1 || seconds > 120 || argc < 3 || argc > 4 || !parse_codes(argv[2])) {
        fprintf(stderr, "Usage: %s seconds id1[,id2,...] [--group]\n", argv[0]);
        return 2;
    }
    signal(SIGTERM, on_sig);
    signal(SIGINT, on_sig);
    int lock = open_capture_lock();
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB)) {
        fprintf(stderr, "capture lock busy\n");
        return 2;
    }
    SigDiagLsmState lsm = { .mu = PTHREAD_MUTEX_INITIALIZER };
    uint8_t reg[256] = {0}, sig[128] = {0};
    uint8_t support_before[256] = {0}, support_after[256] = {0};
    int client = 0;
    bool acquired = sig_diag_lsm_acquire(&lsm);
    bool registered = false, started = false;
    int support_rc = -1;
    unsigned configured = 0;
    uint16_t codes[PROBE_MAX_CODES] = {0};
    for (size_t i = 0; i < nprobes; i++) codes[i] = probes[i].id;
    if (!acquired || !lsm.pRegDci || !lsm.pListDci || !lsm.pRelDci ||
        !lsm.pRegDciStream || !lsm.pLogStreamCfg) goto done;
    memcpy(support_before, reg, sizeof(reg));
    registered = lsm.pRegDci(&client, reg, 0, sig, (void *)dci_noop_cb) == DIAG_DCI_NO_ERROR;
    if (registered) {
        support_rc = lsm.pListDci(reg);
        memcpy(support_after, reg, sizeof(support_after));
    }
    if (!registered || lsm.pRegDciStream(probe_cb, sig_dci_evt_cb) != DIAG_DCI_NO_ERROR) goto done;
    started = true;
    pthread_mutex_lock(&probe_gate);
    accepting = true;
    pthread_mutex_unlock(&probe_gate);
    if (group) {
        int rc = lsm.pLogStreamCfg(client, 1, codes, (int)nprobes);
        for (size_t i = 0; i < nprobes; i++) {
            probes[i].config_rc = rc;
            if (rc == DIAG_DCI_NO_ERROR) configured++;
        }
    } else {
        for (size_t i = 0; i < nprobes; i++) {
            probes[i].config_rc = lsm.pLogStreamCfg(client, 1, &codes[i], 1);
            if (probes[i].config_rc == DIAG_DCI_NO_ERROR) configured++;
        }
    }
    uint64_t end = monotonic_ms() + (uint64_t)seconds * 1000ULL;
    while (configured && !g_stop && monotonic_ms() < end) usleep(10000);
done:
    pthread_mutex_lock(&probe_gate);
    accepting = false;
    pthread_mutex_unlock(&probe_gate);
    if (group) {
        if (configured && lsm.pLogStreamCfg(client, 0, codes, (int)nprobes) != DIAG_DCI_NO_ERROR)
            configured = 0;
    } else {
        for (size_t i = 0; i < nprobes; i++)
            if (probes[i].config_rc == DIAG_DCI_NO_ERROR && lsm.pLogStreamCfg(client, 0, &codes[i], 1) != DIAG_DCI_NO_ERROR)
                configured = 0;
    }
    if (registered) lsm.pRelDci(&client);
    if (acquired) sig_diag_lsm_release(&lsm);
    bool ok = acquired && registered && started && configured == nprobes;
    printf("{\"ok\":%s,\"seconds\":%d,\"group\":%s,\"support_list_rc\":%d,\"callbacks\":%u,\"unknown\":%u,\"malformed\":%u,",
           ok ? "true" : "false", seconds, group ? "true" : "false", support_rc, callbacks, unknown, malformed);
    printf("\"support_before\":\""); print_hex(support_before, sizeof(support_before));
    printf("\",\"support_after\":\""); print_hex(support_after, sizeof(support_after));
    printf("\",\"by_log_id\":{");
    for (size_t i = 0; i < nprobes; i++) {
        printf("%s\"%04X\":{\"config_rc\":%d,\"records\":%u,\"secure\":%u,\"max_record\":%u,\"sample\":\"",
               i ? "," : "", probes[i].id, probes[i].config_rc, probes[i].records,
               probes[i].secure, probes[i].max_record);
        print_hex(probes[i].sample, probes[i].sample_len);
        printf("\"}");
    }
    puts("}}");
    close(lock);
    return ok ? 0 : 1;
}