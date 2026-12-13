#!/bin/sh
# Early boot decision evaluator for ZTE U60 Pro (B31) Custom OpenWrt 25.12.6 takeover.
# Invoked once per boot right after /etc overlay and /data are mounted at S03.
set -u
umask 022

CUSTOM_BASE="/data/openwrt-custom"
STATE_DIR="$CUSTOM_BASE/state"
DECISION_FILE="/tmp/.u60-boot-decision"

# Prevent SDX75 MPSS baseband assertions from ever hard-freezing the SoC into Sahara RAMDUMP mode
# on BOTH Stock B31 and Custom OpenWrt boots (enable graceful ~3s remoteproc0 SSR instead).
echo 0 > /sys/module/qcom_dload_mode/parameters/download_mode 2>/dev/null || :
for _rp in /sys/class/remoteproc/remoteproc*; do
	if [ "$(cat "$_rp/name" 2>/dev/null || :)" = "4080000.remoteproc-mss" ]; then
		echo enabled > "$_rp/recovery" 2>/dev/null || :
	fi
done

# When running an unlocked `-patched` kernel (e.g. `5.15.194-perf-patched`), stock OpenWrt 23.05
# `kmodloader` (`/sbin/insmod`) checks `/lib/modules/$(uname -r)` before `init_module()`, while
# `start_wlan_cnss_le` runs `find /lib/modules -name cnss2.ko` (which requires real directories, not symlinks).
# Mount an in-RAM OverlayFS (`CONFIG_OVERLAY_FS=y`) over `/lib/modules` right at S02 so `/lib/modules/$(uname -r)`
# exists as a real directory and all lower SquashFS directories stay real directories for `find`, with zero flash writes.
_krel="$(uname -r 2>/dev/null || :)"
if [ -n "$_krel" ] && [ ! -d "/lib/modules/$_krel" ] && [ -d /lib/modules ]; then
	_lm_up="/tmp/.u60-lm-upper"
	_lm_wk="/tmp/.u60-lm-work"
	mkdir -p "$_lm_up/$_krel" "$_lm_wk" 2>/dev/null && {
		mount -t overlay overlay -o "lowerdir=/lib/modules,upperdir=$_lm_up,workdir=$_lm_wk,context=u:r:file.libfile" /lib/modules 2>/dev/null || \
			mount -t overlay overlay -o "lowerdir=/lib/modules,upperdir=$_lm_up,workdir=$_lm_wk" /lib/modules 2>/dev/null || :
	}
fi

mkdir -p "$STATE_DIR" 2>/dev/null || {
	echo "stock" > "$DECISION_FILE"
	exit 0
}

start_stock_ssr_guard() {
	# When booting Stock B31 (including emergency fallback where u60-bootctl stock wasn't run beforehand):
	# 1. Restore factory WCNSS_qcom_cfg.ini (gIPAConfig=0x46d) and Thin_UI=1 (set-voice-nv 0) as soon as MPSS
	#    reaches 'running' so Stock's ipacm/qcrilNrd NEVER freezes or asserts!
	# 2. Start qti_adpld early once MPSS boots, and auto-refresh zte_topsw_nwinfo on any SSR.
	if [ -s "$STATE_DIR/WCNSS_qcom_cfg.ini.stock" ] && [ -f /etc/misc/wifi/WCNSS_qcom_cfg.ini ]; then
		if grep -q '^gIPAConfig=0$' /etc/misc/wifi/WCNSS_qcom_cfg.ini 2>/dev/null; then
			cp -f "$STATE_DIR/WCNSS_qcom_cfg.ini.stock" /etc/misc/wifi/WCNSS_qcom_cfg.ini 2>/dev/null || :
			chmod 0644 /etc/misc/wifi/WCNSS_qcom_cfg.ini 2>/dev/null || :
		fi
	fi
	(
		for _i in $(seq 1 30); do
			if [ "$(cat /sys/class/remoteproc/remoteproc0/state 2>/dev/null || :)" = "running" ]; then
				for _qd in "$CUSTOM_BASE/current/usr/libexec/u60-qmi-diag" /usr/libexec/u60-qmi-diag; do
					if [ -x "$_qd" ] && [ -x /lib/ld-musl-aarch64.so.1 ]; then
						/lib/ld-musl-aarch64.so.1 --library-path /usr/lib:/lib "$_qd" unlock-nr >/dev/null 2>&1 || :
						/lib/ld-musl-aarch64.so.1 --library-path /usr/lib:/lib "$_qd" unlock-lte >/dev/null 2>&1 || :
						/lib/ld-musl-aarch64.so.1 --library-path /usr/lib:/lib "$_qd" set-voice-nv 0 >/dev/null 2>&1 || :
						break
					fi
				done
				[ -x /etc/init.d/qti_adpld.init ] && /etc/init.d/qti_adpld.init start >/dev/null 2>&1 || :
				break
			fi
			sleep 1
		done
		_last_crashes=0
		for _j in $(seq 1 60); do
			_cur_crashes="$(dmesg 2>/dev/null | grep -c 'handling crash #' || echo 0)"
			if [ "${_cur_crashes:-0}" -gt "${_last_crashes:-0}" ] 2>/dev/null; then
				_last_crashes="$_cur_crashes"
				for _w in $(seq 1 20); do
					[ "$(cat /sys/class/remoteproc/remoteproc0/state 2>/dev/null || :)" = "running" ] && break
					sleep 1
				done
				sleep 4
				if [ -x /etc/init.d/zte_topsw_nwinfo ]; then
					/etc/init.d/zte_topsw_nwinfo stop >/dev/null 2>&1 || killall zte_topsw_nwinfo 2>/dev/null || :
					sleep 1
					/etc/init.d/zte_topsw_nwinfo start >/dev/null 2>&1 || :
				fi
			fi
			sleep 2
		done
	) >/dev/null 2>&1 </dev/null &
}

install_stock_devui_hook() {
	# Non-destructively inject "重启至 OpenWrt" button into Stock ZTE OS's power-key long-press popup
	# via tmpfs bind-mounts in RAM (zero writes to /zteoverlay or Stock binaries on flash).
	_hook_so="$CUSTOM_BASE/bin/libu60_stock_hook.so"
	[ -s "$_hook_so" ] || return 0
	[ -x "$CUSTOM_BASE/current/sbin/procd" ] || return 0
	[ -x /usr/bin/zte_topsw_devui ] || return 0

	_hdir="/tmp/.u60-stock-ui"
	mkdir -p "$_hdir" 2>/dev/null || return 0

	if [ -f /etc/init.d/zte_topsw_devui ] && ! grep -q "libu60_stock_hook" /etc/init.d/zte_topsw_devui 2>/dev/null; then
		cat > "$_hdir/zte_topsw_devui.init" <<'EOF'
#!/bin/sh /etc/rc.common

USE_PROCD=1
START=48
STOP=99
PROG=/usr/bin/zte_topsw_devui

start_service() {
	procd_open_instance
	if [ -s /data/openwrt-custom/bin/libu60_stock_hook.so ]; then
		procd_set_param env LD_PRELOAD=/data/openwrt-custom/bin/libu60_stock_hook.so
	fi
	procd_set_param command "$PROG"
	procd_set_param respawn
	procd_close_instance
}

reload_service() {
	restart
}
EOF
		chmod 0755 "$_hdir/zte_topsw_devui.init"
		mount --bind "$_hdir/zte_topsw_devui.init" /etc/init.d/zte_topsw_devui 2>/dev/null || :
	fi

	if [ -f /usr/ui/startdui.sh ] && ! grep -q "libu60_stock_hook" /usr/ui/startdui.sh 2>/dev/null; then
		cat > "$_hdir/startdui.sh" <<'EOF'
#!/bin/sh
killall -9 zte_topsw_devui 2>/dev/null || :
echo devui-up > /dev/kmsg 2>/dev/null || :
if [ -s /data/openwrt-custom/bin/libu60_stock_hook.so ]; then
	LD_PRELOAD=/data/openwrt-custom/bin/libu60_stock_hook.so /usr/bin/zte_topsw_devui &
else
	/usr/bin/zte_topsw_devui &
fi
EOF
		chmod 0755 "$_hdir/startdui.sh"
		mount --bind "$_hdir/startdui.sh" /usr/ui/startdui.sh 2>/dev/null || :
	fi
}

choose_stock() {
	reason="$1"
	echo "stock" > "$DECISION_FILE"
	if [ -n "$reason" ]; then
		echo "$reason" > "$STATE_DIR/last_fallback_reason"
		echo "STOCK ($reason)" > "$STATE_DIR/last_boot_status"
		echo "[u60-boot] Booting Stock B31 ($reason)" > /dev/kmsg 2>/dev/null || :
	fi
	install_stock_devui_hook
	start_stock_ssr_guard
	sync
	exit 0
}

# 1. Explicit DISABLE sentinel file
if [ -f "$CUSTOM_BASE/DISABLE" ]; then
	choose_stock "DISABLE_sentinel_present"
fi

# 2. Hardware reset key override (gpio93 / rst-key active-low)
if [ -r /sys/kernel/debug/gpio ] && grep -qE 'gpio-93[[:space:]].*\bin[[:space:]]+lo\b' /sys/kernel/debug/gpio 2>/dev/null; then
	echo "stock" > "$STATE_DIR/boot_mode"
	echo "0" > "$STATE_DIR/boot_fail_count"
	choose_stock "hardware_rst_key_pressed"
fi

# 3. Verify custom rootfs exists and has executable procd
if [ ! -x "$CUSTOM_BASE/current/sbin/procd" ]; then
	choose_stock "custom_rootfs_missing"
fi

mode="$(cat "$STATE_DIR/boot_mode" 2>/dev/null || echo stock)"

start_bootsplash() {
	_bs_arg="${1:-}"
	if [ "$_bs_arg" != "--charger" ]; then
		echo "0|初始化基带" > /tmp/.u60-boot-stage 2>/dev/null || :
	fi
	for _bs in "$CUSTOM_BASE/bin/u60-bootsplash" "$CUSTOM_BASE/current/usr/sbin/u60-bootsplash"; do
		if [ -x "$_bs" ]; then
			if [ -n "$_bs_arg" ]; then
				"$_bs" "$_bs_arg" >/dev/null 2>&1 </dev/null &
			else
				"$_bs" >/dev/null 2>&1 </dev/null &
			fi
			echo "$!" > /tmp/.u60-bootsplash.pid 2>/dev/null || :
			break
		fi
	done
}

# 4. Native Off-Mode Battery Charging (Qualcomm PMIC CBLPWR / Poweroff-with-USB):
#    On SDX75 + PMK8550, plugging in USB while powered off (or powering off while USB VBUS is attached)
#    wakes the kernel with zte-power event_power_on_event=2 / boot=0x2.
#    NEVER boot Stock ZTE OS here (which takes ~22s and conflicts with OpenWrt Thin_UI=0 VoNR NV)!
#    Instead, keep DECISION=custom (skipping all 75 Stock ZTE daemons, Wi-Fi, and OpenWrt procd),
#    preserve `boot_mode` & `boot_fail_count` untouched on disk, and immediately launch our native
#    40 FPS electric-blue charging battery animator (`u60-bootsplash --charger`) right at S03 (~4.0s)!
_pon_ev="$(tr -d ' \t\r\n' < /sys/class/power/zte_power/event_power_on_event 2>/dev/null || :)"
_pon_boot="$(tr -d ' \t\r\n' < /sys/class/power/zte_power/boot 2>/dev/null || :)"
_had_poff_once=0
if [ -f "$STATE_DIR/poweroff_charger_once" ]; then
	rm -f "$STATE_DIR/poweroff_charger_once" 2>/dev/null || :
	sync
	_had_poff_once=1
fi

_is_offmode_charger=0
if [ "$_pon_ev" = "2" ] || [ "$_pon_boot" = "0x2" ] || [ "$_pon_boot" = "2" ]; then
	_is_offmode_charger=1
elif [ "$_had_poff_once" = "1" ] && [ "$_pon_ev" != "1" ]; then
	_is_offmode_charger=1
fi

if [ "$_is_offmode_charger" = "1" ] && { [ "$mode" = "persistent" ] || [ "$mode" = "once" ]; }; then
	echo "custom" > "$DECISION_FILE"
	echo "$mode" > /tmp/.u60-offmode-charger
	echo "OFF_MODE_CHARGER" > "$STATE_DIR/last_boot_status"
	sync
	start_bootsplash "--charger"
	echo "[u60-boot] Off-mode USB charging (pon_ev=${_pon_ev:-?}, boot=${_pon_boot:-?}, poff_once=${_had_poff_once}) -> launched native blue charger UI (preserving boot_mode=$mode)" > /dev/kmsg 2>/dev/null || :
	exit 0
fi

case "$mode" in
	once)
		# Atomically disarm to stock BEFORE starting custom userspace so any hard reset boots stock
		echo "stock" > "$STATE_DIR/boot_mode"
		echo "STARTING_ONCE" > "$STATE_DIR/last_boot_status"
		echo "none" > "$STATE_DIR/last_fallback_reason"
		sync
		echo "custom" > "$DECISION_FILE"
		start_bootsplash
		echo "[u60-boot] One-shot mode armed -> taking over boot with OpenWrt 25.12.6" > /dev/kmsg 2>/dev/null || :
		;;
	persistent)
		fails="$(cat "$STATE_DIR/boot_fail_count" 2>/dev/null || echo 0)"
		case "$fails" in ''|*[!0-9]*) fails=0 ;; esac
		if [ "$fails" -ge 1 ] && [ -f "$STATE_DIR/rollback_on_fail" ]; then
			rm -f "$STATE_DIR/rollback_on_fail" "$STATE_DIR/cleanup_old_rootfs" 2>/dev/null || :
			_prev_rf="$(cat "$STATE_DIR/previous_rootfs" 2>/dev/null || :)"
			_cur_rf="$(readlink "$CUSTOM_BASE/current" 2>/dev/null || :)"
			case "$_prev_rf" in
				"$CUSTOM_BASE/versions/"*)
					if [ "$_prev_rf" != "$_cur_rf" ] && [ -x "$_prev_rf/sbin/procd" ]; then
						_rb_ts="$(date -Iseconds 2>/dev/null || date)"
						printf '%s | rolled_back_after_upgrade_boot_failure | failed_rootfs=%s -> %s\n' \
							"$_rb_ts" "$_cur_rf" "$_prev_rf" > "$STATE_DIR/last_rollback_reason" 2>/dev/null || :
						{
							echo "=== U60 EARLY-BOOT ROLLBACK REPORT ==="
							echo "timestamp=$_rb_ts"
							echo "reason=rolled_back_after_upgrade_boot_failure (boot_fail_count=$fails)"
							echo "failed_rootfs=$_cur_rf"
							echo "restored_rootfs=$_prev_rf"
							echo "--- tail boot.log ---"
							tail -n 80 "$STATE_DIR/boot.log" 2>/dev/null || :
							echo "--- tail procd-console.log ---"
							tail -n 80 "$STATE_DIR/procd-console.log" 2>/dev/null || :
						} > "$STATE_DIR/last_rollback_report.log" 2>/dev/null || :
						ln -sfn "$_prev_rf" "$CUSTOM_BASE/current"
						fails=0
						echo "rolled_back_after_upgrade_boot_failure" > "$STATE_DIR/last_fallback_reason"
						echo "[u60-boot] Upgrade boot failed -> auto-rolled back current rootfs to $_prev_rf" > /dev/kmsg 2>/dev/null || :
					fi
					;;
			esac
		fi
		if [ "$fails" -ge 2 ]; then
			echo "stock" > "$STATE_DIR/boot_mode"
			echo "0" > "$STATE_DIR/boot_fail_count"
			choose_stock "exceeded_max_boot_failures_${fails}"
		fi
		echo "$((fails + 1))" > "$STATE_DIR/boot_fail_count"
		echo "STARTING_PERSISTENT (attempt $((fails + 1)))" > "$STATE_DIR/last_boot_status"
		sync
		echo "custom" > "$DECISION_FILE"
		start_bootsplash
		echo "[u60-boot] Persistent mode (attempt $((fails + 1))) -> taking over boot with OpenWrt 25.12.6" > /dev/kmsg 2>/dev/null || :
		;;
	*)
		echo "stock" > "$DECISION_FILE"
		echo "STOCK_NORMAL" > "$STATE_DIR/last_boot_status"
		install_stock_devui_hook
		start_stock_ssr_guard
		;;
esac
