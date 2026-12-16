#!/usr/bin/env bash
set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$(cd "$PKG_DIR/../../chain-runtimes/native-ffi/dist" && pwd)"
HEADER_SRC="$(cd "$PKG_DIR/../../chain-runtimes/native-ffi/crates/privacy-chain-c-ffi/include" && pwd)/privacy_chain_ffi.h"

cp "$HEADER_SRC" "$PKG_DIR/cpp/privacy_chain_ffi.h"

if [ -d "$DIST_DIR/ios/OneKeyPrivacyChainFFI.xcframework" ]; then
  mkdir -p "$PKG_DIR/ios/Frameworks"
  rm -rf "$PKG_DIR/ios/Frameworks/OneKeyPrivacyChainFFI.xcframework"
  cp -R "$DIST_DIR/ios/OneKeyPrivacyChainFFI.xcframework" "$PKG_DIR/ios/Frameworks/"
  echo "Synced iOS XCFramework -> $PKG_DIR/ios/Frameworks/OneKeyPrivacyChainFFI.xcframework"
else
  echo "Warning: $DIST_DIR/ios/OneKeyPrivacyChainFFI.xcframework not found" >&2
fi

if [ -d "$DIST_DIR/android/jniLibs" ]; then
  mkdir -p "$PKG_DIR/android/src/main/jniLibs"
  rm -rf "$PKG_DIR/android/src/main/jniLibs/arm64-v8a" "$PKG_DIR/android/src/main/jniLibs/x86_64"
  cp -R "$DIST_DIR/android/jniLibs/"* "$PKG_DIR/android/src/main/jniLibs/"
  echo "Synced Android jniLibs -> $PKG_DIR/android/src/main/jniLibs/"
else
  echo "Warning: $DIST_DIR/android/jniLibs not found" >&2
fi
