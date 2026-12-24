typealias Policy = DeliveryDecisions

enum Failure: Error { case handler }

func expectFailure<T>(_ expected: Policy.Machine.Failure, _ run: () async throws -> T) async throws {
    do {
        _ = try await run()
        preconditionFailure("Expected \(expected)")
    } catch let failure as Policy.Machine.Failure {
        precondition(failure == expected)
    }
}

actor Actions: Policy.Actions {
    private weak var interrupt: Policy.Machine?
    private(set) var downloads = 0
    private(set) var steps: [Int] = []

    func interruptOnce(_ machine: Policy.Machine) { interrupt = machine }

    private var checks = 0
    func onCheckFallback(_ step: Int) async throws -> Policy.CheckFallbackResult {
        precondition(step == 1 && steps == [1])
        checks += 1
        if checks == 1 { return .WriteFailed }
        return .Persisted
    }
    func onCheckDownload(_ step: Int) async -> Policy.CheckDownloadResult {
        steps.append(step)
        return .BundleFound
    }

    func onPersistFallback(_ step: Int) async throws -> Policy.PersistFallbackResult {
        steps.append(step)
        if let machine = interrupt {
            interrupt = nil
            try await expectFailure(.busy) { try await machine.send(.Built) }
            await machine.cancel()
        }
        return .Persisted
    }

    func onDownloadFull(_ step: Int) async -> Policy.DownloadFullResult {
        steps.append(step)
        downloads += 1
        return .DownloadFinished
    }

    func onVerify(_ step: Int) async throws {
        if downloads == 0 { throw Failure.handler }
        steps.append(step)
    }
}

let actions = Actions()
let machine = Policy.Machine(actions: actions)
await actions.interruptOnce(machine)
try await expectFailure(.cancelled) { try await machine.send(.BaseMissing) }
let afterCancel = await machine.state
let afterCancelDownloads = await actions.downloads
precondition(afterCancel == .Reconstruct && afterCancelDownloads == 0)
do {
    _ = try await machine.send(.Built)
    preconditionFailure()
} catch Failure.handler {}
let completed = try await machine.send(.BaseMissing)
let repeated = try await machine.send(.BaseMissing)
let count = await actions.downloads
precondition(completed == .Verifying && repeated == .Verifying && count == 1)

let limited = try Policy.Machine(actions: actions, maxSteps: 1)
try await expectFailure(.stepLimit) { try await limited.send(.BaseMissing) }
let saved = await limited.state
let beforeResume = await actions.downloads
precondition(saved == .Saving && beforeResume == 1)
try await expectFailure(.invalidInput) { try await limited.send(.Persisted) }
try await expectFailure(.recoveryRequired) { try await limited.send(.Built) }
let resumed = await limited.state
let finalCount = await actions.downloads
precondition(resumed == .Saving && finalCount == 1)

actor Journal: Policy.Storage {
    private(set) var saved: Policy.Machine.Checkpoint?
    private weak var cancelOnLoad: Policy.Machine?
    private let conflictAt: Int
    private let loseReplyAt: Int
    init(conflictAt: Int = 0, loseReplyAt: Int = 0) {
        self.conflictAt = conflictAt
        self.loseReplyAt = loseReplyAt
    }
    func seed(_ record: Policy.Machine.Checkpoint?, cancel: Policy.Machine? = nil) {
        saved = record
        cancelOnLoad = cancel
    }
    private var writes = 0

    func load() async -> Policy.Machine.Checkpoint? {
        await cancelOnLoad?.cancel()
        return saved
    }
    func compareAndSet(_ previous: Policy.Machine.Checkpoint?, _ next: Policy.Machine.Checkpoint) throws -> Bool {
        precondition(previous == saved)
        writes += 1
        if writes == conflictAt { return false }
        saved = next
        if writes == loseReplyAt { throw Failure.handler }
        return true
    }
}

let journal = Journal(conflictAt: 2, loseReplyAt: 3)
let durableActions = Actions()
func restart() -> Policy.Machine {
    Policy.Machine(actions: durableActions, storage: journal)
}
let first = restart()
try await expectFailure(.conflict) { try await first.send(.BaseMissing) }
let uncommitted = await first.state
precondition(uncommitted == .Reconstruct)
let pending = await journal.saved
try await expectFailure(.invalidInput) { try await restart().resume() }
let preserved = await journal.saved
precondition(preserved == pending && pending?.pending == true)
do {
    _ = try await restart().resume()
    preconditionFailure()
} catch Failure.handler {}
try await expectFailure(.recoveryRequired) { try await restart().send(.Built) }
let continued = try await restart().resume()
let restored = try await restart().resume()
let steps = await durableActions.steps
precondition(continued == .Verifying && restored == .Verifying && steps == [1, 2, 3, 4])

let terminal = try await Task {
    let end = try await Policy.Machine(actions: Actions()).send(.SignatureRejected)
    precondition(Task.isCancelled)
    return end
}.value
precondition(terminal == .Stopped)

func boundaries() async throws {
    let actions = Actions()
    let journal = Journal()
    func make() -> Policy.Machine { Policy.Machine(actions: actions, storage: journal) }
    for limit in [0, -1] {
        try await expectFailure(.invalidInput) { try Policy.Machine(actions: actions, maxSteps: limit) }
    }
    let machine = make()
    let id = readLine()!
    while let line = readLine() {
        let p = line.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        let bad = Policy.Machine.Checkpoint(policy: p[0], step: Int(p[1])!, state: p[2], event: p[3], pending: Bool(p[4])!)
        await journal.seed(bad)
        try await expectFailure(.invalidCheckpoint) { try await machine.send(.Built) }
        try await expectFailure(.invalidCheckpoint) { try await machine.resume() }
        let observed = await (machine.state, journal.saved)
        precondition(observed == (.Reconstruct, bad))
    }
    await journal.seed(nil)
    let original = try await machine.resume()
    precondition(original == .Reconstruct)
    let complete = Policy.Machine.Checkpoint(policy: id, step: 2147483647, state: "Full", event: "", pending: false)
    await journal.seed(complete, cancel: machine)
    try await expectFailure(.cancelled) { try await machine.resume() }
    let cancelled = await machine.state
    precondition(cancelled == .Reconstruct)
    for pending in [true, false] {
        let blocked = make()
        await journal.seed(.init(policy: id, step: 1, state: "Saving", event: "Persisted", pending: pending))
        try await expectFailure(.recoveryRequired) { try await blocked.send(.Built) }
        let restored = await blocked.state
        precondition(restored == .Saving)
    }
    await journal.seed(complete)
    try await expectFailure(.stepLimit) { try await machine.send(.Built) }
    let conflict = Journal(conflictAt: 1)
    try await expectFailure(.conflict) { try await Policy.Machine(actions: actions, storage: conflict).send(.BaseMissing) }
    let untouched = await (actions.steps, conflict.saved)
    precondition(untouched.0.isEmpty && untouched.1 == nil)
    await journal.seed(.init(policy: id, step: 2147483647, state: "Full", event: "DownloadFinished", pending: true))
    try await expectFailure(.stepLimit) { try await make().resume() }
    let queued = await journal.saved
    precondition(queued?.event == "BundleFound")
    await journal.seed(nil)
    let first = try await make().send(.BaseMissing)
    precondition(first == .Verifying)
    let second = make()
    _ = try await second.send(.BaseMissing)
    let steps = await actions.steps
    precondition(steps == [2147483647, 1, 2, 3, 4])
    await journal.seed(nil)
    try await expectFailure(.invalidCheckpoint) { try await second.resume() }
}
try await boundaries()
