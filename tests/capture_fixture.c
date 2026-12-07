/* Offline test bridge. Redirect every dynamic load to the fixture below. */
#define _GNU_SOURCE
#define main bridge_main
#define dlopen fixture_open
#define dlclose fixture_close
#define dlsym fixture_sym
#define write fixture_write
#define SIG_CAPTURE_LOCK "capture.lock"
#define SIG_BYTE_LIMIT 1500ULL
#include "../src/u60-qmi-diag.c"
#undef main
#undef write
#include <assert.h>
extern ssize_t write(int, const void *, size_t);

static const char *scenario;
static int libraries, clients, reads;
static int is_case(const char *s) { return strcmp(scenario, s) == 0; }
void *fixture_open(const char *name, int flags) {
    (void)flags;
    libraries++;
    return strstr(name, "cci") ? (void *)1 : (void *)2;
}
int fixture_close(void *h) {
    (void)h;
    assert(clients == 0 || libraries > 2);
    libraries--;
    return 0;
}
static void *svc_obj(int32_t a, int32_t b, int32_t c) {
    (void)a; (void)b; (void)c;
    return (void *)1;
}
static int notifier(void *obj, qmi_cci_os_signal_type *signal, void **h) {
    (void)obj;
    signal->opaque[0] = 1; *h = signal; clients++;
    return is_case("notifier_failure") ? -1 : 0;
}
static int list(void *obj, qmi_service_info *infos, unsigned *n, unsigned *services) {
    (void)obj; (void)infos; *n = *services = 1; return 0;
}
static int init(qmi_service_info *infos, void *obj, void *cb, void *data,
                qmi_cci_os_signal_type *signal, void **h) {
    (void)infos; (void)obj; (void)cb; (void)data;
    signal->opaque[0] = 2; *h = signal; clients++;
    return is_case("client_failure") ? -1 : 0;
}
static int release(void *h) {
    qmi_cci_os_signal_type *signal = h;
    assert(libraries >= 2 && (signal->opaque[0] == 1 || signal->opaque[0] == 2));
    signal->opaque[0] = 0; clients--; return 0;
}
static int send_msg(void *h, unsigned msg, void *request, unsigned req_sz,
                    void *response, unsigned resp_sz, unsigned timeout) {
    (void)timeout;
    assert(h && msg == 0x0d && req_sz == 0x408 && resp_sz == 0x40c);
    uint8_t *req = request, *resp = response;
    if (req[0] == 0x12) return is_case("arm_failure") ? -1 : 0;
    assert(req[0] == 0x13);
    if (!strncmp(scenario, "ambr_", 5)) {
        if (req[10] != 1) return 0;
        uint8_t *blob = resp + 8;
        blob[2] = req[8]; blob[3] = req[9]; blob[0x16] = 0xc2;
        blob[0x1a] = 6; blob[0x1b] = blob[0x1e] = 6;
        blob[0x1d] = 7; blob[0x20] = 4;
        resp[4] = 0x21;
        if (!is_case("ambr_unknown")) {
            blob[0x21] = 0x25; blob[0x22] = 4; blob[0x23] = 3;
            memcpy(blob + 0x24, is_case("ambr_ims") ? "ims" : "net", 3);
            resp[4] += 6;
        }
        if (is_case("ambr_qmi_error")) resp[0x404] = 1;
        return 0;
    }
    if (is_case("prime_failure")) return -1;
    reads++;
    if (reads <= 5) {
        FILE *fp = fopen("status", "r"); char buf[512];
        assert(fp && fgets(buf, sizeof(buf), fp)); fclose(fp);
        assert(strstr(buf, "\"capture_ready\":false"));
        return 0;
    }
    FILE *fp = fopen("status", "r"); char buf[512];
    assert(fp && fgets(buf, sizeof(buf), fp)); fclose(fp);
    assert(strstr(buf, "\"capture_ready\":true"));
    if (is_case("session")) {
        /* Input is the on-air NAS PDU. Supply the NR OTA header just as a
         * device read would, including the actual log ID in the response. */
        FILE *nas = fopen("nas", "rb");
        assert(nas);
        uint8_t *raw = resp + 8;
        size_t n = fread(raw + 19, 1, 960, nas);
        assert(n && !ferror(nas) && feof(nas)); fclose(nas);
        size_t total = 19 + n;
        raw[0] = resp[4] = (uint8_t)total;
        raw[1] = resp[5] = (uint8_t)(total >> 8);
        raw[2] = raw[19] == 0x2e ? 0x00 : 0x0b; raw[3] = 0xb8;
        raw[4] = (uint8_t)reads;
        return 0;
    }
    resp[4] = 48; resp[8] = 48; resp[10] = 0x0b; resp[11] = 0xb8;
    resp[12] = (uint8_t)reads;
    return 0;
}
void *fixture_sym(void *h, const char *name) {
    (void)h;
    if (strstr(name, "service_object")) return svc_obj;
    if (strstr(name, "notifier_init")) return notifier;
    if (strstr(name, "service_list")) return list;
    if (!strcmp(name,"qmi_client_init")) return init;
    if (strstr(name, "send_msg")) return is_case("missing_symbol") ? NULL : send_msg;
    if (strstr(name, "release")) return release;
    return NULL;
}
ssize_t fixture_write(int fd, const void *p, size_t n) {
    if (is_case("short_write")) return write(fd, p, n / 2);
    return write(fd, p, n);
}
static void test_helpers(void) {
    uint8_t resp[0x40c] = {0};
    assert(zte_response_len(0, resp, 0x405) == -1);
    resp[0x404] = 1;
    assert(zte_response_len(0, resp, sizeof(resp)) == -1);
    resp[0x404] = 0; resp[7] = 0xff;
    assert(zte_response_len(0, resp, sizeof(resp)) == -1);
    resp[7] = 0; resp[4] = 12;
    assert(zte_response_len(0, resp, sizeof(resp)) == 12);
    AmbrInfo data = {.valid=true, .diag_ts=1, .dnn="internet"};
    AmbrInfo unknown = {.valid=true, .diag_ts=2}, ims = {.valid=true, .diag_ts=3, .dnn="ImS.foo"};
    assert(ambr_prefer(&data, 2, &unknown, 0) && ambr_prefer(&unknown, 0, &ims, 1));
    assert(ambr_prefer(&data, 0, &data, 1) && !ambr_prefer(&data, 1, &data, 0));
    uint8_t lte[25] = {0}; AmbrInfo out = {0};
    lte[0x12] = 0xc1; lte[0x13] = 1; lte[0x14] = 9;
    lte[0x16] = 1; lte[0x17] = 1;
    for (int n = 0; n < 24; n++) assert(!parse_lte_esm_blob(lte, n, &out));
    assert(parse_lte_esm_blob(lte, 24, &out));
    lte[0x16] = 0; assert(!parse_lte_esm_blob(lte, 24, &out));
    for (int i = 0; i < 100; i++) {
        QmiContext a = {0}, b = {0}; char err[64];
        assert(!open_qmi_service("foo", "service_object", 1, 2, 3, &a, err, sizeof(err)));
        assert(!open_qmi_service("foo", "service_object", 1, 2, 3, &b, err, sizeof(err)));
        assert(a.client != b.client && a.notifier != b.notifier);
        close_qmi_service(&b); close_qmi_service(&a);
        assert(!clients && !libraries);
    }
}
int main(int argc, char **argv) {
    assert(argc == 2); scenario = argv[1];
    if (is_case("helpers")) { test_helpers(); return 0; }
    if (!strncmp(scenario, "ambr_", 5)) {
        int rc = cmd_ambr();
        assert(!clients && !libraries);
        return rc;
    }
    char *args[] = {"fixture", "stream-signaling", "records", "status", "2",
                    is_case("byte_limit") ? "100" : "1", "fixture-id", NULL};
    int rc = bridge_main(7, args);
    assert(!clients && !libraries);
    return rc;
}
