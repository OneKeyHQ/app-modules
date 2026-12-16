#!/usr/bin/env bash
# Build dynamic-framework OneKeyPrivacyChainFFI.xcframework for iOS device + simulator
# with only `_onekey_pc_*` symbols exported.
#
# Packaging as a dynamic framework (instead of a static `.a`) keeps Rust's
# `_rust_eh_personality` isolated in its own Mach-O image so the host app stays
# within Apple's 3-personality-routine compact unwind limit alongside other Rust
# staticlibs (e.g. JuiceboxSdk), while preserving `panic = "unwind"` +
# `catch_unwind` FFI safety and full `sqlite3_*` symbol isolation.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-${ROOT}/dist/ios}"
PROFILE="${PROFILE:-release}"
CARGO_FLAG="--release"
if [[ "${PROFILE}" == "debug" ]]; then
  CARGO_FLAG=""
fi

TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT}/target}"
EXPORTS="${ROOT}/exports/ios_exports.txt"
HEADERS="${ROOT}/crates/privacy-chain-c-ffi/include"
FRAMEWORK_NAME="OneKeyPrivacyChainFFI"
BUNDLE_ID="so.onekey.OneKeyPrivacyChainFFI"
MIN_IOS_VERSION="16.4"

write_info_plist() {
  local plist_path="$1"
  local platform_name="$2"
  local device_caps=""
  if [[ "${platform_name}" == "iPhoneOS" ]]; then
    device_caps='  <key>UIRequiredDeviceCapabilities</key>
  <array>
    <string>arm64</string>
  </array>'
  fi

  cat > "${plist_path}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>${FRAMEWORK_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${FRAMEWORK_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>FMWK</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleSupportedPlatforms</key>
  <array>
    <string>${platform_name}</string>
  </array>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>MinimumOSVersion</key>
  <string>${MIN_IOS_VERSION}</string>
  <key>UIDeviceFamily</key>
  <array>
    <integer>1</integer>
    <integer>2</integer>
  </array>
${device_caps}
</dict>
</plist>
EOF
}

build_slice() {
  local triple="$1"
  local sdk="$2"
  echo "==> Building ${triple} (${PROFILE}, sdk=${sdk})..."
  local toolchain="${RUSTUP_TOOLCHAIN:-1.93.0}"
  local cargo_bin rustc_bin toolchain_dir
  cargo_bin="$(rustup which --toolchain "${toolchain}" cargo)"
  rustc_bin="$(rustup which --toolchain "${toolchain}" rustc)"
  toolchain_dir="$(dirname "${rustc_bin}")"
  (
    cd "${ROOT}"
    unset RUSTC_WRAPPER
    export RUSTUP_TOOLCHAIN="${toolchain}"
    export PATH="${toolchain_dir}:${PATH}"
    export CARGO_TARGET_DIR="${TARGET_DIR}"
    export CARGO_BUILD_RUSTC_WRAPPER=""
    export RUSTC="${rustc_bin}"
    export IPHONEOS_DEPLOYMENT_TARGET="${MIN_IOS_VERSION}"
    "${cargo_bin}" build -p privacy-chain-c-ffi --target "${triple}" ${CARGO_FLAG}
  )

  local raw_lib="${TARGET_DIR}/${triple}/${PROFILE}/libonekey_privacy_chain_ffi.a"
  local stage_dir="${OUT_DIR}/slices/${triple}"
  local framework_dir="${stage_dir}/${FRAMEWORK_NAME}.framework"
  rm -rf "${framework_dir}"
  mkdir -p "${framework_dir}/Headers" "${framework_dir}/Modules"

  local sdk_path
  sdk_path="$(xcrun --sdk "${sdk}" --show-sdk-path)"
  local arch="arm64"
  if [[ "${triple}" == x86_64-* ]]; then
    arch="x86_64"
  fi
  local target_triple="${arch}-apple-ios${MIN_IOS_VERSION}"
  local supported_platform="iPhoneOS"
  if [[ "${sdk}" == "iphonesimulator" ]]; then
    target_triple="${arch}-apple-ios${MIN_IOS_VERSION}-simulator"
    supported_platform="iPhoneSimulator"
  fi

  # Link the Rust staticlib into a self-contained dynamic framework that exports
  # only `_onekey_pc_*`, keeping bundled SQLite and Rust unwind personality
  # isolated from the host app binary.
  xcrun --sdk "${sdk}" clang \
    -target "${target_triple}" \
    -isysroot "${sdk_path}" \
    -dynamiclib \
    -install_name "@rpath/${FRAMEWORK_NAME}.framework/${FRAMEWORK_NAME}" \
    -Wl,-force_load,"${raw_lib}" \
    -Wl,-exported_symbols_list,"${EXPORTS}" \
    -Wl,-dead_strip \
    -framework Security \
    -framework CoreFoundation \
    -framework Foundation \
    -framework CFNetwork \
    -lc++ \
    -o "${framework_dir}/${FRAMEWORK_NAME}"

  cp "${HEADERS}/privacy_chain_ffi.h" "${framework_dir}/Headers/"
  cat > "${framework_dir}/Modules/module.modulemap" <<EOF
framework module ${FRAMEWORK_NAME} {
  umbrella header "privacy_chain_ffi.h"
  export *
  module * { export * }
}
EOF
  write_info_plist "${framework_dir}/Info.plist" "${supported_platform}"

  # Hard symbol gate: zero sqlite3_* symbols may be externally visible.
  if xcrun nm -gU "${framework_dir}/${FRAMEWORK_NAME}" | grep -E " _sqlite3_"; then
    echo "ERROR: leaked sqlite3_* symbols in ${triple}!" >&2
    exit 1
  fi
  # Hard install_name gate: must use @rpath for dynamic framework embedding.
  local actual_install_name
  actual_install_name="$(xcrun otool -D "${framework_dir}/${FRAMEWORK_NAME}" | tail -n 1)"
  if [[ "${actual_install_name}" != "@rpath/${FRAMEWORK_NAME}.framework/${FRAMEWORK_NAME}" ]]; then
    echo "ERROR: unexpected install_name '${actual_install_name}' for ${triple}!" >&2
    exit 1
  fi
  echo "    Verified clean dynamic framework for ${triple} (${actual_install_name}):"
  xcrun nm -gU "${framework_dir}/${FRAMEWORK_NAME}" | grep " _onekey_pc_"
}

rm -rf "${OUT_DIR}"
mkdir -p "${OUT_DIR}"

build_slice "aarch64-apple-ios" "iphoneos"
build_slice "aarch64-apple-ios-sim" "iphonesimulator"

xcodebuild -create-xcframework \
  -framework "${OUT_DIR}/slices/aarch64-apple-ios/${FRAMEWORK_NAME}.framework" \
  -framework "${OUT_DIR}/slices/aarch64-apple-ios-sim/${FRAMEWORK_NAME}.framework" \
  -output "${OUT_DIR}/${FRAMEWORK_NAME}.xcframework"

echo "==> Built ${OUT_DIR}/${FRAMEWORK_NAME}.xcframework"
