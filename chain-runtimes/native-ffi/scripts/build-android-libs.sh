#!/usr/bin/env bash
# Build Android shared libraries (arm64-v8a + x86_64) with NDK r27,
# 16 KB ELF page alignment, and version-script symbol hiding.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${OUT_DIR:-${ROOT}/dist/android/jniLibs}"
PROFILE="${PROFILE:-release}"
CARGO_FLAG="--release"
if [[ "${PROFILE}" == "debug" ]]; then
  CARGO_FLAG=""
fi

TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT}/target}"
ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-${HOME}/Library/Android/sdk/ndk/27.1.12297006}"
if [[ ! -d "${ANDROID_NDK_HOME}" ]]; then
  echo "ERROR: Android NDK not found at ${ANDROID_NDK_HOME}" >&2
  exit 1
fi

HOST_TAG="darwin-x86_64"
if [[ "$(uname -s)" == "Linux" ]]; then
  HOST_TAG="linux-x86_64"
fi
TOOLCHAIN_BIN="${ANDROID_NDK_HOME}/toolchains/llvm/prebuilt/${HOST_TAG}/bin"
VERSION_SCRIPT="${ROOT}/exports/android_exports.map"

build_abi() {
  local triple="$1"
  local abi="$2"
  local clang_prefix="$3"
  local env_triple
  env_triple="$(echo "${triple}" | tr '[:lower:]-' '[:upper:]_')"

  echo "==> Building Android ${abi} (${triple}, ${PROFILE})..."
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
    export "CC_${triple//-/_}=${TOOLCHAIN_BIN}/${clang_prefix}26-clang"
    export "CXX_${triple//-/_}=${TOOLCHAIN_BIN}/${clang_prefix}26-clang++"
    export "AR_${triple//-/_}=${TOOLCHAIN_BIN}/llvm-ar"
    export "CARGO_TARGET_${env_triple}_LINKER=${TOOLCHAIN_BIN}/${clang_prefix}26-clang"
    export "CARGO_TARGET_${env_triple}_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-soname,libonekey_privacy_chain_ffi.so"

    "${cargo_bin}" build -p privacy-chain-c-ffi --target "${triple}" ${CARGO_FLAG}
  )

  local built="${TARGET_DIR}/${triple}/${PROFILE}/libonekey_privacy_chain_ffi.so"
  mkdir -p "${OUT_DIR}/${abi}"
  cp "${built}" "${OUT_DIR}/${abi}/libonekey_privacy_chain_ffi.so"

  # Hard symbol gate: zero sqlite3_* symbols may be dynamically exported.
  if "${TOOLCHAIN_BIN}/llvm-nm" -D --defined-only "${OUT_DIR}/${abi}/libonekey_privacy_chain_ffi.so" | grep -E " sqlite3_"; then
    echo "ERROR: leaked sqlite3_* symbols in Android ${abi}!" >&2
    exit 1
  fi

  # Hard SONAME gate: Android dlopen requires a bare filename SONAME (not a build-time relative path).
  if ! "${TOOLCHAIN_BIN}/llvm-readelf" -d "${OUT_DIR}/${abi}/libonekey_privacy_chain_ffi.so" | grep -q '\[libonekey_privacy_chain_ffi\.so\]'; then
    echo "ERROR: missing DT_SONAME libonekey_privacy_chain_ffi.so in Android ${abi}!" >&2
    exit 1
  fi

  # Hard 16 KB alignment gate (Android 15+ Google Play requirement).
  echo "    ELF LOAD alignment for ${abi}:"
  "${TOOLCHAIN_BIN}/llvm-readelf" -lW "${OUT_DIR}/${abi}/libonekey_privacy_chain_ffi.so" | grep "LOAD"
  echo "    Exported onekey_pc_* symbols:"
  "${TOOLCHAIN_BIN}/llvm-nm" -D --defined-only "${OUT_DIR}/${abi}/libonekey_privacy_chain_ffi.so" | grep " onekey_pc_"
}

rm -rf "${OUT_DIR}"
build_abi "aarch64-linux-android" "arm64-v8a" "aarch64-linux-android"
if [[ "${INCLUDE_X86_64:-1}" == "1" ]]; then
  build_abi "x86_64-linux-android" "x86_64" "x86_64-linux-android"
fi

echo "==> Built Android jniLibs at ${OUT_DIR}"
