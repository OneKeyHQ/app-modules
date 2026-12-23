import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
