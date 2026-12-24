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
    let fallback: Bool
    private(set) var downloads = 0
    init(_ fallback: Bool) { self.fallback = fallback }

    func onPersistFallback(_ step: Int) -> Policy.PersistFallbackResult { fallback ? .Persisted : .WriteFailed }
    func onCheckFallback(_ step: Int) -> Policy.CheckFallbackResult { fallback ? .Persisted : .WriteFailed }
    func onDownloadFull(_ step: Int) throws -> Policy.DownloadFullResult {
        downloads += 1
        throw Failure.interrupted // The download finished but its acknowledgement was lost.
    }
    func onCheckDownload(_ step: Int) -> Policy.CheckDownloadResult { downloads > 0 ? .BundleFound : .BundleMissing }
    func onVerify(_ step: Int) {}
}

for fallback in [true, false] {
    let storage = MemoryStorage()
    let actions = Handlers(fallback)
    func start() -> Policy.Machine { Policy.Machine(actions: actions, storage: storage) }
    do {
        _ = try await start().send(.BaseMissing)
    } catch Failure.interrupted {}
    let state = try await start().resume()
    print(state, await actions.downloads)
}
