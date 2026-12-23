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
import { render, symbol } from "../lib/render.js";
import { run } from "../lib/runner.js";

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
    "initial|A",
    "state|A",
    "event|E",
    "event|B",
    "effect|Go|Go",
    "effect|Stop|None",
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
  assert.match(run("generate"), /40 decisions/);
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
  const allowed = table.initialStates;
  table.initialStates = table.states;
  writeFileSync(path, JSON.stringify(table, null, 2) + "\n");
  invoke("build", dir, path);
  assert.throws(() => invoke("verify", dir), /JSON decisions differ from TLC/);
  table.initialStates = allowed;
  table.resume.DownloadFull = "DownloadFull";
  writeFileSync(path, JSON.stringify(table, null, 2) + "\n");
  invoke("build", dir, path);
  assert.throws(() => invoke("verify", dir), /JSON decisions differ from TLC/);
  table.resume.DownloadFull = "CheckDownload";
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
  assert.deepEqual(Object.keys(readTable(text)), [
    "start",
    "initialStates",
    "states",
    "events",
    "effects",
    "resume",
    "table",
  ]);
  assert.throws(() => readTable("null"), /Invalid decision table/);
  assert.throws(
    () => readTable(mutate((d) => (d.extra = true))),
    /Noncanonical/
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
  for (const initial of [
    [],
    ["Full"],
    ["Missing", "Reconstruct"],
    ["Reconstruct", "Reconstruct"],
  ]) {
    assert.throws(
      () => readTable(mutate((d) => (d.initialStates = initial))),
      /[Ii]nvalid|unique/
    );
  }
  for (const mutateResume of [
    (d) => delete d.resume.DownloadFull,
    (d) => (d.resume.None = "DownloadFull"),
    (d) => (d.resume.Verify = "Unknown"),
    (d) => (d.resume = null),
  ])
    assert.throws(() => readTable(mutate(mutateResume)), /resume mapping/);
  assert.throws(() => readTable(text + "\n"), /Noncanonical/);
  assert.throws(
    () =>
      readTable(
        text.replace(
          '  "start": "Reconstruct",',
          '  "start": "Reconstruct", "start": "Reconstruct",'
        )
      ),
    /Noncanonical/
  );
});

test("targets share checkpoint constants and use no quoted decision labels", () => {
  const ids = new Set();
  for (const ext of ["ts", "swift", "kt"]) {
    const code = readFileSync(
      "examples/generated/DeliveryDecisions." + ext,
      "utf8"
    );
    const id = code.match(/policyId = "([a-f0-9]{64})"/);
    assert.ok(id);
    ids.add(id[1]);
    assert.match(code, /noEvent = ""/);
    const dispatch = code
      .replace(id[0], "")
      .replace('noEvent = ""', "")
      .replace(
        /typeof (options !== "object"|saved\.pending !== "boolean")/g,
        ""
      );
    assert.doesNotMatch(dispatch, /["'`]/);
  }
  assert.equal(ids.size, 1);
  assert.deepEqual(
    ["None", "Self", "if", "Any", "Type", "Protocol"].map(symbol),
    ["None", "_Self", "_if", "_Any", "_Type", "_Protocol"]
  );
});

test("compiled probes detect a wrong decision and a wrong external action", (t) => {
  const dir = scratch(t);
  const json = readFileSync(
    "examples/generated/DeliveryDecisions.json",
    "utf8"
  );
  const data = readTable(json);
  const policy = {
    ...data,
    rows: data.states.flatMap((s) =>
      data.events.map((e) => {
        const r = data.table[s][e];
        return [s, e, r.nextState, r.effect];
      })
    ),
  };
  const name = "DeliveryDecisions";
  const source = render(name, "example", data, json)[name + ".ts"];
  for (const [from, to] of [
    ["row(State.Full, Effect.DownloadFull)", "row(State.Full, Effect.Verify)"],
    ["actions.onDownloadFull(step)", "actions.onVerify(step)"],
    ["if (!initialStates.has(initialState)", "if (false"],
    [
      "[Effect.DownloadFull]: Effect.CheckDownload",
      "[Effect.DownloadFull]: Effect.DownloadFull",
    ],
  ]) {
    assert.ok(source.includes(from));
    writeFileSync(join(dir, name + ".ts"), source.replace(from, to));
    assert.throws(
      () => verify(dir, name, "example", policy),
      /TypeScript mismatch/
    );
  }
});

test("all three compilers reject a missing external handler", (t) => {
  const dir = scratch(t);
  const base = "DeliveryDecisions";
  for (const ext of ["ts", "swift", "kt"]) {
    writeFileSync(
      join(dir, base + "." + ext),
      readFileSync("examples/generated/" + base + "." + ext)
    );
  }
  writeFileSync(
    join(dir, "Missing.ts"),
    'import type { Actions } from "./DeliveryDecisions"; const incomplete: Actions = { async onCheckDownload(){return null}, async onCheckFallback(){return null}, async onDownloadFull(){return null}, async onPersistFallback(){return null} };'
  );
  writeFileSync(
    join(dir, "Missing.swift"),
    `struct Missing: DeliveryDecisions.Actions {
      func onCheckFallback(_ step: Int) async throws -> DeliveryDecisions.Event? { nil }
      func onCheckDownload(_ step: Int) async throws -> DeliveryDecisions.Event? { nil }
      func onDownloadFull(_ step: Int) async throws -> DeliveryDecisions.Event? { nil }
      func onPersistFallback(_ step: Int) async throws -> DeliveryDecisions.Event? { nil }
    }`
  );
  writeFileSync(
    join(dir, "Missing.kt"),
    `import generated.decisions.DeliveryDecisions
    class Missing : DeliveryDecisions.Actions {
      override suspend fun onCheckFallback(step: Int): DeliveryDecisions.Event? = null
      override suspend fun onCheckDownload(step: Int): DeliveryDecisions.Event? = null
      override suspend fun onDownloadFull(step: Int): DeliveryDecisions.Event? = null
      override suspend fun onPersistFallback(step: Int): DeliveryDecisions.Event? = null
    }`
  );
  assert.throws(
    () =>
      run(dir, "tsc", [
        "--strict",
        "--target",
        "ES2022",
        "--skipLibCheck",
        "--noEmit",
        "Missing.ts",
      ]),
    /onVerify/
  );
  assert.throws(
    () => run(dir, "swiftc", ["-typecheck", base + ".swift", "Missing.swift"]),
    /onVerify/
  );
  assert.throws(
    () => run(dir, "kotlinc", [base + ".kt", "Missing.kt", "-d", "reject.jar"]),
    /onVerify/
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
  writeFileSync(policy, original.replace('-> "CheckDownload"', '-> "Invalid"'));
  assert.throws(() => invoke("generate", dir, policy), /Invalid resume action/);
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
    /^Events == \{[^}]*\}/m,
    "Events == {" + events.join(",") + "}"
  );
  writeFileSync(file, policy);
  assert.throws(
    () => invoke("generate", dir, file),
    /Expected 1 to 512 state\/event pairs/
  );
  assert.deepEqual(readdirSync(dir), ["Delivery.tla"]);
});

test("a blocked restart route is enforced through Machine on all targets", (t) => {
  const dir = scratch(t);
  const input = join(dir, "Blocked.tla");
  writeFileSync(
    input,
    `------------------ MODULE Blocked ------------------
Start == "Idle"
InitialStates == {Start}
States == {"Idle"}
Events == {"Run"}
Effects == {"Once"}
Decide(s,e) == <<s,"Once">>
ValidDecision(s,e,r) == r = <<s,"Once">>
Resume(a) == "None"
====================================================`
  );
  invoke("generate", dir, input);
  assert.match(invoke("verify", dir, input), /verify passed/);
});

test("TLC rejects unsafe entry declarations before generation", (t) => {
  const dir = scratch(t);
  const path = join(dir, "Delivery.tla");
  const original = readFileSync("examples/Delivery.tla", "utf8");
  for (const invalid of ['{"Full"}', '{Start, "Unknown"}', "{}"]) {
    writeFileSync(
      path,
      original.replace(/^InitialStates == .*$/m, "InitialStates == " + invalid)
    );
    assert.throws(
      () => invoke("generate", dir, path),
      /Expected Start in InitialStates/
    );
  }
  assert.deepEqual(readdirSync(dir), ["Delivery.tla"]);
});
