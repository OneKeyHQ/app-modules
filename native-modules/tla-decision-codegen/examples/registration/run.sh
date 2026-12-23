#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
src=../generated/DeliveryDecisions
# Compile outside node_modules so tsc also emits the imported generated module.
mkdir -p "$tmp/registration" "$tmp/generated"
cp demo.ts "$tmp/registration/"
cp "$src.ts" "$tmp/generated/"
tsc --strict --skipLibCheck --target es2022 --module commonjs --typeRoots "$tmp/types" --outDir "$tmp/out" "$tmp/registration/demo.ts"
node "$tmp/out/registration/demo.js"
swiftc "$src.swift" main.swift -o "$tmp/swift-demo"
"$tmp/swift-demo"
kotlinc "$src.kt" Demo.kt -include-runtime -d "$tmp/demo.jar"
java -jar "$tmp/demo.jar"
