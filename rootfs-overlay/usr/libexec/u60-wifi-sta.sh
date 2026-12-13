#!/bin/sh
# Wi-Fi Repeater (WISP / STA) wpa_supplicant launcher for WCN7851 (wlan0)
set -u

IFACE="${1:-wlan0}"
CONF="/var/run/hostapd-u60/wpa_supplicant-${IFACE}.conf"
READY_STAMP="/tmp/run/u60-sta-launching.${IFACE}"
mkdir -p /var/run/wpa_supplicant /tmp/run

[ -f "$CONF" ] || exit 0
: > "$READY_STAMP" 2>/dev/null || :
rm -f "/var/run/wpa_supplicant/${IFACE}"

attempt=0
while [ ! -d "/sys/class/net/$IFACE" ]; do
	attempt=$((attempt + 1))
	if [ "$attempt" -ge 30 ]; then
		rm -f "$READY_STAMP" 2>/dev/null || :
		exit 1
	fi
	sleep 1
done

ip link set dev "$IFACE" down 2>/dev/null || :
ip link set dev "$IFACE" nomaster 2>/dev/null || :
ip -4 addr flush dev "$IFACE" 2>/dev/null || :
ip -6 addr flush dev "$IFACE" scope global 2>/dev/null || :
ip -6 route flush dev "$IFACE" 2>/dev/null || :
iw dev "$IFACE" set type managed 2>/dev/null || :
# Accept upstream IPv6 Router Advertisements (SLAAC + default route) on STA wlan0 even when forwarding=1
sysctl -qw "net.ipv6.conf.${IFACE}.disable_ipv6=0" \
           "net.ipv6.conf.${IFACE}.accept_ra=2" \
           "net.ipv6.conf.${IFACE}.accept_ra_defrtr=1" \
           "net.ipv6.conf.${IFACE}.accept_ra_pinfo=1" 2>/dev/null || :
sleep 1
ip link set dev "$IFACE" up 2>/dev/null || :

rm -f "/var/run/wpa_supplicant/${IFACE}" "$READY_STAMP"
if [ -x /proc/1/root/usr/sbin/wpa_supplicant ] && [ -x /proc/1/root/lib/ld-musl-aarch64.so.1 ]; then
	exec /proc/1/root/lib/ld-musl-aarch64.so.1 --library-path /proc/1/root/usr/lib:/proc/1/root/lib /proc/1/root/usr/sbin/wpa_supplicant -D nl80211 -i "$IFACE" -c "$CONF"
fi
exec /usr/sbin/wpa_supplicant -D nl80211 -i "$IFACE" -c "$CONF"
