#!/bin/bash
# Build TDLib (Telegram's official client library, github.com/tdlib/td) and
# OpenSSL as one static library for iPhone (arm64 device), for the Telegram app.
# Output: native/tdlib/ios/lib/libtdall.a, linked by App_Resources/iOS/build.xcconfig.
# Needs macOS with Xcode, cmake and gperf. Takes about an hour on a CI runner.
set -euo pipefail

# Keep in sync with the cache key in .github/workflows/ios-unsigned.yml and tdlib-ios.yml.
TD_COMMIT=13dc0eb1222c037858df722cb0141ec436bb23b2   # TDLib 1.8.72
OPENSSL_VERSION=3.5.10
IOS_MIN=15.1
JOBS=$(sysctl -n hw.ncpu)

root=$(cd "$(dirname "$0")/.." && pwd)
work="$root/native/tdlib/work"
out="$root/native/tdlib/ios"
mkdir -p "$work" "$out/lib"

# TDLib sources, pinned.
if [ ! -d "$work/td/.git" ]; then
  git clone --filter=blob:none https://github.com/tdlib/td.git "$work/td"
fi
git -C "$work/td" fetch --depth 1 origin "$TD_COMMIT"
git -C "$work/td" checkout --force "$TD_COMMIT"

# OpenSSL for iOS, static, from the official release.
ssl="$work/openssl-ios"
if [ ! -f "$ssl/lib/libcrypto.a" ]; then
  curl -fsSL -o "$work/openssl.tar.gz" "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz"
  rm -rf "$work/openssl-src" && mkdir -p "$work/openssl-src"
  tar -xzf "$work/openssl.tar.gz" -C "$work/openssl-src" --strip-components 1
  (cd "$work/openssl-src" &&
    ./Configure ios64-xcrun no-shared no-tests no-apps no-docs "-mios-version-min=$IOS_MIN" --prefix="$ssl" --libdir=lib &&
    make -j"$JOBS" build_libs >/dev/null &&
    make install_dev >/dev/null)
fi

# TDLib generates part of its sources with host tools first.
(mkdir -p "$work/native-build" && cd "$work/native-build" &&
  cmake "$work/td" -DTD_GENERATE_SOURCE_FILES=ON >/dev/null &&
  cmake --build . -j"$JOBS" >/dev/null)

# The iPhone build: only the JSON client and what it needs.
build="$work/build-ios"
mkdir -p "$build"
(cd "$build" &&
  cmake "$work/td" \
    -DCMAKE_TOOLCHAIN_FILE="$work/td/CMake/iOS.cmake" -DIOS_PLATFORM=OS -DIOS_ARCH=arm64 \
    -DIOS_DEPLOYMENT_TARGET="$IOS_MIN" -DCMAKE_BUILD_TYPE=MinSizeRel \
    -DOPENSSL_FOUND=1 \
    -DOPENSSL_CRYPTO_LIBRARY="$ssl/lib/libcrypto.a" -DOPENSSL_SSL_LIBRARY="$ssl/lib/libssl.a" \
    -DOPENSSL_INCLUDE_DIR="$ssl/include" -DOPENSSL_LIBRARIES="$ssl/lib/libcrypto.a;$ssl/lib/libssl.a" &&
  ZERO_AR_DATE=1 cmake --build . --target tdjson_static -j"$JOBS")

# One archive for the app to link: every TDLib static library plus OpenSSL.
libs=$(find "$build" -name "*.a" -not -path "*/CMakeFiles/*")
echo "Merging:"; echo "$libs"
libtool -static -o "$out/lib/libtdall.a" $libs "$ssl/lib/libssl.a" "$ssl/lib/libcrypto.a"
lipo -info "$out/lib/libtdall.a"
ls -la "$out/lib/libtdall.a"
