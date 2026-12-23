#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
if [[ ! -f ../../lib/runner.js ]]; then (cd ../.. && yarn build); fi
src=../generated/DeliveryDecisions
# Compile outside node_modules so tsc also emits the imported generated module.
mkdir -p "$tmp/registration" "$tmp/generated"
cp demo.ts "$tmp/registration/"
cp "$src.ts" "$tmp/generated/"
node --input-type=module - "$tmp" <<'NODE'
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { compileTypeScript, run, runSwift, runKotlin } from "../../lib/runner.js";

const dir = process.argv[2];
const policy = resolve("../generated/DeliveryDecisions");
function check(output) {
  assert.deepEqual(output.trim().split(/\r?\n/), ["Verifying 1", "Stopped 0"]);
  process.stdout.write(output);
}
compileTypeScript(dir, "registration/demo.ts");
check(run(dir, process.execPath, ["registration/demo.js"]));
check(runSwift(dir, policy + ".swift", resolve("main.swift")));
check(runKotlin(dir, policy + ".kt", resolve("Demo.kt")));
NODE
