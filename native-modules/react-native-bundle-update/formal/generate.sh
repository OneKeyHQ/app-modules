#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
case ${1:---check} in --check|--write) ;; *) echo 'Expected --check or --write' >&2; exit 2 ;; esac
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
version="$(sed 's/.*:v//' lean-toolchain)"
lean --version | grep -F "version $version,"
if grep -nE '(^|[^[:alnum:]_])(sorry|admit|axiom)([^[:alnum:]_]|$)' Policy.lean Generate.lean; then
  echo 'Unproven declarations are not permitted' >&2
  exit 1
fi
export LEAN_PATH="$tmp"
lean -DwarningAsError=true -o "$tmp/Policy.olean" Policy.lean
lean -DwarningAsError=true --run Generate.lean "$tmp"
for file in ../src/node/otaPolicy.generated.ts ../ios/OtaPolicy.generated.swift \
  ../android/src/main/java/com/margelo/nitro/reactnativebundleupdate/OtaPolicy.generated.kt \
  ../tests/fixtures/ota-policy.tsv ../tests/fixtures/ota-selection.tsv; do
  if [[ ${1:-} == --write ]]; then
    cp "$tmp/${file##*/}" "$file"
  else
    diff -u "$file" "$tmp/${file##*/}"
  fi
done
