typealias Policy = DeliveryDecisions

// Demonstration only. A production adapter must commit durably and atomically.
actor MemoryStorage: Policy.Storage {
    typealias Record = Policy.Machine.Checkpoint
    private var saved: Record?
    func load() -> Record? { saved }
    func compareAndSet(_ previous: Record?, _ next: Record) -> Bool {
        guard previous == saved else { return false }
        saved = next
        return true
    }
}

enum Failure: Error { case interrupted }

actor Handlers: Policy.Actions {
    let saved: Bool
    private(set) var downloads = 0
    init(saved: Bool) { self.saved = saved }

    func onPersistFallback(_ step: Int) -> Policy.Event? { saved ? .Persisted : .WriteFailed }
    func onCheckFallback(_ step: Int) -> Policy.Event? { saved ? .Persisted : .WriteFailed }
    func onDownloadFull(_ step: Int) throws -> Policy.Event? {
        downloads += 1
        throw Failure.interrupted // The download finished but its acknowledgement was lost.
    }
    func onCheckDownload(_ step: Int) -> Policy.Event? { downloads > 0 ? .BundleFound : .BundleMissing }
    func onVerify(_ step: Int) -> Policy.Event? { nil }
}

for saved in [true, false] {
    let storage = MemoryStorage()
    let actions = Handlers(saved: saved)
    do {
        _ = try await Policy.Machine(actions: actions, storage: storage).send(.BaseMissing)
    } catch Failure.interrupted {}
    let state = try await Policy.Machine(actions: actions, storage: storage).resume()
    let downloads = await actions.downloads
    precondition(state == (saved ? .Verifying : .Stopped) && downloads == (saved ? 1 : 0))
    print(state, downloads)
}
