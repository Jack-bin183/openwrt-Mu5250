#!/bin/sh
# Bounded STA link-readiness wrapper before launching udhcpc for Wi-Fi Repeater (WISP)
set -u

IFACE="${1:-wlan0}"
CONF="/var/run/hostapd-u60/wpa_supplicant-${IFACE}.conf"
WPA_CTRL="/var/run/wpa_supplicant/${IFACE}"
READY_STAMP="/tmp/run/u60-sta-launching.${IFACE}"
STATE_JSON="/tmp/run/u60-repeater.json"

trap 'exit 0' INT TERM

[ -f "$CONF" ] || exit 0

is_sta_link_ready() {
	[ ! -f "$READY_STAMP" ] && \
	[ -e "$WPA_CTRL" ] && \
	[ "$(cat "/sys/class/net/${IFACE}/carrier" 2>/dev/null || echo 0)" = "1" ]
}

# If DHCP was restarted while a previous lease existed and link is currently down,
# clean up stale lease state immediately rather than delaying deconfig.
if ! is_sta_link_ready && grep -q '"active":true' "$STATE_JSON" 2>/dev/null; then
	interface="$IFACE" /usr/libexec/u60-udhcpc-sta.script deconfig >/dev/null 2>&1 || :
fi

# Wait up to ~12s (48 x 250ms) for u60-wifi-sta.sh + wpa_supplicant to bring carrier up;
# abort immediately if repeater config is removed, or fall through to udhcpc native retry on timeout.
ticks=0
while [ "$ticks" -lt 48 ]; do
	[ -f "$CONF" ] || exit 0
	is_sta_link_ready && break
	if usleep 250000 2>/dev/null; then
		ticks=$((ticks + 1))
	else
		sleep 1
		ticks=$((ticks + 4))
	fi
done

[ -f "$CONF" ] || exit 0
exec /sbin/udhcpc -f -i "$IFACE" -s /usr/libexec/u60-udhcpc-sta.script -R -t 5 -T 3 -A 8
