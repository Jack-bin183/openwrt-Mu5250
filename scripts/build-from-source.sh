#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# ==============================================================================
# End-to-End Source Build Script for ZTE U60 Pro (MU5250) Custom OpenWrt 25.12.6
#
# Usage (Ubuntu 22.04 / 24.04 x86_64 or arm64):
#   ./scripts/build-from-source.sh                 # Full build (OpenWrt + FreeType + C daemons + Installer)
#   ./scripts/build-from-source.sh --bins-only     # Rebuild C daemons + Screen UI + Installer only
#   OPENWRT_DIR=/path/to/openwrt ./scripts/build-from-source.sh
# ==============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK_DIR="${WORK_DIR:-$REPO_ROOT/build/work}"
OPENWRT_DIR="${OPENWRT_DIR:-$WORK_DIR/openwrt}"
FT_DIR="${FT_DIR:-$WORK_DIR/freetype-musl}"
OUT_BIN_DIR="$REPO_ROOT/bin"
OUT_BUILD_DIR="$REPO_ROOT/build"
OPENWRT_TAG="${OPENWRT_TAG:-openwrt-25.12}"
FT_VER="2.13.3"
JOBS="${JOBS:-$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)}"

BINS_ONLY=0
BASE_URL="http://192.168.0.2:8000"
while [ "$#" -gt 0 ]; do
    case "$1" in
        --bins-only) BINS_ONLY=1; shift ;;
        --base-url)
            [ "$#" -ge 2 ] || { echo "--base-url requires a URL argument" >&2; exit 1; }
            BASE_URL="$2"
            shift 2
            ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

mkdir -p "$WORK_DIR" "$OUT_BIN_DIR" "$OUT_BUILD_DIR"

# ------------------------------------------------------------------------------
# Step 1: Build OpenWrt 25.12 Base Rootfs & Toolchain (aarch64_generic / musl)
# ------------------------------------------------------------------------------
if [ "$BINS_ONLY" = "0" ]; then
    echo "==> [1/4] Preparing OpenWrt ($OPENWRT_TAG) source tree in $OPENWRT_DIR ..."
    if [ ! -d "$OPENWRT_DIR/.git" ]; then
        git clone --depth 1 -b "$OPENWRT_TAG" https://github.com/openwrt/openwrt.git "$OPENWRT_DIR"
    fi

    pushd "$OPENWRT_DIR" >/dev/null
    ./scripts/feeds update -a
    ./scripts/feeds install -a

    if [ ! -d package/luci-theme-argon ]; then
        git clone --depth 1 https://github.com/jerrykuku/luci-theme-argon.git package/luci-theme-argon
    fi
    if [ ! -d package/openclash/luci-app-openclash ] && [ ! -d package/luci-app-openclash ]; then
        if git clone --depth 1 --filter=blob:none --sparse https://github.com/vernesong/OpenClash.git package/openclash; then
            git -C package/openclash sparse-checkout set luci-app-openclash
        else
            rm -rf package/openclash
            git clone --depth 1 https://github.com/vernesong/OpenClash.git package/openclash
        fi
    fi

    # Inject PR_SET_CHILD_SUBREAPER patch into procd for single-userspace namespace takeover
    mkdir -p package/system/procd/patches
    cp -f "$REPO_ROOT/patches/900-u60-subreaper-init.patch" package/system/procd/patches/

    cp -f "$REPO_ROOT/configs/u60-b31-stage5.config" .config
    make defconfig

    echo "==> Compiling OpenWrt toolchain, target packages & rootfs (-j$JOBS)..."
    make download -j"$JOBS" || make download -j1 V=s
    make -j"$JOBS"

    RAW_ROOTFS="$(ls -1t bin/targets/armsr/armv8/*rootfs.tar.gz 2>/dev/null | head -n 1 || true)"
    if [ -z "$RAW_ROOTFS" ]; then
        echo "ERROR: Built OpenWrt rootfs.tar.gz not found under bin/targets/armsr/armv8/" >&2
        exit 1
    fi
    cp -f "$RAW_ROOTFS" "$OUT_BUILD_DIR/openwrt-25.12.6-stage5-raw-rootfs.tar.gz"

    TGT_ROOT="$(ls -d build_dir/target-aarch64_generic_musl*/root-armsr | head -n 1)"
    cp -f "$TGT_ROOT/sbin/procd" "$OUT_BIN_DIR/procd"
    if [ -f "$TGT_ROOT/usr/bin/dropbearconvert" ]; then
        cp -f "$TGT_ROOT/usr/bin/dropbearconvert" "$OUT_BIN_DIR/dropbearconvert"
    else
        DBC_BIN="$(ls -1 build_dir/target-aarch64_generic_musl*/dropbear-*/dropbearconvert 2>/dev/null | head -n 1 || true)"
        [ -n "$DBC_BIN" ] && cp -f "$DBC_BIN" "$OUT_BIN_DIR/dropbearconvert" || true
    fi
    popd >/dev/null
else
    TGT_ROOT="$(ls -d "$OPENWRT_DIR"/build_dir/target-aarch64_generic_musl*/root-armsr 2>/dev/null | head -n 1 || true)"
    if [ -n "$TGT_ROOT" ]; then
        [ -f "$OUT_BIN_DIR/procd" ] || [ ! -f "$TGT_ROOT/sbin/procd" ] || cp -f "$TGT_ROOT/sbin/procd" "$OUT_BIN_DIR/procd"
        if [ ! -f "$OUT_BIN_DIR/dropbearconvert" ]; then
            if [ -f "$TGT_ROOT/usr/bin/dropbearconvert" ]; then
                cp -f "$TGT_ROOT/usr/bin/dropbearconvert" "$OUT_BIN_DIR/dropbearconvert"
            else
                DBC_BIN="$(ls -1 "$OPENWRT_DIR"/build_dir/target-aarch64_generic_musl*/dropbear-*/dropbearconvert 2>/dev/null | head -n 1 || true)"
                [ -n "$DBC_BIN" ] && cp -f "$DBC_BIN" "$OUT_BIN_DIR/dropbearconvert" || true
            fi
        fi
    fi
fi

TC_DIR="$(ls -d "$OPENWRT_DIR"/staging_dir/toolchain-aarch64_generic_gcc-*_musl | head -n 1)"
TGT_DIR="$(ls -d "$OPENWRT_DIR"/staging_dir/target-aarch64_generic_musl* | head -n 1)"
export STAGING_DIR="$OPENWRT_DIR/staging_dir"
CC="$TC_DIR/bin/aarch64-openwrt-linux-musl-gcc"
STRIP="$TC_DIR/bin/aarch64-openwrt-linux-musl-strip"

# ------------------------------------------------------------------------------
# Step 2: Cross-Compile Static FreeType 2.13.3 for Native 60 FPS LCD UI
# ------------------------------------------------------------------------------
if [ ! -f "$FT_DIR/lib/libfreetype.a" ]; then
    echo "==> [2/4] Cross-compiling FreeType $FT_VER static library..."
    FT_SRC="$WORK_DIR/freetype-$FT_VER"
    if [ ! -d "$FT_SRC" ]; then
        curl -fSL "https://download.savannah.gnu.org/releases/freetype/freetype-${FT_VER}.tar.xz" \
            -o "$WORK_DIR/freetype.tar.xz"
        tar -xJf "$WORK_DIR/freetype.tar.xz" -C "$WORK_DIR"
        rm -f "$WORK_DIR/freetype.tar.xz"
    fi
    pushd "$FT_SRC" >/dev/null
    CC="$CC" CFLAGS="-O2 -ffunction-sections -fdata-sections -I$TGT_DIR/usr/include" \
    LDFLAGS="-L$TGT_DIR/usr/lib" \
    ./configure \
        --host=aarch64-openwrt-linux-musl \
        --prefix="$FT_DIR" \
        --enable-static --disable-shared \
        --with-zlib=yes --without-png --without-harfbuzz --without-bzip2 --without-brotli
    make -j"$JOBS"
    make install
    popd >/dev/null
else
    echo "==> [2/4] Reusing cached FreeType static library at $FT_DIR"
fi

# ------------------------------------------------------------------------------
# Step 3: Cross-Compile All Custom C Daemons, QMI/IPA/Voice Bridges & Screen UI
# ------------------------------------------------------------------------------
echo "==> [3/4] Cross-compiling U60 Pro custom C binaries..."
COMMON_CFLAGS="-std=c11 -O2 -Wall -Wextra -ffunction-sections -fdata-sections -D_GNU_SOURCE"
QMI_CFLAGS="-I$TGT_DIR/usr/include/libqmi-glib -I$TGT_DIR/usr/include/libqrtr-glib -I$TGT_DIR/usr/include/libmbim-glib -I$TGT_DIR/usr/include/glib-2.0 -I$TGT_DIR/usr/lib/glib-2.0/include -I$TGT_DIR/usr/include/gio-unix-2.0 -I$TGT_DIR/usr/include"
QMI_LIBS="-L$TGT_DIR/usr/lib -Wl,-rpath-link,$TGT_DIR/usr/lib -lqmi-glib -lqrtr-glib -lgio-2.0 -lgobject-2.0 -lglib-2.0 -pthread"

"$CC" $COMMON_CFLAGS -static "$REPO_ROOT/src/u60-unshare.c" -Wl,--gc-sections -o "$OUT_BIN_DIR/unshare"
"$CC" $COMMON_CFLAGS "$REPO_ROOT/src/u60-ipa-ctl.c"  -Wl,--gc-sections -o "$OUT_BIN_DIR/u60-ipa-ctl"
"$CC" $COMMON_CFLAGS "$REPO_ROOT/src/u60-nsmount.c"  -Wl,--gc-sections -o "$OUT_BIN_DIR/u60-nsmount"
"$CC" $COMMON_CFLAGS "$REPO_ROOT/src/u60-qmi-diag.c" -Wl,--gc-sections -ldl -lpthread -lm -o "$OUT_BIN_DIR/u60-qmi-diag"
"$CC" $COMMON_CFLAGS -I"$TGT_DIR/usr/include" "$REPO_ROOT/src/u60-voiced.c" \
    -Wl,--gc-sections -L"$TGT_DIR/usr/lib" -Wl,-rpath-link,"$TGT_DIR/usr/lib" \
    -lssl -lcrypto -ldl -lpthread -lm -o "$OUT_BIN_DIR/u60-voiced"
"$CC" $COMMON_CFLAGS $QMI_CFLAGS "$REPO_ROOT/src/u60-qmi-wwan.c" -Wl,--gc-sections $QMI_LIBS -o "$OUT_BIN_DIR/u60-qmi-wwan"
"$CC" $COMMON_CFLAGS $QMI_CFLAGS "$REPO_ROOT/src/u60-nas-ctl.c"  -Wl,--gc-sections $QMI_LIBS -o "$OUT_BIN_DIR/u60-nas-ctl"

"$CC" $COMMON_CFLAGS "$REPO_ROOT/src/u60-sim.c" -Wl,--gc-sections -o "$OUT_BIN_DIR/u60-sim"

for b in unshare u60-ipa-ctl u60-nsmount u60-qmi-diag u60-voiced u60-qmi-wwan u60-nas-ctl u60-sim; do
    [ -f "$OUT_BIN_DIR/$b" ] && "$STRIP" "$OUT_BIN_DIR/$b" && chmod 0755 "$OUT_BIN_DIR/$b"
done
for b in procd dropbearconvert; do
    if [ -f "$OUT_BIN_DIR/$b" ]; then
        "$STRIP" "$OUT_BIN_DIR/$b" 2>/dev/null || true
        chmod 0755 "$OUT_BIN_DIR/$b"
    fi
done

OPENWRT_DIR="$OPENWRT_DIR" FT_DIR="$FT_DIR" bash "$REPO_ROOT/native-screen/build.sh" \
    "$REPO_ROOT/native-screen" \
    "$OUT_BIN_DIR/u60-screen-ui" \
    "$OUT_BIN_DIR/u60-bootsplash" \
    "$OUT_BIN_DIR/libu60_stock_hook.so"

# ------------------------------------------------------------------------------
# Step 4: Assemble Universal Installer Bundle in dist/
# ------------------------------------------------------------------------------
echo "==> [4/4] Packaging universal OpenWrt installer bundle..."
python3 "$REPO_ROOT/scripts/package-installer.py" --base-url "$BASE_URL"
echo "==> Build complete! Output artifacts are ready in $REPO_ROOT/dist/"
