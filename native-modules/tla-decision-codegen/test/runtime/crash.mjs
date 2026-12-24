import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const { Machine, State, Event } = createRequire(import.meta.url)(
  resolve("DeliveryDecisions.js")
);
const phase = process.argv[2];
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const once = (path, step) =>
  writeFileSync(path, String(step), { flag: "wx", flush: true });

// The parent only starts one child at a time. This fixture tests process
// death, not power loss or multi-writer file locking.
const storage = {
  async load() {
    return existsSync("journal") ? read("journal") : null;
  },
  async compareAndSet(previous, next) {
    assert.deepEqual(await this.load(), previous);
    if (!next.pending && phase === "beforeCommit")
      process.kill(process.pid, "SIGKILL");
    writeFileSync("tmp", JSON.stringify(next), { flush: true });
    renameSync("tmp", "journal");
    if (!next.pending && phase === "afterCommit")
      process.kill(process.pid, "SIGKILL");
    return true;
  },
};
const machine = new Machine(
  {
    async onPersistFallback(step) {
      assert.equal(read("journal").pending, true);
      once("receipt", step);
      return Event.Persisted;
    },
    async onCheckFallback(step) {
      assert.equal(read("journal").pending, true);
      assert.equal(step, read("receipt"));
      if (phase === "duringCheck") process.kill(process.pid, "SIGKILL");
      return Event.Persisted;
    },
    async onDownloadFull(step) {
      once("download", step);
      return Event.DownloadFinished;
    },
    async onCheckDownload() {
      return Event.BundleFound;
    },
    async onVerify() {
      return null;
    },
  },
  { storage }
);

if (phase === "beforeCommit") await machine.send(Event.BaseMissing);
else assert.equal(await machine.resume(), State.Verifying);
