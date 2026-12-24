import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileTypeScript, runKotlin, runSwift } from "../lib/runner.js";
import { fingerprint } from "../lib/render.js";

const policy = resolve("examples/generated/DeliveryDecisions");

const id = fingerprint(
  "DeliveryDecisions",
  readFileSync(policy + ".json", "utf8")
);
const complete = {
  policy: id,
  step: 1,
  state: "Full",
  event: "",
  pending: false,
};
const pending = {
  ...complete,
  state: "Saving",
  event: "Persisted",
  pending: true,
};
// Use the same damaged journals for both entry points on all three hosts.
const invalidRecords = [
  { policy: "anotherPolicy" },
  { step: 0 },
  { step: -1 },
  { state: "missing" },
  { event: "missing" },
  { state: "_Saving" },
  { event: "_Persisted" },
  { event: "" },
  { state: "Stopped", event: "BaseMissing" },
].map((change) => ({ ...pending, ...change }));
const records =
  id +
  "\n" +
  invalidRecords
    .map(({ policy, step, state, event, pending }) =>
      [policy, step, state, event, pending].join(",")
    )
    .join("\n") +
  "\n";

function scratch(t = test) {
  const dir = mkdtempSync(join(tmpdir(), "machine-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Share only the compiled module. Each transaction and journal stays local.
const out = scratch();
compileTypeScript(out, policy + ".ts");
const compiled = join(out, "DeliveryDecisions.js");
const api = createRequire(import.meta.url)(compiled);
const { Machine, Event, State } = api;

test("one-shot commands preflight all branches and preserve the receiver", async (t) => {
  const dir = scratch(t);
  copyFileSync(policy + ".ts", join(dir, "DeliveryDecisions.ts"));
  writeFileSync(
    join(dir, "Scoped.ts"),
    `import { Event, State, runCommand, runFromSnapshot } from "./DeliveryDecisions";
runFromSnapshot(State.Reconstruct, Event.Built, {async onVerify() {return null;}});
runCommand(Event.Built, {async onVerify() { return null; }});
runCommand(Event.SignatureRejected, {});`
  );
  compileTypeScript(dir, "Scoped.ts");
  writeFileSync(
    join(dir, "Missing.ts"),
    `import { Event, runCommand } from "./DeliveryDecisions";
runCommand(Event.BaseMissing, {async onPersistFallback() { return Event.WriteFailed; }});`
  );
  assert.throws(() => compileTypeScript(dir, "Missing.ts"), /onCheckDownload/);
  const actions = {
    calls: [],
    async onPersistFallback() {
      this.calls.push("save");
      return Event.Persisted;
    },
    async onDownloadFull() {
      this.calls.push("download");
      return Event.DownloadFinished;
    },
    async onCheckDownload() {
      return this.calls.length === 2 ? Event.BundleMissing : Event.BundleFound;
    },
  };
  await assert.rejects(
    api.runCommand(Event.BaseMissing, actions),
    /InvalidInput/
  );
  assert.deepEqual(actions.calls, []);
  actions.onVerify = async function () {
    this.calls.push("verify");
    return null;
  };
  assert.equal(
    await api.runCommand(Event.BaseMissing, actions),
    State.Verifying
  );
  assert.deepEqual(actions.calls, ["save", "download", "download", "verify"]);
  await assert.rejects(
    api.runCommand(Event.Persisted, actions),
    /InvalidInput/
  );
  assert.equal(
    await api.runCommand(Event.SignatureRejected, {}),
    State.Stopped
  );
});

test("snapshot commands require an allowed seed and a non-idle decision", async () => {
  let calls = 0;
  const actions = {
    async onVerify() {
      calls += 1;
      return null;
    },
  };
  for (const [state, event] of [
    [State.Verifying, Event.Built],
    [State.Full, Event.BaseMissing],
    [State.Reconstruct, Event.Persisted],
  ]) {
    await assert.rejects(
      api.runFromSnapshot(state, event, actions),
      /InvalidInput/
    );
  }
  await assert.rejects(
    api.runFromSnapshot(State.Reconstruct, Event.BaseMissing, actions),
    /InvalidInput/
  );
  assert.equal(calls, 0);
  assert.equal(
    await api.runFromSnapshot(State.Reconstruct, Event.Built, actions),
    State.Verifying
  );
  assert.equal(calls, 1);
  await assert.rejects(
    api.runFromSnapshot(State.Reconstruct, Event.Built, {
      onVerify: async () => Event.Persisted,
    }),
    /InvalidInput/
  );
});

test("a one-shot error mapper cannot bypass result validation", async () => {
  const failed = {
    onVerify() {
      throw new Error("host");
    },
  };
  await assert.rejects(api.runCommand(Event.Built, failed), /host/);
  await assert.rejects(
    api.runCommand(Event.Built, failed, () => Event.Persisted),
    /InvalidInput/
  );
  await assert.rejects(
    api.runCommand(
      Event.Built,
      {
        async onVerify() {
          return undefined;
        },
      },
      () => {
        throw new Error("not a host error");
      }
    ),
    /InvalidInput/
  );
});

test("child commands bind all terminal events and isolate their invocation", async (t) => {
  const dir = scratch(t);
  copyFileSync(policy + ".ts", join(dir, "DeliveryDecisions.ts"));
  writeFileSync(
    join(dir, "Child.ts"),
    `import { Event, State, runCommandResult, subcommand, type CommandActions } from "./DeliveryDecisions";
const actions: CommandActions<Event.BaseMissing> = {
  onPersistFallback: subcommand(Event.Built, {async onVerify(){return null;}}, {[Event.Built]: Event.Persisted}),
  async onDownloadFull(){return Event.DownloadFinished;},
  async onCheckDownload(){return Event.BundleFound;},
  async onVerify(){return null;}
};
runCommandResult(Event.BaseMissing,actions).then(exit=>{
  if(exit.state===State.Verifying){const reason: Event.BundleFound = exit.event; return reason;}
  const reason: Event.WriteFailed = exit.event; return reason;
});`
  );
  compileTypeScript(dir, "Child.ts");
  writeFileSync(
    join(dir, "Bad.ts"),
    `import {Event, subcommand, type CommandActions} from "./DeliveryDecisions";
declare const actions: CommandActions<Event.BaseMissing>;
subcommand(Event.BaseMissing, actions, {[Event.WriteFailed]:Event.WriteFailed});`
  );
  assert.throws(() => compileTypeScript(dir, "Bad.ts"), /BundleFound|missing/);

  let calls = 0;
  const actions = {
    async onPersistFallback() {
      return ++calls === 1 ? Event.Persisted : Event.WriteFailed;
    },
    async onDownloadFull() {
      return Event.DownloadFinished;
    },
    async onCheckDownload() {
      return Event.BundleFound;
    },
    async onVerify() {
      return null;
    },
  };
  const routes = {
    [Event.BundleFound]: Event.Persisted,
    [Event.WriteFailed]: Event.WriteFailed,
  };
  assert.throws(
    () => api.subcommand(Event.BaseMissing, actions, {}),
    /InvalidInput/
  );
  assert.equal(calls, 0);
  const child = api.subcommand(Event.BaseMissing, actions, routes);
  routes[Event.BundleFound] = Event.WriteFailed;
  const parent = { ...actions, onPersistFallback: child };
  assert.deepEqual(await api.runCommandResult(Event.BaseMissing, parent), {
    state: State.Verifying,
    event: Event.BundleFound,
  });
  assert.deepEqual(
    await api.runSnapshotResult(State.Reconstruct, Event.BaseMissing, parent),
    { state: State.Stopped, event: Event.WriteFailed }
  );
  assert.equal(calls, 2);
  const wrong = api.subcommand(
    Event.SignatureRejected,
    {},
    { [Event.SignatureRejected]: Event.BundleFound }
  );
  await assert.rejects(
    api.runCommand(Event.BaseMissing, { ...actions, onPersistFallback: wrong }),
    /InvalidInput/
  );
});

test("send owns state, rejects overlap and drops cancelled results", async () => {
  assert.deepEqual(Object.keys(api).sort(), [
    "Event",
    "Machine",
    "State",
    "actionFor",
    "destination",
    "runCommand",
    "runCommandResult",
    "runFromSnapshot",
    "runSnapshotResult",
    "subcommand",
  ]);
  assert.equal(
    api.actionFor(State.Reconstruct, Event.BaseMissing),
    "PersistFallback"
  );
  assert.equal(api.actionFor(State.Stopped, Event.Built), null);
  assert.throws(() => api.actionFor(State.Full, 0.5), /InvalidInput/);
  assert.throws(() => api.destination(-1, Event.Built), /InvalidInput/);
  assert.throws(() => api.destination(State.Full, 0.5), /InvalidInput/);
  const failed = (reason) => (err) =>
    err instanceof Machine.Error && err.reason === reason;
  let resume;
  const blocked = new Promise((done) => {
    resume = done;
  });
  const failure = new Error("handler failure");
  let downloads = 0;
  const actions = {
    async onVerify() {
      if (!downloads) throw failure;
      return null;
    },
    async onPersistFallback() {
      await blocked;
      return Event.Persisted;
    },
    async onDownloadFull() {
      downloads++;
      return Event.DownloadFinished;
    },
    async onCheckDownload() {
      return Event.BundleFound;
    },
  };
  const machine = new Machine(actions);
  const pending = machine.send(Event.BaseMissing);
  await assert.rejects(machine.send(Event.Built), failed(Machine.Failure.Busy));
  machine.cancel();
  await assert.rejects(machine.send(Event.Built), failed(Machine.Failure.Busy));
  resume();
  await assert.rejects(pending, failed(Machine.Failure.Cancelled));
  assert.equal(machine.state, State.Reconstruct);
  assert.equal(downloads, 0);
  await assert.rejects(machine.send(Event.Built), (err) => err === failure);
  await assert.rejects(machine.send(-1), failed(Machine.Failure.InvalidInput));
  assert.equal(await machine.send(Event.BaseMissing), State.Verifying);
  assert.equal(await machine.send(Event.BaseMissing), State.Verifying);
  assert.equal(downloads, 1);

  const limited = new Machine(actions, { maxSteps: 1 });
  await assert.rejects(
    limited.send(Event.BaseMissing),
    failed(Machine.Failure.StepLimit)
  );
  assert.equal(limited.state, State.Saving);
  assert.equal(downloads, 1);
  await assert.rejects(
    limited.send(Event.Persisted),
    failed(Machine.Failure.InvalidInput)
  );
  assert.equal(limited.state, State.Saving);
  assert.equal(downloads, 1);
  await assert.rejects(
    limited.send(Event.Built),
    failed(Machine.Failure.RecoveryRequired)
  );
  await assert.rejects(limited.resume(), failed(Machine.Failure.StepLimit));
  assert.equal(limited.state, State.Full);
  await assert.rejects(limited.resume(), failed(Machine.Failure.StepLimit));
  assert.equal(await limited.resume(), State.Verifying);
  assert.equal(downloads, 2);
});

// Inject cancellation immediately after publishing the terminal state, before
// send returns. No sleeps or scheduling hooks in the shipped runtime.
function instrumentNative(dir, ext, trigger) {
  const source = readFileSync(policy + ext, "utf8");
  const anchor =
    ext === ".kt"
      ? /state = row\.nextState\n +if \(storage == null\) followUp = next\n +}/
      : /state = row\.nextState/;
  assert.match(source, anchor);
  const file = join(dir, "DeliveryDecisions" + ext);
  // Simulate a bad native conversion after the typed result has been returned.
  // Only the first recovery probe returns WriteFailed.
  const [correct, wrong] =
    ext === ".kt"
      ? [
          "WriteFailed(generated.decisions.DeliveryDecisions.Event.WriteFailed)",
          "WriteFailed(generated.decisions.DeliveryDecisions.Event.BundleFound)",
        ]
      : [
          "case .WriteFailed: return .WriteFailed",
          "case .WriteFailed: return .BundleFound",
        ];
  const converted = source.replace(correct, wrong);
  assert.notEqual(converted, source);
  writeFileSync(file, converted.replace(anchor, "$&\n" + trigger));
  return file;
}

test("Swift actor handles re-entry, cancellation, action failure and step limit", (t) => {
  const dir = scratch(t);
  runSwift(
    dir,
    instrumentNative(
      dir,
      ".swift",
      "if state == .Stopped { withUnsafeCurrentTask { $0?.cancel() } }"
    ),
    resolve("test/runtime/main.swift"),
    records
  );
});

test("Kotlin machine handles re-entry, cancellation, action failure and step limit", (t) => {
  const dir = scratch(t);
  runKotlin(
    dir,
    instrumentNative(dir, ".kt", "if (state == State.Stopped) cancel()"),
    resolve("test/runtime/Runtime.kt"),
    records
  );
});

test("process death before and after commit preserves receipts and follow-up events", (t) => {
  const cwd = scratch(t);
  copyFileSync(compiled, join(cwd, "DeliveryDecisions.js"));
  const child = (phase) =>
    spawnSync(process.execPath, [resolve("test/runtime/crash.mjs"), phase], {
      cwd,
      encoding: "utf8",
      timeout: 10000,
    });
  const read = (file) => JSON.parse(readFileSync(join(cwd, file), "utf8"));
  for (const phase of ["beforeCommit", "duringCheck", "afterCommit"]) {
    const result = child(phase);
    assert.equal(result.signal, "SIGKILL", result.stderr);
    assert.equal(read("receipt"), 1);
    assert.equal(read("journal").pending, phase !== "afterCommit");
    assert.equal(existsSync(join(cwd, "download")), false);
  }
  assert.equal(read("journal").event, "Persisted");
  for (const phase of ["continue", "restore"]) {
    const result = child(phase);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("download"), 2);
    assert.equal(read("journal").state, "Verifying");
  }
});

test("durable boundaries preserve committed progress, step identity and invalid record isolation", async () => {
  const {
    InvalidCheckpoint,
    StepLimit,
    Cancelled,
    Conflict,
    RecoveryRequired,
  } = Machine.Failure;
  let saved = null;
  const steps = [];
  const actions = {
    async onPersistFallback(step) {
      steps.push(step);
      return Event.Persisted;
    },
    async onDownloadFull(step) {
      steps.push(step);
      return Event.DownloadFinished;
    },
    async onCheckDownload(step) {
      steps.push(step);
      return Event.BundleFound;
    },
    async onVerify(step) {
      steps.push(step);
      return null;
    },
  };
  let cancelOnLoad,
    rejectCommit = false;
  const storage = {
    async load() {
      cancelOnLoad?.cancel();
      return saved;
    },
    async compareAndSet(previous, next) {
      assert.deepEqual(previous, saved);
      if (rejectCommit && !next.pending) return false;
      saved = next;
      return true;
    },
  };
  const make = () => new Machine(actions, { storage });
  const machine = make();
  for (const bad of [
    ...invalidRecords,
    undefined,
    42,
    { ...pending, step: 2147483648 },
    { ...pending, pending: 1 },
  ]) {
    saved = bad;
    await assert.rejects(machine.send(Event.Built), {
      reason: InvalidCheckpoint,
    });
    await assert.rejects(machine.resume(), { reason: InvalidCheckpoint });
    assert.equal(machine.state, State.Reconstruct);
    assert.equal(saved, bad);
  }
  saved = null;
  assert.equal(await machine.resume(), State.Reconstruct);
  saved = complete;
  cancelOnLoad = machine;
  await assert.rejects(machine.resume(), { reason: Cancelled });
  assert.equal(machine.state, State.Reconstruct);
  cancelOnLoad = undefined;
  for (const record of [pending, { ...pending, pending: false }]) {
    saved = record;
    const blocked = make();
    await assert.rejects(blocked.send(Event.Built), {
      reason: RecoveryRequired,
    });
    assert.equal(blocked.state, State.Saving);
  }
  saved = { ...complete, step: 2147483647 };
  await assert.rejects(machine.send(Event.Built), {
    reason: StepLimit,
  });
  assert.deepEqual(steps, []);
  saved = {
    ...complete,
    step: 2147483647,
    event: "DownloadFinished",
    pending: true,
  };
  await assert.rejects(make().resume(), { reason: StepLimit });
  assert.equal(saved.event, "BundleFound");
  assert.deepEqual(steps, [2147483647]);

  saved = null;
  steps.length = 0;
  rejectCommit = true;
  const first = make();
  await assert.rejects(first.send(Event.BaseMissing), { reason: Conflict });
  assert.equal(first.state, State.Reconstruct);
  assert.equal(saved.pending, true);
  assert.deepEqual(steps, [1]);

  saved = null;
  steps.length = 0;
  rejectCommit = false;
  assert.equal(await make().send(Event.BaseMissing), State.Verifying);
  const second = make();
  assert.equal(await second.send(Event.BaseMissing), State.Verifying);
  assert.deepEqual(steps, [1, 2, 3, 4]);
  saved = null;
  await assert.rejects(second.resume(), { reason: InvalidCheckpoint });
});

test("recovery blocks blind replay, keeps step identity and rejects incompatible storage", async () => {
  let saved = null;
  let conflict = true;
  const storage = {
    async load() {
      return saved;
    },
    async compareAndSet(previous, next) {
      assert.deepEqual(previous, saved);
      if (conflict) return false;
      saved = next;
      return true;
    },
  };
  const steps = [];
  let checks = 0;
  const make = () =>
    new Machine(
      {
        async onCheckFallback(step) {
          assert.equal(step, 1);
          checks++;
          if (checks === 1) return null;
          if (checks === 2) throw new Error("unknown");
          return Event.WriteFailed;
        },
        async onPersistFallback(step) {
          steps.push(step);
          if (steps.length === 1) throw new Error("before I/O");
          return Event.WriteFailed;
        },
        async onDownloadFull() {
          assert.fail();
        },
        async onVerify() {
          assert.fail();
        },
      },
      { storage }
    );
  const machine = make();
  await assert.rejects(machine.send(Event.BaseMissing), {
    reason: Machine.Failure.Conflict,
  });
  assert.deepEqual(steps, []);
  conflict = false;
  await assert.rejects(machine.send(Event.BaseMissing), /before I\/O/);
  const pending = saved;
  await assert.rejects(make().send(Event.Built), {
    reason: Machine.Failure.RecoveryRequired,
  });
  await assert.rejects(make().resume(), {
    reason: Machine.Failure.RecoveryRequired,
  });
  await assert.rejects(make().resume(), /unknown/);
  assert.deepEqual(saved, pending);
  assert.deepEqual(steps, [1]);
  assert.equal(await make().resume(), State.Stopped);
  assert.equal(await make().resume(), State.Stopped);
  assert.deepEqual(steps, [1]);
  assert.equal(checks, 3);
});

test("cancellation during durable writes preserves the actual commit boundary", async () => {
  let saved = null;
  let cancel = true;
  const steps = [];
  const machine = new Machine(
    {
      async onPersistFallback() {
        assert.fail();
      },
      async onCheckFallback(step) {
        steps.push(step);
        return Event.Persisted;
      },
      async onDownloadFull(step) {
        steps.push(step);
        return Event.DownloadFinished;
      },
      async onCheckDownload() {
        return Event.BundleFound;
      },
      async onVerify() {
        return null;
      },
    },
    {
      storage: {
        async load() {
          return saved;
        },
        async compareAndSet(previous, next) {
          assert.equal(previous, saved);
          saved = next;
          if (cancel) machine.cancel();
          return true;
        },
      },
    }
  );
  await assert.rejects(machine.send(Event.BaseMissing), {
    reason: Machine.Failure.Cancelled,
  });
  assert.equal(saved.pending, true);
  assert.deepEqual(steps, []);
  await assert.rejects(machine.resume(), { reason: Machine.Failure.Cancelled });
  assert.equal(saved.pending, false);
  assert.equal(machine.state, State.Saving);
  assert.deepEqual(steps, [1]);
  cancel = false;
  assert.equal(await machine.resume(), State.Verifying);
  assert.deepEqual(steps, [1, 2]);
});

test("pending downloads use the policy check, retry only on confirmed absence and reuse normal verification", async () => {
  let saved = null;
  const storage = {
    async load() {
      return saved;
    },
    async compareAndSet(previous, next) {
      assert.deepEqual(previous, saved);
      saved = next;
      return true;
    },
  };
  const calls = [];
  const actions = {
    async onPersistFallback() {
      return Event.Persisted;
    },
    async onCheckFallback() {
      assert.fail();
    },
    async onDownloadFull(step) {
      calls.push(["download", step]);
      if (step === 2) throw new Error("interrupted");
      return Event.DownloadFinished;
    },
    async onCheckDownload(step) {
      calls.push(["inspect", step]);
      return step === 2 ? Event.BundleMissing : Event.BundleFound;
    },
    async onVerify(step) {
      calls.push(["verify", step]);
      return null;
    },
  };
  const start = () => new Machine(actions, { storage });
  await assert.rejects(start().send(Event.BaseMissing), /interrupted/);
  assert.equal(saved.pending, true);
  assert.equal(await start().resume(), State.Verifying);
  assert.equal(await start().resume(), State.Verifying);
  assert.deepEqual(calls, [
    ["download", 2],
    ["inspect", 2],
    ["download", 3],
    ["inspect", 4],
    ["verify", 5],
  ]);
});

test("invalid storage cannot silently select memory execution", async () => {
  let calls = 0;
  const actions = {
    async onPersistFallback() {
      calls++;
      return Event.WriteFailed;
    },
  };
  const load = async () => assert.fail("unexpected load");
  const compareAndSet = async () => assert.fail("unexpected write");
  for (const storage of [
    false,
    0,
    "",
    null,
    {},
    { load },
    { compareAndSet },
    { load: true, compareAndSet },
    { load, compareAndSet: 1 },
  ]) {
    assert.throws(() => new Machine(actions, { storage }), {
      reason: Machine.Failure.InvalidInput,
    });
  }
  assert.equal(calls, 0);
  for (const options of [{}, { storage: undefined }]) {
    const machine = new Machine(actions, options);
    assert.equal(await machine.send(Event.BaseMissing), State.Stopped);
  }
  assert.equal(calls, 2);
});

test("construction validates options before I/O and initialState cannot replace stored progress", async () => {
  let saved = null;
  let loads = 0;
  const storage = {
    async load() {
      loads++;
      return saved;
    },
    async compareAndSet(previous, next) {
      assert.equal(previous, saved);
      saved = next;
      return true;
    },
  };
  const actions = {
    async onPersistFallback() {
      return Event.WriteFailed;
    },
  };
  assert.equal(new Machine(actions).state, State.Reconstruct);
  assert.equal(
    new Machine(actions, { initialState: State.Verifying }).state,
    State.Verifying
  );
  for (const initialState of [
    State.Full,
    State.Saving,
    State.Stopped,
    999,
    -1,
    null,
    "Reconstruct",
  ]) {
    assert.throws(() => new Machine(actions, { storage, initialState }), {
      reason: Machine.Failure.InvalidInput,
    });
  }
  const invalidLimits = [0, -1, 0.5, NaN, Infinity, 2 ** 53];
  for (const maxSteps of invalidLimits) {
    assert.throws(() => new Machine(actions, { storage, maxSteps }), {
      reason: Machine.Failure.InvalidInput,
    });
  }
  assert.equal(loads, 0);
  const fresh = () =>
    new Machine(actions, { storage, initialState: State.Verifying });
  assert.equal(await fresh().resume(), State.Verifying);
  assert.equal(saved, null);
  assert.equal(
    await new Machine(actions, { storage }).send(Event.BaseMissing),
    State.Stopped
  );
  assert.equal(await fresh().resume(), State.Stopped);
  saved = { ...saved, policy: "anotherPolicy" };
  await assert.rejects(fresh().resume(), {
    reason: Machine.Failure.InvalidCheckpoint,
  });
});

test("rejects cross-action events, early termination and untyped values before commit", async () => {
  for (const value of [
    Event.BundleFound,
    null,
    undefined,
    "Persisted",
    NaN,
    false,
  ]) {
    let saved = null;
    const machine = new Machine(
      {
        async onPersistFallback() {
          return value;
        },
        async onCheckFallback() {
          return value;
        },
      },
      {
        storage: {
          async load() {
            return saved;
          },
          async compareAndSet(previous, next) {
            assert.equal(previous, saved);
            assert.equal(next.pending, true);
            saved = next;
            return true;
          },
        },
      }
    );
    await assert.rejects(machine.send(Event.BaseMissing), {
      reason: Machine.Failure.InvalidInput,
    });
    assert.equal(machine.state, State.Reconstruct);
    const original = saved;
    assert.equal(original.event, "BaseMissing");
    await assert.rejects(machine.resume(), {
      reason:
        value === null
          ? Machine.Failure.RecoveryRequired
          : Machine.Failure.InvalidInput,
    });
    assert.equal(saved, original);
    assert.equal(machine.state, State.Reconstruct);
  }
  for (const result of [Event.BundleFound, undefined]) {
    const machine = new Machine({
      async onVerify() {
        return result;
      },
    });
    await assert.rejects(machine.send(Event.Built), {
      reason: Machine.Failure.InvalidInput,
    });
    assert.equal(machine.state, State.Reconstruct);
  }
});
