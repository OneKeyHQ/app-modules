import {
  Machine,
  State,
  Event,
  type Actions,
  type Storage,
  type Checkpoint,
} from '../src/policy/generated/UpdatePolicyDecisions';

// One simulated, immutable silent OTA transaction. Keep business receipts
// separate from the machine checkpoint across process replacements.
async function demo() {
  let saved: Checkpoint | null = null;
  const storage: Storage = {
    load: async () => saved,
    async compareAndSet(previous, next) {
      if (previous !== saved) return false;
      saved = next;
      return true;
    },
  };
  let fallbackStep = 0,
    switches = 0,
    downloads = 0,
    active = false;
  const lost = new Error('lost acknowledgement');
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected operation');
  };
  const actions: Actions = {
    onReadRelease: async () => Event.Compare,
    onAssessTarget: async () => Event.BundleNewer,
    onReadMode: async () => Event.Silent,
    onReadArtifact: async () => Event.Delta,
    onDownloadDelta: async () => Event.Downloaded,
    onVerifyDelta: async () => Event.SignatureValid,
    onReconstruct: async () => Event.BaseMissing,
    async onPersistFallback(step) {
      fallbackStep = step;
      throw lost;
    },
    onInspectFallback: async (step) =>
      step === fallbackStep ? Event.Persisted : Event.WriteFailed,
    async onDownloadFull() {
      if (!fallbackStep) throw new Error('missing receipt');
      downloads++;
      return Event.Downloaded;
    },
    onFetchSignature: async () => Event.Fetched,
    onVerifyFull: async () => Event.SignatureValid,
    onCheckPackage: async () => Event.PackageValid,
    onPrepareTarget: async () => Event.Prepared,
    onReadReadyMode: async () => Event.Silent,
    onQueueTarget: async () => Event.Stored,
    onCheckGate: async () => Event.Allowed,
    async onRevalidateAndApply() {
      switches++;
      throw lost;
    },
    onInspectActivation: async () => (active ? Event.Active : Event.HandedOff),
    onFinalize: async () => null,
    onReadPreference: async () => Event.Enabled,
    onReadStartup: async () => Event.PendingValid,
    onCheckPatchPackage: unexpected,
    onClearBuiltin: unexpected,
    onFreeze: unexpected,
    onInspectRollback: unexpected,
    onInspectStore: unexpected,
    onMarkTransportFallback: unexpected,
    onQueueRollback: unexpected,
    onReadChannel: unexpected,
    onReadRecoveryBudget: unexpected,
    onReadRevision: unexpected,
    onRefreshSignedUrl: unexpected,
    onRestartOnly: unexpected,
    onRestoreBuiltin: unexpected,
    onRetire: unexpected,
    onInspectDelta: unexpected,
    onInspectFull: unexpected,
    onReadBudget: unexpected,
    onInspectQueue: unexpected,
    onReadRollback: unexpected,
    onOpenStore: unexpected,
    onQueueBuiltin: unexpected,
    onInspectBuiltin: unexpected,
    onQuarantine: unexpected,
  };
  const open = () => new Machine(actions, { storage });
  async function interrupted(event: Event.Check | Event.Startup) {
    try {
      await open().send(event);
    } catch (error) {
      if (error !== lost) throw error;
      return open().resume();
    }
    throw new Error('expected interruption');
  }
  const pending = await interrupted(Event.Check);
  const confirm = await interrupted(Event.Startup);
  active = true;
  const done = await open().send(Event.Startup);
  console.log(State[pending], State[confirm], State[done], downloads, switches);
}
demo().catch((error) => {
  throw error;
});
