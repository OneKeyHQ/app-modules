import CoreFoundation
#if os(Linux)
import Glibc
#else
import Darwin
#endif
import Foundation

enum BundleDiffReconstructionError: Error, Equatable {
    case securityRejected(String)
    case integrityFailed(String)
    case fallbackRequired(String)
}

final class BundleDiffPerfTelemetry {
    struct ResourceSample {
        let cpuUserMs: Double
        let cpuSysMs: Double
        let rssPeakKb: Int64
        let rssEndKb: Int64
    }

    private let lock = NSLock()
    let startMonotonicNs: UInt64
    private let startResources: ResourceSample

    private var gpgNs: UInt64 = 0
    private var zipVerifyNs: UInt64 = 0
    private var unzipNs: UInt64 = 0
    private var manifestNs: UInt64 = 0
    private var changedNs: UInt64 = 0
    private var reuseNs: UInt64 = 0
    private var patchNs: UInt64 = 0
    private var bspatchNs: UInt64 = 0
    private var digestNs: UInt64 = 0
    private var copyNs: UInt64 = 0
    private var cleanupNs: UInt64 = 0
    private var finalVerifyNs: UInt64 = 0
    private var promoteNs: UInt64 = 0

    private var changedCount: Int = 0
    private var reusedCount: Int = 0
    private var patchedCount: Int = 0
    private var reuseHitHistory: Int = 0
    private var reuseHitBuiltin: Int = 0
    private var reuseHitHintFirst: Int = 0
    private var patchBaseHitHistory: Int = 0
    private var patchBaseHitBuiltin: Int = 0
    private var digestCalls: Int = 0
    private var changedBytes: UInt64 = 0
    private var reusedBytes: UInt64 = 0
    private var patchedBytes: UInt64 = 0
    private var workers: Int = 1
    private var candidateDirs: Int = 0

    init() {
        self.startMonotonicNs = Self.nowNs()
        self.startResources = Self.sampleResources()
    }

    static func nowNs() -> UInt64 {
        DispatchTime.now().uptimeNanoseconds
    }

    static func sampleResources() -> ResourceSample {
        var usage = rusage()
        var cpuUserMs: Double = -1
        var cpuSysMs: Double = -1
        var rssPeakKb: Int64 = -1
        #if os(Linux)
        let rusageWho = __rusage_who_t(RUSAGE_SELF.rawValue)
        #else
        let rusageWho = RUSAGE_SELF
        #endif
        if getrusage(rusageWho, &usage) == 0 {
            cpuUserMs = Double(usage.ru_utime.tv_sec) * 1000.0 + Double(usage.ru_utime.tv_usec) / 1000.0
            cpuSysMs = Double(usage.ru_stime.tv_sec) * 1000.0 + Double(usage.ru_stime.tv_usec) / 1000.0
            #if os(Linux)
            rssPeakKb = Int64(usage.ru_maxrss)
            #else
            rssPeakKb = Int64(usage.ru_maxrss / 1024)
            #endif
        }
        var rssEndKb: Int64 = -1
        #if !os(Linux)
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let kr: kern_return_t = withUnsafeMutablePointer(to: &info) { ptr in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), intPtr, &count)
            }
        }
        if kr == KERN_SUCCESS {
            rssEndKb = Int64(info.resident_size / 1024)
        }
        #endif
        return ResourceSample(cpuUserMs: cpuUserMs, cpuSysMs: cpuSysMs, rssPeakKb: rssPeakKb, rssEndKb: rssEndKb)
    }

    func addGpg(since startNs: UInt64) { lock.lock(); gpgNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addZipVerify(since startNs: UInt64) { lock.lock(); zipVerifyNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addUnzip(since startNs: UInt64) { lock.lock(); unzipNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addManifest(since startNs: UInt64) { lock.lock(); manifestNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addChanged(since startNs: UInt64) { lock.lock(); changedNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addReuse(since startNs: UInt64) { lock.lock(); reuseNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addPatch(since startNs: UInt64) { lock.lock(); patchNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addBsPatch(since startNs: UInt64) { lock.lock(); bspatchNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addDigest(since startNs: UInt64) { lock.lock(); digestNs &+= Self.nowNs() &- startNs; digestCalls += 1; lock.unlock() }
    func addCopy(since startNs: UInt64) { lock.lock(); copyNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addCleanup(since startNs: UInt64) { lock.lock(); cleanupNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addFinalVerify(since startNs: UInt64) { lock.lock(); finalVerifyNs &+= Self.nowNs() &- startNs; lock.unlock() }
    func addPromote(since startNs: UInt64) { lock.lock(); promoteNs &+= Self.nowNs() &- startNs; lock.unlock() }

    func setPlan(changed: Int, reused: Int, patched: Int, workers: Int, candidateDirs: Int) {
        lock.lock()
        self.changedCount = changed
        self.reusedCount = reused
        self.patchedCount = patched
        self.workers = workers
        self.candidateDirs = candidateDirs
        lock.unlock()
    }

    func recordChangedBytes(_ bytes: UInt64) { lock.lock(); changedBytes &+= bytes; lock.unlock() }
    func recordReuseHit(fromBuiltin: Bool, bytes: UInt64, hintFirst: Bool = false) {
        lock.lock()
        if fromBuiltin { reuseHitBuiltin += 1 } else { reuseHitHistory += 1 }
        if hintFirst { reuseHitHintFirst += 1 }
        reusedBytes &+= bytes
        lock.unlock()
    }
    func recordPatchBaseHit(fromBuiltin: Bool) {
        lock.lock()
        if fromBuiltin { patchBaseHitBuiltin += 1 } else { patchBaseHitHistory += 1 }
        lock.unlock()
    }
    func recordPatchedBytes(_ bytes: UInt64) { lock.lock(); patchedBytes &+= bytes; lock.unlock() }

    private static func nsToMs(_ ns: UInt64) -> Double {
        (Double(ns) / 100_000.0).rounded() / 10.0
    }

    private static func round1(_ val: Double) -> Double {
        (val * 10.0).rounded() / 10.0
    }

    func formatLogLine(
        platform: String,
        appVersion: String,
        bundleVersion: String,
        outcome: String,
        fallback: Bool,
        errorCode: String = "none"
    ) -> String {
        let totalNs = Self.nowNs() &- startMonotonicNs
        let endRes = Self.sampleResources()
        let cpuUserDelta = (startResources.cpuUserMs >= 0 && endRes.cpuUserMs >= 0)
            ? max(0.0, endRes.cpuUserMs - startResources.cpuUserMs) : -1.0
        let cpuSysDelta = (startResources.cpuSysMs >= 0 && endRes.cpuSysMs >= 0)
            ? max(0.0, endRes.cpuSysMs - startResources.cpuSysMs) : -1.0

        lock.lock()
        let payload: [String: Any] = [
            "platform": platform,
            "appVersion": appVersion,
            "bundleVersion": bundleVersion,
            "outcome": outcome,
            "fallback": fallback,
            "errorCode": errorCode,
            "workers": workers,
            "candidateDirs": candidateDirs,
            "totalMs": Self.nsToMs(totalNs),
            "gpgMs": Self.nsToMs(gpgNs),
            "zipVerifyMs": Self.nsToMs(zipVerifyNs),
            "unzipMs": Self.nsToMs(unzipNs),
            "manifestMs": Self.nsToMs(manifestNs),
            "changedMs": Self.nsToMs(changedNs),
            "reuseMs": Self.nsToMs(reuseNs),
            "patchMs": Self.nsToMs(patchNs),
            "bspatchMs": Self.nsToMs(bspatchNs),
            "digestMs": Self.nsToMs(digestNs),
            "copyMs": Self.nsToMs(copyNs),
            "cleanupMs": Self.nsToMs(cleanupNs),
            "finalVerifyMs": Self.nsToMs(finalVerifyNs),
            "promoteMs": Self.nsToMs(promoteNs),
            "counts": [
                "changed": changedCount,
                "reused": reusedCount,
                "patched": patchedCount,
                "reuseHitHistory": reuseHitHistory,
                "reuseHitBuiltin": reuseHitBuiltin,
                "reuseHitHintFirst": reuseHitHintFirst,
                "patchBaseHitHistory": patchBaseHitHistory,
                "patchBaseHitBuiltin": patchBaseHitBuiltin,
                "digestCalls": digestCalls,
                "changedBytes": changedBytes,
                "reusedBytes": reusedBytes,
                "patchedBytes": patchedBytes,
            ] as [String: Any],
            "resources": [
                "cpuUserMs": cpuUserDelta >= 0 ? Self.round1(cpuUserDelta) : -1,
                "cpuSysMs": cpuSysDelta >= 0 ? Self.round1(cpuSysDelta) : -1,
                "rssPeakKb": endRes.rssPeakKb,
                "rssEndKb": endRes.rssEndKb,
            ] as [String: Any],
        ]
        lock.unlock()

        let options: JSONSerialization.WritingOptions = [.sortedKeys]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: options),
           let json = String(data: data, encoding: .utf8) {
            return "[ota-diff-perf] \(json)"
        }
        return "[ota-diff-perf] {\"platform\":\"\(platform)\",\"outcome\":\"\(outcome)\",\"fallback\":\(fallback),\"totalMs\":\(Self.nsToMs(totalNs))}"
    }
}

struct BundlePatchedFileEntry: Equatable {
    let hash: String
    let basePath: String
    let baseSha256: String
    let baseSize: Int
    let baseSourcePaths: [String]
    let patchPath: String
    let patchSha256: String
    let patchSize: Int
    let targetSize: Int
}

struct BundleDiffManifest: Equatable {
    let schemaVersion: Int
    let patchAlgorithm: String
    let appType: String
    let appVersion: String
    let baseAppVersion: String
    let baseMetadataSha256: String
    let targetBundleVersion: String
    let targetMetadataSha256: String
    let hashAlgorithm: String
    let changedFiles: [String: String]
    let reusedFiles: [String: String]
    let reuseSources: [String: [String]]
    let patchedFiles: [String: BundlePatchedFileEntry]
    let deletedFiles: [String]
}

enum BundleDiffReconstruction {
    static let expectedSchemaVersion = 1
    static let expectedPatchAlgorithm = BundleBsPatch.patchAlgorithm
    static let expectedHashAlgorithm = "sha256"
    static let maxBundleEntries = 4096
    static let maxBundleUncompressedBytes: UInt64 = 512 * 1024 * 1024
    static let maxControlJsonBytes: UInt64 = 16 * 1024 * 1024
    static let maxSourcePathHints = 16
    static let patchesDirName = ".patches"
    static let stagingRootDirName = ".diff-staging"
    static let diffDownloadDirName = ".diff"
    static let diffZipExtension = ".diff.zip"
    static let diffMetaExtension = ".diff.zip.meta.json"

    // Shared by all native module instances in this process.
    private static let stagingLock = NSLock()
    private static var liveStagingDirectories = Set<String>()

    static func retainStagingDirectory(_ path: String) {
        stagingLock.lock()
        defer { stagingLock.unlock() }
        liveStagingDirectories.insert(path)
    }

    static func releaseStagingDirectory(_ path: String) {
        stagingLock.lock()
        defer { stagingLock.unlock() }
        try? FileManager.default.removeItem(atPath: path)
        liveStagingDirectories.remove(path)
    }

    static func sweepStagingDirectory(_ root: String) {
        stagingLock.lock()
        defer { stagingLock.unlock() }
        let fm = FileManager.default
        guard let attributes = try? fm.attributesOfItem(atPath: root),
              attributes[.type] as? FileAttributeType == .typeDirectory,
              let entries = try? fm.contentsOfDirectory(atPath: root) else { return }
        for entry in entries {
            let path = (root as NSString).appendingPathComponent(entry)
            if !liveStagingDirectories.contains(path) {
                try? fm.removeItem(atPath: path)
            }
        }
    }

    static func pruneStaleDownloads(in root: String, currentAppVersion: String, protectedStems: Set<String>) {
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        let rootFD = open(root, flags)
        guard rootFD >= 0 else { return }
        let diffFD = openat(rootFD, diffDownloadDirName, flags)
        let currentPrefix = "\(currentAppVersion)-"
        pruneDownloadDirectory(rootFD, isDiff: false, currentPrefix: currentPrefix, protectedStems: protectedStems)
        pruneDownloadDirectory(diffFD, isDiff: true, currentPrefix: currentPrefix, protectedStems: protectedStems)
    }

    private static func pruneDownloadDirectory(
        _ fd: Int32, isDiff: Bool, currentPrefix: String, protectedStems: Set<String>
    ) {
        guard fd >= 0 else { return }
        guard let directory = fdopendir(fd) else {
            close(fd)
            return
        }
        defer { closedir(directory) }

#if os(Linux)
        let fileTypeMask = mode_t(Glibc.S_IFMT)
        let regularFileType = mode_t(Glibc.S_IFREG)
#else
        let fileTypeMask = mode_t(Darwin.S_IFMT)
        let regularFileType = mode_t(Darwin.S_IFREG)
#endif

        // Inspect and unlink relative to the opened directory even if its path is replaced.
        while let entry = readdir(directory) {
            let name = withUnsafeBytes(of: &entry.pointee.d_name) {
                String(bytes: $0.prefix(while: { $0 != 0 }), encoding: .utf8)
            }
            guard let name,
                  let stem = managedDownloadStem(name, isDiff: isDiff),
                  !stem.hasPrefix(currentPrefix),
                  !protectedStems.contains(stem) else { continue }
            var attributes = stat()
            guard fstatat(fd, name, &attributes, AT_SYMLINK_NOFOLLOW) == 0,
                  attributes.st_mode & fileTypeMask == regularFileType else { continue }
            _ = unlinkat(fd, name, 0)
        }
    }

    private static func managedDownloadStem(_ name: String, isDiff: Bool) -> String? {
        let archiveExtension = isDiff ? diffZipExtension : ".zip"
        let suffix = [".resume", ".partial", ".progress"].first { name.hasSuffix($0) }
        let archive: Substring
        if isDiff && name.hasSuffix(diffMetaExtension) {
            archive = name.dropLast(".meta.json".count)
        } else if let suffix {
            archive = name.dropLast(suffix.count)
        } else if let segment = name.range(of: #"\.seg(0|[1-9][0-9]*)\z"#, options: .regularExpression) {
            archive = name[..<segment.lowerBound]
        } else {
            archive = name[...]
        }
        guard archive.hasSuffix(archiveExtension) else { return nil }
        let stem = String(archive.dropLast(archiveExtension.count))
        guard let prefix = stem.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+-"#, options: .regularExpression),
              isSafeVersionComponent(String(stem[prefix.upperBound...])) else { return nil }
        return stem
    }

    struct DiffArchiveDescriptor: Equatable {
        let appVersion: String
        let bundleVersion: String
        let downloadUrl: String
        let fileSize: Double
        let sha256: String
        let diffSha256: String
        let signature: String?
        let fallbackRequired: Bool

        init(
            appVersion: String,
            bundleVersion: String,
            downloadUrl: String,
            fileSize: Double,
            sha256: String,
            diffSha256: String,
            signature: String?,
            fallbackRequired: Bool = false
        ) {
            self.appVersion = appVersion
            self.bundleVersion = bundleVersion
            self.downloadUrl = downloadUrl
            self.fileSize = fileSize
            self.sha256 = sha256
            self.diffSha256 = diffSha256
            self.signature = signature
            self.fallbackRequired = fallbackRequired
        }
    }

    static func isRetryableDiffDownloadError(code: String, httpStatus: Int? = nil) -> Bool {
        switch code {
        case "NETWORK_ERROR", "TIMEOUT":
            return true
        case "HTTP_ERROR":
            return isRetryableHTTPStatus(httpStatus)
        default:
            return false
        }
    }

    static func isRetryableHTTPStatus(_ status: Int?) -> Bool {
        switch status {
        case 408, 416, 429:
            return true
        case 501, 505:
            return false
        case let status?:
            return (500...599).contains(status)
        case nil:
            return false
        }
    }

    struct SingleStreamResumeSnapshot {
        private(set) var rejected = false

        mutating func invalidateIfRejected(httpStatus: Int?, archivePath: String) throws -> Bool {
            guard httpStatus == 416 else { return false }
            rejected = true
            let resumePath = "\(archivePath).resume"
            let files = FileManager.default
            if files.fileExists(atPath: resumePath) {
                try files.removeItem(atPath: resumePath)
            }
            return true
        }
    }

    static func shouldContinueAfterRangeError(
        code: String,
        httpStatus: Int?,
        rangeIsTransient: Bool,
        hasRetryBudget: Bool,
        isProtectedDataDeferred: Bool = false
    ) -> Bool {
        if isProtectedDataDeferred { return false }
        guard isRetryableDiffDownloadError(code: code, httpStatus: httpStatus) else { return false }
        return code != "HTTP_ERROR" || (rangeIsTransient && hasRetryBudget)
    }

    static func rangeTaskId(bundleKey: String, isDiff: Bool) -> String {
        return isDiff ? "diff:\(bundleKey)" : "full:\(bundleKey)"
    }

    static func rangeTaskId(forFilePath filePath: String) -> String {
        let url = URL(fileURLWithPath: filePath)
        let fileName = url.lastPathComponent
        let parentName = url.deletingLastPathComponent().lastPathComponent
        if parentName == diffDownloadDirName && fileName.hasSuffix(diffZipExtension) {
            let bundleKey = String(fileName.dropLast(diffZipExtension.count))
            return rangeTaskId(bundleKey: bundleKey, isDiff: true)
        }
        if fileName.hasSuffix(".zip") {
            let bundleKey = String(fileName.dropLast(4))
            return rangeTaskId(bundleKey: bundleKey, isDiff: false)
        }
        return rangeTaskId(bundleKey: url.deletingPathExtension().lastPathComponent, isDiff: false)
    }

    static func descriptorPreservingVerifiedSignature(
        newDescriptor: DiffArchiveDescriptor,
        existingDescriptor: DiffArchiveDescriptor?
    ) -> DiffArchiveDescriptor {
        guard let existing = existingDescriptor,
              existing.appVersion == newDescriptor.appVersion,
              existing.bundleVersion == newDescriptor.bundleVersion,
              constantTimeEqualHex(existing.sha256, newDescriptor.sha256),
              constantTimeEqualHex(existing.diffSha256, newDescriptor.diffSha256) else {
            return newDescriptor
        }
        let mergedSignature: String?
        if let newSig = newDescriptor.signature, !newSig.isEmpty {
            mergedSignature = newSig
        } else if let oldSig = existing.signature, !oldSig.isEmpty {
            mergedSignature = oldSig
        } else {
            mergedSignature = nil
        }
        return DiffArchiveDescriptor(
            appVersion: newDescriptor.appVersion,
            bundleVersion: newDescriptor.bundleVersion,
            downloadUrl: newDescriptor.downloadUrl,
            fileSize: newDescriptor.fileSize > 0 ? newDescriptor.fileSize : existing.fileSize,
            sha256: newDescriptor.sha256,
            diffSha256: newDescriptor.diffSha256,
            signature: mergedSignature,
            fallbackRequired: newDescriptor.fallbackRequired || existing.fallbackRequired
        )
    }

    static func isHex64(_ value: String?) -> Bool {
        guard let value = value, value.count == 64 else { return false }
        return value.unicodeScalars.allSatisfy {
            ($0 >= "0" && $0 <= "9") || ($0 >= "a" && $0 <= "f") || ($0 >= "A" && $0 <= "F")
        }
    }

    static func normalizeSha256(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              isHex64(trimmed) else {
            return nil
        }
        return trimmed.lowercased()
    }

    static func isSafeVersionComponent(_ version: String) -> Bool {
        let allowedChars = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: ".-_"))
        guard !version.isEmpty,
              !version.hasPrefix("."),
              !version.hasSuffix("."),
              version.unicodeScalars.allSatisfy({ allowedChars.contains($0) }) else {
            return false
        }
        return true
    }

    @discardableResult
    static func writeDescriptor(_ descriptor: DiffArchiveDescriptor, toPath path: String) -> Bool {
        let fm = FileManager.default
        let parentDir = (path as NSString).deletingLastPathComponent
        if !parentDir.isEmpty && !fm.fileExists(atPath: parentDir) {
            try? fm.createDirectory(atPath: parentDir, withIntermediateDirectories: true)
        }
        var dict: [String: Any] = [
            "appVersion": descriptor.appVersion,
            "bundleVersion": descriptor.bundleVersion,
            "downloadUrl": descriptor.downloadUrl,
            "fileSize": descriptor.fileSize,
            "sha256": descriptor.sha256.lowercased(),
            "diffSha256": descriptor.diffSha256.lowercased(),
            "fallbackRequired": descriptor.fallbackRequired,
        ]
        if let sig = descriptor.signature, !sig.isEmpty {
            dict["signature"] = sig
        }
        do {
            let data = try JSONSerialization.data(withJSONObject: dict)
            try data.write(to: URL(fileURLWithPath: path), options: .atomic)
            return true
        } catch {
            return false
        }
    }

    static func readDescriptor(
        fromPath path: String,
        expectedAppVersion: String,
        expectedBundleVersion: String
    ) -> DiffArchiveDescriptor? {
        let fm = FileManager.default
        guard fm.fileExists(atPath: path),
              let attrs = try? fm.attributesOfItem(atPath: path),
              attrs[.type] as? FileAttributeType == .typeRegular,
              let fileSize = attrs[.size] as? UInt64,
              fileSize <= 256 * 1024,
              let data = fm.contents(atPath: path),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        guard let appVersion = obj["appVersion"] as? String,
              let bundleVersion = obj["bundleVersion"] as? String,
              appVersion == expectedAppVersion,
              bundleVersion == expectedBundleVersion,
              let downloadUrl = obj["downloadUrl"] as? String,
              downloadUrl.hasPrefix("https://"),
              let sha256 = normalizeSha256(obj["sha256"] as? String),
              let diffSha256 = normalizeSha256(obj["diffSha256"] as? String) else {
            return nil
        }
        let sizeNum = (obj["fileSize"] as? NSNumber)?.doubleValue ?? 0
        let signature = obj["signature"] as? String
        let fallbackRequired = (obj["fallbackRequired"] as? Bool) ?? false
        return DiffArchiveDescriptor(
            appVersion: appVersion,
            bundleVersion: bundleVersion,
            downloadUrl: downloadUrl,
            fileSize: sizeNum,
            sha256: sha256,
            diffSha256: diffSha256,
            signature: (signature?.isEmpty == false) ? signature : nil,
            fallbackRequired: fallbackRequired
        )
    }

    struct ReleaseIdentity: Hashable {
        let appVersion: String
        let bundleVersion: String
    }

    static func targetMetadataSizeIfPresent(_ targetPath: String) throws -> UInt64? {
        let fm = FileManager.default
        let targetAttributes: [FileAttributeKey: Any]
        do {
            targetAttributes = try fm.attributesOfItem(atPath: targetPath)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return nil
        }
        guard targetAttributes[.type] as? FileAttributeType == .typeDirectory else {
            throw BundleDiffReconstructionError.integrityFailed("bundle target is not a directory")
        }
        let metadataPath = (targetPath as NSString).appendingPathComponent("metadata.json")
        guard let attributes = try? fm.attributesOfItem(atPath: metadataPath),
              attributes[.type] as? FileAttributeType == .typeRegular,
              let size = attributes[.size] as? UInt64 else {
            throw BundleDiffReconstructionError.integrityFailed("bundle target has no regular metadata control file")
        }
        return size
    }

    struct VerifiedDiffRecord {
        let fullSha256: String
        let diffSha256: String
        let metadataSha256: String
    }

    static func matchesDownloadRecord(
        suppliedFullSha256: String,
        suppliedDiffSha256: String?,
        descriptor: DiffArchiveDescriptor
    ) -> Bool {
        guard !descriptor.fallbackRequired,
              let normalizedFull = normalizeSha256(suppliedFullSha256),
              constantTimeEqualHex(descriptor.sha256, normalizedFull) else { return false }
        guard let suppliedDiffSha256 else { return true }
        guard let normalizedDiff = normalizeSha256(suppliedDiffSha256) else { return false }
        return constantTimeEqualHex(descriptor.diffSha256, normalizedDiff)
    }

    static func resolveExpectedDiffSha256ForPackageVerify(
        suppliedFullSha256: String,
        suppliedDiffSha256: String?,
        descriptor: DiffArchiveDescriptor?
    ) -> String? {
        guard let descriptor, matchesDownloadRecord(
            suppliedFullSha256: suppliedFullSha256,
            suppliedDiffSha256: suppliedDiffSha256,
            descriptor: descriptor
        ) else { return nil }
        return descriptor.diffSha256
    }

    static func resolveTrustedMetadataSha256ForPackageVerify(
        suppliedFullSha256: String,
        suppliedDiffSha256: String? = nil,
        suppliedSignature: String?,
        inMemoryVerified: VerifiedDiffRecord?,
        descriptor: DiffArchiveDescriptor?,
        persistedAscSignature: String?,
        verifySignatureAndExtractMetadataSha256: (String) -> String?
    ) -> String? {
        guard let normalizedFull = normalizeSha256(suppliedFullSha256) else { return nil }
        if let descriptor, !matchesDownloadRecord(
            suppliedFullSha256: normalizedFull,
            suppliedDiffSha256: suppliedDiffSha256,
            descriptor: descriptor
        ) { return nil }

        if let inMemoryVerified,
           constantTimeEqualHex(inMemoryVerified.fullSha256, normalizedFull) {
            let expectedDiff = suppliedDiffSha256 ?? descriptor?.diffSha256
            if expectedDiff == nil || normalizeSha256(expectedDiff) == inMemoryVerified.diffSha256 {
                return normalizeSha256(inMemoryVerified.metadataSha256)
            }
        }

        guard let descriptor else { return nil }
        for signature in [suppliedSignature, descriptor.signature, persistedAscSignature] {
            guard let signature, !signature.isEmpty else { continue }
            if let extracted = normalizeSha256(verifySignatureAndExtractMetadataSha256(signature)) {
                return extracted
            }
        }
        return nil
    }

    static func resolveFallbackDownloadParams(
        expectedFullSha256: String,
        expectedDiffSha256: String?,
        explicitDownloadUrl: String?,
        explicitFileSize: Double?,
        inMemoryFullParams: (downloadUrl: String, fileSize: Double, sha256: String)?,
        descriptor: DiffArchiveDescriptor?
    ) -> (downloadUrl: String, fileSize: Double)? {
        guard let normFull = normalizeSha256(expectedFullSha256) else {
            return nil
        }
        let normDiff: String?
        if let rawDiff = expectedDiffSha256, !rawDiff.isEmpty {
            guard let validDiff = normalizeSha256(rawDiff) else { return nil }
            normDiff = validDiff
        } else {
            normDiff = nil
        }
        if let url = explicitDownloadUrl, url.hasPrefix("https://") {
            return (downloadUrl: url, fileSize: explicitFileSize ?? 0)
        }
        if let inMem = inMemoryFullParams,
           inMem.downloadUrl.hasPrefix("https://"),
           constantTimeEqualHex(inMem.sha256, normFull) {
            return (downloadUrl: inMem.downloadUrl, fileSize: inMem.fileSize)
        }
        if let desc = descriptor,
           desc.downloadUrl.hasPrefix("https://"),
           constantTimeEqualHex(desc.sha256, normFull),
           (desc.fallbackRequired || normDiff == nil || constantTimeEqualHex(desc.diffSha256, normDiff!)) {
            return (downloadUrl: desc.downloadUrl, fileSize: desc.fileSize)
        }
        return nil
    }

    static func isUsableDiffParams(
        diffDownloadUrl: String?,
        diffSha256: String?,
        diffSignature: String?,
        isFallbackMarked: Bool
    ) -> Bool {
        guard !isFallbackMarked else { return false }
        guard let urlStr = diffDownloadUrl, !urlStr.isEmpty,
              urlStr.hasPrefix("https://"),
              let url = URL(string: urlStr),
              url.scheme?.lowercased() == "https",
              url.host?.isEmpty == false else {
            return false
        }
        guard isHex64(diffSha256) else { return false }
        guard let sig = diffSignature, !sig.isEmpty else { return false }
        return true
    }

    static let reservedControlNames: [String] = [
        "metadata.json",
        "diff-manifest.json",
        patchesDirName,
    ]

    static let allowedBuiltinSourceExactNames: Set<String> = [
        "main.jsbundle",
        "main.jsbundle.hbc",
        "common.bundle",
        "background.bundle",
        "module-id-map.json",
    ]

    static let allowedBuiltinSourcePrefixes: [String] = [
        "assets/",
        "web-embed/",
        "segments/",
        "segments-background/",
    ]

    static func builtinLookupPaths(for relativePath: String, hints: [String]) -> [String] {
        var result = hints.filter(isAllowedBuiltinSourcePath)
        for path in builtinCandidateRelativePaths(for: relativePath) {
            let derivedAsset = relativePath.hasPrefix("assets/") &&
                (path.hasPrefix("packages/") || path.hasPrefix("node_modules/"))
            if (derivedAsset || isAllowedBuiltinSourcePath(path)) && !result.contains(path) {
                result.append(path)
            }
        }
        return result
    }

    static func isAllowedBuiltinSourcePath(_ relPath: String) -> Bool {
        guard isSafeSourceHintPath(relPath) else { return false }
        if allowedBuiltinSourceExactNames.contains(relPath) {
            return true
        }
        return allowedBuiltinSourcePrefixes.contains { relPath.hasPrefix($0) }
    }

    static func isSafeRelativeBundlePath(_ relPath: String) -> Bool {
        if relPath.isEmpty || relPath.hasPrefix("/") || relPath.contains("\\") || relPath.contains("\0") {
            return false
        }
        let components = relPath.split(separator: "/", omittingEmptySubsequences: false)
        if components.isEmpty { return false }
        let firstLower = components[0].lowercased()
        if firstLower == "metadata.json" ||
           firstLower == "diff-manifest.json" ||
           firstLower == patchesDirName {
            return false
        }
        for component in components {
            if component.isEmpty || component == "." || component == ".." {
                return false
            }
        }
        return true
    }

    static func isSafeSourceHintPath(_ relPath: String) -> Bool {
        if relPath.isEmpty || relPath.hasPrefix("/") || relPath.contains("\\") || relPath.contains("\0") {
            return false
        }
        let components = relPath.split(separator: "/", omittingEmptySubsequences: false)
        if components.isEmpty { return false }
        for component in components {
            if component.isEmpty || component == "." || component == ".." {
                return false
            }
        }
        return true
    }

    static func isSafePatchRelativePath(_ relPath: String) -> Bool {
        guard relPath.hasPrefix("\(patchesDirName)/"),
              !relPath.contains("\\"),
              !relPath.contains("\0") else {
            return false
        }
        let components = relPath.split(separator: "/", omittingEmptySubsequences: false)
        guard components.count >= 2, components[0] == Substring(patchesDirName) else {
            return false
        }
        for component in components {
            if component.isEmpty || component == "." || component == ".." {
                return false
            }
        }
        return true
    }

    static func constantTimeEqualHex(_ a: String, _ b: String) -> Bool {
        let lhs = Array(a.lowercased().utf8)
        let rhs = Array(b.lowercased().utf8)
        guard lhs.count == rhs.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<lhs.count {
            diff |= lhs[i] ^ rhs[i]
        }
        return diff == 0
    }

    /// Maps an OTA metadata.json key to ordered built-in iOS Bundle.main candidate relative paths:
    /// 1. `main.jsbundle.hbc` -> `["main.jsbundle.hbc", "main.jsbundle"]` (Xcode renames HBC entry to main.jsbundle)
    /// 2. `assets/assets/<subpath>` -> `["assets/assets/<subpath>", "assets/<subpath>"]` (dist/assets moves assets/ dir, while standard RN bundle outputs single assets/<subpath>)
    /// 3. `assets/<subpath>` -> `["assets/<subpath>", "assets/assets/<subpath>", "<subpath>"]`
    /// 4. `web-embed/<subpath>` -> `["web-embed/<subpath>"]` (Xcode folder reference `OneKeyWallet/web-embed` in Bundle.main)
    static func builtinCandidateRelativePaths(for relativePath: String) -> [String] {
        guard isSafeRelativeBundlePath(relativePath) else { return [] }
        if relativePath == "main.jsbundle.hbc" {
            return ["main.jsbundle.hbc", "main.jsbundle"]
        }
        if relativePath.hasPrefix("assets/assets/") {
            let strippedOne = String(relativePath.dropFirst("assets/".count))
            let strippedTwo = String(relativePath.dropFirst("assets/assets/".count))
            var result = [relativePath]
            if isSafeRelativeBundlePath(strippedOne) { result.append(strippedOne) }
            if isSafeRelativeBundlePath(strippedTwo) { result.append(strippedTwo) }
            return result
        }
        if relativePath.hasPrefix("assets/") {
            let nested = "assets/" + relativePath
            let stripped = String(relativePath.dropFirst("assets/".count))
            var result = [relativePath]
            if isSafeRelativeBundlePath(nested) { result.append(nested) }
            if isSafeRelativeBundlePath(stripped) { result.append(stripped) }
            return result
        }
        return [relativePath]
    }

    static func parseAndValidateManifest(
        jsonData: Data,
        expectedAppType: String,
        expectedAppVersion: String,
        expectedBundleVersion: String
    ) throws -> BundleDiffManifest {
        let rawObj: Any
        do {
            rawObj = try JSONSerialization.jsonObject(with: jsonData)
        } catch {
            throw BundleDiffReconstructionError.fallbackRequired("diff-manifest.json is not valid JSON")
        }
        guard let dict = rawObj as? [String: Any] else {
            throw BundleDiffReconstructionError.fallbackRequired("diff-manifest.json root is not an object")
        }

        guard let schemaNum = dict["schemaVersion"] as? NSNumber,
              CFGetTypeID(schemaNum) != CFBooleanGetTypeID(),
              schemaNum.intValue == expectedSchemaVersion,
              schemaNum.doubleValue == Double(expectedSchemaVersion) else {
            throw BundleDiffReconstructionError.fallbackRequired("unsupported diff-manifest schemaVersion")
        }

        guard let patchAlgorithm = dict["patchAlgorithm"] as? String,
              patchAlgorithm == expectedPatchAlgorithm else {
            throw BundleDiffReconstructionError.fallbackRequired("unsupported diff-manifest patchAlgorithm")
        }

        guard let appType = dict["appType"] as? String, appType == expectedAppType else {
            throw BundleDiffReconstructionError.integrityFailed("diff-manifest appType mismatch")
        }
        guard let appVersion = dict["appVersion"] as? String, appVersion == expectedAppVersion else {
            throw BundleDiffReconstructionError.integrityFailed("diff-manifest appVersion mismatch")
        }
        guard let targetBundleVersion = dict["targetBundleVersion"] as? String,
              targetBundleVersion == expectedBundleVersion else {
            throw BundleDiffReconstructionError.integrityFailed("diff-manifest targetBundleVersion mismatch")
        }
        guard let hashAlgorithm = dict["hashAlgorithm"] as? String,
              hashAlgorithm == expectedHashAlgorithm else {
            throw BundleDiffReconstructionError.fallbackRequired("unsupported diff-manifest hashAlgorithm")
        }
        guard let targetMetadataSha256 = dict["targetMetadataSha256"] as? String,
              isHex64(targetMetadataSha256) else {
            throw BundleDiffReconstructionError.integrityFailed("invalid diff-manifest targetMetadataSha256")
        }

        let baseAppVersion = dict["baseAppVersion"] as? String ?? ""
        let baseMetadataSha256 = (dict["baseMetadataSha256"] as? String ?? "").lowercased()

        let changedFiles = try parseHashMap(dict["changedFiles"], fieldName: "changedFiles")
        let reusedFiles = try parseHashMap(dict["reusedFiles"], fieldName: "reusedFiles")
        let patchedFiles = try parsePatchedFilesMap(dict["patchedFiles"])

        for relPath in changedFiles.keys {
            if reusedFiles[relPath] != nil || patchedFiles[relPath] != nil {
                throw BundleDiffReconstructionError.fallbackRequired("overlapping path in changedFiles: \(relPath)")
            }
        }
        for relPath in reusedFiles.keys where patchedFiles[relPath] != nil {
            throw BundleDiffReconstructionError.fallbackRequired("overlapping path in reusedFiles and patchedFiles: \(relPath)")
        }

        var reuseSources: [String: [String]] = [:]
        if let rawReuseSources = dict["reuseSources"] {
            guard let sourceMap = rawReuseSources as? [String: Any] else {
                throw BundleDiffReconstructionError.fallbackRequired("invalid reuseSources object")
            }
            for (relPath, rawHints) in sourceMap {
                guard isSafeRelativeBundlePath(relPath) else {
                    throw BundleDiffReconstructionError.securityRejected("unsafe path in reuseSources: \(relPath)")
                }
                guard reusedFiles[relPath] != nil else {
                    throw BundleDiffReconstructionError.fallbackRequired("reuseSources key not in reusedFiles: \(relPath)")
                }
                reuseSources[relPath] = try parseSourceHints(rawHints, fieldName: "reuseSources[\(relPath)]")
            }
        }

        var deletedFiles: [String] = []
        if let rawDeleted = dict["deletedFiles"] {
            guard let arr = rawDeleted as? [String] else {
                throw BundleDiffReconstructionError.fallbackRequired("invalid deletedFiles array")
            }
            for item in arr {
                guard isSafeRelativeBundlePath(item) else {
                    throw BundleDiffReconstructionError.securityRejected("unsafe path in deletedFiles: \(item)")
                }
            }
            deletedFiles = arr
        }

        return BundleDiffManifest(
            schemaVersion: expectedSchemaVersion,
            patchAlgorithm: patchAlgorithm,
            appType: appType,
            appVersion: appVersion,
            baseAppVersion: baseAppVersion,
            baseMetadataSha256: baseMetadataSha256,
            targetBundleVersion: targetBundleVersion,
            targetMetadataSha256: targetMetadataSha256.lowercased(),
            hashAlgorithm: hashAlgorithm,
            changedFiles: changedFiles,
            reusedFiles: reusedFiles,
            reuseSources: reuseSources,
            patchedFiles: patchedFiles,
            deletedFiles: deletedFiles
        )
    }

    private static func parseNonNegativeInt(_ raw: Any?, fieldName: String, maxAllowed: Int) throws -> Int {
        guard let num = raw as? NSNumber,
              CFGetTypeID(num) != CFBooleanGetTypeID() else {
            throw BundleDiffReconstructionError.fallbackRequired("invalid integer \(fieldName)")
        }
        let d = num.doubleValue
        guard d.isFinite, d >= 0, floor(d) == d else {
            throw BundleDiffReconstructionError.fallbackRequired("invalid integer \(fieldName)")
        }
        if d > Double(maxAllowed) {
            throw BundleDiffReconstructionError.securityRejected("patchedFiles \(fieldName) exceeds limit")
        }
        guard let value = Int(exactly: d), value >= 0, value <= maxAllowed else {
            throw BundleDiffReconstructionError.securityRejected("patchedFiles \(fieldName) exceeds limit")
        }
        return value
    }

    private static func parseSourceHints(_ raw: Any?, fieldName: String) throws -> [String] {
        guard let arr = raw as? [String], arr.count <= maxSourcePathHints else {
            throw BundleDiffReconstructionError.fallbackRequired("invalid \(fieldName) array")
        }
        for hint in arr {
            guard isSafeSourceHintPath(hint) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe source hint path in \(fieldName): \(hint)")
            }
        }
        return arr
    }

    private static func parsePatchedFilesMap(_ rawValue: Any?) throws -> [String: BundlePatchedFileEntry] {
        guard let rawMap = rawValue as? [String: Any] else {
            throw BundleDiffReconstructionError.fallbackRequired("missing or invalid patchedFiles")
        }
        var parsed: [String: BundlePatchedFileEntry] = [:]
        var seenPatchPaths = Set<String>()
        for (relPath, rawEntry) in rawMap {
            guard isSafeRelativeBundlePath(relPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe relative path in patchedFiles: \(relPath)")
            }
            guard let obj = rawEntry as? [String: Any] else {
                throw BundleDiffReconstructionError.fallbackRequired("invalid patchedFiles entry for \(relPath)")
            }
            guard let hash = obj["hash"] as? String, isHex64(hash),
                  let baseSha256 = obj["baseSha256"] as? String, isHex64(baseSha256),
                  let patchSha256 = obj["patchSha256"] as? String, isHex64(patchSha256) else {
                throw BundleDiffReconstructionError.fallbackRequired("invalid hashes in patchedFiles for \(relPath)")
            }
            guard let basePath = obj["basePath"] as? String, isSafeRelativeBundlePath(basePath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe basePath in patchedFiles for \(relPath)")
            }
            guard let patchPath = obj["patchPath"] as? String, isSafePatchRelativePath(patchPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe patchPath in patchedFiles for \(relPath)")
            }
            guard seenPatchPaths.insert(patchPath).inserted else {
                throw BundleDiffReconstructionError.fallbackRequired("duplicate patchPath in patchedFiles: \(patchPath)")
            }
            let baseSize = try parseNonNegativeInt(
                obj["baseSize"],
                fieldName: "baseSize",
                maxAllowed: BundleBsPatch.maxPatchInputBytes
            )
            let targetSize = try parseNonNegativeInt(
                obj["targetSize"],
                fieldName: "targetSize",
                maxAllowed: BundleBsPatch.maxPatchOutputBytes
            )
            let patchSize = try parseNonNegativeInt(
                obj["patchSize"],
                fieldName: "patchSize",
                maxAllowed: BundleBsPatch.maxPatchFileBytes
            )
            guard patchSize >= BundleBsPatch.headerBytes else {
                throw BundleDiffReconstructionError.fallbackRequired("patchSize too small for \(relPath)")
            }
            var baseSourcePaths: [String] = []
            if let rawBaseSources = obj["baseSourcePaths"] {
                baseSourcePaths = try parseSourceHints(rawBaseSources, fieldName: "baseSourcePaths[\(relPath)]")
            }
            parsed[relPath] = BundlePatchedFileEntry(
                hash: hash.lowercased(),
                basePath: basePath,
                baseSha256: baseSha256.lowercased(),
                baseSize: baseSize,
                baseSourcePaths: baseSourcePaths,
                patchPath: patchPath,
                patchSha256: patchSha256.lowercased(),
                patchSize: patchSize,
                targetSize: targetSize
            )
        }
        return parsed
    }

    private static func parseHashMap(_ rawValue: Any?, fieldName: String) throws -> [String: String] {
        guard let rawMap = rawValue as? [String: Any] else {
            throw BundleDiffReconstructionError.fallbackRequired("missing or invalid \(fieldName)")
        }
        var parsed: [String: String] = [:]
        for (relPath, rawHash) in rawMap {
            guard isSafeRelativeBundlePath(relPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe relative path in \(fieldName): \(relPath)")
            }
            guard let hash = rawHash as? String, isHex64(hash) else {
                throw BundleDiffReconstructionError.fallbackRequired("invalid sha256 in \(fieldName) for \(relPath)")
            }
            parsed[relPath] = hash.lowercased()
        }
        return parsed
    }

    /// Resolves a relative file path inside `baseDir`, returning nil if any path
    /// component is a symlink or escapes `baseDir`.
    static func confinedExistingFilePath(baseDir: String, relativePath: String, allowPatchPath: Bool = false) -> String? {
        let validPath = allowPatchPath ? isSafePatchRelativePath(relativePath) : isSafeSourceHintPath(relativePath)
        guard validPath else { return nil }
        let fm = FileManager.default
        let resolvedBase = (baseDir as NSString).resolvingSymlinksInPath
        let fullPath = (baseDir as NSString).appendingPathComponent(relativePath)
        // Reject symlinks on the target file itself or any intermediate directory inside baseDir.
        var current = baseDir
        for component in relativePath.split(separator: "/") {
            current = (current as NSString).appendingPathComponent(String(component))
            if let attrs = try? fm.attributesOfItem(atPath: current),
               attrs[.type] as? FileAttributeType == .typeSymbolicLink {
                return nil
            }
        }
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: fullPath, isDirectory: &isDir), !isDir.boolValue else {
            return nil
        }
        let resolvedFull = (fullPath as NSString).resolvingSymlinksInPath
        guard resolvedFull.hasPrefix(resolvedBase + "/") else {
            return nil
        }
        return fullPath
    }

    static func confinedDestinationFilePath(baseDir: String, relativePath: String) -> String? {
        guard isSafeRelativeBundlePath(relativePath) else { return nil }
        let fm = FileManager.default
        let resolvedBase = (baseDir as NSString).resolvingSymlinksInPath
        var current = baseDir
        let components = relativePath.split(separator: "/")
        for (idx, component) in components.enumerated() {
            current = (current as NSString).appendingPathComponent(String(component))
            do {
                let attrs = try fm.attributesOfItem(atPath: current)
                let fileType = attrs[.type] as? FileAttributeType
                if fileType == .typeSymbolicLink {
                    return nil
                }
                if idx < components.count - 1, fileType != .typeDirectory {
                    return nil
                }
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
                // Path component does not exist yet.
            } catch {
                return nil
            }
        }
        let fullPath = (baseDir as NSString).appendingPathComponent(relativePath)
        let resolvedFull = (fullPath as NSString).resolvingSymlinksInPath
        guard resolvedFull.hasPrefix(resolvedBase + "/") else {
            return nil
        }
        return fullPath
    }

    static func validateManifestAgainstTargetMetadata(
        manifest: BundleDiffManifest,
        targetFileEntries: [String: String],
        maxEntries: Int = maxBundleEntries
    ) throws {
        let totalFiles = manifest.changedFiles.count + manifest.reusedFiles.count + manifest.patchedFiles.count
        if totalFiles > maxEntries || targetFileEntries.count > maxEntries {
            throw BundleDiffReconstructionError.securityRejected(
                "bundle entry count exceeds maximum allowed (\(maxEntries))"
            )
        }
        if totalFiles != targetFileEntries.count {
            throw BundleDiffReconstructionError.fallbackRequired(
                "diff-manifest file count (\(totalFiles)) != metadata.json file count (\(targetFileEntries.count))"
            )
        }
        for (relPath, expectedHash) in targetFileEntries {
            guard isSafeRelativeBundlePath(relPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe relative path in metadata.json: \(relPath)")
            }
            guard isHex64(expectedHash) else {
                throw BundleDiffReconstructionError.fallbackRequired("invalid sha256 in metadata.json for \(relPath)")
            }
            let manifestHash = manifest.changedFiles[relPath]
                ?? manifest.reusedFiles[relPath]
                ?? manifest.patchedFiles[relPath]?.hash
            guard let manifestHash, constantTimeEqualHex(manifestHash, expectedHash) else {
                throw BundleDiffReconstructionError.fallbackRequired("diff-manifest partition mismatch for \(relPath)")
            }
        }
        for deletedPath in manifest.deletedFiles {
            if targetFileEntries[deletedPath] != nil ||
               manifest.changedFiles[deletedPath] != nil ||
               manifest.reusedFiles[deletedPath] != nil ||
               manifest.patchedFiles[deletedPath] != nil {
                throw BundleDiffReconstructionError.fallbackRequired("deletedFiles entry present in target bundle: \(deletedPath)")
            }
        }
    }

    /// Detects whether the filesystem backing `dirPath` treats filenames case-insensitively.
    /// Defaults to case-sensitive on Linux and case-insensitive on Darwin when volume metadata is unavailable.
    static func isCaseInsensitiveDirectory(_ dirPath: String) -> Bool {
        #if os(Linux)
        return false
        #else
        let fm = FileManager.default
        var probe = dirPath
        while !probe.isEmpty && probe != "/" && !fm.fileExists(atPath: probe) {
            let parent = (probe as NSString).deletingLastPathComponent
            if parent == probe { break }
            probe = parent
        }
        let url = URL(fileURLWithPath: probe.isEmpty ? "/" : probe)
        if let values = try? url.resourceValues(forKeys: [.volumeSupportsCaseSensitiveNamesKey]),
           let caseSensitive = values.volumeSupportsCaseSensitiveNames {
            return !caseSensitive
        }
        return true
        #endif
    }

    private static func comparePathComponents(_ a: String, _ b: String) -> Bool {
        let utf8A = a.utf8
        let utf8B = b.utf8
        var i = utf8A.startIndex
        var j = utf8B.startIndex
        let slash = UInt8(ascii: "/")
        while i < utf8A.endIndex && j < utf8B.endIndex {
            let nextSlashA = utf8A[i...].firstIndex(of: slash) ?? utf8A.endIndex
            let nextSlashB = utf8B[j...].firstIndex(of: slash) ?? utf8B.endIndex
            let segA = utf8A[i..<nextSlashA]
            let segB = utf8B[j..<nextSlashB]
            if !segA.elementsEqual(segB) {
                return segA.lexicographicallyPrecedes(segB)
            }
            i = nextSlashA < utf8A.endIndex ? utf8A.index(after: nextSlashA) : utf8A.endIndex
            j = nextSlashB < utf8B.endIndex ? utf8B.index(after: nextSlashB) : utf8B.endIndex
        }
        return i == utf8A.endIndex && j < utf8B.endIndex
    }

    /// Validates that every destination path across changedFiles, reusedFiles, and patchedFiles
    /// is safe, unique (case-insensitively only on case-insensitive volumes), and free
    /// of file-vs-directory prefix collisions (e.g. `a` vs `a/b`) using O(N) memory.
    static func validateDestinationPathsDisjoint(
        manifest: BundleDiffManifest,
        caseInsensitive: Bool = true
    ) throws {
        let allPaths: [String] =
            Array(manifest.changedFiles.keys) +
            Array(manifest.reusedFiles.keys) +
            Array(manifest.patchedFiles.keys)
        var normalized = [String]()
        normalized.reserveCapacity(allPaths.count + reservedControlNames.count)
        for control in reservedControlNames {
            let canonical = control.precomposedStringWithCanonicalMapping
            let key = caseInsensitive
                ? canonical.lowercased().precomposedStringWithCanonicalMapping
                : canonical
            normalized.append(key)
        }
        for relPath in allPaths {
            guard isSafeRelativeBundlePath(relPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe destination path in manifest: \(relPath)")
            }
            let canonical = relPath.precomposedStringWithCanonicalMapping
            let key = caseInsensitive
                ? canonical.lowercased().precomposedStringWithCanonicalMapping
                : canonical
            normalized.append(key)
        }
        normalized.sort(by: comparePathComponents)
        if normalized.count < 2 { return }
        let slash = UInt8(ascii: "/")
        for idx in 1..<normalized.count {
            let prev = normalized[idx - 1]
            let curr = normalized[idx]
            if curr == prev {
                throw BundleDiffReconstructionError.securityRejected("destination path collision in manifest: \(curr)")
            }
            let prevUtf8 = prev.utf8
            let currUtf8 = curr.utf8
            if currUtf8.count > prevUtf8.count &&
               currUtf8.starts(with: prevUtf8) &&
               currUtf8[currUtf8.index(currUtf8.startIndex, offsetBy: prevUtf8.count)] == slash {
                throw BundleDiffReconstructionError.securityRejected("destination file/directory path conflict in manifest")
            }
        }
    }

    private final class AtomicReuseCoordinator {
        private let lock = NSLock()
        private var usedBytes: UInt64
        private let maxTotalBytes: UInt64
        private var nextIndex: Int = 0
        private var recordedError: Error?
        private let isCancelled: (() -> Bool)?

        init(initialBytes: UInt64, maxTotalBytes: UInt64, isCancelled: (() -> Bool)?) {
            self.usedBytes = initialBytes
            self.maxTotalBytes = maxTotalBytes
            self.isCancelled = isCancelled
        }

        func nextWorkIndex(limit: Int) -> Int? {
            lock.lock()
            defer { lock.unlock() }
            if recordedError != nil || (isCancelled?() == true) || nextIndex >= limit {
                return nil
            }
            let idx = nextIndex
            nextIndex += 1
            return idx
        }

        func shouldStop() -> Bool {
            lock.lock()
            let hasErr = recordedError != nil
            lock.unlock()
            return hasErr || (isCancelled?() == true)
        }

        func reserveBytes(_ bytes: UInt64) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            let (next, overflow) = usedBytes.addingReportingOverflow(bytes)
            if overflow || next > maxTotalBytes {
                return false
            }
            usedBytes = next
            return true
        }

        func releaseBytes(_ bytes: UInt64) {
            lock.lock()
            usedBytes = usedBytes >= bytes ? (usedBytes - bytes) : 0
            lock.unlock()
        }

        func recordError(_ error: Error) {
            lock.lock()
            defer { lock.unlock() }
            if let existing = recordedError {
                // Preserve securityRejected over fallbackRequired if concurrent errors occur.
                if case BundleDiffReconstructionError.securityRejected = error,
                   case BundleDiffReconstructionError.securityRejected = existing {
                    return
                }
                if case BundleDiffReconstructionError.securityRejected = error {
                    recordedError = error
                }
                return
            }
            recordedError = error
        }

        func currentUsedBytes() -> UInt64 {
            lock.lock()
            defer { lock.unlock() }
            return usedBytes
        }

        func firstError() -> Error? {
            lock.lock()
            defer { lock.unlock() }
            return recordedError
        }
    }

    private static func exactRegularFileSize(atPath path: String, fm: FileManager) -> UInt64? {
        guard let attrs = try? fm.attributesOfItem(atPath: path) else { return nil }
        if let type = attrs[.type] as? FileAttributeType, type != .typeRegular {
            return nil
        }
        if let value = attrs[.size] as? UInt64 { return value }
        if let value = attrs[.size] as? Int64, value >= 0 { return UInt64(value) }
        if let value = attrs[.size] as? NSNumber {
            let signed = value.int64Value
            return signed >= 0 ? UInt64(signed) : nil
        }
        return nil
    }

    static func reconstruct(
        stagingDir: String,
        manifest: BundleDiffManifest,
        candidateBundleDirs: [String],
        sha256OfFile: @escaping (String) -> String?,
        builtinCopy: @escaping (_ relativePath: String, _ sourceHints: [String], _ destinationPath: String, _ expectedHash: String) -> Bool,
        builtinLocateBase: (_ basePath: String, _ targetRelativePath: String, _ sourceHints: [String], _ expectedBaseSha256: String, _ expectedBaseSize: Int) -> String? = { _, _, _, _, _ in nil },
        maxEntries: Int = maxBundleEntries,
        maxTotalBytes: UInt64 = maxBundleUncompressedBytes,
        reuseConcurrency: Int = 2,
        telemetry: BundleDiffPerfTelemetry? = nil,
        isCancelled: (() -> Bool)? = nil,
        caseInsensitivePaths: Bool? = nil,
        builtinCopyWithBudget: ((_ relativePath: String, _ sourceHints: [String], _ destinationPath: String, _ expectedHash: String, _ reserveBytes: (UInt64) -> Bool, _ releaseBytes: (UInt64) -> Void) throws -> UInt64?)? = nil
    ) throws {
        let fm = FileManager.default
        let totalDeclaredEntries = manifest.changedFiles.count + manifest.reusedFiles.count + manifest.patchedFiles.count
        if totalDeclaredEntries > maxEntries {
            throw BundleDiffReconstructionError.securityRejected(
                "reconstructed entry count exceeds maximum allowed (\(maxEntries))"
            )
        }
        try validateDestinationPathsDisjoint(
            manifest: manifest,
            caseInsensitive: caseInsensitivePaths ?? isCaseInsensitiveDirectory(stagingDir)
        )

        let sortedReused = manifest.reusedFiles.sorted { $0.key < $1.key }
        let effectiveWorkers = sortedReused.count >= 4
            ? max(1, min(reuseConcurrency, sortedReused.count))
            : 1
        telemetry?.setPlan(
            changed: manifest.changedFiles.count,
            reused: manifest.reusedFiles.count,
            patched: manifest.patchedFiles.count,
            workers: effectiveWorkers,
            candidateDirs: candidateBundleDirs.count
        )

        let timedSha256: (String) -> String? = { path in
            let t0 = BundleDiffPerfTelemetry.nowNs()
            let res = sha256OfFile(path)
            telemetry?.addDigest(since: t0)
            return res
        }

        var cumulativeEntries = 0
        var cumulativeBytes: UInt64 = 0

        let metadataPath = (stagingDir as NSString).appendingPathComponent("metadata.json")
        if fm.fileExists(atPath: metadataPath) {
            cumulativeEntries += 1
            if cumulativeEntries > maxEntries {
                throw BundleDiffReconstructionError.securityRejected(
                    "reconstructed entry count exceeds maximum allowed (\(maxEntries))"
                )
            }
            guard let metaSize = exactRegularFileSize(atPath: metadataPath, fm: fm) else {
                throw BundleDiffReconstructionError.fallbackRequired("failed to read metadata size")
            }
            let (nextBytes, overflow) = cumulativeBytes.addingReportingOverflow(metaSize)
            if overflow || nextBytes > maxTotalBytes {
                throw BundleDiffReconstructionError.securityRejected(
                    "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                )
            }
            cumulativeBytes = nextBytes
        }

        // 1. Verify every changedFile exists in stagingDir and matches expected sha256.
        let changedStart = BundleDiffPerfTelemetry.nowNs()
        for (relPath, expectedHash) in manifest.changedFiles {
            if isCancelled?() == true {
                throw BundleDiffReconstructionError.fallbackRequired("reconstruction cancelled")
            }
            cumulativeEntries += 1
            if cumulativeEntries > maxEntries {
                throw BundleDiffReconstructionError.securityRejected(
                    "reconstructed entry count exceeds maximum allowed (\(maxEntries))"
                )
            }
            guard let stagedPath = confinedExistingFilePath(baseDir: stagingDir, relativePath: relPath) else {
                throw BundleDiffReconstructionError.fallbackRequired("changed file missing or unsafe: \(relPath)")
            }
            guard let fileSize = exactRegularFileSize(atPath: stagedPath, fm: fm) else {
                throw BundleDiffReconstructionError.fallbackRequired("failed to read changed file size: \(relPath)")
            }
            let (nextBytes, overflow) = cumulativeBytes.addingReportingOverflow(fileSize)
            if overflow || nextBytes > maxTotalBytes {
                throw BundleDiffReconstructionError.securityRejected(
                    "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                )
            }
            cumulativeBytes = nextBytes
            telemetry?.recordChangedBytes(fileSize)
            guard let actualHash = timedSha256(stagedPath),
                  constantTimeEqualHex(actualHash, expectedHash) else {
                throw BundleDiffReconstructionError.fallbackRequired("changed file sha256 mismatch: \(relPath)")
            }
        }
        telemetry?.addChanged(since: changedStart)

        // 2. Reconstruct every reusedFile from local OTA dirs or built-in app bundle.
        // Pre-validate destinations and pre-create parent directories serially before spawning workers.
        let reuseStart = BundleDiffPerfTelemetry.nowNs()
        if cumulativeEntries + sortedReused.count > maxEntries {
            throw BundleDiffReconstructionError.securityRejected(
                "reconstructed entry count exceeds maximum allowed (\(maxEntries))"
            )
        }
        var plannedReused: [(relPath: String, expectedHash: String, destPath: String, sourceHints: [String])] = []
        plannedReused.reserveCapacity(sortedReused.count)
        var createdParents = Set<String>()
        for (relPath, expectedHash) in sortedReused {
            guard let destPath = confinedDestinationFilePath(baseDir: stagingDir, relativePath: relPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe destination path for reused file: \(relPath)")
            }
            if let existingAttrs = try? fm.attributesOfItem(atPath: destPath) {
                if existingAttrs[.type] as? FileAttributeType == .typeSymbolicLink {
                    throw BundleDiffReconstructionError.securityRejected("symlink detected at destination path: \(relPath)")
                }
                if existingAttrs[.type] as? FileAttributeType == .typeRegular {
                    _ = unlink(destPath)
                } else {
                    try? fm.removeItem(atPath: destPath)
                }
            }
            let destParent = (destPath as NSString).deletingLastPathComponent
            if createdParents.insert(destParent).inserted {
                do {
                    try fm.createDirectory(atPath: destParent, withIntermediateDirectories: true)
                } catch {
                    throw BundleDiffReconstructionError.fallbackRequired("failed to create staging dir for \(relPath)")
                }
            }
            guard confinedDestinationFilePath(baseDir: stagingDir, relativePath: relPath) != nil else {
                throw BundleDiffReconstructionError.securityRejected("symlink appeared along destination path: \(relPath)")
            }
            plannedReused.append((relPath, expectedHash, destPath, manifest.reuseSources[relPath] ?? []))
        }
        cumulativeEntries += plannedReused.count

        let coordinator = AtomicReuseCoordinator(
            initialBytes: cumulativeBytes,
            maxTotalBytes: maxTotalBytes,
            isCancelled: isCancelled
        )

        let runReuseWorker: () -> Void = {
            let workerFm = FileManager()
            while let idx = coordinator.nextWorkIndex(limit: plannedReused.count) {
                let item = plannedReused[idx]
                var copied = false
                var fromBuiltin = false
                var committedBytes: UInt64 = 0

                for candidateDir in candidateBundleDirs {
                    if coordinator.shouldStop() {
                        return
                    }
                    guard let sourcePath = confinedExistingFilePath(baseDir: candidateDir, relativePath: item.relPath) else {
                        continue
                    }
                    guard let sourceHash = timedSha256(sourcePath),
                          constantTimeEqualHex(sourceHash, item.expectedHash) else {
                        continue
                    }
                    guard let sourceSize = exactRegularFileSize(atPath: sourcePath, fm: workerFm) else {
                        continue
                    }
                    guard coordinator.reserveBytes(sourceSize) else {
                        coordinator.recordError(
                            BundleDiffReconstructionError.securityRejected(
                                "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                            )
                        )
                        return
                    }
                    if coordinator.shouldStop() {
                        coordinator.releaseBytes(sourceSize)
                        return
                    }
                    let copyT0 = BundleDiffPerfTelemetry.nowNs()
                    do {
                        try workerFm.copyItem(atPath: sourcePath, toPath: item.destPath)
                        telemetry?.addCopy(since: copyT0)
                        if let copiedHash = timedSha256(item.destPath),
                           constantTimeEqualHex(copiedHash, item.expectedHash) {
                            guard let destSize = exactRegularFileSize(atPath: item.destPath, fm: workerFm) else {
                                try? workerFm.removeItem(atPath: item.destPath)
                                coordinator.releaseBytes(sourceSize)
                                continue
                            }
                            if destSize > sourceSize {
                                let delta = destSize - sourceSize
                                guard coordinator.reserveBytes(delta) else {
                                    try? workerFm.removeItem(atPath: item.destPath)
                                    coordinator.releaseBytes(sourceSize)
                                    coordinator.recordError(
                                        BundleDiffReconstructionError.securityRejected(
                                            "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                                        )
                                    )
                                    return
                                }
                            } else if destSize < sourceSize {
                                coordinator.releaseBytes(sourceSize - destSize)
                            }
                            committedBytes = destSize
                            copied = true
                            break
                        }
                        try? workerFm.removeItem(atPath: item.destPath)
                        coordinator.releaseBytes(sourceSize)
                    } catch {
                        telemetry?.addCopy(since: copyT0)
                        try? workerFm.removeItem(atPath: item.destPath)
                        coordinator.releaseBytes(sourceSize)
                    }
                }

                if !copied && !coordinator.shouldStop() {
                    let copyT0 = BundleDiffPerfTelemetry.nowNs()
                    if let budgetedCopy = builtinCopyWithBudget {
                        var reserved: UInt64?
                        do {
                            reserved = try budgetedCopy(
                                item.relPath,
                                item.sourceHints,
                                item.destPath,
                                item.expectedHash,
                                { coordinator.reserveBytes($0) },
                                { coordinator.releaseBytes($0) }
                            )
                        } catch let err as BundleDiffReconstructionError {
                            telemetry?.addCopy(since: copyT0)
                            try? workerFm.removeItem(atPath: item.destPath)
                            coordinator.recordError(err)
                            return
                        } catch {
                            telemetry?.addCopy(since: copyT0)
                            try? workerFm.removeItem(atPath: item.destPath)
                            coordinator.recordError(
                                BundleDiffReconstructionError.fallbackRequired(
                                    "built-in reused file copy failed: \(item.relPath)"
                                )
                            )
                            return
                        }
                        telemetry?.addCopy(since: copyT0)
                        if let reservedBytes = reserved {
                            guard let copiedSize = exactRegularFileSize(atPath: item.destPath, fm: workerFm) else {
                                try? workerFm.removeItem(atPath: item.destPath)
                                coordinator.releaseBytes(reservedBytes)
                                coordinator.recordError(
                                    BundleDiffReconstructionError.fallbackRequired(
                                        "failed to read built-in reused file size: \(item.relPath)"
                                    )
                                )
                                return
                            }
                            if copiedSize > reservedBytes {
                                guard coordinator.reserveBytes(copiedSize - reservedBytes) else {
                                    try? workerFm.removeItem(atPath: item.destPath)
                                    coordinator.releaseBytes(reservedBytes)
                                    coordinator.recordError(
                                        BundleDiffReconstructionError.securityRejected(
                                            "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                                        )
                                    )
                                    return
                                }
                            } else if copiedSize < reservedBytes {
                                coordinator.releaseBytes(reservedBytes - copiedSize)
                            }
                            if let copiedHash = timedSha256(item.destPath),
                               constantTimeEqualHex(copiedHash, item.expectedHash) {
                                committedBytes = copiedSize
                                copied = true
                                fromBuiltin = true
                            } else {
                                try? workerFm.removeItem(atPath: item.destPath)
                                coordinator.releaseBytes(copiedSize)
                            }
                        } else {
                            try? workerFm.removeItem(atPath: item.destPath)
                        }
                    } else {
                        let ok = builtinCopy(item.relPath, item.sourceHints, item.destPath, item.expectedHash)
                        telemetry?.addCopy(since: copyT0)
                        if ok {
                            guard let copiedSize = exactRegularFileSize(atPath: item.destPath, fm: workerFm) else {
                                try? workerFm.removeItem(atPath: item.destPath)
                                coordinator.recordError(
                                    BundleDiffReconstructionError.fallbackRequired(
                                        "failed to read built-in reused file size: \(item.relPath)"
                                    )
                                )
                                return
                            }
                            guard coordinator.reserveBytes(copiedSize) else {
                                try? workerFm.removeItem(atPath: item.destPath)
                                coordinator.recordError(
                                    BundleDiffReconstructionError.securityRejected(
                                        "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                                    )
                                )
                                return
                            }
                            if let copiedHash = timedSha256(item.destPath),
                               constantTimeEqualHex(copiedHash, item.expectedHash) {
                                committedBytes = copiedSize
                                copied = true
                                fromBuiltin = true
                            } else {
                                try? workerFm.removeItem(atPath: item.destPath)
                                coordinator.releaseBytes(copiedSize)
                            }
                        } else {
                            try? workerFm.removeItem(atPath: item.destPath)
                        }
                    }
                }

                if coordinator.shouldStop() {
                    if !copied {
                        try? workerFm.removeItem(atPath: item.destPath)
                    }
                    return
                }

                if !copied {
                    coordinator.recordError(
                        BundleDiffReconstructionError.fallbackRequired(
                            "reused file unavailable or hash mismatch: \(item.relPath)"
                        )
                    )
                    return
                }

                telemetry?.recordReuseHit(fromBuiltin: fromBuiltin, bytes: committedBytes)
            }
        }

        if effectiveWorkers > 1 {
            let group = DispatchGroup()
            let queue = DispatchQueue.global(qos: .userInitiated)
            for _ in 0..<effectiveWorkers {
                group.enter()
                queue.async {
                    defer { group.leave() }
                    runReuseWorker()
                }
            }
            group.wait()
        } else {
            runReuseWorker()
        }
        telemetry?.addReuse(since: reuseStart)

        if let workerError = coordinator.firstError() {
            throw workerError
        }
        if isCancelled?() == true {
            throw BundleDiffReconstructionError.fallbackRequired("reconstruction cancelled")
        }
        cumulativeBytes = coordinator.currentUsedBytes()

        // 3. Reconstruct every patchedFile via streaming BSDIFFZ1 from verified local/built-in base.
        let patchStart = BundleDiffPerfTelemetry.nowNs()
        for (relPath, entry) in manifest.patchedFiles {
            if isCancelled?() == true {
                throw BundleDiffReconstructionError.fallbackRequired("reconstruction cancelled")
            }
            cumulativeEntries += 1
            if cumulativeEntries > maxEntries {
                throw BundleDiffReconstructionError.securityRejected(
                    "reconstructed entry count exceeds maximum allowed (\(maxEntries))"
                )
            }
            guard let destPath = confinedDestinationFilePath(baseDir: stagingDir, relativePath: relPath) else {
                throw BundleDiffReconstructionError.securityRejected("unsafe destination path for patched file: \(relPath)")
            }
            guard let stagedPatchPath = confinedExistingFilePath(baseDir: stagingDir, relativePath: entry.patchPath, allowPatchPath: true) else {
                throw BundleDiffReconstructionError.fallbackRequired("patch file missing or unsafe: \(entry.patchPath)")
            }
            guard let patchAttrs = try? fm.attributesOfItem(atPath: stagedPatchPath),
                  let patchActualSize = patchAttrs[.size] as? UInt64 else {
                throw BundleDiffReconstructionError.fallbackRequired("cannot stat patch file: \(entry.patchPath)")
            }
            if patchActualSize > UInt64(BundleBsPatch.maxPatchFileBytes) {
                throw BundleDiffReconstructionError.securityRejected("patch file exceeds limit: \(entry.patchPath)")
            }
            guard patchActualSize == UInt64(entry.patchSize),
                  let actualPatchSha = timedSha256(stagedPatchPath),
                  constantTimeEqualHex(actualPatchSha, entry.patchSha256) else {
                throw BundleDiffReconstructionError.fallbackRequired("patch file size or sha256 mismatch: \(entry.patchPath)")
            }

            let targetSizeU64 = UInt64(entry.targetSize)
            let (projectedBytes, overflow) = cumulativeBytes.addingReportingOverflow(targetSizeU64)
            if overflow || projectedBytes > maxTotalBytes {
                throw BundleDiffReconstructionError.securityRejected(
                    "reconstructed bundle size exceeds maximum allowed (\(maxTotalBytes))"
                )
            }
            let remainingBudget = maxTotalBytes - cumulativeBytes

            var matchedBasePath: String?
            var baseFromBuiltin = false
            let baseRelCandidates = entry.basePath == relPath ? [entry.basePath] : [entry.basePath, relPath]
            outerLoop: for candidateDir in candidateBundleDirs {
                for candidateRel in baseRelCandidates {
                    guard let candidatePath = confinedExistingFilePath(baseDir: candidateDir, relativePath: candidateRel),
                          let baseAttrs = try? fm.attributesOfItem(atPath: candidatePath),
                          let baseSizeU64 = baseAttrs[.size] as? UInt64,
                          baseSizeU64 == UInt64(entry.baseSize),
                          let actualBaseSha = timedSha256(candidatePath),
                          constantTimeEqualHex(actualBaseSha, entry.baseSha256) else {
                        continue
                    }
                    matchedBasePath = candidatePath
                    break outerLoop
                }
            }
            if matchedBasePath == nil {
                if let builtInPath = builtinLocateBase(
                    entry.basePath,
                    relPath,
                    entry.baseSourcePaths,
                    entry.baseSha256,
                    entry.baseSize
                ),
                   let baseAttrs = try? fm.attributesOfItem(atPath: builtInPath),
                   let baseSizeU64 = baseAttrs[.size] as? UInt64,
                   baseSizeU64 == UInt64(entry.baseSize),
                   let actualBaseSha = timedSha256(builtInPath),
                   constantTimeEqualHex(actualBaseSha, entry.baseSha256) {
                    matchedBasePath = builtInPath
                    baseFromBuiltin = true
                }
            }
            guard let resolvedBasePath = matchedBasePath else {
                throw BundleDiffReconstructionError.fallbackRequired("patch base file unavailable or hash mismatch: \(entry.basePath)")
            }
            telemetry?.recordPatchBaseHit(fromBuiltin: baseFromBuiltin)

            if let existingAttrs = try? fm.attributesOfItem(atPath: destPath) {
                if existingAttrs[.type] as? FileAttributeType == .typeSymbolicLink {
                    throw BundleDiffReconstructionError.securityRejected("symlink detected at destination path: \(relPath)")
                }
                if existingAttrs[.type] as? FileAttributeType == .typeRegular {
                    _ = unlink(destPath)
                } else {
                    try? fm.removeItem(atPath: destPath)
                }
            }
            let destParent = (destPath as NSString).deletingLastPathComponent
            do {
                try fm.createDirectory(atPath: destParent, withIntermediateDirectories: true)
            } catch {
                throw BundleDiffReconstructionError.fallbackRequired("failed to create staging dir for \(relPath)")
            }
            guard confinedDestinationFilePath(baseDir: stagingDir, relativePath: relPath) != nil else {
                throw BundleDiffReconstructionError.securityRejected("symlink appeared along destination path: \(relPath)")
            }

            let bsStart = BundleDiffPerfTelemetry.nowNs()
            let writtenBytes = try BundleBsPatch.applyToFile(
                oldFilePath: resolvedBasePath,
                patchFilePath: stagedPatchPath,
                destinationPath: destPath,
                maxPatchBytes: BundleBsPatch.maxPatchFileBytes,
                maxInputBytes: BundleBsPatch.maxPatchInputBytes,
                maxOutputBytes: Int(min(UInt64(BundleBsPatch.maxPatchOutputBytes), remainingBudget)),
                expectedNewSize: entry.targetSize
            )
            telemetry?.addBsPatch(since: bsStart)
            guard writtenBytes == entry.targetSize,
                  let actualTargetHash = timedSha256(destPath),
                  constantTimeEqualHex(actualTargetHash, entry.hash) else {
                try? fm.removeItem(atPath: destPath)
                throw BundleDiffReconstructionError.fallbackRequired("patched output size or sha256 mismatch: \(relPath)")
            }
            cumulativeBytes = projectedBytes
            telemetry?.recordPatchedBytes(UInt64(writtenBytes))
        }
        telemetry?.addPatch(since: patchStart)
    }

    static func removePatchesDirectory(in stagingDir: String) throws {
        let fm = FileManager.default
        let patchesPath = (stagingDir as NSString).appendingPathComponent(patchesDirName)
        let attrs: [FileAttributeKey: Any]
        do {
            attrs = try fm.attributesOfItem(atPath: patchesPath)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return
        } catch {
            throw BundleDiffReconstructionError.securityRejected("failed to inspect .patches directory")
        }
        if attrs[.type] as? FileAttributeType == .typeSymbolicLink {
            throw BundleDiffReconstructionError.securityRejected("symlink detected at .patches directory")
        }
        try? fm.removeItem(atPath: patchesPath)
    }
}
