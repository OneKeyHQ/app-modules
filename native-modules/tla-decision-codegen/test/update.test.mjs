import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { flowModel } from "../lib/export.js";
import { witnesses } from "../lib/flow.js";
import { compileTypeScript, run } from "../lib/runner.js";
import { commands, readTable } from "../lib/table.js";

const source = resolve("examples/update/UpdatePolicy.tla");
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "update-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the sparse artifact admits only external commands and rebuilds offline", (t) => {
  const dir = scratch(t);
  const name = "UpdatePolicyDecisions";
  const file = resolve("examples/update/generated", name + ".json");
  const table = readTable(readFileSync(file, "utf8"));
  assert.deepEqual(commands(table), [
    "Accept",
    "Cancel",
    "Check",
    "InstallNow",
    "RetryDue",
    "Startup",
    "Withdraw",
  ]);
  assert.deepEqual(table.table.Completed, {});
  assert.ok(table.states.length * table.events.length > 512);
  run(dir, process.execPath, [
    resolve("lib/cli.js"),
    "build",
    file,
    "--out",
    dir,
  ]);
  writeFileSync(
    join(dir, "Forged.ts"),
    'import {Event,Machine} from "./UpdatePolicyDecisions"; declare const m: Machine; void m.send(Event.Active);'
  );
  assert.throws(
    () => compileTypeScript(dir, "Forged.ts"),
    /not assignable to parameter of type 'Command'/
  );
  for (const ext of [".ts", ".swift", ".kt"])
    assert.deepEqual(
      readFileSync(join(dir, name + ext)),
      readFileSync(resolve("examples/update/generated", name + ext))
    );
});

test("automatic paths cover product outcomes through real command boundaries", (t) => {
  const graph = flowModel(source, "UpdatePolicy", scratch(t));
  assert.equal(graph.monitored, true);
  const { scripts, cycles } = witnesses(graph);
  assert.equal(cycles, 0);
  const done = scripts.filter((s) => s.trace.endsWith("/D:Completed"));
  for (const result of [
    "Manual",
    "Force",
    "AutoOff",
    "Silent",
    "Seamless",
    "ManualDesktop",
    "Store",
    "EmptyCustom",
    "BundleOlder",
    "OlderCustom",
    "BaseMissing",
    "IncompatiblePatch",
    "Busy",
    "Available",
  ]) {
    assert.ok(
      done.some((s) => s.input.split(" ").includes(result)),
      "no completion through " + result
    );
  }
  assert.ok(
    done.some((s) =>
      s.input.includes(
        "IncompatiblePatch Persisted Downloaded Fetched SignatureValid PackageValid"
      )
    )
  );
  assert.ok(
    done.some(
      (s) =>
        s.input.includes("RetryDue") && s.input.includes("Transient Available")
    )
  );
  assert.ok(
    done.some(
      (s) =>
        /Check,Startup,Startup /.test(s.input) && s.input.includes(" Silent ")
    )
  );
  assert.ok(
    done.some((s) =>
      /Allowed!\/L\d+:Gate:Allowed\/A\d+:InspectActivation:Busy/.test(s.trace)
    )
  );
  assert.ok(
    scripts.some(
      (s) =>
        s.input.includes("RolledBack") &&
        s.trace.includes(":Quarantine:Busy") &&
        s.trace.endsWith("/D:Stopped")
    )
  );
  for (const result of ["WriteFailed", "Rejected", "Exhausted", "Superseded"]) {
    const stops = scripts.filter((s) => s.input.split(" ").includes(result));
    assert.ok(
      stops.length && stops.every((s) => s.trace.endsWith("/D:Stopped"))
    );
  }
});

for (const [label, from, to, expected] of [
  [
    "skipping the fallback receipt",
    "BaseMissing |-> Fallback",
    "BaseMissing |-> Full",
    /Full download without authorization/,
  ],
  [
    "reapplying an interrupted switch",
    'Apply |-> "InspectActivation"',
    'Apply |-> "Apply"',
    /Blind handoff replay/,
  ],
  [
    "a busy gate spinning without yielding",
    'Busy |-> Wait("Gate")',
    "Busy |-> Gate",
    /Temporal properties were violated/,
  ],
  [
    "retrying without yielding",
    "Transient |-> Retry",
    "Transient |-> Select",
    /Temporal properties were violated/,
  ],
  [
    "a stranded nonterminal state",
    'Terminal(s) == s \\in {"Completed","Stopped"}',
    'Terminal(s) == s = "Completed"',
    /Cannot reach a terminal state/,
  ],
]) {
  test("verification rejects " + label, (t) => {
    const dir = scratch(t);
    const file = join(dir, "UpdatePolicy.tla");
    const policy = readFileSync(source, "utf8");
    assert.ok(policy.includes(from));
    writeFileSync(file, policy.replace(from, to));
    assert.throws(
      () => witnesses(flowModel(file, "UpdatePolicy", dir)),
      expected
    );
  });
}

test("simulated receipts reconcile lost fallback and installation acknowledgements", (t) => {
  const dir = scratch(t);
  cpSync("examples/update", join(dir, "example"), { recursive: true });
  compileTypeScript(dir, "example/actions/demo.ts");
  assert.equal(
    run(dir, process.execPath, ["actions/demo.js"]).trim(),
    "Pending Confirm Completed 1 1"
  );
});
