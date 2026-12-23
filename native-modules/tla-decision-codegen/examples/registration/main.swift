typealias Policy = DeliveryDecisions

struct Handlers: Policy.Actions {
    let persist: @Sendable () async throws -> Bool
    let download: @Sendable () async throws -> Void
    let verify: @Sendable () async throws -> Void

    func onPersistFallback(_ step: Int) async throws -> Policy.Event? {
        try await persist() ? .Persisted : .WriteFailed
    }

    func onDownloadFull(_ step: Int) async throws -> Policy.Event? {
        try await download()
        return nil
    }

    func onVerify(_ step: Int) async throws -> Policy.Event? {
        try await verify()
        return nil
    }
}

actor Downloader {
    private(set) var count = 0
    func download() { count += 1 }
}

for saved in [true, false] {
    let downloader = Downloader()
    let actions = Handlers(
        persist: { saved },
        download: { await downloader.download() },
        verify: { preconditionFailure() }
    )
    let machine = Policy.Machine(actions: actions)
    let state = try await machine.send(.BaseMissing)
    let downloads = await downloader.count
    precondition(state == (saved ? .Full : .Stopped) && downloads == (saved ? 1 : 0))
    print(state, downloads)
}
