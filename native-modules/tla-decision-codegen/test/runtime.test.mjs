import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { run } from "../lib/runner.js";

const policy = resolve("examples/generated/DeliveryDecisions");

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "machine-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("send owns state, rejects overlap and drops cancelled results", async (t) => {
  const dir = compile(t);
  const { Machine, MachineError, MachineFailure, Event, State } = createRequire(
    import.meta.url
  )(join(dir, "DeliveryDecisions.js"));
  const failed = (reason) => (err) =>
    err instanceof MachineError && err.reason === reason;
  let resume;
  const blocked = new Promise((done) => {
    resume = done;
  });
  const failure = new Error("handler failure");
  let downloads = 0;
  const actions = {
    async onVerify() {
      throw failure;
    },
    async onPersistFallback() {
      await blocked;
      return Event.Persisted;
    },
    async onDownloadFull() {
      downloads++;
      return null;
    },
  };
  const machine = new Machine(actions);
  const pending = machine.send(Event.BaseMissing);
  await assert.rejects(machine.send(Event.Built), failed(MachineFailure.Busy));
  machine.cancel();
  await assert.rejects(machine.send(Event.Built), failed(MachineFailure.Busy));
  resume();
  await assert.rejects(pending, failed(MachineFailure.Cancelled));
  assert.equal(machine.state, State.Reconstruct);
  assert.equal(downloads, 0);
  await assert.rejects(machine.send(Event.Built), (err) => err === failure);
  await assert.rejects(machine.send(-1), failed(MachineFailure.InvalidInput));
  assert.equal(await machine.send(Event.BaseMissing), State.Full);
  assert.equal(await machine.send(Event.BaseMissing), State.Full);
  assert.equal(downloads, 1);

  const limited = new Machine(actions, 1);
  await assert.rejects(
    limited.send(Event.BaseMissing),
    failed(MachineFailure.StepLimit)
  );
  assert.equal(limited.state, State.Saving);
  assert.equal(downloads, 1);
  assert.equal(await limited.send(Event.Persisted), State.Full);
  assert.equal(downloads, 2);
});

test("Swift actor handles re-entry, cancellation, action failure and step limit", (t) => {
  const dir = scratch(t);
  run(dir, "swiftc", [
    policy + ".swift",
    resolve("test/runtime/main.swift"),
    "-o",
    "probe",
  ]);
  run(dir, join(dir, "probe"), []);
});

test("Kotlin machine handles re-entry, cancellation, action failure and step limit", (t) => {
  const dir = scratch(t);
  run(dir, "kotlinc", [
    policy + ".kt",
    resolve("test/runtime/Runtime.kt"),
    "-include-runtime",
    "-d",
    "probe.jar",
  ]);
  run(dir, "java", ["-jar", "probe.jar"]);
});

function compile(t) {
  const dir = scratch(t);
  run(dir, "tsc", [
    "--strict",
    "--target",
    "ES2022",
    "--module",
    "commonjs",
    "--skipLibCheck",
    "--outDir",
    dir,
    policy + ".ts",
  ]);
  return dir;
}

test("process death before and after commit preserves receipts and follow-up events", (t) => {
  const cwd = compile(t);
  const child = (phase) =>
    spawnSync(process.execPath, [resolve("test/runtime/crash.mjs"), phase], {
      cwd,
      encoding: "utf8",
      timeout: 10000,
    });
  const read = (file) => JSON.parse(readFileSync(join(cwd, file), "utf8"));
  for (const phase of ["beforeCommit", "afterCommit"]) {
    const result = child(phase);
    assert.equal(result.signal, "SIGKILL", result.stderr);
    assert.equal(read("receipt"), 1);
    assert.equal(read("journal").pending, phase === "beforeCommit");
    assert.equal(existsSync(join(cwd, "download")), false);
  }
  assert.equal(read("journal").event, "Persisted");
  for (const phase of ["continue", "restore"]) {
    const result = child(phase);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("download"), 2);
    assert.equal(read("journal").state, "Full");
  }
});

test("recovery blocks blind replay, keeps step identity and rejects incompatible storage", async (t) => {
  const { Machine, MachineFailure, Event, Recovery, State } = createRequire(
    import.meta.url
  )(join(compile(t), "DeliveryDecisions.js"));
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
  const make = () =>
    new Machine(
      {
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
    reason: MachineFailure.Conflict,
  });
  assert.deepEqual(steps, []);
  conflict = false;
  await assert.rejects(machine.send(Event.BaseMissing), /before I\/O/);
  const pending = saved;
  for (const invalid of [
    { policy: "old" },
    { step: -1 },
    { event: "" },
    { state: "missing" },
    { event: "missing" },
  ]) {
    saved = { ...pending, ...invalid };
    await assert.rejects(make().resume(), {
      reason: MachineFailure.InvalidCheckpoint,
    });
  }
  saved = pending;
  await assert.rejects(make().send(Event.Built), {
    reason: MachineFailure.RecoveryRequired,
  });
  await assert.rejects(make().resume(), {
    reason: MachineFailure.RecoveryRequired,
  });
  await assert.rejects(
    make().resume(async () => {
      throw new Error("unknown");
    }),
    /unknown/
  );
  assert.deepEqual(steps, [1]);
  assert.equal(await make().resume(async () => Recovery.Retry), State.Stopped);
  assert.equal(await make().resume(), State.Stopped);
  assert.deepEqual(steps, [1, 1]);
});

test("cancellation during durable writes preserves the actual commit boundary", async (t) => {
  const { Machine, MachineFailure, Event, Recovery, State } = createRequire(
    import.meta.url
  )(join(compile(t), "DeliveryDecisions.js"));
  let saved = null;
  let cancel = true;
  const steps = [];
  const machine = new Machine(
    {
      async onPersistFallback(step) {
        steps.push(step);
        return Event.Persisted;
      },
      async onDownloadFull(step) {
        steps.push(step);
        return null;
      },
      async onVerify() {
        assert.fail();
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
    reason: MachineFailure.Cancelled,
  });
  assert.equal(saved.pending, true);
  assert.deepEqual(steps, []);
  await assert.rejects(
    machine.resume(async () => Recovery.Retry),
    { reason: MachineFailure.Cancelled }
  );
  assert.equal(saved.pending, false);
  assert.equal(machine.state, State.Saving);
  assert.deepEqual(steps, [1]);
  cancel = false;
  assert.equal(await machine.resume(), State.Full);
  assert.deepEqual(steps, [1, 2]);
});
