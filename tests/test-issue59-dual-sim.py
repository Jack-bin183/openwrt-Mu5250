#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Regression test for Issue #59:
External SIM (Slot 1) removal with active Internal SIM (Slot 2) must:
1. Bind explicit WDS subscription (SUB=1/2, never SUB=0 under 'both') in u60-5g-daemon.sh.
2. Switch u60-modemd serving/signal polling to bound secondary NAS (u60-nas-ctl nas-poll internal)
   so UI reflects Internal SIM 5G service instead of unbound PRIMARY_GW '无服务'.
"""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
DAEMON_SH = (ROOT / "rootfs-overlay/usr/libexec/u60-5g-daemon.sh").read_text(encoding="utf-8")
MODEMD_UC = (ROOT / "rootfs-overlay/usr/sbin/u60-modemd").read_text(encoding="utf-8")

# 1. Verify u60-5g-daemon.sh explicit SUB=1/2 under 'both' and internal NAS/UIM paths
assert "SUB=1\n\t\t\t\tfi\n\t\t\t\tbreak" in DAEMON_SH, "both-SIM external branch must bind explicit SUB=1"
assert 'uim-read-ef "$uim_slot" imsi' in DAEMON_SH, "auto-APN IMSI must read active uim_slot"
assert "/usr/sbin/u60-nas-ctl nas-poll internal" in DAEMON_SH, "SUB=2 must poll secondary NAS registration"

# 2. Execute u60-modemd's real poll_sim_hotswap() + poll_modem_medium() under ucode with mocked QRTR tools
ucode_bin = sys.argv[1] if len(sys.argv) > 1 else "ucode"
start_idx = MODEMD_UC.index("// Persistent state across loop ticks")
end_idx = MODEMD_UC.index("// Lightweight (~15ms) libzteqmi 0x000B CA SCC refresh")
modemd_slice = MODEMD_UC[start_idx:end_idx]

harness = r"""
let mock_files = {
	'/tmp/run/u60-5g.env': 'READY=1\nWDS_SUBSCRIPTION=1\nWAN_IFACE=rmnet_data0\n'
};
let mock_sim_info = {
	ok: true, session: 'both', current: 'external',
	has_external: true, has_internal: true,
	ext_card: 1, int_card: 1, ext_ready: true, int_ready: true
};
let redials = 0;

let fs = {
	access: (p) => (mock_files[p] != null),
	readfile: (p) => mock_files[p] ?? null,
	writefile: (p, v) => { mock_files[p] = v; return length(v); },
	stat: (p) => (mock_files[p] != null) ? { type: 'file', size: length(mock_files[p]) } : null,
	lsdir: () => [],
	mkdir: () => true,
	chmod: () => true,
	rename: (a, b) => { mock_files[b] = mock_files[a]; delete mock_files[a]; return true; },
	unlink: (p) => { delete mock_files[p]; return true; }
};
let fake_fs = fs;

function sh(cmd) {
	if (cmd == '/usr/sbin/u60-sim info')
		return sprintf('%J', mock_sim_info);
	if (cmd == '/usr/sbin/u60-nas-ctl uim-read-ef external iccid')
		return '986800112233445566f7';
	if (cmd == '/usr/sbin/u60-nas-ctl uim-read-ef internal iccid')
		return '986899887766554433f2';
	if (cmd == '/usr/sbin/u60-nas-ctl uim-read-ef external spn' || cmd == '/usr/sbin/u60-nas-ctl uim-read-ef internal spn')
		return '';
	if (index(cmd, '/usr/sbin/u60-nas-ctl plmn-name') == 0)
		return '{"ok":true,"zh_long":"中国电信","source":"table"}';
	if (cmd == '/usr/sbin/u60-nas-ctl nas-poll internal')
		return '{"ok":true,"sub":1,"registered":true,"reg_denied":false,"roaming":false,"has_5g":true,"has_lte":false,"mcc":"460","mnc":"11","registered_plmn":"46011","tac":"12345","cell_id":"6789012","nr_arfcn":627264,"lte_arfcn":0,"nr_pci":188,"lte_pci":-1,"nr_rsrp":-84.5,"nr_rsrq":-10.5,"nr_sinr":21.0,"nr_rssi":null,"lte_rsrp":null,"lte_rsrq":null,"lte_sinr":null,"lte_rssi":null,"carriers":[{"rat":"5gnr","band":"nr5g-band-78","arfcn":627264,"bw":"100"}]}';
	// Unbound qmicli always reflects PRIMARY_GW (External Slot 1): registered when present, not-registered when pulled!
	if (index(cmd, 'qmicli ') >= 0) {
		if (!mock_sim_info.has_external) {
			if (index(cmd, '--nas-get-serving-system') >= 0)
				return "\tRegistration state: 'not-registered'\n";
			return '';
		}
		if (index(cmd, '--nas-get-serving-system') >= 0)
			return "\tRegistration state: 'registered'\n\tRoaming status: 'off'\n\t[0]: '5gnr'\n\tMCC: '460'\n\tMNC: '00'\n";
		if (index(cmd, '--nas-get-signal-info') >= 0)
			return "5G:\n\tRSRP: '-80 dBm'\n\tRSRQ: '-10 dB'\n\tSNR: '18.0 dB'\n";
		if (index(cmd, '--nas-get-rf-band-info') >= 0)
			return "Band Information (Extended):\n\tRadio Interface: '5gnr'\n\tActive Band Class: 'nr5g-band-41'\n\tActive Channel: '504990'\nBandwidth:\n\tBandwidth: '100'\n";
		return '';
	}
	return '';
}

function system(cmd) {
	if (index(cmd, '/etc/init.d/u60-5g restart') >= 0) redials++;
	return 0;
}
function read_first(p, def) {
	let v = fake_fs.readfile(p);
	return (v != null && trim(v) != '') ? trim(split(v, '\n')[0]) : def;
}
function safe_json(s, def) {
	try { let j = json(s); return (j != null) ? j : def; } catch (e) { return def; }
}
function swap_bcd(bytes, off, max_digits) {
	const hc = '0123456789ABCDEF';
	let out = '';
	for (let i = off; i < length(bytes) && length(out) < max_digits; i++) {
		out += substr(hc, bytes[i] & 0xf, 1);
		if (length(out) < max_digits) out += substr(hc, (bytes[i] >> 4) & 0xf, 1);
	}
	return out;
}
function hex_to_bytes(h) {
	let arr = [];
	for (let i = 0; i + 1 < length(h); i += 2) push(arr, int(substr(h, i, 2), 16));
	return arr;
}
function ucs2be_to_utf8() { return ''; }
function normalize_band(b) {
	let m = match(b, /nr5g-band-(\d+)/);
	if (m) return 'N' + m[1];
	m = match(b, /eutran-(\d+)/);
	if (m) return 'B' + m[1];
	return b;
}
function parse_bw_mhz(s) { return int(s || 0); }
function rsrp_to_bars(r) { return (r > -95) ? 4 : 2; }
function map_operator_info(mcc, mnc) {
	return { full: (mnc == '11') ? '中国电信 5G' : '中国移动 5G', short: (mnc == '11') ? '电信' : '移动' };
}
function now_monotonic_ms() { return 10000; }
function now_monotonic_s() { return 10; }
const QMI_DIAG = '/bin/false';
""" + modemd_slice + r"""
// Step 1: Both SIMs present, WDS bound to Slot 1 (external)
poll_sim_hotswap();
poll_modem_medium();
if (!cached_modem.registered || active_sim_slot_name() != 'external' || cached_modem.mnc != '00')
	die('Step 1 failed: expected external SIM registered on 460-00');
if (redials != 0)
	die('Step 1 failed: unexpected initial redial');

// Step 2: Pull out External SIM (Slot 1); data session switches to Internal SIM (Slot 2, WDS_SUBSCRIPTION=2)
mock_sim_info = {
	ok: true, session: 'internal', current: 'internal',
	has_external: false, has_internal: true,
	ext_card: 0, int_card: 1, ext_ready: false, int_ready: true
};
mock_files['/tmp/run/u60-5g.env'] = 'READY=1\nWDS_SUBSCRIPTION=2\nWAN_IFACE=rmnet_data0\n';
poll_sim_hotswap();
poll_modem_medium();
if (active_sim_slot_name() != 'internal')
	die('Step 2 failed: active_sim_slot_name() stayed ' + active_sim_slot_name());
if (!cached_modem.registered || cached_modem.rat == '无服务')
	die('Step 2 failed: UI still shows 无服务 after external SIM removal: ' + sprintf('%J', cached_modem));
if (cached_modem.mnc != '11' || cached_modem.band != 'N78' || cached_modem.pci != 188)
	die('Step 2 failed: expected internal SIM 460-11 N78 PCI 188, got ' + sprintf('%J', cached_modem));

// Step 3: Re-insert External SIM (Slot 1) while WDS_SUBSCRIPTION=2 is still active before redial completes
mock_sim_info = {
	ok: true, session: 'both', current: 'internal',
	has_external: true, has_internal: true,
	ext_card: 1, int_card: 1, ext_ready: true, int_ready: true
};
poll_sim_hotswap();
if (redials < 1)
	die('Step 3 failed: expected u60-5g restart upon SIM session change');
print('Issue #59 dual-SIM hot-unplug regression passed\n');
"""

subprocess.run([ucode_bin, "-"], input=harness, text=True, check=True)
