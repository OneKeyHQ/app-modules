import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
  appendFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseOutput } from "../lib/export.js";
import { verify } from "../lib/verify.js";
import { readTable } from "../lib/table.js";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "tla cli test-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}
function invoke(cmd, out, file = "examples/Delivery.tla", ...args) {
  return execFileSync(
    process.execPath,
    [resolve("lib/cli.js"), cmd, file, "--out", out, ...args],
    { encoding: "utf8", stdio: "pipe" }
  );
}

test("domain must be complete, unique and safe to embed", () => {
  const domain = [
    "start|A",
    "state|A",
    "event|E",
    "event|B",
    "effect|Go",
    "effect|Stop",
  ];
  const parse = (...rows) =>
    parseOutput([...domain, ...rows].map((x) => JSON.stringify(x)).join("\n"));
  const a = "row|A|E|A|Go",
    b = "row|A|B|A|Stop";
  assert.deepEqual(parse(a, b), parse(b, a));
  assert.throws(() => parse(a), /Incomplete/);
  assert.throws(() => parse(a, b, b), /Duplicate/);
  assert.throws(() => parse(a, "row|A|B|Missing|Stop"), /invalid decision/);
  assert.throws(() => parse(a, "row|A|B|A|Bad-name"), /identifier/);
});

test("export and build reproduce one-step generation without a runtime JSON dependency", (t) => {
  const dir = scratch(t);
  const split = scratch(t);
  const options = ["--kotlin-package", "com.example.policy"];
  const run = (cmd) => invoke(cmd, dir, "examples/Delivery.tla", ...options);
  assert.match(run("generate"), /25 decisions/);
  assert.match(run("check"), /check passed/);
  const input = join(split, "DeliveryDecisions.json");
  invoke("export", split);
  assert.deepEqual(readdirSync(split), ["DeliveryDecisions.json"]);
  const files = [
    "DeliveryDecisions.kt",
    "DeliveryDecisions.swift",
    "DeliveryDecisions.ts",
  ];
  invoke("build", split, input, ...options);
  assert.deepEqual(readdirSync(split).sort(), [
    "DeliveryDecisions.json",
    ...files,
  ]);
  for (const file of readdirSync(split)) {
    assert.deepEqual(
      readFileSync(join(split, file)),
      readFileSync(join(dir, file))
    );
  }

  for (const file of files) {
    const path = join(dir, file);
    const original = readFileSync(path, "utf8");
    appendFileSync(path, "// drift\n");
    assert.throws(() => run("check"), /Generated source drift/);
    assert.equal(readFileSync(path, "utf8"), original + "// drift\n");
    writeFileSync(path, original);
  }
});

test("rebuilding every target from a changed JSON decision still fails TLC verification", (t) => {
  const dir = scratch(t);
  invoke("export", dir);
  const path = join(dir, "DeliveryDecisions.json");
  const table = JSON.parse(readFileSync(path, "utf8"));
  table.table.Saving.Persisted.effect = "None";
  writeFileSync(path, JSON.stringify(table, null, 2) + "\n");
  invoke("build", dir, path);
  assert.throws(() => invoke("verify", dir), /JSON decisions differ from TLC/);
});

test("the build contract rejects malformed and noncanonical data", () => {
  const text = readFileSync(
    "examples/generated/DeliveryDecisions.json",
    "utf8"
  );
  const mutate = (fn) => {
    const data = JSON.parse(text);
    fn(data);
    return JSON.stringify(data, null, 2) + "\n";
  };
  assert.throws(
    () => readTable(mutate((d) => (d.schemaVersion = 2))),
    /schema version/
  );
  assert.throws(
    () => readTable(mutate((d) => delete d.table.Full.Built)),
    /Missing/
  );
  assert.throws(
    () => readTable(mutate((d) => (d.table.Full.Built.nextState = "Missing"))),
    /invalid decision/
  );
  assert.throws(
    () => readTable(mutate((d) => d.states.push("Full"))),
    /unique/
  );
  assert.throws(
    () => readTable(mutate((d) => (d.states[0] = 'invalid"'))),
    /identifier/
  );
  assert.throws(() => readTable(text + "\n"), /Noncanonical/);
  assert.throws(
    () =>
      readTable(
        text.replace(
          '  "schemaVersion": 1,',
          '  "schemaVersion": 1, "schemaVersion": 1,'
        )
      ),
    /Noncanonical/
  );
});

test("a wrong generated effect is detected by execution even when it compiles", (t) => {
  const dir = scratch(t);
  writeFileSync(
    join(dir, "TestDecisions.ts"),
    "export const TestDecisions = {start:'A',decide: (s:string,e:string) => s==='A' && e==='E'?{nextState:'A',effect:'Wrong'}:null};"
  );
  assert.throws(
    () =>
      verify(dir, "TestDecisions", "example", {
        start: "A",
        rows: [["A", "E", "A", "Go"]],
      }),
    /TypeScript mismatch at A:E/
  );
});

test("invalid policy never replaces previous output", (t) => {
  const dir = scratch(t);
  const policy = join(dir, "Delivery.tla");
  const output = join(dir, "DeliveryDecisions.ts");
  writeFileSync(output, "previous");
  const original = readFileSync("examples/Delivery.tla", "utf8");
  writeFileSync(
    policy,
    original.replace(
      'THEN <<"Stopped", "None">>',
      'THEN <<"Full", "DownloadFull">>'
    )
  );
  assert.throws(
    () => invoke("generate", dir, policy),
    /Invariant Valid is violated/
  );
  assert.equal(readFileSync(output, "utf8"), "previous");
  assert.throws(
    () => invoke("generate", dir, policy, "--kotlin-package", "invalid.class"),
    /Invalid lowercase Kotlin package/
  );
});

test("rejects a table over the size limit before writing any files", (t) => {
  const dir = scratch(t);
  const file = join(dir, "Delivery.tla");
  const events = Array.from({ length: 103 }, (_, i) => '"E' + i + '"');
  const policy = readFileSync("examples/Delivery.tla", "utf8").replace(
    /^Events == .*$/m,
    "Events == {" + events.join(",") + "}"
  );
  writeFileSync(file, policy);
  assert.throws(
    () => invoke("generate", dir, file),
    /Expected 1 to 512 state\/event pairs/
  );
  assert.deepEqual(readdirSync(dir), ["Delivery.tla"]);
});
