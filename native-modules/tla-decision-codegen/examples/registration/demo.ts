import {
  type Actions,
  DeliveryDecisions as Policy,
  Event,
  State,
} from "../generated/DeliveryDecisions";

// Supply functions already bound to this transaction's storage and downloader.
function register(
  persist: () => Promise<boolean>,
  download: () => Promise<void>,
  verify: () => Promise<void>
): Actions {
  return {
    async onPersistFallback() {
      return (await persist()) ? Event.Persisted : Event.WriteFailed;
    },
    async onDownloadFull() {
      await download();
      return null;
    },
    async onVerify() {
      await verify();
      return null;
    },
  };
}

async function demo() {
  for (const saved of [true, false]) {
    let downloads = 0;
    const actions = register(
      async () => saved,
      async () => {
        downloads += 1;
      },
      async () => {
        throw new Error();
      }
    );
    const machine = new Policy.Machine(actions);
    const state = await machine.send(Event.BaseMissing);
    if (
      state !== (saved ? State.Full : State.Stopped) ||
      downloads !== (saved ? 1 : 0)
    ) {
      throw new Error();
    }
    console.log(State[state], downloads);
  }
}
void demo();
