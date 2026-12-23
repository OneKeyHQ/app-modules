typealias Policy = DeliveryDecisions

struct Handlers: Policy.Actions {
    let persist: @Sendable () async throws -> Bool
    let download: @Sendable () async throws -> Void
    let verify: @Sendable () async throws -> Void

    func onPersistFallback() async throws -> Policy.Event? {
        try await persist() ? .Persisted : .WriteFailed
    }

    func onDownloadFull() async throws -> Policy.Event? {
        try await download()
        return nil
    }

    func onVerify() async throws -> Policy.Event? {
        try await verify()
        return nil
    }
}

func deliver(_ actions: some Policy.Actions) async throws -> Policy.State {
    var state = Policy.start
    var event: Policy.Event? = .BaseMissing
    while let input = event {
        guard let step = Policy.decide(state, input) else { preconditionFailure() }
        state = step.nextState
        event = try await Policy.execute(step.effect, using: actions)
    }
    return state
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
    let state = try await deliver(actions)
    let downloads = await downloader.count
    precondition(state == (saved ? .Full : .Stopped) && downloads == (saved ? 1 : 0))
    print(state, downloads)
}
