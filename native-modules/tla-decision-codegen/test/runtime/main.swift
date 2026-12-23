typealias Policy = DeliveryDecisions

enum Failure: Error { case handler }

actor Actions: Policy.Actions {
    private weak var interrupt: Policy.Machine?
    private(set) var downloads = 0
    private(set) var steps: [Int] = []

    func interruptOnce(_ machine: Policy.Machine) { interrupt = machine }

    func onPersistFallback(_ step: Int) async throws -> Policy.Event? {
        steps.append(step)
        if let machine = interrupt {
            interrupt = nil
            do {
                _ = try await machine.send(.Built)
                preconditionFailure()
            } catch Policy.MachineError.busy {}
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
} catch Policy.MachineError.cancelled {}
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
} catch Policy.MachineError.stepLimit {}
let saved = await limited.state
let beforeResume = await actions.downloads
precondition(saved == .Saving && beforeResume == 1)
let resumed = try await limited.send(.Persisted)
let finalCount = await actions.downloads
precondition(resumed == .Full && finalCount == 2)

actor Journal: Policy.Storage {
    private var saved: Policy.Checkpoint?
    private var writes = 0

    func load() -> Policy.Checkpoint? { saved }
    func compareAndSet(_ previous: Policy.Checkpoint?, _ next: Policy.Checkpoint) throws -> Bool {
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
} catch Policy.MachineError.conflict {}
let uncommitted = await first.state
precondition(uncommitted == .Reconstruct)
do {
    _ = try await restart().resume()
    preconditionFailure()
} catch Policy.MachineError.recoveryRequired {}
do {
    _ = try await restart().resume { pending in
        precondition(pending.step == 1 && pending.effect == .PersistFallback)
        return .completed(.Persisted)
    }
    preconditionFailure()
} catch Failure.handler {}
do {
    _ = try await restart().send(.Built)
    preconditionFailure()
} catch Policy.MachineError.recoveryRequired {}
let continued = try await restart().resume()
let restored = try await restart().resume()
let steps = await durableActions.steps
precondition(continued == .Full && restored == .Full && steps == [1, 2])
