import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tlcJar } from "../lib/export.js";
import { run } from "../lib/runner.js";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "decision-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of [
    "DeliveryRuntime.tla",
    "DeliveryRuntime.cfg",
    "Runtime.tla",
    "main.swift",
    "Replay.kt",
    "replay.cjs",
  ]) {
    copyFileSync(join("formal", file), join(dir, file));
  }
  copyFileSync("examples/Delivery.tla", join(dir, "Delivery.tla"));
  for (const ext of ["ts", "kt", "swift"]) {
    const file = "DeliveryDecisions." + ext;
    copyFileSync(join("examples/generated", file), join(dir, file));
  }
  return dir;
}

function tlc(dir) {
  const result = spawnSync(
    "java",
    [
      "-Xmx512m",
      "-cp",
      tlcJar(),
      "tlc2.TLC",
      "-workers",
      "1",
      "-userFile",
      "traces.txt",
      "DeliveryRuntime",
    ],
    {
      cwd: dir,
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

// Give each probe just the external input and interruption schedule, never
// the expected checkpoint contents, action selection or returned events.
function schedule(trace) {
  const [command, ...steps] = trace.split("/");
  const cuts = steps
    .filter((step) => /^[IAC]/.test(step))
    .map((step) => step.match(/[!~]$/)?.[0] ?? ".");
  return command.replace(":", " ") + " " + cuts.join("");
}

function compare(target, expected, output) {
  const actual = output.trim().split(/\r?\n/);
  assert.equal(actual.length, expected.length, target + " output length");
  expected.forEach((trace, i) =>
    assert.equal(actual[i], trace, target + " mismatch for " + schedule(trace))
  );
}

function compileNode(dir) {
  run(dir, "tsc", [
    "--strict",
    "--target",
    "ES2022",
    "--module",
    "commonjs",
    "--skipLibCheck",
    "--typeRoots",
    "./empty",
    "DeliveryDecisions.ts",
  ]);
}

test("TLC traces match generated Node, Swift and Kotlin machines", (t) => {
  const dir = setup(t);
  const { status, output } = tlc(dir);
  assert.equal(status, 0, output.slice(-3000));
  assert.match(output, /Model checking completed. No error has been found/);
  const traces = readFileSync(join(dir, "traces.txt"), "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
    .sort();
  const { initialStates, events } = JSON.parse(
    readFileSync("examples/generated/DeliveryDecisions.json", "utf8")
  );
  const origins = new Set(traces.map((trace) => trace.split("/")[0]));
  assert.deepEqual(
    origins,
    new Set(initialStates.flatMap((s) => events.map((e) => s + ":" + e)))
  );
  const cases = traces.map(schedule);
  assert.equal(
    new Set(cases).size,
    traces.length,
    "conflicting or duplicated schedules"
  );
  assert.ok(traces.some((s) => !/[!~]/.test(s)));
  assert.ok(traces.some((s) => /!.*CheckDownload:Busy!/.test(s)));
  assert.ok(traces.some((s) => s.includes("~")));
  assert.ok(traces.some((s) => s.endsWith("/D:Stopped")));
  assert.ok(
    traces.some((s) => s.includes(":Verify:Busy") && s.endsWith("/D:Verifying"))
  );
  const input = cases.join("\n") + "\n";
  t.diagnostic(
    output.match(/[\d,]+ distinct states found/)?.[0] +
      "; " +
      traces.length +
      " traces per platform"
  );
  compileNode(dir);
  compare("Node", traces, run(dir, process.execPath, ["replay.cjs"], input));
  run(dir, "swiftc", ["DeliveryDecisions.swift", "main.swift", "-o", "probe"]);
  compare("Swift", traces, run(dir, join(dir, "probe"), [], input));
  run(dir, "kotlinc", [
    "DeliveryDecisions.kt",
    "Replay.kt",
    "-include-runtime",
    "-d",
    "probe.jar",
  ]);
  compare("Kotlin", traces, run(dir, "java", ["-jar", "probe.jar"], input));

  // A compiling runtime that loses the queued event must diverge even
  // when its in-memory send still returns the same final state.
  const path = join(dir, "DeliveryDecisions.ts");
  const source = readFileSync(path, "utf8");
  const mutant = source.replace(
    "event: next === null ? noEvent : eventNames[next]",
    "event: noEvent"
  );
  assert.notEqual(mutant, source);
  writeFileSync(path, mutant);
  compileNode(dir);
  const normal = traces.find(
    (s) => s.startsWith("Reconstruct:BaseMissing/") && !/[!~]/.test(s)
  );
  assert.ok(normal);
  const actual = run(
    dir,
    process.execPath,
    ["replay.cjs"],
    schedule(normal) + "\n"
  );
  assert.throws(() => compare("Node", [normal], actual), /Node mismatch/);
});

for (const [label, from, to, expected] of [
  [
    "lost event",
    "event |-> e, step |-> step",
    'event |-> "", step |-> step',
    /Invariant EventRetained is violated/,
  ],
  [
    "blind replay",
    "LET a == Resume(row[2])",
    "LET a == row[2]",
    /Invariant AtMostOnce is violated/,
  ],
  [
    "missing wake",
    'm.pc = "Interrupted"',
    'm.pc = "NeverWake"',
    /Temporal properties were violated/,
  ],
]) {
  test("TLC rejects " + label, (t) => {
    const dir = setup(t);
    const path = join(dir, "Runtime.tla");
    const source = readFileSync(path, "utf8");
    assert.ok(source.includes(from));
    writeFileSync(path, source.replace(from, to));
    const result = tlc(dir);
    assert.notEqual(result.status, 0);
    assert.match(result.output, expected);
  });
}
