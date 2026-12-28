import test from "node:test";
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  cpSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
  appendFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseOutput, replayModel } from "../lib/export.js";
import { verifyBindings } from "../lib/bindings.js";
import { verify } from "../lib/verify.js";
import { fromPolicy, readTable, validateSize } from "../lib/table.js";
import { fingerprint, render, symbol } from "../lib/render.js";
import { compileTypeScript, run, runSwift } from "../lib/runner.js";

test("branch width is bounded independently of per-command depth", () => {
  const rows = Array.from({ length: 2048 }, (_, i) => [
    "S" + Math.floor(i / 32),
    "E" + (i % 32),
    "Done",
    "None",
  ]);
  validateSize([...rows, ["Done", "E0", "Done", "None"]]);
  assert.throws(
    () => validateSize([...rows, ["S64", "E0", "Done", "None"]]),
    /2048 active transitions/
  );
});

function scratch(t, parent = tmpdir()) {
  const dir = mkdtempSync(join(parent, "tla cli test-"));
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

test("Kotlin compiles dense outcome sets within the JVM method limit", (t) => {
  const dir = scratch(t);
  const names = (prefix) =>
    Array.from({ length: 128 }, (_, i) => prefix + i).sort();
  const effects = names("A"),
    results = names("E"),
    events = [...results, "Go"];
  const all = (value) => Object.fromEntries(effects.map((a) => [a, value]));
  const { json } = fromPolicy({
    start: "S",
    initialStates: ["S"],
    states: ["S"],
    events,
    effects,
    outcomes: all(results),
    resume: all("None"),
    rows: events.map((e, i) => ["S", e, "S", effects[i % effects.length]]),
  });
  const file = join(dir, "DenseDecisions.json");
  writeFileSync(file, json);
  invoke("build", dir, file, "--targets", "kotlin");
  run(dir, "kotlinc", ["-J-Xmx1g", "DenseDecisions.kt", "-d", "dense.jar"]);
});

test("JSON preserves typed results even when action keys would collide", (t) => {
  const dir = scratch(t),
    file = join(dir, "Delivery.tla"),
    out = join(dir, "DeliveryDecisions.json");
  const source = readFileSync("examples/Delivery.tla", "utf8");
  writeFileSync(
    file,
    source.replace(
      "INSTANCE DecisionGraph",
      String.raw`MachineRules == [Mixed |-> [f \in [ok: BOOLEAN] |-> IF f.ok THEN "false" ELSE FALSE]]
INSTANCE DecisionGraph`
    )
  );
  invoke("export", dir, file);
  assert.deepEqual(readTable(readFileSync(out, "utf8")).rules.Mixed.results, [
    false,
    "false",
  ]);
  assert.throws(
    () => invoke("build", dir, out, "--targets", "ts"),
    /Ambiguous action keys/
  );
  assert.throws(
    () => invoke("generate", dir, file, "--targets", "ts"),
    /Ambiguous action keys/
  );
});

test("verify checks the root policy after nested modules", (t) => {
  const dir = scratch(t),
    file = join(dir, "Delivery.tla");
  const source = readFileSync("examples/Delivery.tla", "utf8");
  const write = (operators) =>
    writeFileSync(
      file,
      source.replace(
        "INSTANCE DecisionGraph",
        String.raw`---- MODULE Helper ----
---- MODULE Child ----
Text == "===="
(* ---- MODULE Fake ---- *)
====
====
INSTANCE DecisionGraph
${operators}`
      )
    );
  const verify = (...flags) =>
    invoke("verify", dir, file, "--targets", "ts", ...flags);
  write("");
  invoke("generate", dir, file, "--targets", "ts");
  write("CommandBoundaries == {}");
  assert.throws(() => verify(), /Unclassified command/);
  assert.throws(() => verify("--strict-commands"), /Unclassified command/);
  write(`InitialFacts == FALSE
Possible(f,a,o) == FALSE
AdvanceFacts(f,s,e,a,o) == f
Terminal(s) == FALSE`);
  assert.throws(() => verify(), /No possible result/);
  writeFileSync(
    file,
    source.replace(
      "INSTANCE DecisionGraph",
      `---- MODULE Other ----
MachineRules == 0
CommandBoundaries == 0
InitialFacts == 0
====
INSTANCE DecisionGraph`
    )
  );
  assert.throws(() => verify("--strict-commands"), /Missing CommandBoundaries/);
});

function runDemo(dir) {
  const output = run(dir, "bash", ["examples/registration/run.sh"]);
  assert.deepEqual(
    output.trim().split(/\r?\n/),
    Array(3).fill(["Verifying 1", "Stopped 0"]).flat()
  );
}

test("registration demo rebuilds a stale runner before loading it", (t) => {
  // Keep the checkout under the workspace so tsc can resolve @types/node.
  const dir = scratch(t, ".");
  for (const file of [
    "examples",
    "src",
    "lib",
    "package.json",
    "tsconfig.json",
  ]) {
    cpSync(file, join(dir, file), { recursive: true });
  }
  writeFileSync(join(dir, "lib/runner.js"), "export function run() {}");
  runDemo(dir);
});

test("registration demo runs from a package without build sources", (t) => {
  const dir = scratch(t);
  for (const file of ["examples", "lib", "package.json"]) {
    cpSync(file, join(dir, file), { recursive: true });
  }
  runDemo(dir);
});

test("domain must be complete, unique and safe to embed", () => {
  const domain = [
    "start|A",
    "initial|A",
    "state|A",
    "event|E",
    "event|B",
    "effect|Go|Go",
    "effect|Stop|None",
    "outcome|Go|E",
    "end|Stop",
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

test("direct export rejects oversized TLC output before rendering", () => {
  const lines = ["start|A", "initial|A", "state|A", "event|E", "row|A|E|A|F0"];
  const parse = () =>
    parseOutput(lines.map((line) => JSON.stringify(line)).join("\n"));
  for (let i = 0; i < 512; i++)
    lines.push("effect|F" + i + "|None", "end|F" + i);
  assert.equal(parse().effects.length, 512);
  lines.push("effect|Extra|None");
  assert.throws(parse, /invalid decision domain/);
});

test("export and build reproduce one-step generation without a runtime JSON dependency", (t) => {
  const dir = scratch(t);
  const split = scratch(t);
  const options = ["--kotlin-package", "com.example.policy"];
  const run = (cmd) => invoke(cmd, dir, "examples/Delivery.tla", ...options);
  assert.match(run("generate"), /40 decisions/);
  assert.match(run("check"), /check passed/);
  // Babel class field transforms can run without private method support.
  assert.doesNotMatch(
    readFileSync(join(dir, "DeliveryDecisions.ts"), "utf8"),
    /^\s*(?:async\s+)?#\w+\s*\(/m
  );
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

test("TS-only verification keeps the full TLC replay and names the verified target", (t) => {
  const dir = scratch(t);
  const report = scratch(t);
  const run = (cmd, ...args) =>
    invoke(cmd, dir, "examples/Delivery.tla", "--targets", "ts", ...args);
  run("generate");
  assert.deepEqual(readdirSync(dir).sort(), [
    "DeliveryDecisions.json",
    "DeliveryDecisions.ts",
  ]);
  for (const file of readdirSync(dir)) {
    assert.deepEqual(
      readFileSync(join(dir, file)),
      readFileSync(join("examples/generated", file))
    );
  }
  const other = join(dir, "DeliveryDecisions.swift");
  writeFileSync(other, "untouched");
  run("generate");
  assert.equal(readFileSync(other, "utf8"), "untouched");
  run("check");
  const output = run("verify", "--report", report);
  assert.match(output, /TLC lifecycle: .* [1-9]\d* replays per target/);
  assert.match(output, /[1-9]\d* in-memory, [1-9]\d* durable/);
  assert.match(output, /targets ts$/m);
  const { window } = new JSDOM(
    readFileSync(join(report, "Delivery.html"), "utf8"),
    {
      runScripts: "outside-only",
    }
  );
  t.after(() => window.close());
  const find = (selector) => window.document.querySelector(selector);
  window.eval(find('script[type="module"]').textContent);
  assert.deepEqual(JSON.parse(find("#model").textContent).verifiedTargets, [
    "ts",
  ]);
  assert.match(find("#meta").textContent, /TypeScript 状态流转回放通过/);
  assert.doesNotMatch(find("#meta").textContent, /Swift|Kotlin|三端/);
  appendFileSync(join(dir, "DeliveryDecisions.ts"), "// stale");
  assert.throws(() => run("check"), /Generated source drift/);
});

test("build emits just the requested native pair, independent of flag order", (t) => {
  const dir = scratch(t);
  const input = "examples/generated/DeliveryDecisions.json";
  invoke("build", dir, input, "--targets", "kotlin,swift");
  assert.deepEqual(readdirSync(dir).sort(), [
    "DeliveryDecisions.kt",
    "DeliveryDecisions.swift",
  ]);
  for (const file of readdirSync(dir)) {
    assert.deepEqual(
      readFileSync(join(dir, file)),
      readFileSync(join("examples/generated", file))
    );
  }
});

test("invalid or irrelevant target flags fail before writing artifacts", (t) => {
  const dir = scratch(t);
  for (const flags of [
    [""],
    ["ts,"],
    ["ts,ts"],
    ["ts,java"],
    ["ts", "--targets", "swift"],
  ]) {
    assert.throws(
      () =>
        invoke("generate", dir, "examples/Delivery.tla", "--targets", ...flags),
      /--targets/
    );
  }
  for (const mode of ["inspect", "export"]) {
    assert.throws(
      () => invoke(mode, dir, "examples/Delivery.tla", "--targets", "ts"),
      /tla-decisions/
    );
  }
  assert.deepEqual(readdirSync(dir), []);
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
    "outcomes",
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
    // Match metadata in the original source. Removing a previous match could
    // join two unrelated fragments and hide a quoted dispatch label.
    const metadata = [
      /policyId = "[a-f0-9]{64}"/g,
      /noEvent = ""/g,
      /name\.removePrefix\("_"\)/g,
      /method: "on\w+"(?: \| "on\w+")*/g,
      /methods: \[(?:"on\w+"(?:, "on\w+")*)?\]/g,
      /\["(state|command|method|error|result|event)"\]/g,
      /typeof (mapError|handler) !== "function"/g,
      /^const (state|event|action)Names = \[(?:"\w+"|null)(?:,(?:"\w+"|null))*\] as const;$/gm,
      /typeof ((options|saved) !== "object"|saved\.pending !== "boolean"|storage\?\.(load|compareAndSet) !== "function")/g,
    ];
    const allowed = metadata.flatMap((pattern) => [...code.matchAll(pattern)]);
    for (const { index } of code.matchAll(/["'`]/g)) {
      assert.ok(
        allowed.some((m) => m.index <= index && index < m.index + m[0].length),
        "Unexpected quote in " + ext + " at " + index
      );
    }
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
  const { table, ...domains } = data;
  const policy = {
    ...domains,
    rows: domains.states.flatMap((s) =>
      domains.events.map((e) => {
        const r = table[s][e];
        return [s, e, r.nextState, r.effect];
      })
    ),
  };
  const name = "DeliveryDecisions";
  const direct = fromPolicy(policy);
  assert.equal(direct.json, json);
  const sources = render(name, "example", data, json);
  assert.deepEqual(render(name, "example", direct.data, direct.json), sources);
  const source = sources[name + ".ts"];
  const traces = replayModel(resolve("examples/Delivery.tla"), "Delivery", dir);
  assert.ok(traces.some((line) => line.includes("/StepLimit:Full")));
  assert.ok(traces.some((line) => line.includes(":CheckFallback:Busy")));

  // Retry a real Delivery download beyond the 512-step send budget.
  for (const [file, code] of Object.entries(sources))
    writeFileSync(join(dir, file), code);
  const lines = ["seed|Reconstruct::0"];
  let node = "Reconstruct::0";
  const outcomes = [
    "Persisted",
    ...Array.from({ length: 256 }, (_, i) => [
      "DownloadFinished",
      i === 255 ? "BundleFound" : "BundleMissing",
    ]).flat(),
    "",
  ];
  for (const [i, result] of outcomes.entries()) {
    const [s, queued] = node.split(":");
    const event = queued || "BaseMissing";
    const row = table[s][event];
    const to = [row.nextState, result, String(i + 1)].join(":");
    lines.push([node, event, row.effect, row.effect, to].join("\t"));
    node = to;
  }
  lines.push("end|" + node);
  verify(dir, name, "example", policy, traces, { lines, monitored: true });
  assert.throws(
    () =>
      verify(
        dir,
        name,
        "example",
        policy,
        traces.filter((line) => !line.includes(":Busy~"))
      ),
    /Missing TLC fault cut/
  );
  for (const [from, to] of [
    ["row(State.Full, Effect.DownloadFull)", "row(State.Full, Effect.Verify)"],
    ["actions.onDownloadFull(step)", "actions.onVerify(step)"],
    ["if (!initialStates.has(initialState)", "if (false"],
    [
      "[Effect.DownloadFull]: Effect.CheckDownload",
      "[Effect.DownloadFull]: Effect.DownloadFull",
    ],
    [
      "const next = await DeliveryDecisions.execute(effect, this.#actions, step);\n        this.#check();",
      "const next = await DeliveryDecisions.execute(effect, this.#actions, step);",
    ],
  ]) {
    assert.ok(source.includes(from));
    writeFileSync(join(dir, name + ".ts"), source.replace(from, to));
    assert.throws(
      () => verify(dir, name, "example", policy, traces),
      /TypeScript mismatch|MachineError/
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
    'import { type Actions, Event } from "./DeliveryDecisions"; const incomplete: Actions = { async onCheckDownload(){return Event.BundleFound}, async onCheckFallback(){return Event.Persisted}, async onDownloadFull(){return Event.DownloadFinished}, async onPersistFallback(){return Event.Persisted} };'
  );
  writeFileSync(
    join(dir, "Missing.swift"),
    `struct Missing: DeliveryDecisions.Actions {
      func onCheckFallback(_ step: Int) async throws -> DeliveryDecisions.CheckFallbackResult { fatalError() }
      func onCheckDownload(_ step: Int) async throws -> DeliveryDecisions.CheckDownloadResult { fatalError() }
      func onDownloadFull(_ step: Int) async throws -> DeliveryDecisions.DownloadFullResult { fatalError() }
      func onPersistFallback(_ step: Int) async throws -> DeliveryDecisions.PersistFallbackResult { fatalError() }
    }`
  );
  writeFileSync(
    join(dir, "Missing.kt"),
    `import generated.decisions.DeliveryDecisions
    class Missing : DeliveryDecisions.Actions {
      override suspend fun onCheckFallback(step: Int): DeliveryDecisions.CheckFallbackResult = error("unused")
      override suspend fun onCheckDownload(step: Int): DeliveryDecisions.CheckDownloadResult = error("unused")
      override suspend fun onDownloadFull(step: Int): DeliveryDecisions.DownloadFullResult = error("unused")
      override suspend fun onPersistFallback(step: Int): DeliveryDecisions.PersistFallbackResult = error("unused")
    }`
  );
  assert.throws(() => compileTypeScript(dir, "Missing.ts"), /onVerify/);
  assert.throws(
    () => run(dir, "swiftc", ["-typecheck", base + ".swift", "Missing.swift"]),
    /onVerify/
  );
  assert.throws(
    () => run(dir, "kotlinc", [base + ".kt", "Missing.kt", "-d", "reject.jar"]),
    /onVerify/
  );
});

test("reserved Kotlin roots fail before writing outputs", (t) => {
  const dir = scratch(t);
  const input = "examples/generated/DeliveryDecisions.json";
  const output = join(dir, "DeliveryDecisions.kt");
  writeFileSync(output, "previous");
  for (const pkg of ["kotlin", "java", "kotlin.delivery", "java.delivery"]) {
    assert.throws(
      () => invoke("build", dir, input, "--kotlin-package", pkg),
      /Invalid lowercase Kotlin package/
    );
    assert.equal(readFileSync(output, "utf8"), "previous");
    assert.deepEqual(readdirSync(dir), ["DeliveryDecisions.kt"]);
  }
  invoke("build", dir, input, "--kotlin-package", "org.kotlin.java");
  assert.match(readFileSync(output, "utf8"), /package org\.kotlin\.java\n/);
});

test("CRLF templates produce the same LF bytes on all targets", (t) => {
  const dir = scratch(t);
  cpSync("lib", join(dir, "lib"), { recursive: true });
  cpSync("runtime", join(dir, "runtime"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  for (const ext of ["ts", "swift", "kt"]) {
    const path = join(dir, "runtime", "Machine." + ext + ".in");
    writeFileSync(path, readFileSync(path, "utf8").replace(/\r?\n/g, "\r\n"));
  }
  execFileSync(process.execPath, [
    join(dir, "lib/cli.js"),
    "build",
    "examples/generated/DeliveryDecisions.json",
    "--out",
    dir,
  ]);
  for (const ext of ["ts", "swift", "kt"]) {
    const name = "DeliveryDecisions." + ext;
    const actual = readFileSync(join(dir, name), "utf8");
    assert.ok(!actual.includes("\r"), ext);
    assert.equal(
      actual,
      readFileSync(join("examples/generated", name), "utf8")
    );
  }
});

test("None-only policy compiles and Swift rejects non-ASCII checkpoint aliases", async (t) => {
  const dir = scratch(t);
  const input = join(dir, "Noop.tla");
  writeFileSync(
    input,
    `------------------ MODULE Noop ------------------
Start == "Known"
InitialStates == {Start}
States == {Start}
Events == {"Keep"}
Effects == {"None"}
Outcomes(a) == {""}
Decide(s,e) == <<s,"None">>
ValidDecision(s,e,r) == r = <<s,"None">>
Resume(a) == "None"
====================================================`
  );
  invoke("generate", dir, input);
  await t.test("verify all targets", () => {
    assert.match(invoke("verify", dir, input), /verify passed/);
  });
  const id = fingerprint(
    "NoopDecisions",
    readFileSync(join(dir, "NoopDecisions.json"), "utf8")
  );
  writeFileSync(
    join(dir, "main.swift"),
    `
typealias P = NoopDecisions
struct Actions: P.Actions {}
struct Store: P.Storage {
    typealias Record = P.Machine.Checkpoint
    let state: String
    let event: String
    func load() -> Record? {
        Record(policy: "${id}", step: 1, state: state, event: event, pending: false)
    }
    func compareAndSet(_ previous: Record?, _ next: Record) -> Bool { true }
}
// U+212A is canonically equivalent to K in Swift.
for (s, e, valid) in [("Known", "Keep", true), ("Known", "Keep", false), ("Known", "Keep", false)] {
    let machine = P.Machine(actions: Actions(), storage: Store(state: s, event: e))
    do {
        _ = try await machine.resume()
        precondition(valid)
    } catch P.Machine.Failure.invalidCheckpoint { precondition(!valid) }
}
`
  );
  runSwift(dir, "NoopDecisions.swift", "main.swift");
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
      'SignatureRejected |-> <<"Stopped", "None">>',
      'SignatureRejected |-> <<"Full", "DownloadFull">>'
    )
  );
  assert.throws(
    () => invoke("generate", dir, policy),
    /Invariant Valid is violated/
  );
  assert.equal(readFileSync(output, "utf8"), "previous");
  writeFileSync(policy, original.replace('-> "CheckDownload"', '-> "Invalid"'));
  assert.throws(
    () => invoke("generate", dir, policy),
    /Invalid recovery target/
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
  const events = Array.from(
    { length: 513 },
    (_, i) => "E" + i + ' |-> <<"Stopped","None">>'
  );
  const policy = readFileSync("examples/Delivery.tla", "utf8").replace(
    "BaseMissing |->",
    events.join(",") + ", BaseMissing |->"
  );
  writeFileSync(file, policy);
  assert.throws(
    () => invoke("generate", dir, file),
    /Expected at most 512 states or events/
  );
  assert.deepEqual(readdirSync(dir), ["Delivery.tla"]);
});

test("escaped enum members round-trip the original TLC checkpoint names on all targets", (t) => {
  const dir = scratch(t);
  const input = join(dir, "Escape.tla");
  writeFileSync(
    input,
    `------------------- MODULE Escape ------------------
Start == "A__METHODS__"
InitialStates == {Start}
States == {Start, "init", "Protocol", "Any"}
Events == {"constructor", "default", "Event", "AllCases","RawValue","Self"}
Effects == {"Act", "None"}
Outcomes(a) == IF a = "Act" THEN {"Event"} ELSE {""}
Resume(a) == a
Decide(s,e) == <<"init", "Act">>
ValidDecision(s,e,r) == r = <<"init", "Act">>
====================================================`
  );
  invoke("generate", dir, input);
  assert.match(invoke("verify", dir, input), /24 decisions/);
});

test("sparse tables ignore inherited names in scopes and Node probes", (t) => {
  const dir = scratch(t);
  const input = join(dir, "Sparse.tla");
  const domain = (prefix) =>
    Array.from({ length: 22 }, (_, i) => JSON.stringify(prefix + i)).join(",");
  writeFileSync(
    input,
    `------------------- MODULE Sparse ------------------
Start == "Idle"
InitialStates == {Start}
States == {Start, ${domain("S")}}
Events == {"constructor", "toString", ${domain("E")}}
Effects == {"Act", "None"}
Outcomes(a) == {""}
Resume(a) == a
Decide(s,e) == IF s = Start /\\ e = "toString" THEN <<"S0","Act">> ELSE <<s,"None">>
ValidDecision(s,e,r) == r = Decide(s,e)
====================================================`
  );
  invoke("generate", dir, input);
  assert.match(invoke("verify", dir, input), /552 decisions/);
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
Outcomes(a) == {""}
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

test("graph infers outcomes by producer, never by destination alone", (t) => {
  const dir = scratch(t);
  invoke("export", dir);
  const file = join(dir, "DeliveryDecisions.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(data.outcomes, {
    CheckDownload: ["BundleFound", "BundleMissing"],
    CheckFallback: ["Persisted", "WriteFailed"],
    DownloadFull: ["DownloadFinished"],
    None: [],
    PersistFallback: ["Persisted", "WriteFailed"],
    Verify: [],
  });
  for (const replacement of [
    { None: ["Built"] },
    { DownloadFull: ["Missing"] },
    { DownloadFull: ["Built", "Built"] },
    { CheckDownload: [] },
    { Verify: null },
    { None: undefined },
  ]) {
    assert.throws(
      () =>
        readTable(
          JSON.stringify(
            { ...data, outcomes: { ...data.outcomes, ...replacement } },
            null,
            2
          ) + "\n"
        ),
      /outcome|unique|Recovery check/i
    );
  }
  const id = fingerprint("DeliveryDecisions", readFileSync(file, "utf8"));
  data.outcomes.DownloadFull = ["BundleFound"];
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  assert.notEqual(
    fingerprint("DeliveryDecisions", readFileSync(file, "utf8")),
    id
  );
  invoke("build", dir, file);
  assert.throws(() => invoke("verify", dir), /JSON decisions differ from TLC/);
});

test("graph rejects unknown producers, conflicting edges and missing results", (t) => {
  const dir = scratch(t);
  const path = join(dir, "Delivery.tla"),
    original = readFileSync("examples/Delivery.tla", "utf8");
  for (const [from, to, error] of [
    ['{"DownloadFull"}', '{"DownloadFul"}', /missing result declaration/],
    ['from |-> {"DownloadFull"}', "from |-> {}", /missing result declaration/],
    ['NoResult == {"Verify"}', "NoResult == {}", /missing result declaration/],
    [
      'NoResult == {"Verify"}',
      'NoResult == {"Verify","DownloadFull"}',
      /ambiguous/,
    ],
    [
      '"Full", from |-> {"DownloadFull"}',
      '"Saving", from |-> {"DownloadFull"}',
      /Wrong producer state/,
    ],
    ["BaseMissing |->", "BundleFound |->", /Mixed command/],
    ["BundleFound |->", "DownloadFinished |->", /Conflicting transitions/],
    [
      'PersistFallback |-> "CheckFallback"',
      'PersistFallback |-> "Verify"',
      /Invalid recovery target/,
    ],
  ]) {
    const changed = original.replace(from, to);
    assert.notEqual(changed, original);
    writeFileSync(path, changed);
    assert.throws(() => invoke("export", dir, path), error);
  }
});

test("all compilers reject events outside the declared result type", (t) => {
  const dir = scratch(t);
  const base = "DeliveryDecisions";
  for (const ext of ["ts", "swift", "kt"])
    cpSync(
      "examples/generated/" + base + "." + ext,
      join(dir, base + "." + ext)
    );
  writeFileSync(
    join(dir, "Wrong.ts"),
    'import {Actions,Event} from "./DeliveryDecisions"; const wrong: Actions["onDownloadFull"] = async () => Event.BundleFound;'
  );
  writeFileSync(
    join(dir, "Wrong.swift"),
    "let wrong: DeliveryDecisions.DownloadFullResult = .BundleFound"
  );
  writeFileSync(
    join(dir, "Wrong.kt"),
    "import generated.decisions.DeliveryDecisions\nval wrong = DeliveryDecisions.DownloadFullResult.BundleFound"
  );
  assert.throws(() => compileTypeScript(dir, "Wrong.ts"), /BundleFound/);
  assert.throws(
    () => run(dir, "swiftc", ["-typecheck", base + ".swift", "Wrong.swift"]),
    /BundleFound/
  );
  assert.throws(
    () => run(dir, "kotlinc", [base + ".kt", "Wrong.kt", "-d", "reject.jar"]),
    /BundleFound/
  );
});

test("the README policy needs only one file for TLC and three-target replay", (t) => {
  const dir = scratch(t);
  const path = join(dir, "Fetch.tla");
  const example = readFileSync("README.md", "utf8")
    .split("```tla\n")[1]
    .split("```")[0];
  writeFileSync(path, example);
  const run = (mode) =>
    invoke(mode, dir, path, "--kotlin-package", "org.example.test");
  run("generate");
  const report = run("verify");
  assert.match(
    report,
    /2 in-memory, 14 durable \(0 StepLimit, 4 RecoveryRequired\)/
  );
  assert.match(report, /12 decisions/);
  assert.deepEqual(readdirSync(dir).sort(), [
    "Fetch.tla",
    "FetchDecisions.json",
    "FetchDecisions.kt",
    "FetchDecisions.swift",
    "FetchDecisions.ts",
  ]);
});

test("finite rules replay all typed facts and dispatch only the chosen callback", (t) => {
  const dir = scratch(t),
    file = join(dir, "Delivery.tla");
  const source = readFileSync("examples/Delivery.tla", "utf8");
  const write = (rules) =>
    writeFileSync(
      file,
      source.replace(
        "INSTANCE DecisionGraph",
        rules + "\nINSTANCE DecisionGraph"
      )
    );
  write(
    String.raw`MachineRules == [Retry |-> [f \in [failed: BOOLEAN, step: {"file","signature"}] |-> IF f.failed THEN f.step ELSE "stop"]]`
  );
  assert.throws(() => invoke("generate", dir, file), /--targets ts/);
  invoke("generate", dir, file, "--targets", "ts");
  assert.match(
    invoke(
      "verify",
      dir,
      file,
      "--targets",
      "ts",
      "--replay-native",
      "--report",
      dir
    ),
    /4 combinations/
  );
  const { window } = new JSDOM(
    readFileSync(join(dir, "Delivery.html"), "utf8"),
    { runScripts: "outside-only" }
  );
  t.after(() => window.close());
  window.scrollTo = () => {};
  window.eval(
    window.document.querySelector('script[type="module"]').textContent
  );
  assert.match(
    window.document.querySelector("#meta").textContent,
    /TypeScript、Swift、Kotlin 状态流转回放通过/
  );
  assert.equal(
    readdirSync(dir).some((f) => /\.(kt|swift)$/.test(f)),
    false
  );
  window.document.querySelector("#toggleRawRule").click();
  assert.equal(
    window.document.querySelectorAll("table.rule-table tbody tr").length,
    4
  );
  const json = JSON.parse(
    readFileSync(join(dir, "DeliveryDecisions.json"), "utf8")
  );
  json.rules.Retry.results.pop();
  assert.throws(() => readTable(JSON.stringify(json)), /complete/);
  writeFileSync(
    join(dir, "facts.ts"),
    `import {Machine} from "./DeliveryDecisions";
 const route: "PersistFallback" = Machine.route("BaseMissing", "Reconstruct");
 if(route!=="PersistFallback")throw Error("wrong projection");
 if(false){
 // @ts-expect-error action results are not commands
 Machine.route("Persisted","Saving");
 // @ts-expect-error command not defined in this state
 Machine.route("BaseMissing","Saving");
 // @ts-expect-error no effect to project
 Machine.route("SignatureRejected","Reconstruct");
 }
 const choose=Machine.rules.Retry;
 const step=choose({failed:true,step:"file"});
 const selected=Machine.act(step,{file:()=>1,signature:()=>2,stop:()=>3});
 if(selected!==1)throw Error("wrong action");
 const calls: string[]=[];
 const facts={failed:true,step:"signature"} as const;
 const flow=Machine.flow("Retry",facts,{file:()=>calls.push("file"),signature:()=>calls.push("signature"),stop:()=>calls.push("stop")});
 if(flow!==1||calls.join()!=="signature")throw Error("wrong flow");
 if(false){
 // @ts-expect-error every outcome requires a handler
 Machine.flow("Retry",facts,{signature:()=>1});
 // @ts-expect-error wrong fact domain
 Machine.flow("Retry",{failed:1,step:"file"},{file:()=>1,signature:()=>1,stop:()=>1});
 }
 if(false){
 // @ts-expect-error unknown step
 choose({failed:true,step:"unknown"});
 // @ts-expect-error missing result binding
 Machine.act(step,{file:()=>1,stop:()=>0});
 }`
  );
  compileTypeScript(dir, "facts.ts");
  run(dir, process.execPath, [
    "-e",
    `require("./facts.js");const {Machine}=require("./DeliveryDecisions.js"); const assert=require("node:assert/strict");
 assert.throws(()=>Machine.rules.Retry({failed:0,step:"file"}),/InvalidInput/);
 assert.throws(()=>Machine.act("missing",{}),/InvalidInput/);
 const row={failed:true,step:"file"};
 let calls=0;
 const action=()=>++calls;
 const inherited=Object.assign(Object.create({stop:action}),{file:action,signature:action});
 for (const actions of [inherited,{file:action,signature:action},{file:action,signature:action,get stop(){return action()}}])
   assert.throws(()=>Machine.flow("Retry",row,actions),/InvalidInput/);
 assert.equal(calls,0);
 assert.throws(()=>Machine.flow("toString",row,{}),/InvalidInput/);
 for(const pair of [["Persisted","Saving"],["BaseMissing","Saving"],["SignatureRejected","Reconstruct"],["unknown","Reconstruct"],["BaseMissing","toString"]])
   assert.throws(()=>Machine.route(...pair),/InvalidInput/);`,
  ]);
  for (const invalid of [
    'MachineRules == [Retry |-> [f \\in {[k \\in {"x|1|y"} |-> TRUE]} |-> "stop"]]',
    'MachineRules == [k \\in {"A|1|B"} |-> [f \\in [ok: BOOLEAN] |-> TRUE]]',
  ]) {
    write(invalid);
    assert.throws(
      () => invoke("generate", dir, file, "--targets", "ts"),
      /Invalid fact identifier/
    );
  }
  write(
    String.raw`MachineRules == [Retry |-> [f \in {[a |-> TRUE,b |-> TRUE],[a |-> FALSE,b |-> FALSE]} |-> "stop"]]`
  );
  assert.throws(
    () => invoke("generate", dir, file, "--targets", "ts"),
    /complete/
  );
});

function compileBindings(copy, type, ...fixtures) {
  writeFileSync(join(copy, "package.json"), JSON.stringify({ type }));
  run(copy, "tsc", [
    "--strict",
    "--noEmitOnError",
    "--exactOptionalPropertyTypes",
    "--noUncheckedIndexedAccess",
    "--skipLibCheck",
    "--target",
    "ES2022",
    "--module",
    "NodeNext",
    "--types",
    "node",
    "DeliveryDecisions.ts",
    ...fixtures,
  ]);
}

test("host verification checks actual entry, action result and successor", (t) => {
  const dir = scratch(t, "."),
    copy = join(dir, "host");
  const json = "examples/generated/DeliveryDecisions.json";
  invoke("instrument", copy, json);
  const source = readFileSync(join(copy, "DeliveryDecisions.ts"), "utf8");
  assert.match(source, /appendFileSync/);
  assert.doesNotMatch(
    readFileSync("examples/generated/DeliveryDecisions.ts", "utf8"),
    /appendFileSync/
  );
  const data = readTable(readFileSync(json, "utf8"));
  const file = join(copy, "bindings.jsonl");
  compileBindings(copy, "commonjs");
  run(copy, process.execPath, [
    "-e",
    `
   const {Machine,Event}=require("./DeliveryDecisions.js");
   (async()=>{
    for(const e of [Event.Built,Event.SignatureRejected,Event.BaseMissing]){
      const m=new Machine({onVerify:async()=>null,onPersistFallback:async()=>Event.WriteFailed});
      await m.send(e);
      await m.send(e);
    }
   })();`,
  ]);
  const report = verifyBindings(data, file);
  assert.equal(report.entries.length, 3);
  assert.ok(report.observed.includes("PersistFallback.WriteFailed"));
  const baseline = file + ".coverage.json";
  const prior = join(copy, "prior.json");
  writeFileSync(prior, JSON.stringify(report));
  assert.throws(
    () => verifyBindings(data, file, prior, true),
    /Unverified outcomes/
  );
  writeFileSync(prior, JSON.stringify({ ...report, unobserved: [] }));
  assert.throws(() => verifyBindings(data, file, prior), /Unverified outcomes/);
  writeFileSync(prior, JSON.stringify({ ...report, entries: ["Absent.X"] }));
  assert.throws(
    () => verifyBindings(data, file, prior),
    /Lost command bindings/
  );
  assert.ok(readFileSync(baseline, "utf8"));
  writeFileSync(baseline, JSON.stringify({ ...report, entries: ["Absent.X"] }));
  assert.throws(
    () => verifyBindings(data, file, baseline),
    /Lost command bindings/
  );
  assert.deepEqual(JSON.parse(readFileSync(baseline, "utf8")).entries, [
    "Absent.X",
  ]);
  const check = (trace) => {
    writeFileSync(file, JSON.stringify(["test", trace]));
    return verifyBindings(data, file);
  };
  const first = [
    "Reconstruct",
    "BaseMissing",
    "PersistFallback",
    "WriteFailed",
    "Saving",
    false,
  ];
  const stop = ["Saving", "WriteFailed", null, null, "Stopped", false];
  assert.throws(() => check([first]), /Incomplete/);
  assert.throws(() => check([first, first]), /Broken/);
  assert.throws(() => check([first, stop]), /Missing host commands/);
  assert.throws(
    () => check([[...first.slice(0, 3), "Built", "Saving", false]]),
    /Invalid outcome/
  );
  assert.throws(
    () => check([[...first.slice(0, 4), "Full", false]]),
    /Mismatched/
  );
});

test("ESM binding verification rejects caught action errors despite full coverage", async (t) => {
  const copy = resolve(scratch(t, "."), "host");
  const json = "examples/generated/DeliveryDecisions.json";
  invoke("instrument", copy, json, "--owner");
  writeFileSync(
    join(copy, "phase.ts"),
    `
    import { State, Event, runPhase } from "./DeliveryDecisions.js";
    export const verify = (): Promise<null> =>
      runPhase(State.Reconstruct, Event.Built, async () => null, {});
  `
  );
  compileBindings(copy, "module", "phase.ts");
  const {
    Machine,
    Event,
    State,
    createCommandHost,
    connectCommands,
    runPhase,
  } = await import(join(copy, "DeliveryDecisions.js"));
  const command = Event.BaseMissing;
  let first = true;
  const actions = {
    onPersistFallback: async () => Event.Persisted,
    onDownloadFull: async () => Event.DownloadFinished,
    onCheckDownload: async () => {
      if (!first) return Event.BundleFound;
      first = false;
      return Event.BundleMissing;
    },
    onVerify: async () => null,
  };
  const phase = (result) =>
    runPhase(State.Reconstruct, command, async () => result, {
      [Event.Persisted]: () => "download",
      [Event.WriteFailed]: () => "stop",
    });
  const durable = (result, probe) => {
    let disk = null;
    const host = createCommandHost({
      load: async () => disk,
      async compareAndSet(prev, next) {
        if (disk !== prev) return false;
        disk = next;
        return true;
      },
    });
    const client = connectCommands(
      async (msg) => {
        if (
          probe &&
          msg.kind === "return" &&
          msg.method === "onPersistFallback"
        )
          throw Error("interrupted before commit");
        return host(msg);
      },
      () => "session",
      true
    );
    return client.runCommand(
      command,
      {
        ...actions,
        onPersistFallback: async () => result,
      },
      undefined,
      probe && { onCheckFallback: probe }
    );
  };
  for (const event of [Event.Built, Event.SignatureRejected, command])
    await new Machine(actions).send(event);
  const { verify } = await import(join(copy, "phase.js"));
  assert.equal(await verify(), null);
  assert.equal(await phase(Event.WriteFailed), "stop");
  for (const outcome of [Event.Persisted, Event.WriteFailed])
    await durable(Event.Persisted, async () => outcome);
  const file = join(copy, "bindings.jsonl");
  const data = readTable(readFileSync(json, "utf8"));
  const verifyHost = () => verifyBindings(data, file, undefined, true);
  assert.deepEqual(verifyHost().unobserved, []);
  const valid = readFileSync(file, "utf8");
  assert.match(
    valid,
    /"Verify",null,"Verifying",false.*"phase","Verifying",null/
  );
  const resume = [["Reconstruct", "Built", "Verify", null, "Verifying", true]];
  appendFileSync(file, JSON.stringify(["ordinary", resume, true]) + "\n");
  assert.deepEqual(verifyHost().unobserved, []);
  appendFileSync(
    file,
    JSON.stringify(["receipt", resume, false, ["receipt"]]) + "\n"
  );
  assert.throws(verifyHost, /Invalid recovery/);
  for (const invalid of [
    () =>
      new Machine({ ...actions, onVerify: async () => Event.Built }).send(
        Event.Built
      ),
    () => phase(Event.BundleFound),
    () => durable(Event.BundleFound),
    () => durable("private-value"),
    () => durable(Event.Persisted, async () => Event.BundleFound),
  ]) {
    writeFileSync(file, valid);
    await assert.rejects(invalid(), /InvalidInput/);
    assert.doesNotMatch(readFileSync(file, "utf8"), /private-value/);
    assert.throws(verifyHost, /Invalid binding result/);
  }
});

test("durable command owner fences late results and recovers an interrupted action", async (t) => {
  const dir = scratch(t);
  invoke("generate", dir, undefined, "--targets", "ts", "--owner");
  compileTypeScript(dir, "DeliveryDecisions.ts");
  const { createOwner, Event, State, createWriter } = await import(
    join(dir, "DeliveryDecisions.js")
  );
  const write = createWriter();
  const log = [];
  await Promise.allSettled([
    write(async () => {
      await Promise.resolve();
      log.push(1);
      throw Error("failed");
    }),
    write(() => log.push(2)),
  ]);
  assert.deepEqual(log, [1, 2]);
  let late;
  let disk = null;
  let conflict = false;
  const store = {
    async load() {
      return globalThis.structuredClone(disk);
    },
    async compareAndSet(old, next) {
      assert.deepEqual(old, disk);
      if (next.id === "B" && next.checkpoint?.pending === false) {
        await Promise.resolve();
        assert.throws(late, /Cancelled/);
      }
      if (conflict) return false;
      disk = globalThis.structuredClone(next);
      return true;
    },
  };
  const broken = createOwner(
    State.Reconstruct,
    Event.BaseMissing,
    store,
    () => ({})
  );
  await assert.rejects(broken.send("not-admitted", null), /InvalidInput/);
  assert.equal(disk, null);
  let release, started;
  const waiting = new Promise((r) => (started = r));
  const calls = [];
  const make = () =>
    createOwner(State.Reconstruct, Event.BaseMissing, store, (ctx) => ({
      async onPersistFallback(step) {
        calls.push(ctx.id);
        if (ctx.id === "fail") throw Error("offline");
        if (ctx.id === "invalid") return Event.BundleFound;
        if (ctx.id === "A")
          await new Promise((resolve) => {
            release = resolve;
            started();
          });
        if (ctx.id === "B") late = () => ctx.stage(step, "late");
        ctx.stage(step, "written");
        return Event.WriteFailed;
      },
      async onCheckFallback(step) {
        calls.push("inspect");
        ctx.stage(step, "checked");
        return Event.WriteFailed;
      },
      async onDownloadFull() {
        throw Error("unexpected download");
      },
      async onCheckDownload() {
        throw Error("unexpected check");
      },
      async onVerify() {
        throw Error("unexpected verify");
      },
    }));
  const owner = make();
  const old = owner.send("A", "original");
  const joined = owner.start("A", "duplicate");
  await waiting;
  assert.equal(disk.checkpoint.pending, true);
  assert.equal(await owner.cancel("other"), false);
  assert.equal(await owner.cancel(""), false);
  assert.equal(await owner.cancel(undefined), false);
  await assert.rejects(owner.send("B", "new"), /Busy/);
  assert.equal(await owner.cancel("A"), true);
  const committed = await owner.send("B", "new");
  assert.equal(committed.status, "completed");
  assert.equal(committed.data, "written");
  assert.equal(committed.checkpoint.state, "Stopped");
  release();
  await Promise.all([
    assert.rejects(old, /Cancelled/),
    assert.rejects(joined, /Cancelled/),
  ]);
  assert.deepEqual(await owner.send("B", "duplicate"), committed);
  assert.deepEqual(disk, committed);
  conflict = true;
  await assert.rejects(owner.send("bad", "x"), /Conflict/);
  conflict = false;
  await assert.rejects(owner.send("fail", "original"), /offline/);
  const restarted = make();
  await assert.rejects(restarted.send("new", null), /RecoveryRequired/);
  assert.equal((await restarted.start("C", "pending")).data, "checked");
  assert.equal((await restarted.start("C", "duplicate")).data, "checked");
  assert.deepEqual(calls, ["A", "B", "fail", "inspect"]);
  await assert.rejects(restarted.send("invalid", null), /InvalidInput/);
  assert.equal(disk.checkpoint.pending, true);
  const saved = globalThis.structuredClone(disk);
  disk.checkpoint = {
    ...disk.checkpoint,
    state: "Verifying",
    event: "Built",
    pending: false,
  };
  await assert.rejects(make().resume(), /InvalidCheckpoint/);
  disk = { ...saved, joined: "continued" };
  await make().resume();
  assert.equal(disk.joined, "continued");
  assert.equal((await make().start("continued", null)).id, saved.id);
  disk.policy = "old";
  await assert.rejects(make().resume(), /InvalidCheckpoint/);
});

test("command host crosses a JSON boundary and fences stale replies", async (t) => {
  const dir = scratch(t);
  invoke("generate", dir, undefined, "--targets", "ts", "--owner");
  compileTypeScript(dir, "DeliveryDecisions.ts");
  const { createCommandHost, connectCommands, operationPolicy, Event, State } =
    await import(join(dir, "DeliveryDecisions.js"));
  const host = createCommandHost();
  const ids = [];
  const client = connectCommands(
    async (msg) => {
      ids.push(msg.kind);
      return JSON.parse(
        JSON.stringify(await host(JSON.parse(JSON.stringify(msg))))
      );
    },
    () => "call"
  );
  const actions = {
    async onCheckDownload() {
      throw Error("unexpected");
    },
    async onPersistFallback() {
      return Event.WriteFailed;
    },
    async onDownloadFull() {
      throw Error("unexpected");
    },
    async onVerify() {
      throw Error("unexpected");
    },
  };
  assert.deepEqual(await client.runCommandResult(Event.BaseMissing, actions), {
    state: State.Stopped,
    event: Event.WriteFailed,
  });
  assert.deepEqual(ids, ["open", "return"]);
  await assert.rejects(
    client.runCommand(Event.BaseMissing, {
      ...actions,
      async onPersistFallback() {
        throw Error("cancelled");
      },
    }),
    /cancelled/
  );
  assert.equal(ids.at(-1), "close");
  const mutable = {
    ...actions,
    value: Event.WriteFailed,
    async onPersistFallback() {
      return this.value;
    },
  };
  const flight = client.runCommand(Event.BaseMissing, mutable);
  mutable.onPersistFallback = async () => Event.Built;
  assert.equal(await flight, State.Stopped);
  await assert.rejects(
    client.runCommand(Event.BaseMissing, actions, 1),
    /InvalidInput/
  );
  const disconnected = connectCommands(
    async (message) => {
      const value = await host(message);
      if (message.kind === "open") throw Error("offline");
      return value;
    },
    () => "call"
  );
  await assert.rejects(
    disconnected.runCommand(Event.BaseMissing, actions),
    /offline/
  );
  const start = {
    id: "call",
    kind: "open",
    state: State.Reconstruct,
    command: Event.BaseMissing,
    policy: operationPolicy,
  };
  const reply = await host(start);
  await assert.rejects(host(start), /Conflict/);
  const ret = {
    ...start,
    kind: "return",
    method: reply.method,
    step: reply.step,
    result: Event.WriteFailed,
  };
  await assert.rejects(host({ ...ret, step: 33 }), /Conflict/);
  await assert.rejects(host({ ...ret, policy: "changed" }), /InvalidInput/);
  await assert.rejects(host({ ...ret, result: Event.Built }), /InvalidInput/);
  await assert.rejects(host(ret), /Conflict/);
});

test("durable bridge continues a live client after BG loss without repeating effects", async (t) => {
  const dir = scratch(t);
  invoke("generate", dir, undefined, "--targets", "ts", "--owner");
  compileTypeScript(dir, "DeliveryDecisions.ts");
  const { createCommandHost, connectCommands, Event, State, operationPolicy } =
    await import(join(dir, "DeliveryDecisions.js"));
  let disk = null,
    conflict = false;
  const storage = {
    async load() {
      return disk;
    },
    async compareAndSet(before, next) {
      if (before !== disk || conflict) return false;
      disk = next;
      return true;
    },
  };
  const exchange = async (message) =>
    createCommandHost(storage)(JSON.parse(JSON.stringify(message)));
  let dropped = false;
  const calls = [];
  const client = connectCommands(
    async (msg) => {
      const reply = await exchange(msg);
      if (msg.kind === "return" && msg.step === 2 && !dropped) {
        dropped = true;
        throw Error("reply lost");
      }
      return reply;
    },
    () => "transfer",
    true
  );
  const actions = {
    async onPersistFallback() {
      calls.push("write");
      assert.equal(
        JSON.parse(disk).records[0].pending.method,
        "onPersistFallback"
      );
      return Event.Persisted;
    },
    async onDownloadFull() {
      calls.push("download");
      return Event.DownloadFinished;
    },
    async onCheckDownload() {
      calls.push("inspect");
      return Event.BundleFound;
    },
    async onVerify() {
      calls.push("verify");
      return null;
    },
  };
  await assert.rejects(
    client.runCommandResult(Event.BaseMissing, actions, undefined, {}),
    /InvalidInput/
  );
  assert.equal(disk, null);
  const done = await client.runCommandResult(
    Event.BaseMissing,
    actions,
    undefined,
    {
      onCheckFallback: async () => assert.fail("no fallback"),
      onCheckDownload: async () => assert.fail("already committed"),
    }
  );
  assert.equal(done.state, State.Verifying);
  assert.deepEqual(calls, ["write", "download", "inspect", "verify"]);
  assert.equal(dropped, true);
  const header = { policy: operationPolicy, id: "transfer" };
  assert.deepEqual(
    await exchange({
      ...header,
      kind: "return",
      method: "onVerify",
      step: 4,
      result: null,
    }),
    { kind: "done", ...done }
  );
  await assert.rejects(
    exchange({
      ...header,
      kind: "return",
      method: "onDownloadFull",
      step: 2,
      result: Event.DownloadFinished,
    }),
    /Conflict/
  );
  const start = {
    ...header,
    id: "other",
    state: State.Reconstruct,
    command: Event.BaseMissing,
    kind: "open",
  };
  conflict = true;
  await assert.rejects(exchange(start), /Conflict/);
  conflict = false;
  const first = await exchange(start);
  const ret = {
    ...start,
    kind: "return",
    step: first.step,
    method: first.method,
    result: Event.Persisted,
  };
  const intact = disk;
  const corrupted = JSON.parse(disk);
  corrupted.records.find((r) => r.id === "other").pending.step++;
  disk = JSON.stringify(corrupted);
  await assert.rejects(exchange(ret), /InvalidCheckpoint/);
  disk = intact;
  await assert.rejects(
    exchange({ ...ret, result: Event.BundleFound }),
    /InvalidInput/
  );
  assert.equal(disk, intact);
  await exchange({ ...start, kind: "close" });
  await assert.rejects(exchange(ret), /Conflict/);
  const { runPhase } = await import(join(dir, "DeliveryDecisions.js"));
  let invoked = 0;
  const write = async () => {
    invoked++;
    return Event.Persisted;
  };
  await assert.rejects(
    runPhase(State.Reconstruct, Event.BaseMissing, write, {}),
    /InvalidInput/
  );
  assert.equal(invoked, 0);
  const routes = {
    [Event.Persisted]: (route) => route.action,
    [Event.WriteFailed]: () => null,
  };
  assert.equal(
    await runPhase(State.Reconstruct, Event.BaseMissing, write, routes),
    "DownloadFull"
  );
  await assert.rejects(
    runPhase(
      State.Reconstruct,
      Event.BaseMissing,
      async () => Event.BundleFound,
      routes
    ),
    /InvalidInput/
  );
  calls.length = 0;
  const recovery = connectCommands(
    async (msg) => {
      if (msg.kind === "return" && msg.method === "onDownloadFull")
        throw Error("disconnected before commit");
      const reply = await exchange(msg);
      if (msg.kind === "probe") {
        assert.equal(reply.method, "onCheckDownload");
        await assert.rejects(exchange({ ...msg, kind: "return" }), /Conflict/);
      }
      return reply;
    },
    () => "interrupted",
    true
  );
  assert.deepEqual(
    await recovery.runCommandResult(Event.BaseMissing, actions, undefined, {
      onCheckFallback: async () => assert.fail("no fallback"),
      onCheckDownload: actions.onCheckDownload,
    }),
    done
  );
  assert.deepEqual(calls, ["write", "download", "inspect", "verify"]);
  const { pendingAction } = await import(join(dir, "DeliveryDecisions.js"));
  const intent = {
    id: "r",
    policy: operationPolicy,
    status: "active",
    seed: "Reconstruct",
    command: "BaseMissing",
    data: {},
    checkpoint: {
      policy: operationPolicy,
      step: 1,
      state: "Reconstruct",
      event: "BaseMissing",
      pending: true,
    },
  };
  assert.equal(pendingAction(intent), "PersistFallback");
  assert.equal(
    pendingAction({ ...intent, checkpoint: { ...intent.checkpoint, step: 2 } }),
    null
  );
  const restartClient = connectCommands(
    async (msg) => {
      if (msg.kind === "return" && msg.method === "onPersistFallback")
        throw Error("crash before commit");
      return exchange(msg);
    },
    () => "first-step",
    true
  );
  const stopped = await restartClient.runCommandResult(
    Event.BaseMissing,
    actions,
    undefined,
    { onCheckFallback: async () => Event.WriteFailed }
  );
  assert.deepEqual(stopped, { state: State.Stopped, event: Event.WriteFailed });
  const mixed = JSON.parse(intact);
  mixed.records.push({ id: "damaged" });
  disk = JSON.stringify(mixed);
  await assert.rejects(
    exchange({ ...ret, id: "damaged" }),
    /InvalidCheckpoint/
  );
  assert.equal((await exchange(ret)).kind, "action");
  assert.ok(!JSON.parse(disk).records.some((r) => r.id === "damaged"));
  disk = "{";
  await assert.rejects(exchange(ret), /InvalidCheckpoint/);
  assert.equal(disk, "{");
  assert.equal((await exchange({ ...start, id: "fresh" })).kind, "action");
  await assert.rejects(exchange(ret), /Conflict/);
});

test("owner recovery survives interruption at command and transport boundaries", async (t) => {
  const dir = scratch(t);
  invoke(
    "build",
    dir,
    "examples/generated/DeliveryDecisions.json",
    "--targets",
    "ts",
    "--owner"
  );
  compileTypeScript(dir, "DeliveryDecisions.ts");
  const {
    createOwner,
    createCommandHost,
    connectCommands,
    Event,
    State,
    operationPolicy,
    pendingAction,
    runPhase,
  } = await import(join(dir, "DeliveryDecisions.js"));
  const seed = State.Reconstruct;
  const command = Event.BaseMissing;
  let disk = null;
  const storage = {
    async load() {
      return globalThis.structuredClone(disk);
    },
    async compareAndSet(expected, next) {
      assert.deepEqual(expected, disk);
      disk = globalThis.structuredClone(next);
      return true;
    },
  };
  const owner = (handlers) =>
    createOwner(seed, command, storage, () => ({
      onPersistFallback: async () => Event.Persisted,
      onCheckFallback: async () => Event.Persisted,
      onDownloadFull: async () => Event.DownloadFinished,
      onCheckDownload: async () => Event.BundleFound,
      onVerify: async () => null,
      ...handlers,
    }));
  await t.test(
    "step budget resets without invalidating cumulative checkpoints",
    async () => {
      const retry = owner({ onCheckDownload: async () => Event.BundleMissing });
      await assert.rejects(retry.send("long", null), /StepLimit/);
      assert.equal(disk.checkpoint.step, 512);
      await assert.rejects(
        owner({
          onCheckDownload: async () => {
            throw Error("lost");
          },
        }).resume(),
        /lost/
      );
      assert.equal(disk.checkpoint.step, 513);
      assert.equal(pendingAction(disk), "CheckDownload");
      const pending = globalThis.structuredClone(disk);
      assert.equal((await owner().resume()).checkpoint.step, 514);
      assert.equal((await owner().snapshot()).status, "completed");
      disk = pending;
      disk.checkpoint.step = 2147483647;
      assert.equal(pendingAction(disk), "CheckDownload");
      assert.equal(await owner().cancel("long"), true);
      disk.checkpoint.step = 2147483648;
      await assert.rejects(owner().snapshot(), /InvalidCheckpoint/);
    }
  );
  await t.test(
    "an original retry retains its joined request across a second crash",
    async () => {
      disk = null;
      const crash = async () => {
        throw Error("offline");
      };
      await assert.rejects(
        owner({ onPersistFallback: crash }).start("A", null),
        /offline/
      );
      await assert.rejects(
        owner({ onDownloadFull: crash }).start("B", null),
        /offline/
      );
      assert.equal(disk.joined, "B");
      await assert.rejects(owner().start("C", null), /Busy/);
      const done = await owner().start("A", null);
      assert.equal(done.joined, "B");
      assert.deepEqual(
        await owner({ onPersistFallback: crash }).start("B", null),
        done
      );
      disk = null;
      await assert.rejects(
        owner({ onPersistFallback: crash }).start("A", null),
        /offline/
      );
      assert.equal(await owner().cancel(""), false);
      let releaseJoined, joinedRunning;
      const joinedStarted = new Promise((r) => (joinedRunning = r));
      const live = owner({
        async onDownloadFull() {
          await new Promise((r) => {
            releaseJoined = r;
            joinedRunning();
          });
          return Event.DownloadFinished;
        },
      });
      const inFlight = live.start("B", null);
      await joinedStarted;
      assert.equal(disk.joined, "B");
      assert.equal(await live.cancel("B"), true);
      assert.equal(disk.status, "cancelled");
      releaseJoined();
      await assert.rejects(inFlight, /Cancelled/);
      assert.equal((await owner().send("C", null)).status, "completed");
    }
  );
  const host = (message) => createCommandHost(storage)(message);
  const open = {
    id: "open",
    kind: "open",
    state: seed,
    command,
    policy: operationPolicy,
  };
  await t.test(
    "a duplicate at capacity isolates only its own session",
    async () => {
      disk = null;
      const request = await host(open);
      const pending = JSON.parse(disk).records[0];
      const ret = {
        ...open,
        kind: "return",
        method: request.method,
        step: request.step,
        result: Event.WriteFailed,
      };
      const done = await host(ret);
      const completed = JSON.parse(disk).records[0];
      disk = JSON.stringify({
        policy: operationPolicy,
        records: [
          ...Array.from({ length: 128 }, (_, i) => ({
            ...pending,
            id: "active" + i,
          })),
          ...Array.from({ length: 32 }, (_, i) => ({
            ...completed,
            id: "done" + i,
          })),
          { ...pending, id: "active0" },
        ],
      });
      await assert.rejects(
        host({ ...ret, id: "active0" }),
        /InvalidCheckpoint/
      );
      assert.deepEqual(await host(open), request);
      assert.equal(JSON.parse(disk).records.length, 160);
      assert.deepEqual(await host({ ...ret, id: "done0" }), done);
      assert.deepEqual(await host({ ...ret, id: "active1" }), done);
    }
  );
  await t.test(
    "lost probe reply returns the persisted inspection exactly once",
    async () => {
      disk = null;
      let probes = 0;
      const calls = [];
      const client = connectCommands(
        async (msg) => {
          if (msg.kind === "return" && msg.method === "onPersistFallback")
            throw Error("lost return");
          const reply = await host(msg);
          if (msg.kind === "probe" && ++probes === 1) {
            await assert.rejects(
              host({ ...msg, result: Event.WriteFailed }),
              /Conflict/
            );
            throw Error("lost probe");
          }
          return reply;
        },
        () => "retry",
        true
      );
      const fail = async () => assert.fail("unexpected action");
      const result = await client.runCommand(
        command,
        {
          onPersistFallback: async () => {
            calls.push("write");
            return Event.Persisted;
          },
          onDownloadFull: fail,
          onCheckDownload: fail,
          onVerify: fail,
        },
        undefined,
        {
          onCheckFallback: async () => {
            calls.push("inspect");
            return Event.WriteFailed;
          },
        }
      );
      assert.equal(result, State.Stopped);
      assert.equal(probes, 2);
      assert.deepEqual(calls, ["write", "inspect"]);
    }
  );
  await t.test(
    "a no-result phase invokes its action without a continuation",
    async () => {
      const steps = [];
      assert.equal(
        await runPhase(
          seed,
          Event.Built,
          async (step) => {
            steps.push(step);
            return null;
          },
          {}
        ),
        null
      );
      assert.deepEqual(steps, [1]);
      await assert.rejects(
        runPhase(seed, Event.Built, async () => undefined, {}),
        /InvalidInput/
      );
    }
  );
});

test("command union error mappers require an outcome shared by all reachable handlers", (t) => {
  const dir = scratch(t);
  const states = ["Done", "Idle"];
  const events = [
    "CmdA",
    "CmdB",
    "CmdC",
    "CmdStop",
    "CmdVoid",
    "OnlyA",
    "OnlyB",
    "Shared",
  ];
  const transitions = new Map([
    ["Idle:CmdA", ["Done", "ActA"]],
    ["Idle:CmdB", ["Done", "ActB"]],
    ["Idle:CmdC", ["Done", "ActC"]],
    ["Idle:CmdVoid", ["Done", "ActVoid"]],
    ["Idle:CmdStop", ["Done", "None"]],
  ]);
  const { json } = fromPolicy({
    start: "Idle",
    initialStates: ["Idle"],
    states,
    events,
    effects: ["ActA", "ActB", "ActC", "ActVoid", "None"],
    outcomes: {
      ActA: ["OnlyA", "Shared"],
      ActB: ["OnlyB", "Shared"],
      ActC: ["OnlyB"],
      ActVoid: [],
      None: [],
    },
    resume: {
      ActA: "None",
      ActB: "None",
      ActC: "None",
      ActVoid: "None",
      None: "None",
    },
    rows: states.flatMap((s) =>
      events.map((e) => {
        const [next, eff] = transitions.get(s + ":" + e) ?? [s, "None"];
        return [s, e, next, eff];
      })
    ),
  });
  const policyFile = join(dir, "UnionDecisions.json");
  writeFileSync(policyFile, json);
  invoke("build", dir, policyFile, "--targets", "ts", "--owner");
  writeFileSync(
    join(dir, "check.ts"),
    `import {
  Event, State, runCommand, runCommandResult, runFromSnapshot,
  createCommandHost, connectCommands, type Actions,
} from "./UnionDecisions";
const actions: Actions = {
  async onActA() { throw new Error("a"); },
  async onActB() { throw new Error("b"); },
  async onActC() { throw new Error("c"); },
  async onActVoid() { return null; },
};
const client = connectCommands(createCommandHost(), () => "u");
const pick = <T>(a: T, b: T): T => (Math.random() < 2 ? a : b);
const shared = pick<Event.CmdA | Event.CmdB>(Event.CmdA, Event.CmdB);
const disjoint = pick<Event.CmdA | Event.CmdC>(Event.CmdA, Event.CmdC);
const withVoid = pick<Event.CmdA | Event.CmdVoid>(Event.CmdA, Event.CmdVoid);
const withStop = pick<Event.CmdA | Event.CmdStop>(Event.CmdA, Event.CmdStop);
if (false) {
  // @ts-expect-error OnlyA is not valid when CmdB throws
  void runCommand(shared, actions, () => Event.OnlyA);
  // @ts-expect-error disjoint outcomes have no common error outcome
  void runCommand(disjoint, actions, () => Event.OnlyA);
  // @ts-expect-error disjoint outcomes rejected on connectCommands too
  void client.runCommand(disjoint, actions, () => Event.OnlyB);
  // @ts-expect-error union with a no-result handler has no common error outcome
  void runFromSnapshot(State.Idle, withVoid, actions, () => Event.Shared);
  // @ts-expect-error no-handler command has no error outcome
  void runCommand(Event.CmdStop, {}, () => Event.Shared);
}
(async () => {
  const r1 = await runCommandResult(Event.CmdA as Event.CmdA | Event.CmdB, actions, () => Event.Shared);
  const r2 = await runCommandResult(Event.CmdB as Event.CmdA | Event.CmdB, actions, () => Event.Shared);
  const r3 = await client.runCommandResult(withStop, actions, () => Event.OnlyA);
  const r4 = await runCommand(Event.CmdStop as Event.CmdA | Event.CmdStop, actions, () => Event.OnlyA);
  if (r1.event !== Event.Shared || r2.event !== Event.Shared || r3.event !== Event.OnlyA || r4 !== State.Done)
    throw new Error("unexpected mapped outcome");
})();`
  );
  compileTypeScript(dir, "check.ts");
  run(dir, process.execPath, ["check.js"]);
});

test("--sync emits sync-only MachineRules module while verify still replays full TLC lifecycle", (t) => {
  const dir = scratch(t);
  const report = scratch(t);
  const file = join(dir, "Delivery.tla");
  const hostMapFile = join(dir, "host-map.json");
  const source = readFileSync("examples/Delivery.tla", "utf8");
  writeFileSync(
    file,
    source.replace(
      "INSTANCE DecisionGraph",
      String.raw`MachineRules == [Gate |-> [f \in [locked: BOOLEAN, force: BOOLEAN] |-> IF f.locked THEN "Locked" ELSE IF f.force THEN "Forced" ELSE "Normal"]]
INSTANCE DecisionGraph`
    )
  );
  writeFileSync(
    hostMapFile,
    JSON.stringify({
      scannedFiles: 2,
      actions: {
        PersistFallback: {
          rulesUsed: ["Gate"],
          warnings: [
            {
              kind: "read_side_effect",
              title: "隐式写库",
              detail: "PersistFallback writes local storage directly",
            },
          ],
          portals: [],
          sites: [
            {
              file: "src/host.ts",
              line: 12,
              context: "onPersistFallback",
              forwarding: false,
              effects: [
                {
                  kind: "storage",
                  line: 14,
                  label: "saveFallback",
                  call: "storage.set",
                },
              ],
              excerpt: "await storage.set('fallback', true);",
            },
          ],
        },
      },
      rules: {},
      coverage: { available: false, outcomes: {}, recoveries: {} },
    })
  );
  invoke("generate", dir, file, "--targets", "ts", "--sync");
  assert.deepEqual(readdirSync(dir).sort(), [
    "Delivery.tla",
    "DeliveryDecisions.json",
    "DeliverySync.ts",
    "host-map.json",
  ]);
  invoke("check", dir, file, "--targets", "ts", "--sync");
  const out = invoke(
    "verify",
    dir,
    file,
    "--targets",
    "ts",
    "--sync",
    "--report",
    report,
    "--host-map",
    hostMapFile
  );
  assert.match(out, /4 combinations across 1 rules/);
  assert.match(out, /verify passed for Delivery/);
  assert.equal(readdirSync(dir).includes("DeliveryDecisions.ts"), false);
  assert.throws(
    () =>
      invoke(
        "verify",
        dir,
        file,
        "--targets",
        "ts",
        "--sync",
        "--host-map",
        hostMapFile
      ),
    /tla-decisions/
  );
});

test("sync and owner cannot silently override each other", (t) => {
  const out = scratch(t);
  const source = join(scratch(t), "Delivery.tla");
  writeFileSync(
    source,
    readFileSync("examples/Delivery.tla", "utf8").replace(
      "INSTANCE DecisionGraph",
      String.raw`MachineRules == [Gate |-> [f \in [ok: BOOLEAN] |-> f.ok]]
INSTANCE DecisionGraph`
    )
  );
  invoke("generate", out, source, "--targets", "ts", "--sync");
  const before = readdirSync(out).map((name) => readFileSync(join(out, name)));
  for (const mode of ["generate", "build", "check", "verify"]) {
    const input =
      mode === "build" ? join(out, "DeliveryDecisions.json") : source;
    assert.throws(
      () => invoke(mode, out, input, "--targets", "ts", "--sync", "--owner"),
      /--sync and --owner are mutually exclusive/
    );
  }
  assert.deepEqual(
    readdirSync(out).map((name) => readFileSync(join(out, name))),
    before
  );
});
