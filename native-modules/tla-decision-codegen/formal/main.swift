typealias P = DeliveryDecisions
enum Cut: Error { case interrupted }

actor Probe: P.Storage, P.Actions {
    typealias Record = P.Machine.Checkpoint
    let seed: P.State
    let input: P.Event
    let schedule: [Character]
    var log: String
    var saved: Record?
    var machine: P.Machine?
    var pos = 0
    var persisted = false
    var downloaded = false

    init(_ parts: [String]) {
        seed = P.State(rawValue: parts[0])!
        input = P.Event(rawValue: parts[1])!
        schedule = Array(parts[2])
        log = parts[0] + ":" + parts[1]
    }

    func record(_ value: String) async throws {
        log += "/" + value
        let marker = schedule[pos]
        pos += 1
        if marker == "!" { throw Cut.interrupted }
        if marker == "~" { await machine!.cancel() }
    }

    func load() async -> Record? {
        if let r = saved {
            log += "/L\(r.step):\(r.state):\(r.event)"
        } else {
            let state = await machine!.state
            log += "/L0:\(state):\(input)"
        }
        return saved
    }

    func compareAndSet(_ previous: Record?, _ next: Record) async throws -> Bool {
        precondition(previous == saved)
        saved = next
        try await record((next.pending ? "I" : "C") + "\(next.step):\(next.state):\(next.event)")
        return true
    }

    func action(_ name: String, _ step: Int) async throws {
        let state = await machine!.state
        precondition(saved?.pending == true && saved?.step == step && saved?.state == state.rawValue)
        do {
            _ = try await machine!.send(input)
            preconditionFailure()
        } catch P.Machine.Failure.busy {}
        try await record("A\(step):\(name):Busy")
    }

    func onPersistFallback(_ step: Int) async throws -> P.PersistFallbackResult {
        precondition(!persisted)
        persisted = true
        try await action("PersistFallback", step)
        return .Persisted
    }
    func onCheckFallback(_ step: Int) async throws -> P.CheckFallbackResult {
        try await action("CheckFallback", step)
        return persisted ? .Persisted : .WriteFailed
    }
    func onDownloadFull(_ step: Int) async throws -> P.DownloadFullResult {
        precondition(persisted && !downloaded)
        downloaded = true
        try await action("DownloadFull", step)
        return .DownloadFinished
    }
    func onCheckDownload(_ step: Int) async throws -> P.CheckDownloadResult {
        try await action("CheckDownload", step)
        return downloaded ? .BundleFound : .BundleMissing
    }
    func onVerify(_ step: Int) async throws {
        precondition(downloaded || input == .Built)
        try await action("Verify", step)
    }

    func replay() async throws -> String {
        defer { machine = nil }
        for n in 0...schedule.count {
            let m = try P.Machine(actions: self, storage: self, initialState: n == 0 ? seed : .Verifying, maxSteps: 6)
            machine = m
            do {
                let end = try await (n == 0 ? m.send(input) : m.resume())
                let state = await m.state
                precondition(end == state)
                return log + "/D:" + end.rawValue
            } catch Cut.interrupted { log += "!" }
              catch P.Machine.Failure.cancelled { log += "~" }
        }
        preconditionFailure()
    }
}

while let line = readLine() {
    let probe = Probe(line.split(separator: " ").map(String.init))
    print(try await probe.replay())
}
