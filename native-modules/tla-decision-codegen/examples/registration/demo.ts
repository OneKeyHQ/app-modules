import {
  type Actions,
  type Storage,
  Machine,
  Event,
  State,
} from "../generated/DeliveryDecisions";

// Demonstration only. A production adapter must commit durably and atomically.
function memoryStorage(): Storage {
  let saved: Awaited<ReturnType<Storage["load"]>> = null;
  return {
    async load() {
      return saved;
    },
    async compareAndSet(previous, next) {
      if (previous !== saved) return false;
      saved = next;
      return true;
    },
  };
}

async function demo() {
  for (const saved of [true, false]) {
    const storage = memoryStorage();
    let downloads = 0;
    const interrupted = new Error();
    const actions: Actions = {
      async onPersistFallback() {
        return saved ? Event.Persisted : Event.WriteFailed;
      },
      async onCheckFallback() {
        return saved ? Event.Persisted : Event.WriteFailed;
      },
      async onDownloadFull() {
        downloads++;
        throw interrupted; // Simulate a completed download with a lost acknowledgement.
      },
      async onCheckDownload() {
        return downloads ? Event.BundleFound : Event.BundleMissing;
      },
      async onVerify() {
        return null;
      },
    };
    try {
      await new Machine(actions, { storage }).send(Event.BaseMissing);
    } catch (error) {
      if (error !== interrupted) throw error;
    }
    const state = await new Machine(actions, { storage }).resume();
    if (
      state !== (saved ? State.Verifying : State.Stopped) ||
      downloads !== (saved ? 1 : 0)
    ) {
      throw new Error();
    }
    console.log(State[state], downloads);
  }
}
void demo();
