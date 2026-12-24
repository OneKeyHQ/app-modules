import {
  type Actions,
  type Storage,
  Machine,
  Event,
  State,
} from "../generated/DeliveryDecisions";

// Demonstration only. A production adapter must commit durably and atomically.
async function demo() {
  for (const fallback of [Event.Persisted, Event.WriteFailed] as const) {
    let record: Awaited<ReturnType<Storage["load"]>> = null;
    const storage: Storage = {
      load: async () => record,
      async compareAndSet(previous, next) {
        if (previous !== record) return false;
        record = next;
        return true;
      },
    };
    let downloads = 0;
    const interrupted = new Error();
    const actions: Actions = {
      onPersistFallback: async () => fallback,
      onCheckFallback: async () => fallback,
      async onDownloadFull() {
        downloads++;
        throw interrupted; // The download finished but its acknowledgement was lost.
      },
      onCheckDownload: async () => downloads ? Event.BundleFound : Event.BundleMissing,
      onVerify: async () => null,
    };
    const start = () => new Machine(actions, { storage });
    try {
      await start().send(Event.BaseMissing);
    } catch (error) {
      if (error !== interrupted) throw error;
    }
    const state = await start().resume();
    console.log(State[state], downloads);
  }
}
void demo();
