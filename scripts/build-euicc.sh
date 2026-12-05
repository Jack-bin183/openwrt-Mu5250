#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Build the optional MU5250 eUICC backend using the OpenWrt 25.12 build tree.
set -euo pipefail

repo=$(cd -- "$(dirname -- "$0")/.." && pwd)
ow=$(cd -- "${OPENWRT_DIR:-$repo/build/work/openwrt}" && pwd)
patches="$repo/patches/euicc"
prefix=/data/openwrt-custom/state/lpac-qrtr-2.3.0
export STAGING_DIR="$ow/staging_dir"
host="$STAGING_DIR/host/bin"
target="$STAGING_DIR/target-aarch64_generic_musl"
toolchain=("$STAGING_DIR"/toolchain-aarch64_generic_gcc-*_musl)
[[ ${#toolchain[@]} == 1 && -x "${toolchain[0]}/bin/aarch64-openwrt-linux-musl-gcc" ]]
export PATH="$host:${toolchain[0]}/bin:$PATH"
export PKG_CONFIG_SYSROOT_DIR="$target"
export PKG_CONFIG_LIBDIR="$target/usr/lib/pkgconfig:$target/usr/share/pkgconfig"
unset PKG_CONFIG_PATH
jobs="${JOBS:-$(nproc)}"
cc=aarch64-openwrt-linux-musl-gcc
strip=aarch64-openwrt-linux-musl-strip
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
dist="${OUTPUT_DIR:-$repo/dist}"
mkdir -p -- "$dist"
dist=$(cd -- "$dist" && pwd)

extract() {
    local archive="$1" hash="$2" dest="$3"
    printf '%s  %s\n' "$hash" "$archive" | sha256sum -c -
    mkdir -p -- "$dest"
    tar -xf "$archive" --strip-components=1 -C "$dest"
}

lpac="$ow/dl/lpac-2.3.0.tar.gz"
if [[ ! -f "$lpac" ]]; then
    lpac="$work/lpac.tar.gz"
    curl -fsSL --proto '=https' --proto-redir '=https' \
        https://codeload.github.com/estkme-group/lpac/tar.gz/refs/tags/v2.3.0 \
        -o "$lpac"
fi
extract "$lpac" 661dffbd1e9e5732dab4a0bb0a9837d4906c8c66bd748bda262fe3e8d3e420f6 "$work/lpac"
extract "$ow/dl/libqmi-1.36.0.tar.zst" 8745d3d116301a7197e95c924072170ba53a9ecf592217af4ba22ea79876ffab "$work/libqmi"
extract "$ow/dl/curl-8.22.0.tar.xz" f7ef3ae8a22e521f289803fe93543eb64c329b58aa73a9e224dfd915a2a5f4f7 "$work/curl"
patch -d "$work/lpac" -p1 < "$patches/lpac-2.3.0-stdin-and-verified-https.patch"
patch -d "$work/libqmi" -p1 < "$patches/libqmi-1.36.0-uim-apdu.patch"

cat > "$work/cross.ini" <<EOF
[binaries]
c = '$cc'
ar = 'aarch64-openwrt-linux-musl-gcc-ar'
strip = '$strip'
pkg-config = '/usr/bin/pkg-config'
[host_machine]
system = 'linux'
cpu_family = 'aarch64'
cpu = 'aarch64'
endian = 'little'
[properties]
needs_exe_wrapper = true
[built-in options]
c_args = ['-Os', '-ffunction-sections', '-fdata-sections']
c_link_args = ['-L$target/usr/lib', '-Wl,-rpath-link,$target/usr/lib', '-Wl,--gc-sections']
EOF
meson.py setup "$work/qmi-build" "$work/libqmi" --cross-file "$work/cross.ini" \
    --prefix /usr --libdir lib -Dcollection=basic -Dqrtr=true -Dudev=false \
    -Dintrospection=false -Dman=false -Dbash_completion=false -Dfirmware_update=false
ninja -C "$work/qmi-build" -j "$jobs"
DESTDIR="$work/qmi" ninja -C "$work/qmi-build" install

(
    cd "$work/curl"
    CC="$cc" CFLAGS=-Os CPPFLAGS="-I$target/usr/include" \
        LDFLAGS="-L$target/usr/lib -Wl,-rpath-link,$target/usr/lib" \
        ./configure --host=aarch64-openwrt-linux-musl --prefix=/usr \
        --with-openssl="$target/usr" --with-ca-bundle=/etc/ssl/certs/ca-certificates.crt \
        --enable-shared --disable-static --disable-manual --disable-docs --disable-ldap --disable-ldaps \
        --without-libpsl --without-libidn2 --without-nghttp2 --without-brotli \
        --without-zstd --without-libssh2 --without-librtmp --without-zlib
    make -j "$jobs" -C lib
    make -C lib DESTDIR="$work/openssl-curl" install
)

private="$work/pkg$prefix/lib/lpac"
install -d "$private"
install -m755 "$work/qmi/usr/lib/libqmi-glib.so.5" "$private/libqmi-glib.so.5"
install -m755 "$work/openssl-curl/usr/lib/libcurl.so.4" "$private/libcurl.so.4"
"$strip" --strip-unneeded "$private/libqmi-glib.so.5" "$private/libcurl.so.4"

cmake -S "$work/lpac" -B "$work/lpac-build" \
    -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DCMAKE_C_COMPILER="$cc" \
    -DPKG_CONFIG_EXECUTABLE=/usr/bin/pkg-config \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_INSTALL_LIBDIR=lib \
    "-DCMAKE_C_FLAGS=-I$work/qmi/usr/include/libqmi-glib -I$target/usr/include" \
    "-DCMAKE_EXE_LINKER_FLAGS=-L$work/qmi/usr/lib -L$target/usr/lib -Wl,-rpath-link,$target/usr/lib" \
    "-DCMAKE_LIBRARY_PATH=$work/qmi/usr/lib" \
    "-Dpkgcfg_lib_QMI_GLIB_qmi-glib=$work/qmi/usr/lib/libqmi-glib.so" \
    "-DCMAKE_FIND_ROOT_PATH=$work/qmi/usr;$target" \
    -DCMAKE_FIND_ROOT_PATH_MODE_PROGRAM=NEVER -DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY \
    -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=ONLY \
    -DLPAC_WITH_APDU_QMI_QRTR=ON -DLPAC_WITH_APDU_AT=OFF -DLPAC_WITH_APDU_PCSC=OFF \
    -DLPAC_WITH_APDU_MBIM=OFF -DLPAC_WITH_APDU_UQMI=OFF -DLPAC_WITH_APDU_GBINDER=OFF \
    -DLPAC_WITH_HTTP_CURL=ON
cmake --build "$work/lpac-build" --parallel "$jobs"
DESTDIR="$work/pkg" cmake --install "$work/lpac-build" --strip
install -d "$work/pkg$prefix/trust"
install -m644 "$patches/trust/"{gsma,china,entrust}.pem "$work/pkg$prefix/trust/"
tar -C "$work/pkg" -czf "$dist/u60-euicc-backend.tar.gz" ".$prefix"
sha256sum "$dist/u60-euicc-backend.tar.gz"
