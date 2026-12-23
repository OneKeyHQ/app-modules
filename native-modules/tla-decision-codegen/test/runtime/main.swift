typealias Policy = DeliveryDecisions

enum Failure: Error { case handler }

actor Actions: Policy.Actions {
    private weak var interrupt: Policy.Machine?
    private(set) var downloads = 0
    private(set) var steps: [Int] = []

    func interruptOnce(_ machine: Policy.Machine) { interrupt = machine }

    private var checks = 0
    func onCheckFallback(_ step: Int) async -> Policy.Event? {
        precondition(step == 1 && steps == [1])
        checks += 1
        return checks == 1 ? nil : .Persisted
    }
    func onCheckDownload(_ step: Int) async -> Policy.Event? { preconditionFailure() }

    func onPersistFallback(_ step: Int) async throws -> Policy.Event? {
        steps.append(step)
        if let machine = interrupt {
            interrupt = nil
            do {
                _ = try await machine.send(.Built)
                preconditionFailure()
            } catch Policy.Machine.Failure.busy {}
            await machine.cancel()
        }
        return .Persisted
    }

    func onDownloadFull(_ step: Int) async -> Policy.Event? {
        steps.append(step)
        downloads += 1
        return nil
    }

    func onVerify(_ step: Int) async throws -> Policy.Event? { throw Failure.handler }
}

let actions = Actions()
let machine = Policy.Machine(actions: actions)
await actions.interruptOnce(machine)
do {
    _ = try await machine.send(.BaseMissing)
    preconditionFailure()
} catch Policy.Machine.Failure.cancelled {}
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
precondition(completed == .Full && repeated == .Full && count == 1)

let limited = Policy.Machine(actions: actions, maxSteps: 1)
do {
    _ = try await limited.send(.BaseMissing)
    preconditionFailure()
} catch Policy.Machine.Failure.stepLimit {}
let saved = await limited.state
let beforeResume = await actions.downloads
precondition(saved == .Saving && beforeResume == 1)
let resumed = try await limited.send(.Persisted)
let finalCount = await actions.downloads
precondition(resumed == .Full && finalCount == 2)

actor Journal: Policy.Storage {
    private var saved: Policy.Machine.Checkpoint?
    private var writes = 0

    func load() -> Policy.Machine.Checkpoint? { saved }
    func compareAndSet(_ previous: Policy.Machine.Checkpoint?, _ next: Policy.Machine.Checkpoint) throws -> Bool {
        precondition(previous == saved)
        writes += 1
        if writes == 2 { return false }
        saved = next
        if writes == 3 { throw Failure.handler }
        return true
    }
}

let journal = Journal()
let durableActions = Actions()
func restart() -> Policy.Machine {
    Policy.Machine(actions: durableActions, storage: journal)
}
let first = restart()
do {
    _ = try await first.send(.BaseMissing)
    preconditionFailure()
} catch Policy.Machine.Failure.conflict {}
let uncommitted = await first.state
precondition(uncommitted == .Reconstruct)
do {
    _ = try await restart().resume()
    preconditionFailure()
} catch Policy.Machine.Failure.recoveryRequired {}
do {
    _ = try await restart().resume()
    preconditionFailure()
} catch Failure.handler {}
do {
    _ = try await restart().send(.Built)
    preconditionFailure()
} catch Policy.Machine.Failure.recoveryRequired {}
let continued = try await restart().resume()
let restored = try await restart().resume()
let steps = await durableActions.steps
precondition(continued == .Full && restored == .Full && steps == [1, 2])

let terminal = try await Task {
    let end = try await Policy.Machine(actions: Actions()).send(.SignatureRejected)
    precondition(Task.isCancelled)
    return end
}.value
precondition(terminal == .Stopped)
