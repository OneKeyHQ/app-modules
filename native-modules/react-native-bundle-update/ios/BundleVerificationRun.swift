#if os(Linux)
import COpenSSL
#else
import CryptoKit
#endif
import Foundation

final class BundleVerificationRun: @unchecked Sendable {
    static func stagingName(appVersion: String, bundleVersion: String) -> String {
        let identity = Data("\(appVersion)\0\(bundleVersion)".utf8)
#if os(Linux)
        var digestBytes = [UInt8](repeating: 0, count: Int(SHA256_DIGEST_LENGTH))
        identity.withUnsafeBytes { bytes in
            _ = SHA256(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count, &digestBytes)
        }
#else
        let digestBytes = SHA256.hash(data: identity)
#endif
        let digest = digestBytes.map { String(format: "%02x", $0) }.joined()
        let runId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        return "\(digest)-\(runId)"
    }

    private let lock = NSLock()
    private var cancelled = false
    private var published = false
    let completion = BundleRunCompletion()

    var wasCancelledByClear: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }

    func cancel() {
        lock.lock()
        defer { lock.unlock() }
        if !published {
            cancelled = true
        }
    }

    func publish(_ body: () throws -> Void) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !cancelled else { throw CancellationError() }
        try body()
        published = true
    }
}

final class BundleRunCompletion: @unchecked Sendable {
    private let lock = NSLock()
    private var finished = false
    private var waiters: [UUID: CheckedContinuation<Bool, Never>] = [:]

    static func waitForAll(_ runs: [BundleRunCompletion], timeout: TimeInterval) async -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + timeout
        for run in runs {
            let remaining = max(0, deadline - ProcessInfo.processInfo.systemUptime)
            if !(await run.waitForCompletion(timeout: remaining)) { return false }
        }
        return true
    }

    func finish() {
        lock.lock()
        finished = true
        let currentWaiters = Array(waiters.values)
        waiters.removeAll()
        lock.unlock()
        currentWaiters.forEach { $0.resume(returning: true) }
    }

    func waitForCompletion(timeout: TimeInterval) async -> Bool {
        await withCheckedContinuation { continuation in
            let id = UUID()
            lock.lock()
            if finished {
                lock.unlock()
                continuation.resume(returning: true)
                return
            }
            waiters[id] = continuation
            lock.unlock()
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { [weak self] in
                guard let self else { return }
                self.lock.lock()
                let waiter = self.waiters.removeValue(forKey: id)
                self.lock.unlock()
                waiter?.resume(returning: false)
            }
        }
    }
}

func planFallbackBundles(
    _ entries: [[String: String]],
    activeAppVersion: String,
    activeBundleVersion: String,
    previous: [String: String]?
) -> (retained: [[String: String]], evicted: [[String: String]]) {
    func matches(_ entry: [String: String], _ other: [String: String]) -> Bool {
        entry["appVersion"] == other["appVersion"] && entry["bundleVersion"] == other["bundleVersion"]
    }

    let active = ["appVersion": activeAppVersion, "bundleVersion": activeBundleVersion]
    var updated = entries.filter { entry in
        !matches(entry, active) && !(previous.map { matches(entry, $0) } ?? false)
    }
    if let previous, !matches(previous, active) {
        updated.append(previous)
    }
    let retained = Array(updated.suffix(3))
    let evicted = updated.dropLast(retained.count).filter { entry in
        !retained.contains { matches(entry, $0) }
    }
    return (retained, evicted)
}
