const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { Machine, Event, State } = require("./DeliveryDecisions.js");

async function replay(line) {
  const [seed, input, schedule] = line.split(" ");
  let log = seed + ":" + input;
  let saved = null;
  let machine;
  let pos = 0;
  let persisted = false;
  let downloaded = false;
  const cut = new Error("lost acknowledgement");

  function record(value) {
    log += "/" + value;
    switch (schedule[pos++]) {
      case "!":
        throw cut;
      case "~":
        machine.cancel();
        break;
    }
  }
  const storage = {
    async load() {
      log += saved
        ? "/L" + saved.step + ":" + saved.state + ":" + saved.event
        : "/L0:" + State[machine.state] + ":" + input;
      return saved;
    },
    async compareAndSet(previous, next) {
      assert.deepEqual(previous, saved);
      saved = next;
      record(
        (next.pending ? "I" : "C") +
          next.step +
          ":" +
          next.state +
          ":" +
          next.event
      );
      return true;
    },
  };
  async function action(name, step, event) {
    assert.ok(
      saved.pending &&
        saved.step === step &&
        saved.state === State[machine.state]
    );
    await assert.rejects(machine.send(Event[input]), {
      reason: Machine.Failure.Busy,
    });
    record("A" + step + ":" + name + ":Busy");
    return event;
  }
  const actions = {
    onPersistFallback(step) {
      assert.ok(!persisted);
      persisted = true;
      return action("PersistFallback", step, Event.Persisted);
    },
    onCheckFallback(step) {
      return action(
        "CheckFallback",
        step,
        persisted ? Event.Persisted : Event.WriteFailed
      );
    },
    onDownloadFull(step) {
      assert.ok(persisted && !downloaded);
      downloaded = true;
      return action("DownloadFull", step, Event.DownloadFinished);
    },
    onCheckDownload(step) {
      return action(
        "CheckDownload",
        step,
        downloaded ? Event.BundleFound : Event.BundleMissing
      );
    },
    onVerify(step) {
      assert.ok(downloaded || Event[input] === Event.Built);
      return action("Verify", step, null);
    },
  };
  for (let n = 0; n <= schedule.length; n++) {
    machine = new Machine(actions, {
      storage,
      maxSteps: 6,
      initialState: n ? State.Verifying : State[seed],
    });
    try {
      const end = n ? await machine.resume() : await machine.send(Event[input]);
      assert.equal(end, machine.state);
      return log + "/D:" + State[end];
    } catch (e) {
      if (e === cut) log += "!";
      else if (e.reason === Machine.Failure.Cancelled) log += "~";
      else throw e;
    }
  }
  assert.fail("did not terminate");
}
(async () => {
  for (const line of readFileSync(0, "utf8").trim().split("\n")) {
    console.log(await replay(line));
  }
})();
