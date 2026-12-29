import Foundation
import NitroModules
import ReactNativeNativeLogger

private func settledFirmwareArtifactPromise<T>(
  _ operation: () throws -> T
) -> Promise<T> {
  do {
    return Promise.resolved(withResult: try operation())
  } catch {
    return Promise.rejected(withError: error)
  }
}

// MARK: - Nitro HybridObject entry point
//
// Thin Nitro shim over `RangeDownloader.shared`. The heavy lifting — concurrent
// background range download, segment stash/concatenate, resume — is migrated
// almost verbatim from react-native-bundle-update's ConcurrentBundleDownloader.
// The only structural changes vs. that origin are:
//   - single global run state  → a `runs` table keyed by "channel|taskId", so
//     different channels (apk, chart, bundle) can download concurrently;
//   - one hardcoded background session identifier → one session per channel;
//   - `onProgress` closure       → a listener registry broadcasting
//     `RangeDownloadEvent`s (multi-consumer);
//   - `throws FallbackError`     → returns a typed `RangeDownloadResult`
//     (`fallbackTransient` / `fallbackPermanent` + `fallbackKind`).
class ReactNativeRangeDownloader: HybridReactNativeRangeDownloaderSpec {

  func download(params: RangeDownloadParams) throws -> Promise<RangeDownloadResult> {
    return Promise.async {
      let (klass, filePath, fallbackReason, fallbackClass, _) = await RangeDownloader.shared.download(
        channel: params.channel,
        taskId: params.taskId,
        urlString: params.url,
        filePath: params.destFilePath,
        expectedSha256: params.expectedSha256,
        segmentCount: params.segmentCount.map { Int($0) },
        minConcurrentBytes: params.minConcurrentBytes.map { Int64($0) },
        // §5.4: caller-tunable retry/timeout/deadline knobs forwarded straight
        // from the regenerated `RangeDownloadParams`. Omitted (nil) values let the
        // core use its platform defaults.
        maxSegmentAttempts: params.maxSegmentAttempts.map { Int($0) },
        requestTimeoutSeconds: params.requestTimeoutSeconds,
        stallTimeoutSeconds: params.stallTimeoutSeconds,
        overallDeadlineSeconds: params.overallDeadlineSeconds
      )
      // Wire mapping (OCDS §4): map the in-process typed class onto the
      // regenerated wire enum — no lossy collapse. `completed`, `fallbackTransient`
      // and `fallbackPermanent` each cross the JS bridge as their own case, and the
      // optional `fallbackKind` sub-classification is forwarded so callers /
      // analytics can branch without parsing the reason string.
      return RangeDownloadResult(
        outcome: klass.wireOutcome,
        filePath: filePath,
        fallbackReason: fallbackReason,
        fallbackKind: fallbackClass?.wireKind
      )
    }
  }

  func discardArtifacts(
    channel: DownloadChannel,
    taskId: String,
    destFilePath: String
  ) throws -> Promise<Void> {
    return Promise.async {
      // Cancel-then-delete: cancel any in-flight tasks for this run before
      // removing files so a running task can't resurrect a deleted segment.
      await RangeDownloader.shared.cancel(
        channel: channel, taskId: taskId, filePath: destFilePath
      )
    }
  }

  func cancel(
    channel: DownloadChannel,
    taskId: String,
    destFilePath: String
  ) throws -> Promise<Void> {
    return Promise.async {
      await RangeDownloader.shared.cancel(
        channel: channel, taskId: taskId, filePath: destFilePath
      )
    }
  }

  func addDownloadListener(
    callback: @escaping (_ event: RangeDownloadEvent) -> Void
  ) throws -> Double {
    return Double(RangeDownloader.shared.addListener(callback))
  }

  func removeDownloadListener(id: Double) throws {
    RangeDownloader.shared.removeListener(Int(id))
  }

  // App Caches directory — an app-owned, writable absolute path resolved at
  // runtime (no hardcoded sandbox path).
  func getDownloadsDir() throws -> String {
    if let caches = FileManager.default.urls(
      for: .cachesDirectory, in: .userDomainMask
    ).first {
      return caches.path
    }
    return NSTemporaryDirectory()
  }

  func getFirmwareArtifactCapabilities() throws -> FirmwareArtifactCapabilities {
    FirmwareArtifactCapabilities(
      firmwareArtifactProtocolVersion: 4,
      supportedRouteTypes: ["domain"],
      supportsArchiveMaterialization: true,
      maxReadBytes: Double(FirmwareArtifactStore.maxReadBytes)
    )
  }

  func downloadFirmwareArtifact(
    params: FirmwareArtifactDownloadParams
  ) throws -> Promise<FirmwareArtifactReceipt> {
    do {
      if let artifact = try FirmwareArtifactStore.shared.cachedArtifact(params) {
        return Promise.resolved(
          withResult: FirmwareArtifactReceipt(
            artifactRef: artifact.artifactRef,
            size: Double(artifact.size),
            sha256: artifact.sha256,
            expectedSha256Verified: params.expectedSha256 != nil
          )
        )
      }
    } catch {
      return Promise.rejected(withError: error)
    }
    return Promise.async {
      let artifact = try await FirmwareArtifactStore.shared.download(params)
      return FirmwareArtifactReceipt(
        artifactRef: artifact.artifactRef,
        size: Double(artifact.size),
        sha256: artifact.sha256,
        expectedSha256Verified: params.expectedSha256 != nil
      )
    }
  }

  func cancelFirmwareArtifactDownloads(
    params: FirmwareArtifactCancelParams
  ) throws -> Promise<Void> {
    guard FirmwareArtifactStore.isSafeIdentifier(params.transactionId) else {
      return Promise.rejected(
        withError: FirmwareArtifactStoreError.invalidInput(
          "Invalid firmware transactionId"
        )
      )
    }
    return Promise.async {
      try await FirmwareArtifactStore.shared.cancelDownloads(
        transactionId: params.transactionId
      )
    }
  }

  func discardFirmwareArtifact(
    params: FirmwareArtifactRefParams
  ) throws -> Promise<Void> {
    settledFirmwareArtifactPromise {
      try FirmwareArtifactStore.shared.discard(artifactRef: params.artifactRef)
    }
  }

  func openFirmwareArtifact(
    params: FirmwareArtifactRefParams
  ) throws -> Promise<FirmwareArtifactReaderInfo> {
    settledFirmwareArtifactPromise {
      let reader = try FirmwareArtifactStore.shared.open(
        artifactRef: params.artifactRef
      )
      return FirmwareArtifactReaderInfo(
        readerId: reader.readerId,
        size: Double(reader.size)
      )
    }
  }

  func readFirmwareArtifact(
    params: FirmwareArtifactReaderReadParams
  ) throws -> Promise<ArrayBuffer> {
    settledFirmwareArtifactPromise {
      guard
        let offset = firmwareArtifactExactInt64(
          params.offset,
          minimum: 0,
          maximum: FirmwareArtifactStore.maxArtifactBytes
        ),
        let length = firmwareArtifactExactInt64(
          params.length,
          minimum: 1,
          maximum: firmwareArtifactMaxReadBytes
        )
      else {
        throw FirmwareArtifactStoreError.readerInvalid(
          "Invalid firmware artifact read"
        )
      }
      let data = try FirmwareArtifactStore.shared.read(
        readerId: params.readerId,
        offset: offset,
        length: Int(length)
      )
      return try ArrayBuffer.copy(data: data)
    }
  }

  func closeFirmwareArtifact(
    params: FirmwareArtifactReaderCloseParams
  ) throws -> Promise<Void> {
    settledFirmwareArtifactPromise {
      try FirmwareArtifactStore.shared.close(readerId: params.readerId)
    }
  }

  func materializeFirmwareArchive(
    params: FirmwareArchiveMaterializeParams
  ) throws -> Promise<FirmwareArchiveMaterializeResult> {
    settledFirmwareArtifactPromise {
      let entries = try FirmwareArtifactStore.shared.materializeArchive(
        leaseRef: params.leaseRef,
        artifactRef: params.archiveArtifactRef,
        expectedEntries: params.expectedEntries
      )
      return FirmwareArchiveMaterializeResult(
        artifacts: entries.map { entry in
          FirmwareArchiveMaterializedArtifact(
            entryName: entry.entryName,
            receipt: FirmwareArtifactReceipt(
              artifactRef: entry.artifact.artifactRef,
              size: Double(entry.artifact.size),
              sha256: entry.artifact.sha256,
              expectedSha256Verified: params.expectedEntries != nil
            )
          )
        }
      )
    }
  }

  func createFirmwareArtifactLease(
    params: FirmwareArtifactLeaseCreateParams
  ) throws -> Promise<FirmwareArtifactLease> {
    settledFirmwareArtifactPromise {
      FirmwareArtifactLease(
        leaseRef: try FirmwareArtifactStore.shared.createLease(
          transactionId: params.transactionId
        )
      )
    }
  }

  func retainFirmwareArtifact(
    params: FirmwareArtifactLeaseRetainParams
  ) throws -> Promise<Void> {
    settledFirmwareArtifactPromise {
      try FirmwareArtifactStore.shared.retain(
        leaseRef: params.leaseRef,
        artifactRef: params.artifactRef
      )
    }
  }

  func releaseFirmwareArtifactLease(
    params: FirmwareArtifactLeaseReleaseParams
  ) throws -> Promise<Void> {
    settledFirmwareArtifactPromise {
      try FirmwareArtifactStore.shared.releaseLease(
        leaseRef: params.leaseRef,
        disposition: params.disposition
      )
    }
  }

  func sweepFirmwareArtifactOrphans() throws -> Promise<FirmwareArtifactSweepResult> {
    settledFirmwareArtifactPromise {
      let result = try FirmwareArtifactStore.shared.sweepOrphans()
      return FirmwareArtifactSweepResult(
        deletedFiles: Double(result.deletedFiles),
        deletedBytes: Double(result.deletedBytes)
      )
    }
  }
}

// MARK: - RangeDownloader (migrated core)

/// Concurrent + background multi-range downloader for iOS.
///
/// Each channel owns its own background `URLSession` (identifier
/// "so.onekey.rangedownloader.bg.<channel>"). A background session carries
/// [segmentCount] download tasks, each requesting a byte Range of the file. A
/// background session satisfies BOTH requirements at once:
///   - concurrency: the range tasks run in parallel (foreground = full speed);
///   - background: `nsurlsessiond` keeps transferring while the app is
///     suspended and even relaunches the app to deliver completion events.
/// It needs NO new entitlement.
///
/// Because background download tasks deliver a whole file per task at
/// completion (not an incremental stream), each segment is downloaded to its
/// own `<file>.segN` and the segments are concatenated in order once all are
/// present. A segment file is therefore atomic — fully present or absent — so
/// resume across app suspension/kill is just "which `.segN` already exist".
///
/// Unlike the single-run origin, this downloader keeps a `runs` table keyed by
/// "channel|taskId" so multiple channels can download at once. Each running
/// task's `taskDescription` encodes "channel|taskId|segIndex" so a delegate
/// callback can locate both the run and the segment.
// MARK: - Typed failure model (OCDS §4) — wire projections
//
// The dependency-free enum bodies for `RangeDownloadClass` / `RangeFallbackClass`
// (plus the deterministic logic funcs) live in `RangeDownloadLogic.swift` so they
// can be unit-tested without the Nitro / NativeLogger deps. Only the wire
// projections — which depend on the codegen enums (`RangeDownloadOutcome` /
// `RangeFallbackKind`) — remain here, in the module that has those generated types.
//
// The IN-PROCESS core returns the Swift-native typed class to its in-process
// caller (BundleUpdate); the Nitro shim maps it onto the regenerated wire enum
// `RangeDownloadOutcome` (completed | fallbackTransient | fallbackPermanent) so
// the failure class crosses the JS boundary as an EXPLICIT value, never inferred
// from incidental on-disk side effects (which §4 forbids).
extension RangeDownloadClass {
  /// 1:1 projection onto the generated wire enum (`RangeDownloadOutcome`) that
  /// crosses the JS bridge. No collapse: each in-process class maps to its own
  /// typed wire case.
  var wireOutcome: RangeDownloadOutcome {
    switch self {
    case .completed: return .completed
    case .fallbackTransient: return .fallbacktransient
    case .fallbackPermanent: return .fallbackpermanent
    }
  }
}

extension RangeFallbackClass {
  /// 1:1 projection onto the generated wire enum (`RangeFallbackKind`). The case
  /// names are the wire union's string values verbatim, so `fromString` is exact
  /// and total (the force-unwrap can never fail).
  var wireKind: RangeFallbackKind {
    // swiftlint:disable:next force_unwrapping
    return RangeFallbackKind(fromString: self.rawValue)!
  }
}

public final class RangeDownloader: NSObject, URLSessionDownloadDelegate {

  public struct HTTPStatusError: Error {
    public let statusCode: Int
  }

  public static let shared = RangeDownloader()

  /// Posted by the AppDelegate from
  /// application(_:handleEventsForBackgroundURLSession:completionHandler:).
  /// userInfo: ["identifier": String, "completionHandler": () -> Void].
  /// (The AppDelegate posts this generic name for every background URLSession.)
  static let backgroundEventsNotification =
    Notification.Name("RangeDownloaderBackgroundEvents")

  /// Our per-channel session identifier prefix. Identifiers not carrying this
  /// prefix (and not the legacy one) are ignored so we never steal another
  /// module's background session events.
  private static let sessionIdentifierPrefix = "so.onekey.rangedownloader.bg."
  /// Legacy bundle-update identifier prefix, recognized during the transition
  /// so events queued by an older build still route here.
  private static let legacySessionIdentifierPrefix = "so.onekey.bundleupdate.concurrent.bg"

  private static let defaultSegmentCount = 8
  private static let defaultMinConcurrentBytes: Int64 = 2 * 1024 * 1024

  private static func isRetryableNetworkError(_ error: Error) -> Bool {
    let nsError = error as NSError
    guard nsError.domain == NSURLErrorDomain else { return false }
    return [NSURLErrorTimedOut, NSURLErrorCannotFindHost,
            NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost,
            NSURLErrorNotConnectedToInternet, NSURLErrorDNSLookupFailed]
      .contains(nsError.code)
  }

  private let lock = NSLock()

  /// Active-run state keyed by "channel|taskId". Replaces the origin's single
  /// global run state to support concurrent channels.
  private var runs: [String: RunState] = [:]
  /// A key stays reserved until its cancelled tasks and file writers are drained.
  private var cancellationWaiters: [String: [CheckedContinuation<Void, Never>]] = [:]
  /// Private bounded cold-relaunch staging cache.
  private let coldStageCache: RangeColdStageCache
  private let fileManager: FileManager
  private let manifestProtection: RangeColdProtectionAdapter
  private let protectedDataAdapter: RangeProtectedDataAdapter
  private let protectedDataWaitTimeoutSeconds: TimeInterval
  private let maxProtectedDataWaitAttempts: Int
  private let stallWatchdogScheduler: (TimeInterval, @escaping () -> Void) -> Void

  /// Lazy per-channel background sessions, cached by identifier.
  private var sessions: [String: URLSession] = [:]

  /// Listener registry. The Nitro layer registers JS callbacks here; events are
  /// broadcast to all of them (replaces the origin's single `onProgress`).
  private var listeners: [Int: (RangeDownloadEvent) -> Void] = [:]
  private var nextListenerId = 1

  /// Stored by the AppDelegate's handleEventsForBackgroundURLSession (via the
  /// notification), keyed by session identifier, so we can call each back once
  /// all its queued background events have been delivered.
  private var backgroundCompletionHandlers: [String: () -> Void] = [:]

  // Per-run mutable state.
  private final class RunState {
    let channel: DownloadChannel
    let taskId: String
    let taskIdDigest: String
    let filePath: String
    let segmentCount: Int
    var totalSize: Int64 = 0
    var etag: String?
    var ranges: [(start: Int64, end: Int64)] = []
    var segmentWritten: [Int64] = []   // progress estimate per segment
    var continuation: CheckedContinuation<Void, Error>?
    var ownedTaskIdentifiers = Set<Int>()
    var activeFileMutations = 0
    var fileMutationWaiters: [CheckedContinuation<Void, Never>] = []
    var prevProgress = -1
    var fellBack = false
    /// §4 typed class for the eventual fallback. Set by the delegate when it
    /// classifies a non-206 status or a redirect/total/stash failure; consumed by
    /// finalize so the outcome is an EXPLICIT class, never inferred from on-disk
    /// side effects. `serverIgnoredRange` (Permanent) is the historical default
    /// for the bare `fellBack` path (status 200).
    var fellBackKind: RangeFallbackClass = .serverIgnoredRange
    var sizeLimitFailure: RangeDownloadSizeLimitError?
    /// Set when a segment could not be stashed (move/size-check failure). Carries
    /// the terminal error so didCompleteWithError finalizes instead of hanging.
    var stashError: Error?
    var httpStatus: Int?
    struct TransientResponse {
      let statusCode: Int?
      let retryAfter: Double?
      let cancelledTaskIdentifier: Int?
    }

    var transientResponses: [Int: TransientResponse] = [:]
    /// Whether a strong validator (ETag) was captured for this run. When false,
    /// resumable `.segN` state must not be trusted across attempts.
    var hasValidator = false
    /// Random run nonce persisted in `<dest>.cold-resume` for v2 cold staging.
    /// Nil disables v2 cold staging while keeping normal range transfer usable.
    var coldRunNonce: String?
    let sessionIdentifier: String

    /// §5.4: per-segment transient retry budget (caller-tunable).
    let maxSegmentAttempts: Int
    /// §5.4: number of transient retry attempts already spent per segment index.
    var segmentAttempts: [Int: Int] = [:]
    /// §5.4: segment indexes the stall watchdog cancelled, so didCompleteWithError
    /// treats the resulting NSURLErrorCancelled as a transient stall (retry),
    /// not an external user cancel (terminate).
    var stallCancelledIndexes: Set<Int> = []
    /// §5.4 (G2): segment indexes with a backoff retry already SCHEDULED (an
    /// asyncAfter pending) but not yet re-enqueued. A pending retry is invisible
    /// to `getAllTasks` (no live task exists during the backoff window), so a
    /// sibling segment's completion could otherwise re-increment this segment's
    /// attempt counter and schedule a DUPLICATE retry. Inserted when the
    /// asyncAfter is armed; cleared inside `enqueueSegment` when the real task is
    /// created. Both `retrySegmentIfUnderBudget` and the missing-segment
    /// re-enqueue gate on this set so a segment is never double-enqueued.
    var pendingRetryIndexes: Set<Int> = []
    /// §5.11 (single-run portion): wall-clock deadline; nil = unbounded. The
    /// cross-restart budget/deadline is owned by the shared-JS track.
    let deadline: Date?
    let maxTotalBytes: Int64?
    /// §5.4: last time ANY segment of this run made progress (didWriteData),
    /// used by the stall watchdog. Only foreground/active time should count.
    var lastProgressAt = Date()
    /// The URL this run is fetching, retained so the delegate can re-enqueue a
    /// single segment without re-plumbing it through every call.
    var url: URL?
    /// Final HTTPS response URL observed during probe (after any redirects).
    var finalURL: URL?
    /// Wakes a non-blocking wait for iOS protected-data availability on cancel.
    var protectedDataWaitCancelHook: (() -> Void)?

    init(channel: DownloadChannel, taskId: String, filePath: String,
         segmentCount: Int, sessionIdentifier: String,
         maxSegmentAttempts: Int, deadline: Date?, maxTotalBytes: Int64? = nil) {
      self.channel = channel
      self.taskId = taskId
      self.taskIdDigest = RangeDownloadLogic.sha256Hex(taskId)
      self.filePath = filePath
      self.segmentCount = segmentCount
      self.sessionIdentifier = sessionIdentifier
      self.maxSegmentAttempts = maxSegmentAttempts
      self.deadline = deadline
      self.maxTotalBytes = maxTotalBytes
    }

    func segPath(_ index: Int) -> String { "\(filePath).seg\(index)" }

    /// True once the wall-clock deadline (if any) has passed.
    var isPastDeadline: Bool {
      guard let deadline = deadline else { return false }
      return Date() >= deadline
    }
  }

  // Default retry/backoff/deadline knobs (§5.4 / §5.11 single-run). Caller-tunable
  // via RangeDownloadParams; these are platform configuration, not part of OCDS.
  private static let defaultMaxSegmentAttempts = 4
  private static let defaultRequestTimeoutSeconds: Double = 60
  private static let defaultStallTimeoutSeconds: Double = 30
  private static let defaultProtectedDataWaitTimeoutSeconds: TimeInterval = 30
  private static let defaultMaxProtectedDataWaitAttempts = 3
  // §5.4 backoff knobs now live on `RangeDownloadLogic` (used only by backoffDelay).

  override convenience init() {
    self.init(coldStageCache: RangeColdStageCache())
  }

  init(
    coldStageCache: RangeColdStageCache,
    fileManager: FileManager = .default,
    manifestProtection: RangeColdProtectionAdapter = DefaultRangeColdProtectionAdapter(),
    protectedDataAdapter: RangeProtectedDataAdapter = DefaultRangeProtectedDataAdapter(),
    protectedDataWaitTimeoutSeconds: TimeInterval = RangeDownloader.defaultProtectedDataWaitTimeoutSeconds,
    maxProtectedDataWaitAttempts: Int = RangeDownloader.defaultMaxProtectedDataWaitAttempts,
    stallWatchdogScheduler: @escaping (TimeInterval, @escaping () -> Void) -> Void = { delay, work in
      DispatchQueue.global().asyncAfter(deadline: .now() + delay, execute: work)
    }
  ) {
    self.coldStageCache = coldStageCache
    self.fileManager = fileManager
    self.manifestProtection = manifestProtection
    self.protectedDataAdapter = protectedDataAdapter
    self.protectedDataWaitTimeoutSeconds = max(0.05, protectedDataWaitTimeoutSeconds)
    self.maxProtectedDataWaitAttempts = max(1, maxProtectedDataWaitAttempts)
    self.stallWatchdogScheduler = stallWatchdogScheduler
    super.init()
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleBackgroundEventsNotification(_:)),
      name: Self.backgroundEventsNotification,
      object: nil
    )
  }

  // MARK: - Identifier <-> channel

  private static func sessionIdentifier(for channel: DownloadChannel) -> String {
    return "\(sessionIdentifierPrefix)\(channel.stringValue)"
  }

  /// Reverse-resolves a channel from a session identifier; nil if the
  /// identifier doesn't belong to this module (so we don't preempt it).
  private static func channel(forIdentifier identifier: String) -> DownloadChannel? {
    guard let channelName = RangeDownloadLogic.ownedSessionChannelName(forIdentifier: identifier) else {
      return nil
    }
    return DownloadChannel(fromString: channelName)
  }

  /// Entry point for AppDelegate / `OneKeyRangeDownloaderBackgroundBridge`.
  /// Returns `true` when `identifier` is owned by this module and the handler
  /// has been attached to the matching background session; returns `false`
  /// without touching `completionHandler` or creating any session otherwise.
  public func handleBackgroundSession(
    identifier: String,
    completionHandler: @escaping () -> Void
  ) -> Bool {
    guard Self.channel(forIdentifier: identifier) != nil else {
      return false
    }
    attachBackgroundEvents(
      identifier: identifier,
      completionHandler: completionHandler
    )
    return true
  }

  @objc private func handleBackgroundEventsNotification(_ note: Notification) {
    guard let identifier = note.userInfo?["identifier"] as? String,
          let handler = note.userInfo?["completionHandler"] as? () -> Void else { return }
    _ = handleBackgroundSession(
      identifier: identifier,
      completionHandler: handler
    )
  }

  private func attachBackgroundEvents(
    identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    let replacedHandler: (() -> Void)? = lock.withLockValue {
      backgroundCompletionHandlers.updateValue(
        completionHandler,
        forKey: identifier
      )
    }
    // UIKit should provide one live handler per session. Complete an older
    // handler on the main thread instead of leaking it if repeated.
    if let replacedHandler {
      if Thread.isMainThread {
        replacedHandler()
      } else {
        DispatchQueue.main.async(execute: replacedHandler)
      }
    }
    // Store the handler before creating the session. Delegate delivery can
    // begin immediately when a background relaunch reattaches this identifier.
    _ = session(forIdentifier: identifier)
  }

  // MARK: - Session cache

  private func session(forChannel channel: DownloadChannel, segmentCount: Int) -> URLSession {
    return session(forIdentifier: Self.sessionIdentifier(for: channel),
                   segmentCount: segmentCount)
  }

  private func session(forIdentifier identifier: String,
                       segmentCount: Int = RangeDownloader.defaultSegmentCount) -> URLSession {
    lock.lock()
    defer { lock.unlock() }
    if let existing = sessions[identifier] {
      return existing
    }
    let cfg = URLSessionConfiguration.background(withIdentifier: identifier)
    cfg.tlsMinimumSupportedProtocolVersion = .TLSv12
    cfg.isDiscretionary = false
    cfg.sessionSendsLaunchEvents = true
    cfg.httpMaximumConnectionsPerHost = segmentCount
    // §5.4: connection / request timeout. The session is cached per channel, so
    // this uses the default; per-run knobs are enforced by the JS-side deadline
    // and the in-app stall watchdog rather than re-creating the session. A
    // background session keeps the resource timeout generous so a legitimately
    // long suspended transfer is not killed by the OS resource clock (§5.10).
    cfg.timeoutIntervalForRequest = RangeDownloader.defaultRequestTimeoutSeconds
    let created = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    sessions[identifier] = created
    return created
  }

  // MARK: - Listeners

  public func addListener(_ callback: @escaping (RangeDownloadEvent) -> Void) -> Int {
    lock.lock(); defer { lock.unlock() }
    let id = nextListenerId
    nextListenerId += 1
    listeners[id] = callback
    return id
  }

  public func removeListener(_ id: Int) {
    lock.lock(); defer { lock.unlock() }
    listeners.removeValue(forKey: id)
  }

  private func emit(channel: DownloadChannel, taskId: String, type: String,
                    progress: Double, message: String) {
    let snapshot: [(RangeDownloadEvent) -> Void] = lock.withLockValue {
      Array(self.listeners.values)
    }
    guard !snapshot.isEmpty else { return }
    let wireMessage = channel.stringValue == DownloadChannel.bundle.stringValue && type == "fallback"
      ? "" : message
    let event = RangeDownloadEvent(
      channel: channel, taskId: taskId, type: type, progress: progress, message: wireMessage
    )
    for cb in snapshot { cb(event) }
  }

  // MARK: - Run table helpers

  private static func runKey(channel: DownloadChannel, taskId: String) -> String {
    return "\(channel.stringValue)|\(taskId)"
  }

  /// Must be called while holding `lock`.
  private func hasCancellationLocked(channel: String, taskIdDigest: String) -> Bool {
    let prefix = "\(channel)|"
    return cancellationWaiters.keys.contains { key in
      guard key.hasPrefix(prefix) else { return false }
      let taskId = String(key.dropFirst(prefix.count))
      return RangeDownloadLogic.sha256Hex(taskId) == taskIdDigest
    }
  }

  /// Legacy v1 taskDescription codec: "channel|taskId|segIndex".
  private static func encodeTaskDescription(channel: DownloadChannel, taskId: String,
                                            segIndex: Int) -> String {
    return "\(channel.stringValue)|\(taskId)|\(segIndex)"
  }

  /// Encodes a bounded v3 cold-recoverable taskDescription when a strong ETag,
  /// final HTTPS response URL, and persisted run nonce are available; falls back
  /// to legacy v1 otherwise.
  private static func encodeTaskDescription(state: RunState, url: URL,
                                            segIndex: Int,
                                            range: (start: Int64, end: Int64),
                                            nonce: String?) -> String {
    if let nonce,
       let finalURL = state.finalURL,
       let strongETag = RangeDownloadLogic.normalizedStrongETag(state.etag),
       let descriptor = RangeColdTaskDescriptor(
        channel: state.channel.stringValue,
        taskId: state.taskId,
        segIndex: segIndex,
        start: range.start,
        end: range.end,
        total: state.totalSize,
        urlString: url.absoluteString,
        finalURLString: finalURL.absoluteString,
        strongETag: strongETag,
        destFilePath: state.filePath,
        nonce: nonce
       ) {
      return descriptor.encode()
    }
    return encodeTaskDescription(channel: state.channel, taskId: state.taskId, segIndex: segIndex)
  }

  private static func decodeTaskDescription(_ desc: String) -> RangeTaskDescription? {
    RangeTaskDescription.decode(desc)
  }

  private func run(forKey key: String) -> RunState? {
    lock.withLockValue { self.runs[key] }
  }

  private func run(for task: URLSessionTask, in session: URLSession)
    -> (run: RunState, segIndex: Int)? {
    guard let desc = task.taskDescription else { return nil }
    guard let decoded = Self.decodeTaskDescription(desc) else { return nil }
    return lock.withLockValue {
      let state: RunState?
      let key: String
      switch decoded {
      case let .legacy(channelStr, taskId, _):
        guard let channel = DownloadChannel(fromString: channelStr) else { return nil }
        key = Self.runKey(channel: channel, taskId: taskId)
        state = runs[key]
      case .incompatibleColdV2:
        return nil
      case let .coldV3(descriptor):
        guard let matched = runs.first(where: {
          $0.value.channel.stringValue == descriptor.channel
            && $0.value.taskIdDigest == descriptor.taskIdDigest
        }) else { return nil }
        key = matched.key
        state = matched.value
      }
      guard cancellationWaiters[key] == nil,
            let state,
            sessions[state.sessionIdentifier] === session,
            state.ownedTaskIdentifiers.contains(task.taskIdentifier) else { return nil }
      return (state, decoded.segIndex)
    }
  }

  private func isActive(_ state: RunState) -> Bool {
    let key = Self.runKey(channel: state.channel, taskId: state.taskId)
    return lock.withLockValue { runs[key] === state && cancellationWaiters[key] == nil }
  }

  private func owns(_ task: URLSessionTask, state: RunState) -> Bool {
    let key = Self.runKey(channel: state.channel, taskId: state.taskId)
    return lock.withLockValue {
      runs[key] === state && cancellationWaiters[key] == nil
        && state.ownedTaskIdentifiers.contains(task.taskIdentifier)
    }
  }

  private func beginFileMutation(_ state: RunState) -> Bool {
    let key = Self.runKey(channel: state.channel, taskId: state.taskId)
    return lock.withLockValue {
      guard runs[key] === state && cancellationWaiters[key] == nil else { return false }
      state.activeFileMutations += 1
      return true
    }
  }

  private func endFileMutation(_ state: RunState) {
    let waiters: [CheckedContinuation<Void, Never>] = lock.withLockValue {
      state.activeFileMutations -= 1
      guard state.activeFileMutations == 0 else { return [] }
      let pending = state.fileMutationWaiters
      state.fileMutationWaiters.removeAll()
      return pending
    }
    waiters.forEach { $0.resume() }
  }

  // MARK: - Public entry

  /// Downloads [urlString] into [filePath] using concurrent background ranges.
  /// Returns `(.completed, filePath, nil, nil)` on success, or a typed fallback
  /// tuple `(.fallbackTransient | .fallbackPermanent, filePath, reason, kind)`
  /// when the caller should use its single-stream path. Transient network errors
  /// resolve to `.fallbackTransient` and KEEP the `.segN` files for the next
  /// attempt; permanent ones discard them.
  public func download(
    channel: DownloadChannel,
    taskId: String,
    urlString: String,
    filePath: String,
    expectedSha256: String?,
    segmentCount: Int?,
    minConcurrentBytes: Int64?,
    maxSegmentAttempts: Int? = nil,
    requestTimeoutSeconds: Double? = nil,
    stallTimeoutSeconds: Double? = nil,
    overallDeadlineSeconds: Double? = nil,
    maxTotalBytes: Int64? = nil,
    isCancelled: (() -> Bool)? = nil
  ) async -> (RangeDownloadClass, String, String?, RangeFallbackClass?, Error?) {
    let segCount = max(1, segmentCount ?? Self.defaultSegmentCount)
    let minBytes = minConcurrentBytes ?? Self.defaultMinConcurrentBytes
    let maxAttempts = max(1, maxSegmentAttempts ?? Self.defaultMaxSegmentAttempts)
    // §5.4: caller-tunable stall window for this run's watchdog; the background
    // URLSession's per-request timeout is cached per channel (see `session(...)`),
    // so the per-run request timeout is enforced via the deadline + stall watchdog
    // rather than re-creating the session.
    let stallSeconds = (stallTimeoutSeconds.map { $0 > 0 ? $0 : nil } ?? nil)
      ?? Self.defaultStallTimeoutSeconds
    _ = requestTimeoutSeconds // documented above; session timeout is channel-cached
    let deadline: Date? = {
      guard let s = overallDeadlineSeconds, s > 0 else { return nil }
      return Date().addingTimeInterval(s)
    }()
    let key = Self.runKey(channel: channel, taskId: taskId)

    guard let url = URL(string: urlString) else {
      return (.fallbackPermanent, filePath, "invalid url", .rangeUnsupported, URLError(.badURL))
    }
    // HTTPS-only: background URLSession + transport hardening.
    guard urlString.hasPrefix("https://") else {
      return (.fallbackPermanent, filePath, "url must use https", .redirectRejected, nil)
    }

    // §5.8 (G7): at most one live run per destination. A second download() for
    // the same key/filePath while one is in flight joins-or-fails-fast rather
    // than overwriting RunState and co-writing the same `.segN`. The guard keys
    // off `runs[key]` MEMBERSHIP, not `continuation != nil`: the continuation is
    // only assigned after probe + insert, so a `continuation != nil` test left a
    // window (insert → continuation assignment, and the synchronous
    // allSegmentsPresent fast path which never sets a continuation at all) where
    // a half-initialized run was invisible and a 2nd download() could overwrite
    // `runs[key]`. We fail fast (the caller retry loop re-drives cleanly) to
    // avoid join bookkeeping hangs.
    if lock.withLockValue({ runs[key] != nil || cancellationWaiters[key] != nil }) {
      return (.fallbackTransient, filePath,
              "another run is already active for this destination", .budgetExhausted, nil)
    }

    if isCancelled?() == true {
      return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
    }

    let probe: ProbeResult
    do {
      probe = try await self.probe(url: url, maxTotalBytes: maxTotalBytes)
    } catch let fallback as FallbackError {
      return (fallback.kind.failureClass, filePath, fallback.reason, fallback.kind, fallback.underlyingError)
    } catch {
      let retryable = Self.isRetryableNetworkError(error)
      let klass: RangeDownloadClass = retryable ? .fallbackTransient : .fallbackPermanent
      return (klass, filePath,
              "probe failed: \(error.localizedDescription)", retryable ? .transientNetwork : nil, error)
    }
    guard probe.supportsRange, probe.total >= minBytes else {
      return (.fallbackPermanent, filePath,
              "range unsupported or file too small", .rangeUnsupported, nil)
    }

    let state = RunState(
      channel: channel, taskId: taskId, filePath: filePath,
      segmentCount: segCount,
      sessionIdentifier: Self.sessionIdentifier(for: channel),
      maxSegmentAttempts: maxAttempts, deadline: deadline, maxTotalBytes: maxTotalBytes
    )
    state.totalSize = probe.total
    state.etag = probe.etag
    state.url = url
    state.finalURL = probe.finalURL
    state.hasValidator = (probe.etag?.isEmpty == false)
    state.ranges = RangeDownloadLogic.planRanges(total: probe.total, segments: segCount)
    state.segmentWritten = [Int64](repeating: 0, count: state.ranges.count)

    // §5.8 (G7): claim the destination slot atomically. Re-check membership under
    // the SAME lock hold as the insert so two download() calls that both passed
    // the early guard (which ran before their respective async probes) cannot
    // both insert — the loser fails fast and never co-writes `.segN`. From this
    // insert onward `runs[key]` membership is the single-flight authority, so a
    // half-initialized run (continuation not yet assigned, or the synchronous
    // fast path that never assigns one) is still observed as live by any racer.
    lock.lock()
    if isCancelled?() == true {
      lock.unlock()
      return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
    }
    if runs[key] != nil || cancellationWaiters[key] != nil {
      lock.unlock()
      return (.fallbackTransient, filePath,
              "another run is already active for this destination", .budgetExhausted, nil)
    }
    runs[key] = state
    lock.unlock()

    return await runDownloadLifecycle(
      state: state,
      url: url,
      expectedSha256: expectedSha256,
      stallSeconds: stallSeconds,
      isCancelled: isCancelled
    )
  }

  private func runDownloadLifecycle(
    state: RunState,
    url: URL,
    expectedSha256: String?,
    stallSeconds: Double,
    isCancelled: (() -> Bool)?
  ) async -> (RangeDownloadClass, String, String?, RangeFallbackClass?, Error?) {
    let channel = state.channel
    let taskId = state.taskId
    let filePath = state.filePath
    let key = Self.runKey(channel: channel, taskId: taskId)
    let ranges = state.ranges

    if isActive(state) {
      emit(channel: channel, taskId: taskId, type: "start", progress: 0, message: "")
    }

    do {
      try await runWithProtectedDataDeferral(
        state: state,
        ranges: ranges,
        isCancelled: isCancelled
      ) {
        try validateSavedSegments(state: state, ranges: ranges)
      }
      // If not every segment is already on disk, wait for the background
      // URLSession tasks to finish downloading the missing segments.
      if !allSegmentsPresent(state: state, ranges: ranges) {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          self.lock.lock()
          guard self.runs[key] === state,
                self.cancellationWaiters[key] == nil,
                isCancelled?() != true else {
            self.lock.unlock()
            cont.resume(throwing: CancellationError())
            return
          }
          state.continuation = cont
          state.lastProgressAt = Date()
          self.lock.unlock()
          // §5.4: start the bytes-stalled watchdog only once the run enters the
          // missing-segment network phase (after protected-data deferral and
          // ownership/cancel check, with continuation installed and
          // lastProgressAt reset so lock-wait time is not charged as stall).
          self.startStallWatchdog(state: state, stallSeconds: stallSeconds)
          self.reconcileAndStartTasks(state: state, url: url, ranges: ranges)
        }
      }
      // Single unified async assembly + SHA-256 verification boundary for both
      // ready-on-disk and delegate-completed runs.
      try await assembleAndVerify(
        state: state,
        ranges: ranges,
        expectedSha256: expectedSha256,
        isCancelled: isCancelled
      )
    } catch is CancellationError {
      _ = clearRun(key: key, state: state)
      return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
    } catch let lockedError as RangeDownloadLogic.ProtectedDataUnavailableError {
      guard clearRun(key: key, state: state), isCancelled?() != true else {
        return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
      }
      let reason = lockedError.localizedDescription
      emit(channel: channel, taskId: taskId, type: "fallback", progress: 0, message: reason)
      return (.fallbackTransient, filePath, reason, .transientNetwork, lockedError)
    } catch let fb as FallbackError {
      guard clearRun(key: key, state: state), isCancelled?() != true else {
        return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
      }
      emit(channel: channel, taskId: taskId, type: "fallback", progress: 0, message: fb.reason)
      return (fb.kind.failureClass, filePath, fb.reason, fb.kind, fb.underlyingError)
    } catch {
      guard clearRun(key: key, state: state), isCancelled?() != true else {
        return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
      }
      let reason = error.localizedDescription
      emit(channel: channel, taskId: taskId, type: "fallback", progress: 0, message: reason)
      let retryable = Self.isRetryableNetworkError(error)
      let klass: RangeDownloadClass = retryable ? .fallbackTransient : .fallbackPermanent
      return (klass, filePath, reason, retryable ? .transientNetwork : nil, error)
    }

    guard clearRun(key: key, state: state), isCancelled?() != true else {
      return (.fallbackTransient, filePath, "cancelled", .transientNetwork, CancellationError())
    }
    emit(channel: channel, taskId: taskId, type: "complete", progress: 100, message: "")
    return (.completed, filePath, nil, nil, nil)
  }

  @discardableResult
  private func clearRun(key: String, state: RunState) -> Bool {
    lock.lock()
    if runs[key] === state && cancellationWaiters[key] == nil {
      runs.removeValue(forKey: key)
      lock.unlock()
      return true
    }
    lock.unlock()
    return false
  }

  // MARK: - Range planning / probing

  private struct ProbeResult {
    let total: Int64
    let etag: String?
    let supportsRange: Bool
    let finalURL: URL?
  }

  struct FallbackError: Error {
    let reason: String
    let underlyingError: Error?
    /// §4 typed sub-class. Defaults to a Permanent `serverIgnoredRange` only so an
    /// un-annotated legacy throw keeps the previous "discard + single-stream"
    /// behavior; all new throw sites pass an explicit kind.
    let kind: RangeFallbackClass
    init(reason: String, kind: RangeFallbackClass = .serverIgnoredRange,
         underlyingError: Error? = nil) {
      self.reason = reason
      self.kind = kind
      self.underlyingError = underlyingError
    }
  }

  // HTTP status classification (classifyStatus), Retry-After parsing
  // (parseRetryAfterSeconds), Content-Range parsing and backoff math now live on
  // `RangeDownloadLogic` (OCDS §4 / §5). Callsites use `RangeDownloadLogic.<fn>`.

  private final class HeaderProbeDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let completion: (Result<URLResponse, Error>) -> Void
    private var result: Result<URLResponse, Error>?

    init(completion: @escaping (Result<URLResponse, Error>) -> Void) {
      self.completion = completion
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
      if result == nil { result = .success(response) }
      completionHandler(.cancel)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
      if request.url?.scheme?.lowercased() != "https" {
        result = .failure(FallbackError(reason: "rejected non-HTTPS redirect", kind: .redirectRejected))
        completionHandler(nil)
      } else {
        completionHandler(request)
      }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
      completion(result ?? .failure(error ?? URLError(.badServerResponse)))
    }
  }

  /// One-byte Range request on an ephemeral session to learn the total size and validator.
  private func probe(url: URL, maxTotalBytes: Int64?) async throws -> ProbeResult {
    var request = URLRequest(url: url)
    request.setValue("bytes=0-0", forHTTPHeaderField: "Range")
    let config = URLSessionConfiguration.ephemeral
    config.tlsMinimumSupportedProtocolVersion = .TLSv12

    let response: URLResponse = try await withCheckedThrowingContinuation { continuation in
      let delegate = HeaderProbeDelegate { continuation.resume(with: $0) }
      let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
      session.dataTask(with: request).resume()
      session.finishTasksAndInvalidate()
    }

    guard let http = response as? HTTPURLResponse else {
      throw FallbackError(reason: "no http response")
    }
    let finalURL = http.url
    if let finalURL, finalURL.scheme?.lowercased() != "https" {
      throw FallbackError(reason: "rejected non-HTTPS redirect", kind: .redirectRejected)
    }
    let etag = http.value(forHTTPHeaderField: "ETag")
    if http.statusCode == 206,
       let contentRange = http.value(forHTTPHeaderField: "Content-Range"),
       let parsed = RangeDownloadLogic.parseCompleteByteContentRange(contentRange) {
      if let maxTotalBytes {
        try RangeDownloadLogic.validateSize(incoming: parsed.total, maximum: maxTotalBytes)
      }
      return ProbeResult(total: parsed.total, etag: etag, supportsRange: true, finalURL: finalURL)
    }
    if http.statusCode == 200 || http.statusCode == 206 {
      if let maxTotalBytes, http.expectedContentLength >= 0 {
        try RangeDownloadLogic.validateSize(incoming: http.expectedContentLength, maximum: maxTotalBytes)
      }
      return ProbeResult(total: 0, etag: etag, supportsRange: false, finalURL: finalURL)
    }
    throw HTTPStatusError(statusCode: http.statusCode)
  }

  private func removeDirectSegmentArtifacts(
    destFilePath: String,
    rangeCount: Int,
    fileManager fm: FileManager
  ) throws {
    let destURL = URL(fileURLWithPath: destFilePath)
    let dirURL = destURL.deletingLastPathComponent()
    var checkedPaths = Set<String>()

    if (try? fm.attributesOfItem(atPath: dirURL.path)) != nil {
      let entries = try fm.contentsOfDirectory(atPath: dirURL.path)
      for entry in entries {
        guard RangeDownloadLogic.canonicalSegmentIndex(
          fileName: entry,
          forDestFilePath: destFilePath
        ) != nil else {
          continue
        }
        let segPath = dirURL.appendingPathComponent(entry).path
        try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
          atPath: segPath,
          fileManager: fm,
          failOnNonRegular: true
        )
        checkedPaths.insert(segPath)
      }
    }

    let upperIndex = max(rangeCount, Self.defaultSegmentCount)
    for idx in 0..<upperIndex {
      let segPath = "\(destFilePath).seg\(idx)"
      if checkedPaths.contains(segPath) { continue }
      try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
        atPath: segPath,
        fileManager: fm,
        failOnNonRegular: true
      )
    }

    let partialPath = "\(destFilePath).partial"
    try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
      atPath: partialPath,
      fileManager: fm,
      failOnNonRegular: true
    )
  }

  private func validateSavedSegments(state: RunState, ranges: [(start: Int64, end: Int64)]) throws {
    guard beginFileMutation(state) else { throw CancellationError() }
    defer { endFileMutation(state) }

    coldStageCache.precreateDirectoryIfNeeded()

    let fm = fileManager
    // Fail safely before accepting or writing any artifacts if `.partial` is
    // occupied by a directory, symlink, or other non-regular entry.
    let partialPath = "\(state.filePath).partial"
    if case .nonRegular = try RangeDownloadLogic.inspectArtifactPath(partialPath, fileManager: fm) {
      throw RangeDownloadLogic.ArtifactCollisionError(path: partialPath)
    }

    // Without an ETag the saved bytes cannot be tied to this server object.
    if !state.hasValidator {
      for idx in 0..<ranges.count {
        let segPath = state.segPath(idx)
        if case .nonRegular = try RangeDownloadLogic.inspectArtifactPath(segPath, fileManager: fm) {
          throw RangeDownloadLogic.ArtifactCollisionError(path: segPath)
        }
      }
      cleanupSegments(state: state, ranges: ranges)
      return
    }

    var savedBytes: Int64 = 0
    var validExisting = Set<Int>()
    do {
      for (idx, range) in ranges.enumerated() {
        let path = state.segPath(idx)
        let expectedLen = range.end - range.start + 1
        switch try RangeDownloadLogic.inspectArtifactPath(path, fileManager: fm) {
        case .absent:
          continue
        case .nonRegular:
          throw RangeDownloadLogic.ArtifactCollisionError(path: path)
        case let .regularFile(size):
          if let maximum = state.maxTotalBytes {
            try RangeDownloadLogic.validateSize(written: savedBytes, incoming: size, maximum: maximum)
          }
          if size == expectedLen {
            savedBytes += size
            validExisting.insert(idx)
            continue
          }
          if state.maxTotalBytes != nil {
            try fm.removeItem(atPath: path)
          }
        }
      }

      if let url = state.url,
         let finalURL = state.finalURL,
         let strongETag = RangeDownloadLogic.normalizedStrongETag(state.etag),
         let expectedIdentity = RangeColdResumeManifest.identityDigest(
          channel: state.channel.stringValue,
          taskId: state.taskId,
          destFilePath: state.filePath,
          urlString: url.absoluteString,
          finalURLString: finalURL.absoluteString,
          strongETag: strongETag,
          total: state.totalSize,
          segmentCount: ranges.count
         ) {
        let prepared = try RangeColdResumeManifest.prepareRunNonce(
          destFilePath: state.filePath,
          expectedIdentity: expectedIdentity,
          fileManager: fm,
          protection: manifestProtection,
          protectedDataAdapter: protectedDataAdapter,
          beforePublish: {
            // Identity changed or manifest was absent/invalidated (e.g. cancel,
            // Quick Fix directory removal, v1 manifest upgrade, or first run
            // without a matching manifest): invalidate staged bytes and remove
            // only canonical regular direct `.segN`/`.partial` artifacts BEFORE
            // publishing the fresh manifest. Any failure or canonical collision
            // propagates so the run fails closed.
            self.coldStageCache.invalidate(
              channel: state.channel.stringValue,
              taskId: state.taskId,
              destFilePath: state.filePath
            )
            try self.removeDirectSegmentArtifacts(
              destFilePath: state.filePath,
              rangeCount: ranges.count,
              fileManager: fm
            )
            validExisting.removeAll()
            savedBytes = 0
          }
        )
        if let prepared {
          lock.withLockValue { state.coldRunNonce = prepared.nonce }
          if prepared.reused {
            for (idx, range) in ranges.enumerated() {
              let expectedLen = range.end - range.start + 1
              guard let descriptor = RangeColdTaskDescriptor(
                channel: state.channel.stringValue,
                taskId: state.taskId,
                segIndex: idx,
                start: range.start,
                end: range.end,
                total: state.totalSize,
                urlString: url.absoluteString,
                finalURLString: finalURL.absoluteString,
                strongETag: strongETag,
                destFilePath: state.filePath,
                nonce: prepared.nonce
              ) else { continue }
              if validExisting.contains(idx) {
                // Avoid duplicate writes; drop any redundant staged copy.
                coldStageCache.removeEntry(descriptor: descriptor)
                continue
              }
              switch try RangeDownloadLogic.inspectArtifactPath(state.segPath(idx), fileManager: fm) {
              case .absent:
                break
              case .regularFile:
                continue
              case .nonRegular:
                throw RangeDownloadLogic.ArtifactCollisionError(path: state.segPath(idx))
              }
              if let maximum = state.maxTotalBytes {
                try RangeDownloadLogic.validateSize(written: savedBytes, incoming: expectedLen, maximum: maximum)
              }
              do {
                if try coldStageCache.adopt(descriptor: descriptor, toDestinationPath: state.segPath(idx)) {
                  savedBytes += expectedLen
                }
              } catch {
                // Post-move protection verification failed AND removing the
                // moved unsafe file failed: invalidate the manifest so no later
                // run can accept it, then fail closed.
                RangeColdResumeManifest.remove(destFilePath: state.filePath, fileManager: fm)
                lock.withLockValue { state.coldRunNonce = nil }
                throw error
              }
            }
          }
        } else {
          lock.withLockValue { state.coldRunNonce = nil }
        }
      } else {
        // Legacy v1 / non-strong-ETag / missing finalURL path: disable cold
        // staging and remove any prior cold-resume manifest + staged entries
        // without failing the run so a stale identity cannot be accepted later.
        RangeColdResumeManifest.remove(destFilePath: state.filePath, fileManager: fm)
        coldStageCache.invalidate(
          channel: state.channel.stringValue,
          taskId: state.taskId,
          destFilePath: state.filePath
        )
        lock.withLockValue { state.coldRunNonce = nil }
      }
    } catch is RangeDownloadSizeLimitError {
      cleanupSegments(state: state, ranges: ranges)
      throw RangeDownloadSizeLimitError()
    }
  }

  // MARK: - Task reconciliation (handles app relaunch)

  /// Ensures exactly one in-flight (or completed) artifact per missing segment:
  /// segments already on disk as `.segN` are skipped; segments that already
  /// have a running task in the (recreated) background session for THIS run are
  /// left alone; the rest get a fresh Range download task.
  private func reconcileAndStartTasks(state: RunState, url: URL,
                                      ranges: [(start: Int64, end: Int64)]) {
    let session = session(forChannel: state.channel, segmentCount: state.segmentCount)
    session.getAllTasks { [weak self] tasks in
      guard let self = self else { return }
      guard self.isActive(state) else { return }
      var liveIndexes = Set<Int>()
      for t in tasks {
        guard let desc = t.taskDescription,
              let decoded = Self.decodeTaskDescription(desc) else {
          // Unrecognized task description on our channel session — leave it.
          continue
        }
        // Only adopt tasks belonging to THIS run (same channel|taskId). Stale
        // tasks from a DIFFERENT taskId on the same channel session that point
        // at a different URL are cancelled so their segment indexes can't
        // collide with this run's.
        let belongsToThisRun = decoded.matches(
          channel: state.channel.stringValue,
          taskId: state.taskId
        )
        if belongsToThisRun {
          let idx = decoded.segIndex
          let (runNonce, expectedFinalURL) = self.lock.withLockValue {
            (state.coldRunNonce, state.finalURL)
          }
          switch decoded {
          case let .coldV3(descriptor):
            let expectedETag = RangeDownloadLogic.normalizedStrongETag(state.etag)
            let reqIfRange = RangeDownloadLogic.normalizedStrongETag(
              t.originalRequest?.value(forHTTPHeaderField: "If-Range")
            )
            let finalURLMatches: Bool = {
              guard let expectedFinalURL,
                    expectedFinalURL.scheme?.lowercased() == "https",
                    descriptor.finalURLDigest == RangeDownloadLogic.sha256Hex(expectedFinalURL.absoluteString) else {
                return false
              }
              if let currentURL = t.currentRequest?.url,
                 currentURL.absoluteString != t.originalRequest?.url?.absoluteString {
                guard currentURL.scheme?.lowercased() == "https",
                      RangeDownloadLogic.sha256Hex(currentURL.absoluteString) == descriptor.finalURLDigest else {
                  return false
                }
              }
              if let respURL = (t.response as? HTTPURLResponse)?.url {
                guard respURL.scheme?.lowercased() == "https",
                      RangeDownloadLogic.sha256Hex(respURL.absoluteString) == descriptor.finalURLDigest else {
                  return false
                }
              }
              return true
            }()
            let segAbsent = (try? RangeDownloadLogic.inspectArtifactPath(
              state.segPath(idx),
              fileManager: self.fileManager
            )) == .absent
            let matchesV3 = ranges.indices.contains(idx)
              && !liveIndexes.contains(idx)
              && segAbsent
              && t.originalRequest?.value(forHTTPHeaderField: "Range") == Self.rangeHeader(ranges[idx])
              && expectedETag != nil
              && reqIfRange == expectedETag
              && runNonce == descriptor.nonce
              && descriptor.start == ranges[idx].start
              && descriptor.end == ranges[idx].end
              && descriptor.total == state.totalSize
              && descriptor.urlDigest == RangeDownloadLogic.sha256Hex(url.absoluteString)
              && finalURLMatches
              && descriptor.destDigest == RangeDownloadLogic.sha256Hex(
                RangeDownloadLogic.canonicalDestinationPath(state.filePath)
              )
              && expectedETag.map({ RangeDownloadLogic.sha256Hex($0) == descriptor.etagDigest }) == true
            if !matchesV3 {
              if self.isActive(state) { t.cancel() }
              continue
            }
          case .incompatibleColdV2:
            // Deprecated v2 descriptor lacks final HTTPS response URL binding:
            // never adopt; cancel so a fresh v3 task starts.
            if self.isActive(state) { t.cancel() }
            continue
          case .legacy:
            if runNonce != nil {
              // Current run is bound to a strong-ETag v3 coldRunNonce: a restored
              // legacy v1 task cannot prove it belongs to the current ETag/finalURL
              // and may carry stale bytes. Cancel it regardless of maxTotalBytes
              // without claiming ownership or marking liveIndexes.
              if self.isActive(state) { t.cancel() }
              continue
            } else if state.maxTotalBytes != nil {
              let segAbsent = (try? RangeDownloadLogic.inspectArtifactPath(
                state.segPath(idx),
                fileManager: self.fileManager
              )) == .absent
              guard ranges.indices.contains(idx), !liveIndexes.contains(idx),
                    segAbsent,
                    t.originalRequest?.value(forHTTPHeaderField: "Range") == Self.rangeHeader(ranges[idx]) else {
                if self.isActive(state) { t.cancel() }
                continue
              }
            }
          }
          if let turl = t.originalRequest?.url,
             turl.absoluteString == url.absoluteString,
             t.state == .running || t.state == .suspended {
            let adopted = self.lock.withLockValue { () -> Bool in
              let key = Self.runKey(channel: state.channel, taskId: state.taskId)
              guard self.runs[key] === state,
                    self.cancellationWaiters[key] == nil else { return false }
              state.ownedTaskIdentifiers.insert(t.taskIdentifier)
              return true
            }
            if adopted { liveIndexes.insert(idx) }
          } else {
            // Same run id but different URL (etag/url changed) — drop it.
            if self.isActive(state) { t.cancel() }
          }
        }
        // Tasks for other taskIds on the same channel are left running so
        // concurrent downloads in the same channel are not disturbed.
      }
      for (idx, range) in ranges.enumerated() {
        if self.hasCanonicalRegularSegment(atPath: state.segPath(idx)) { continue }
        if liveIndexes.contains(idx) { continue }
        self.enqueueSegment(state: state, session: session, url: url,
                            idx: idx, range: range)
      }
      // It's possible every segment was already present but the early
      // allSegmentsPresent check raced a just-finished task; re-check.
      if self.allSegmentsPresent(state: state, ranges: ranges) {
        self.finishContinuation(state: state, with: nil, ranges: ranges)
      }
    }
  }

  /// Creates and starts a single Range download task for [idx]. Factored out of
  /// `reconcileAndStartTasks` so the delegate can re-enqueue ONE segment on a
  /// transient failure (§5.4) without touching the others. Caller must ensure no
  /// live task already exists for this index (double-enqueue guard).
  private static func rangeHeader(_ range: (start: Int64, end: Int64)) -> String {
    "bytes=\(range.start)-\(range.end)"
  }

  private func enqueueSegment(state: RunState, session: URLSession, url: URL,
                              idx: Int, range: (start: Int64, end: Int64)) {
    var req = URLRequest(url: url)
    req.setValue(Self.rangeHeader(range), forHTTPHeaderField: "Range")
    if let etag = state.etag { req.setValue(etag, forHTTPHeaderField: "If-Range") }
    let task = session.downloadTask(with: req)
    let runNonce = lock.withLockValue { state.coldRunNonce }
    task.taskDescription = Self.encodeTaskDescription(
      state: state, url: url, segIndex: idx, range: range, nonce: runNonce
    )
    // Reset this segment's progress estimate so a re-enqueued attempt doesn't
    // double-count bytes from the failed attempt in the aggregate progress.
    // §5.4 (G2): the real task now exists and is visible to `getAllTasks`, so
    // clear the pending-retry marker — the in-flight check is authoritative again.
    lock.lock()
    guard runs[Self.runKey(channel: state.channel, taskId: state.taskId)] === state,
          cancellationWaiters[Self.runKey(channel: state.channel, taskId: state.taskId)] == nil,
          state.continuation != nil, !state.fellBack else {
      lock.unlock()
      task.cancel()
      return
    }
    if idx < state.segmentWritten.count { state.segmentWritten[idx] = 0 }
    state.pendingRetryIndexes.remove(idx)
    state.lastProgressAt = Date()
    state.ownedTaskIdentifiers.insert(task.taskIdentifier)
    task.resume()
    lock.unlock()
  }

  private func recordNonPartialResponse(_ response: HTTPURLResponse, state: RunState,
                                        index: Int, cancelledTaskIdentifier: Int?) {
    let status = response.statusCode
    let kind = RangeDownloadLogic.classifyStatus(status)
    lock.withLockValue {
      guard !state.fellBack else { return }
      if kind.failureClass == .fallbackTransient {
        let previous = state.transientResponses[index]
        state.transientResponses[index] = RunState.TransientResponse(
          statusCode: status,
          retryAfter: RangeDownloadLogic.parseRetryAfterSeconds(response.value(forHTTPHeaderField: "Retry-After")),
          cancelledTaskIdentifier: cancelledTaskIdentifier ?? previous?.cancelledTaskIdentifier
        )
      } else {
        state.httpStatus = status
        state.fellBack = true
        state.fellBackKind = kind
      }
    }
  }

  /// §5.4: re-enqueue a single transient-failed segment under its attempt budget,
  /// with jittered exponential backoff (overridden by `Retry-After`). Returns true
  /// when a retry was scheduled; false when the budget/deadline is exhausted (the
  /// caller then finalizes the run as a resumable transient fallback). Must be
  /// called from a delegate callback for [idx].
  private func retrySegmentIfUnderBudget(state: RunState, idx: Int,
                                         retryAfter: Double?) -> Bool {
    // Deadline check first (§5.11 single-run bound).
    if state.isPastDeadline { return false }
    // §5.4 (G2): claim the pending-retry slot and bump the attempt counter under
    // ONE lock hold. If a retry is already pending for this idx (its asyncAfter
    // hasn't fired yet), a concurrent caller — e.g. a sibling segment's
    // completion driving the missing-segment re-enqueue — must NOT bump the
    // counter again nor arm a duplicate asyncAfter. Returning `true` here reports
    // "a retry is in flight for this segment" without scheduling a second one.
    let claim: (alreadyPending: Bool, attempts: Int)? = lock.withLockValue {
      let key = Self.runKey(channel: state.channel, taskId: state.taskId)
      guard runs[key] === state && cancellationWaiters[key] == nil else { return nil }
      if state.pendingRetryIndexes.contains(idx) {
        return (true, state.segmentAttempts[idx] ?? 0)
      }
      let n = (state.segmentAttempts[idx] ?? 0) + 1
      state.segmentAttempts[idx] = n
      state.pendingRetryIndexes.insert(idx)
      return (false, n)
    }
    guard let claim = claim else { return false }
    if claim.alreadyPending { return true }
    let attempts = claim.attempts
    if attempts > state.maxSegmentAttempts {
      // Over budget: release the slot we just claimed so a later genuine retry
      // (if any) isn't blocked, and report exhausted.
      lock.withLockValue { _ = state.pendingRetryIndexes.remove(idx) }
      return false
    }
    guard let url = lock.withLockValue({ state.url }) else {
      lock.withLockValue { _ = state.pendingRetryIndexes.remove(idx) }
      return false
    }
    let ranges = lock.withLockValue { state.ranges }
    guard idx < ranges.count else {
      lock.withLockValue { _ = state.pendingRetryIndexes.remove(idx) }
      return false
    }
    let range = ranges[idx]
    let delay = RangeDownloadLogic.backoffDelay(attempt: attempts, retryAfter: retryAfter)
    let session = session(forChannel: state.channel, segmentCount: state.segmentCount)
    let channelStr = state.channel.stringValue
    let taskId = state.taskId
    OneKeyLog.info("RangeDownloader",
                   "\(channelStr)/\(taskId): retry segment \(idx) attempt \(attempts)/\(state.maxSegmentAttempts) in \(String(format: "%.2f", delay))s")
    DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self = self else { return }
      // Bail if the run was cleared (cancel / finalize) or the segment landed
      // in the meantime, and guard against a double-enqueue. On every bail path
      // clear the pending-retry marker (G2) so it doesn't leak: either the slot
      // is moot (run gone / segment landed) or a real task already exists.
      guard self.isActive(state) else {
        self.lock.withLockValue { _ = state.pendingRetryIndexes.remove(idx) }
        return
      }
      if self.hasCanonicalRegularSegment(atPath: state.segPath(idx)) {
        self.lock.withLockValue { _ = state.pendingRetryIndexes.remove(idx) }
        return
      }
      session.getAllTasks { tasks in
        let alreadyLive = tasks.contains { t in
          guard self.owns(t, state: state) else { return false }
          guard let d = t.taskDescription,
                let decoded = Self.decodeTaskDescription(d),
                decoded.matches(channel: channelStr, taskId: taskId),
                decoded.segIndex == idx else { return false }
          return t.state == .running || t.state == .suspended
        }
        if alreadyLive {
          self.lock.withLockValue { _ = state.pendingRetryIndexes.remove(idx) }
          return
        }
        // enqueueSegment clears the pending marker once the real task exists.
        self.enqueueSegment(state: state, session: session, url: url,
                            idx: idx, range: range)
      }
    }
    return true
  }

  /// §4 (416): a segment got `416 Range Not Satisfiable`. Per §4 a bare 416 must
  /// NOT discard resumable bytes and must NOT blindly re-request the same range —
  /// the total/validator is re-evaluated first. We re-probe the URL:
  ///   • Probe fails / range no longer supported → transient; retry the segment
  ///     in place under budget (the network blip will clear), keeping `.segN`.
  ///   • Total or ETag CHANGED → the object changed under us; the planned ranges
  ///     are stale → object-change: wipe + restart (Permanent), so the run
  ///     re-plans against the new object instead of stitching mismatched bytes.
  ///   • Total/ETag UNCHANGED → the range is genuinely still valid (a transient
  ///     server hiccup); keep `.segN` and retry the segment normally.
  /// Must be called from a delegate callback for [idx]; runs the re-probe async.
  private func reevaluateSizeThenRetry(state: RunState, session: URLSession,
                                       idx: Int, retryAfter: Double?,
                                       ranges: [(start: Int64, end: Int64)]) {
    guard let url = lock.withLockValue({ state.url }) else {
      finalizeTransientFallback(state: state, idx: idx,
                                reason: "segment \(idx) 416 but url missing", ranges: ranges,
                                underlyingError: HTTPStatusError(statusCode: 416))
      return
    }
    let priorTotal = lock.withLockValue { state.totalSize }
    let priorEtag = lock.withLockValue { state.etag }
    let priorFinalURL = lock.withLockValue { state.finalURL }
    let channelStr = state.channel.stringValue
    let taskId = state.taskId
    OneKeyLog.info("RangeDownloader",
                   "\(channelStr)/\(taskId): segment \(idx) 416 — re-evaluating size before retry")
    Task { [weak self] in
      guard let self = self else { return }
      // Re-confirm the run is still live before acting on the re-probe.
      let stillLive = self.isActive(state)
      guard stillLive else { return }
      let probe: ProbeResult
      do {
        probe = try await self.probe(url: url, maxTotalBytes: state.maxTotalBytes)
      } catch let error as RangeDownloadSizeLimitError {
        self.markSizeLimitFailure(state, error: error)
        self.finalizePermanentFallback(state: state, session: session, ranges: ranges)
        return
      } catch let fallback as FallbackError where fallback.kind == .redirectRejected {
        self.lock.withLockValue {
          state.fellBack = true
          state.fellBackKind = .redirectRejected
        }
        self.finalizePermanentFallback(state: state, session: session, ranges: ranges)
        return
      } catch {
        // Re-probe itself failed → transient network condition. Retry the
        // segment in place; the original range is unchanged and `.segN` is kept.
        if self.retrySegmentIfUnderBudget(state: state, idx: idx, retryAfter: retryAfter) { return }
        self.finalizeTransientFallback(state: state, idx: idx,
                                       reason: "segment \(idx) 416; re-probe failed, retry budget exhausted",
                                       ranges: ranges, underlyingError: HTTPStatusError(statusCode: 416))
        return
      }
      let totalChanged = !probe.supportsRange || probe.total != priorTotal
      let etagChanged = (probe.etag?.isEmpty == false || priorEtag?.isEmpty == false)
        && (probe.etag != priorEtag)
      let finalURLChanged = (probe.finalURL != nil || priorFinalURL != nil)
        && (probe.finalURL?.absoluteString != priorFinalURL?.absoluteString)
      if totalChanged || etagChanged || finalURLChanged {
        // §4: the object or redirect target resource changed under us — the
        // planned `.segN` ranges no longer describe this resource. Object-change
        // → wipe + restart (Permanent) so a fresh run re-plans; never stitch
        // bytes from two different resources.
        OneKeyLog.info("RangeDownloader",
                       "\(channelStr)/\(taskId): segment \(idx) 416 → resource changed (total \(priorTotal)→\(probe.total), etag \(priorEtag ?? "nil")→\(probe.etag ?? "nil"), finalURLChanged=\(finalURLChanged)); wipe + restart")
        self.lock.withLockValue {
          state.fellBack = true
          state.fellBackKind = .multipartOrBadTotal
        }
        self.finalizePermanentFallback(state: state, session: session, ranges: ranges)
        return
      }
      // Total/validator unchanged → the 416 was a transient server hiccup; the
      // range is still valid. Keep `.segN` and retry this segment normally.
      OneKeyLog.info("RangeDownloader",
                     "\(channelStr)/\(taskId): segment \(idx) 416 → size unchanged (total \(priorTotal)); retrying range as-is")
      if self.retrySegmentIfUnderBudget(state: state, idx: idx, retryAfter: retryAfter) { return }
      self.finalizeTransientFallback(state: state, idx: idx,
                                     reason: "segment \(idx) 416; size unchanged, retry budget exhausted",
                                     ranges: ranges, underlyingError: HTTPStatusError(statusCode: 416))
    }
  }

  // backoffDelay (§5.4) now lives on `RangeDownloadLogic`.

  // MARK: - Stall watchdog (§5.4)

  /// Periodically checks whether the run has received any bytes within the stall
  /// window. A stalled segment task is cancelled so didCompleteWithError routes it
  /// through the in-place retry path. The watchdog stops itself when the run is no
  /// longer live (finalized / cancelled). It is intentionally lenient: it only
  /// fires when wall time since the last byte exceeds the window AND there is an
  /// in-flight task, so a suspended background transfer (which makes no JS/main
  /// progress while suspended) is not false-cancelled because the watchdog timer
  /// itself is also suspended with the app.
  private func startStallWatchdog(state: RunState, stallSeconds: Double) {
    let interval = max(5.0, stallSeconds / 2.0)
    stallWatchdogScheduler(interval) { [weak self, weak state] in
      guard let state = state else { return }
      self?.stallWatchdogTick(state: state, stallSeconds: stallSeconds, interval: interval)
    }
  }

  private func stallWatchdogTick(state: RunState, stallSeconds: Double, interval: Double) {
    guard isActive(state),
          lock.withLockValue({ state.continuation != nil }) else {
      return // run finalized / cancelled — stop.
    }
    let last = lock.withLockValue { state.lastProgressAt }
    let stalled = Date().timeIntervalSince(last) >= stallSeconds
    if stalled {
      let channelStr = state.channel.stringValue
      let taskId = state.taskId
      let session = session(forChannel: state.channel, segmentCount: state.segmentCount)
      session.getAllTasks { tasks in
        for t in tasks {
          guard self.owns(t, state: state) else { continue }
          guard let d = t.taskDescription,
                let decoded = Self.decodeTaskDescription(d),
                decoded.matches(channel: channelStr, taskId: taskId),
                t.state == .running else { continue }
          OneKeyLog.info("RangeDownloader",
                         "\(channelStr)/\(taskId): stall watchdog cancelling segment \(decoded.segIndex) (no bytes for \(String(format: "%.0f", stallSeconds))s)")
          // Mark this index as stall-cancelled so didCompleteWithError treats the
          // resulting NSURLErrorCancelled as a transient stall, not a user cancel.
          self.lock.lock(); state.stallCancelledIndexes.insert(decoded.segIndex); self.lock.unlock()
          t.cancel()
        }
      }
      // Re-stamp so we don't repeatedly cancel within the same window while the
      // cancel + retry round-trips.
      lock.lock(); state.lastProgressAt = Date(); lock.unlock()
    }
    // Reschedule.
    stallWatchdogScheduler(interval) { [weak self, weak state] in
      guard let state = state else { return }
      self?.stallWatchdogTick(state: state, stallSeconds: stallSeconds, interval: interval)
    }
  }

  private func hasCanonicalRegularSegment(atPath path: String) -> Bool {
    if case .regularFile = try? RangeDownloadLogic.inspectArtifactPath(
      path,
      fileManager: fileManager
    ) {
      return true
    }
    return false
  }

  private func allSegmentsPresent(state: RunState,
                                  ranges: [(start: Int64, end: Int64)]) -> Bool {
    for (idx, range) in ranges.enumerated() {
      let expected = range.end - range.start + 1
      let p = state.segPath(idx)
      guard case let .regularFile(size) = try? RangeDownloadLogic.inspectArtifactPath(
        p,
        fileManager: fileManager
      ), size == expected else {
        return false
      }
    }
    return true
  }

  private func markSizeLimitFailure(_ state: RunState, error: RangeDownloadSizeLimitError) {
    lock.withLockValue {
      state.sizeLimitFailure = error
      state.fellBack = true
      state.fellBackKind = .multipartOrBadTotal
    }
  }

  private func checkSegmentBudget(state: RunState, index: Int, received: Int64,
                                  expected: Int64, response: HTTPURLResponse?,
                                  cancelledTaskIdentifier: Int?) -> Bool {
    guard let maximum = state.maxTotalBytes else { return true }
    let status = response?.statusCode
    do {
      // A 200 response reports the size of the full object. Error bodies are
      // discarded immediately so their length cannot obscure the HTTP status.
      if status == 200 || status == 206 || status == nil {
        try RangeDownloadLogic.validateSize(incoming: max(received, expected), maximum: maximum)
      }
      if status == 206,
         let parsed = response?.value(forHTTPHeaderField: "Content-Range")
           .flatMap(RangeDownloadLogic.parseCompleteByteContentRange) {
        try RangeDownloadLogic.validateSize(incoming: parsed.total, maximum: maximum)
      }
    } catch {
      markSizeLimitFailure(state, error: RangeDownloadSizeLimitError())
      return false
    }
    if let response, response.statusCode != 206 {
      recordNonPartialResponse(response, state: state, index: index,
                               cancelledTaskIdentifier: cancelledTaskIdentifier)
      return false
    }
    return lock.withLockValue {
      guard !state.fellBack, state.ranges.indices.contains(index) else { return false }
      // The probe partitions its bounded total into disjoint slices, with
      // only one stored or live segment per slice during reconciliation.
      let range = state.ranges[index]
      guard RangeDownloadLogic.isWithinSegmentBounds(
        received: received, expected: expected, segmentBytes: range.end - range.start + 1
      ) else {
        state.fellBack = true
        state.fellBackKind = .multipartOrBadTotal
        return false
      }
      return true
    }
  }

  // MARK: - URLSessionDownloadDelegate

  public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                  didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                  totalBytesExpectedToWrite: Int64) {
    guard let (state, idx) = run(for: downloadTask, in: session) else { return }
    guard checkSegmentBudget(state: state, index: idx, received: totalBytesWritten,
                             expected: totalBytesExpectedToWrite,
                             response: downloadTask.response as? HTTPURLResponse,
                             cancelledTaskIdentifier: downloadTask.taskIdentifier) else {
      downloadTask.cancel()
      return
    }
    lock.lock()
    if idx < state.segmentWritten.count { state.segmentWritten[idx] = totalBytesWritten }
    // §5.4: stamp last-progress for the stall watchdog. Any byte on any segment
    // counts as the run making progress.
    state.lastProgressAt = Date()
    let sum = state.segmentWritten.reduce(0, +)
    let total = state.totalSize
    var emit = false
    if total > 0 {
      let p = Int((sum * 100) / total)
      // §5.7 monotonic non-decreasing: only emit on a strict increase, so a
      // transient re-enqueue (which resets segmentWritten[idx]=0 and dips the
      // aggregate) never ticks the bar backward — prevProgress is the run's
      // running max. A genuine restart resets prevProgress separately.
      if p > state.prevProgress { state.prevProgress = p; emit = true }
    }
    let progressValue = total > 0 ? Int((sum * 100) / total) : 0
    let channel = state.channel
    let taskId = state.taskId
    lock.unlock()
    if emit && isActive(state) {
      self.emit(channel: channel, taskId: taskId, type: "progress",
                progress: Double(progressValue), message: "")
    }
  }

  public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                  didFinishDownloadingTo location: URL) {
    guard let (state, idx) = run(for: downloadTask, in: session) else {
      handleColdDownloadCompletion(session: session, downloadTask: downloadTask, location: location)
      return
    }
    let ranges = lock.withLockValue { state.ranges }
    guard idx < ranges.count else { return }
    let range = ranges[idx]
    let expectedLen = range.end - range.start + 1
    guard checkSegmentBudget(state: state, index: idx, received: downloadTask.countOfBytesReceived,
                             expected: downloadTask.countOfBytesExpectedToReceive,
                             response: downloadTask.response as? HTTPURLResponse,
                             cancelledTaskIdentifier: nil) else { return }

    guard let http = downloadTask.response as? HTTPURLResponse else {
      lock.withLockValue {
        state.transientResponses[idx] = .init(statusCode: nil, retryAfter: nil, cancelledTaskIdentifier: nil)
      }
      return
    }
    if http.statusCode != 206 {
      recordNonPartialResponse(http, state: state, index: idx, cancelledTaskIdentifier: nil)
      return
    }
    // §5.9 + redirect target resource binding: verify response and current
    // request URLs are HTTPS and still point to the probed final resource.
    if let respURL = http.url, respURL.scheme?.lowercased() != "https" {
      lock.lock(); state.fellBack = true; state.fellBackKind = .redirectRejected; lock.unlock()
      return
    }
    if let currentURL = downloadTask.currentRequest?.url,
       currentURL.scheme?.lowercased() != "https" {
      lock.lock(); state.fellBack = true; state.fellBackKind = .redirectRejected; lock.unlock()
      return
    }
    if let expectedFinalURL = lock.withLockValue({ state.finalURL }) {
      guard let respURL = http.url,
            respURL.absoluteString == expectedFinalURL.absoluteString else {
        lock.lock(); state.fellBack = true; state.fellBackKind = .multipartOrBadTotal; lock.unlock()
        return
      }
      if let currentURL = downloadTask.currentRequest?.url,
         currentURL.absoluteString != expectedFinalURL.absoluteString {
        lock.lock(); state.fellBack = true; state.fellBackKind = .multipartOrBadTotal; lock.unlock()
        return
      }
    }

    // Verify response ETag against the probed validator before stashing bytes:
    // explicit conflicting ETags always fail permanently; bound strong-nonce
    // runs also require matching strong ETag evidence (reject absent ETag).
    let (expectedETag, runNonce) = lock.withLockValue { (state.etag, state.coldRunNonce) }
    if let expectedStrong = RangeDownloadLogic.normalizedStrongETag(expectedETag) {
      let respETag = http.value(forHTTPHeaderField: "ETag")
      if respETag != nil || runNonce != nil {
        guard RangeDownloadLogic.normalizedStrongETag(respETag) == expectedStrong else {
          lock.withLockValue { state.fellBack = true; state.fellBackKind = .multipartOrBadTotal }
          return
        }
      }
    } else if let expectedRaw = expectedETag?.trimmingCharacters(in: .whitespacesAndNewlines),
              !expectedRaw.isEmpty,
              let respRaw = http.value(forHTTPHeaderField: "ETag")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !respRaw.isEmpty,
              respRaw != expectedRaw {
      lock.withLockValue { state.fellBack = true; state.fellBackKind = .multipartOrBadTotal }
      return
    }

    // §5.5: reject multipart/byteranges — we requested exactly one range and can
    // only assemble a single contiguous body per segment.
    if let ctype = http.value(forHTTPHeaderField: "Content-Type")?.lowercased(),
       ctype.contains("multipart/byteranges") {
      lock.lock(); state.fellBack = true; state.fellBackKind = .multipartOrBadTotal; lock.unlock()
      return
    }
    // Verify the server's Content-Range strictly parses as a single complete
    // bytes range matching start/end and the probed total.
    let expectedTotal = lock.withLockValue { state.totalSize }
    guard let cr = http.value(forHTTPHeaderField: "Content-Range"),
          let parsedRange = RangeDownloadLogic.parseCompleteByteContentRange(cr),
          parsedRange.start == range.start,
          parsedRange.end == range.end,
          parsedRange.total == expectedTotal else {
      lock.lock(); state.fellBack = true; state.fellBackKind = .multipartOrBadTotal; lock.unlock()
      return
    }

    // Validate the downloaded body length BEFORE moving it into place: a
    // truncated 206 must never be stashed as a valid segment.
    let dest = state.segPath(idx)
    guard beginFileMutation(state) else { return }
    defer { endFileMutation(state) }
    do {
      let attrs = try fileManager.attributesOfItem(atPath: location.path)
      let size = attrs[.size] as? Int64
      if let maximum = state.maxTotalBytes, let size {
        try RangeDownloadLogic.validateSize(incoming: size, maximum: maximum)
      }
      guard attrs[.type] as? FileAttributeType == .typeRegular,
            let size = size, size == expectedLen else {
        throw NSError(domain: "RangeDownloader", code: -2, userInfo: [
          NSLocalizedDescriptionKey:
            "segment \(idx) truncated (got \(size.map(String.init) ?? "nil"), expected \(expectedLen))"
        ])
      }
      // Move the segment into place (temp file is deleted after return).
      // Fail safely without deleting if `dest` is a directory or symlink.
      let dir = (dest as NSString).deletingLastPathComponent
      if !fileManager.fileExists(atPath: dir) {
        try fileManager.createDirectory(atPath: dir, withIntermediateDirectories: true)
      }
      try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
        atPath: dest,
        fileManager: fileManager,
        failOnNonRegular: true
      )
      try fileManager.moveItem(at: location, to: URL(fileURLWithPath: dest))
    } catch let error as RangeDownloadSizeLimitError {
      markSizeLimitFailure(state, error: error)
    } catch {
      OneKeyLog.error("RangeDownloader",
                      "\(state.channel.stringValue)/\(state.taskId): failed to stash segment \(idx): \(error)")
      // Record the failure so didCompleteWithError finalizes the run with this
      // terminal error instead of waiting forever for a segment that will never
      // appear.
      lock.lock()
      if state.stashError == nil { state.stashError = error }
      lock.unlock()
    }
  }

  /// Cold-relaunch handler when `didFinishDownloadingTo` fires with no active
  /// in-memory `RunState`. Validates a v2 persisted taskDescription, request/
  /// response invariants, strong ETag, regular temp file, and bounds, then moves
  /// the temp bytes into the private protected stage cache before returning.
  /// Never writes to caller destination paths; fails closed on any mismatch,
  /// active-run/cancel race, legacy taskDescription, or BFU protection error.
  private func handleColdDownloadCompletion(
    session: URLSession,
    downloadTask: URLSessionDownloadTask,
    location: URL
  ) {
    guard let desc = downloadTask.taskDescription,
          case let .coldV3(descriptor) = Self.decodeTaskDescription(desc),
          let channel = DownloadChannel(fromString: descriptor.channel) else {
      return
    }
    let expectedSessionId = Self.sessionIdentifier(for: channel)
    let canStageCold: Bool = lock.withLockValue {
      guard sessions[expectedSessionId] === session else { return false }
      guard !hasCancellationLocked(channel: descriptor.channel, taskIdDigest: descriptor.taskIdDigest) else {
        return false
      }
      let hasLiveRun = runs.values.contains {
        $0.channel.stringValue == descriptor.channel && $0.taskIdDigest == descriptor.taskIdDigest
      }
      return !hasLiveRun
    }
    guard canStageCold else { return }

    guard let attrs = try? FileManager.default.attributesOfItem(atPath: location.path) else {
      return
    }
    let fileType = attrs[.type] as? FileAttributeType
    let isRegularFile = fileType == .typeRegular
    let isSymbolicLink = fileType == .typeSymbolicLink
    let fileSize = attrs[.size] as? Int64
    let http = downloadTask.response as? HTTPURLResponse

    let validation = RangeDownloadLogic.validateColdCompletion(
      descriptor: descriptor,
      originalRequestURL: downloadTask.originalRequest?.url,
      currentRequestURL: downloadTask.currentRequest?.url,
      originalRangeHeader: downloadTask.originalRequest?.value(forHTTPHeaderField: "Range"),
      originalIfRangeHeader: downloadTask.originalRequest?.value(forHTTPHeaderField: "If-Range"),
      responseURL: http?.url,
      statusCode: http?.statusCode,
      contentType: http?.value(forHTTPHeaderField: "Content-Type"),
      contentRange: http?.value(forHTTPHeaderField: "Content-Range"),
      responseETag: http?.value(forHTTPHeaderField: "ETag"),
      fileSize: fileSize,
      isRegularFile: isRegularFile,
      isSymbolicLink: isSymbolicLink,
      maxSegmentBytes: coldStageCache.config.maxSegmentBytes
    )
    guard case .success = validation else { return }

    let staged = coldStageCache.stage(tempFileURL: location, descriptor: descriptor)
    guard staged else { return }

    // Recheck both cancellation and active run after staging so a concurrent
    // cancel or replacement run never inherits a stale staged segment.
    let invalidatedDuringStage: Bool = lock.withLockValue {
      if hasCancellationLocked(channel: descriptor.channel, taskIdDigest: descriptor.taskIdDigest) {
        return true
      }
      return runs.values.contains {
        $0.channel.stringValue == descriptor.channel && $0.taskIdDigest == descriptor.taskIdDigest
      }
    }
    if invalidatedDuringStage {
      coldStageCache.removeEntry(descriptor: descriptor)
    }
  }

  public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let (state, idx) = run(for: task, in: session) else { return }
    defer { lock.withLockValue { _ = state.ownedTaskIdentifiers.remove(task.taskIdentifier) } }
    let ranges = lock.withLockValue { state.ranges }

    // A Permanent classification anywhere in the run (didFinishDownloadingTo set
    // `fellBack`) wins over per-segment retries: discard and single-stream.
    if lock.withLockValue({ state.fellBack }) {
      finalizePermanentFallback(state: state, session: session, ranges: ranges)
      return
    }

    let response = lock.withLockValue { state.transientResponses.removeValue(forKey: idx) }
    let cancelledAfterHTTPResponse = response?.cancelledTaskIdentifier == task.taskIdentifier
    if let error = error, !RangeDownloadLogic.canUseRecordedHTTPResponse(
      completionError: error, locallyCancelledBody: cancelledAfterHTTPResponse
    ) {
      let nsErr = error as NSError
      if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
        // Distinguish a stall-watchdog cancel (transient → retry this segment)
        // from an external/user cancel or our own permanent-fallback sibling
        // cancel (swallow). A genuine cancel never set stallCancelledIndexes.
        let wasStall = lock.withLockValue { state.stallCancelledIndexes.remove(idx) != nil }
        if wasStall {
          if retrySegmentIfUnderBudget(state: state, idx: idx, retryAfter: nil) { return }
          finalizeTransientFallback(state: state, idx: idx, reason: "segment \(idx) stalled; retry budget exhausted", ranges: ranges)
        } else {
          // Explicit cancel removes the run before delegate delivery. A live
          // run receiving -999 is an interrupted background transfer.
          finishContinuation(state: state, with: error, ranges: ranges)
        }
        return
      }
      // Only known transport failures are retryable. TLS/security and local I/O
      // failures must retain their original type for the update caller.
      if !Self.isRetryableNetworkError(error) {
        finishContinuation(state: state, with: error, ranges: ranges)
        return
      }
      if retrySegmentIfUnderBudget(state: state, idx: idx, retryAfter: nil) { return }
      finalizeTransientFallback(state: state, idx: idx,
                                reason: error.localizedDescription, ranges: ranges,
                                underlyingError: error)
      return
    }

    if let response {
      // Re-evaluate the object before retrying a 416 on the old range.
      if response.statusCode == 416 {
        reevaluateSizeThenRetry(state: state, session: session, idx: idx,
                                retryAfter: response.retryAfter, ranges: ranges)
        return
      }
      if retrySegmentIfUnderBudget(state: state, idx: idx, retryAfter: response.retryAfter) { return }
      finalizeTransientFallback(
        state: state, idx: idx,
        reason: "segment \(idx) throttled/5xx; retry budget exhausted", ranges: ranges,
        underlyingError: response.statusCode.map { HTTPStatusError(statusCode: $0) }
      )
      return
    }

    // A segment failed to stash (move/size-check failure in didFinishDownloadingTo).
    // A short/truncated body is transient (the bytes will be re-fetched), so retry
    // this segment under budget rather than failing the whole run.
    if let stashError = lock.withLockValue({ state.stashError }) {
      lock.withLockValue { state.stashError = nil }
      finishContinuation(state: state, with: stashError, ranges: ranges)
      return
    }

    if allSegmentsPresent(state: state, ranges: ranges) {
      finishContinuation(state: state, with: nil, ranges: ranges)
      return
    }
    // This task finished error==nil but not all segments are present. If any
    // tasks for THIS run are still in flight (or a backoff retry is pending),
    // wait. Otherwise re-enqueue the missing segment(s) under budget; only when a
    // segment's budget/deadline is exhausted do we finalize as a resumable
    // transient fallback (keeping `.segN`).
    let channel = state.channel
    let taskId = state.taskId
    session.getAllTasks { [weak self] tasks in
      guard let self = self else { return }
      let stillInFlight = tasks.contains { t in
        guard self.owns(t, state: state) else { return false }
        guard let d = t.taskDescription,
              let decoded = Self.decodeTaskDescription(d),
              decoded.matches(channel: channel.stringValue, taskId: taskId) else { return false }
        return t.state == .running || t.state == .suspended
      }
      if stillInFlight { return }
      // §5.4 (G2): a backoff retry pending for ANY missing segment has no live
      // task (it's a delayed asyncAfter), so it's invisible to `getAllTasks`
      // above. If one is pending, that scheduled retry will re-drive completion;
      // bail now rather than double-incrementing its attempt counter and arming
      // a duplicate retry.
      let pendingRetry = self.lock.withLockValue { !state.pendingRetryIndexes.isEmpty }
      if pendingRetry { return }
      // Re-check under no-in-flight: a just-finished stash may have completed.
      if self.allSegmentsPresent(state: state, ranges: ranges) {
        self.finishContinuation(state: state, with: nil, ranges: ranges)
        return
      }
      // Re-enqueue every missing segment that still has budget. `retrySegmentIf
      // UnderBudget` itself gates on `pendingRetryIndexes`, so a segment already
      // mid-backoff is reported as "in flight" (true) and never re-armed (G2).
      var anyRetryScheduled = false
      var exhaustedIdx: Int?
      for mIdx in ranges.indices
      where !self.hasCanonicalRegularSegment(atPath: state.segPath(mIdx)) {
        if self.retrySegmentIfUnderBudget(state: state, idx: mIdx, retryAfter: nil) {
          anyRetryScheduled = true
        } else if exhaustedIdx == nil {
          exhaustedIdx = mIdx
        }
      }
      if anyRetryScheduled { return }
      let missing = exhaustedIdx
        ?? ranges.indices.first { !self.hasCanonicalRegularSegment(atPath: state.segPath($0)) }
      self.finalizeTransientFallback(
        state: state, idx: missing ?? 0,
        reason: "segment \(missing.map(String.init) ?? "?") missing/truncated; retry budget exhausted",
        ranges: ranges)
    }
  }

  /// §4 Permanent: abandon sibling tasks, discard `.segN`, finalize the run with a
  /// Permanent fallback carrying the run's classified kind.
  private func finalizePermanentFallback(state: RunState, session: URLSession,
                                         ranges: [(start: Int64, end: Int64)]) {
    let channel = state.channel
    let taskId = state.taskId
    let kind = lock.withLockValue { state.fellBackKind }
    session.getAllTasks { [weak self] tasks in
      guard let self = self, self.isActive(state) else { return }
      for t in tasks {
        guard self.owns(t, state: state) else { continue }
        if let d = t.taskDescription,
           let decoded = Self.decodeTaskDescription(d),
           decoded.matches(channel: channel.stringValue, taskId: taskId) {
          t.cancel()
        }
      }
      if self.beginFileMutation(state) {
        self.cleanupSegments(state: state, ranges: ranges)
        self.endFileMutation(state)
      }
      let reason: String
      switch kind {
      case .serverIgnoredRange: reason = "server returned 200 to a Range request"
      case .multipartOrBadTotal: reason = "non-conforming 206 (multipart / range / total mismatch)"
      case .authExpired: reason = "auth expired (401/403); fetch a fresh signed URL"
      case .notFound: reason = "object not found (404/410)"
      case .redirectRejected: reason = "rejected non-HTTPS redirect"
      case .rangeUnsupported: reason = "range unsupported / non-retryable status"
      case .checksumMismatch: reason = "whole-file checksum mismatch"
      case .transientNetwork, .throttled, .budgetExhausted: reason = "permanent fallback"
      }
      let (status, sizeLimitFailure) = self.lock.withLockValue { (state.httpStatus, state.sizeLimitFailure) }
      let statusError = status.flatMap { $0 >= 400 ? HTTPStatusError(statusCode: $0) : nil }
      let underlyingError: Error? = sizeLimitFailure.map { $0 as Error } ?? statusError
      self.finishContinuation(state: state,
                              with: FallbackError(reason: reason, kind: kind,
                                                  underlyingError: underlyingError), ranges: ranges)
    }
  }

  /// §4 Transient: finalize the run as a RESUMABLE fallback. `.segN` files are
  /// intentionally KEPT so the next concurrent attempt resumes only the missing
  /// segment(s); never restart from byte 0 while resumable bytes exist.
  private func finalizeTransientFallback(state: RunState, idx: Int, reason: String,
                                         ranges: [(start: Int64, end: Int64)],
                                         underlyingError: Error? = nil) {
    finishContinuation(state: state,
                       with: FallbackError(reason: reason, kind: .budgetExhausted,
                                           underlyingError: underlyingError),
                       ranges: ranges)
  }

  /// §5.9: HTTPS-only on every redirect hop. A redirect to a non-HTTPS URL is
  /// rejected (Permanent, `redirectRejected`). Passing `nil` to the completion
  /// handler cancels the redirect; the task then completes with an error which
  /// our run classification turns into a Permanent fallback (we pre-mark the run
  /// so didCompleteWithError doesn't misread the cancel as transient).
  public func urlSession(_ session: URLSession, task: URLSessionTask,
                         willPerformHTTPRedirection response: HTTPURLResponse,
                         newRequest request: URLRequest,
                         completionHandler: @escaping (URLRequest?) -> Void) {
    if request.url?.scheme?.lowercased() != "https" {
      OneKeyLog.error("RangeDownloader", "blocked redirect to non-HTTPS URL")
      if let (state, _) = run(for: task, in: session) {
        lock.lock(); state.fellBack = true; state.fellBackKind = .redirectRejected; lock.unlock()
      }
      completionHandler(nil)
    } else {
      completionHandler(request)
    }
  }

  /// Called on the session delegate queue when all background events for this
  /// session have been delivered after a background relaunch.
  public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    let identifier = session.configuration.identifier
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      var handler: (() -> Void)?
      if let id = identifier {
        self.lock.lock()
        handler = self.backgroundCompletionHandlers.removeValue(forKey: id)
        self.lock.unlock()
      }
      handler?()
    }
  }

  // MARK: - Finalize

  private func finishContinuation(state: RunState, with error: Error?,
                                  ranges: [(start: Int64, end: Int64)]) {
    _ = ranges
    let cont: CheckedContinuation<Void, Error>? = lock.withLockValue {
      let c = state.continuation
      state.continuation = nil
      return c
    }
    guard let cont = cont else { return }
    if let error = error {
      cont.resume(throwing: error)
    } else {
      cont.resume(returning: ())
    }
  }

  private enum ProtectedDataWaitOutcome {
    case available
    case cancelled
    case timedOut
  }

  /// True only when `error` is a permission/protection error, protected data is
  /// currently unavailable, and at least one segment (or unreadable metadata)
  /// could be Class B/A protected. Never waits on unlocked filesystem errors.
  private func shouldWaitForProtectedData(
    error: Error,
    state: RunState,
    ranges: [(start: Int64, end: Int64)]
  ) -> Bool {
    guard RangeDownloadLogic.isProtectedDataAccessError(error) else {
      return false
    }
    guard !protectedDataAdapter.isProtectedDataAvailable else {
      return false
    }
    for idx in 0..<ranges.count {
      let segURL = URL(fileURLWithPath: state.segPath(idx))
      guard let prot = try? manifestProtection.currentProtection(at: segURL) else {
        return true
      }
      if prot >= .completeUnlessOpen {
        return true
      }
    }
    return false
  }

  /// Non-blocking bounded wait for `protectedDataDidBecomeAvailable`.
  /// Holds NO lock, NO delegate queue, and NO `activeFileMutations` while waiting,
  /// and honors both cancellation and the run's wall-clock deadline.
  private func waitForProtectedDataAvailable(
    state: RunState,
    isCancelled: (() -> Bool)?
  ) async -> ProtectedDataWaitOutcome {
    let remaining: TimeInterval
    if let deadline = state.deadline {
      remaining = min(deadline.timeIntervalSinceNow, protectedDataWaitTimeoutSeconds)
    } else {
      remaining = protectedDataWaitTimeoutSeconds
    }
    guard remaining > 0 else { return .timedOut }
    if !isActive(state) || isCancelled?() == true { return .cancelled }
    if protectedDataAdapter.isProtectedDataAvailable { return .available }

    final class ProtectedDataWaitBox: @unchecked Sendable {
      let lock = NSLock()
      var finished = false
      var cancelObserver: (@Sendable () -> Void)?
      var timerItem: DispatchWorkItem?
    }

    return await withCheckedContinuation { (cont: CheckedContinuation<ProtectedDataWaitOutcome, Never>) in
      let box = ProtectedDataWaitBox()

      // Guard resume strictly via an atomic transition inside `box`.
      let resumeOnce: @Sendable (ProtectedDataWaitOutcome) -> Void = { outcome in
        let (shouldResume, observerCleanup): (Bool, (@Sendable () -> Void)?) = box.lock.withLockValue {
          guard !box.finished else { return (false, nil) }
          box.finished = true
          let cleanup = box.cancelObserver
          box.cancelObserver = nil
          let item = box.timerItem
          box.timerItem = nil
          item?.cancel()
          return (true, cleanup)
        }
        guard shouldResume else { return }
        observerCleanup?()
        self.lock.withLockValue {
          state.protectedDataWaitCancelHook = nil
        }
        cont.resume(returning: outcome)
      }

      // 1. Register cancel hook first under `lock` so cancel() always wakes us,
      //    and `resumeOnce` clears it even if the observer fires synchronously.
      let cancelledBeforeRegister: Bool = lock.withLockValue {
        let key = Self.runKey(channel: state.channel, taskId: state.taskId)
        guard runs[key] === state && cancellationWaiters[key] == nil else {
          return true
        }
        state.protectedDataWaitCancelHook = { resumeOnce(.cancelled) }
        return false
      }
      if cancelledBeforeRegister || isCancelled?() == true {
        resumeOnce(.cancelled)
        return
      }

      // 2. Register observer outside `lock`; if synchronous delivery or cancel()
      //    already finalized the wait, run observer cleanup immediately.
      let registeredCleanup = protectedDataAdapter.observeProtectedDataDidBecomeAvailable {
        resumeOnce(.available)
      }
      let immediateCleanup: (@Sendable () -> Void)? = box.lock.withLockValue {
        if box.finished { return registeredCleanup }
        box.cancelObserver = registeredCleanup
        return nil
      }
      if let immediateCleanup {
        immediateCleanup()
        return
      }

      // 3. Re-check availability after observer registration to close lost-wakeup gap.
      if protectedDataAdapter.isProtectedDataAvailable {
        resumeOnce(.available)
        return
      }

      let workItem = DispatchWorkItem {
        resumeOnce(.timedOut)
      }
      let shouldSchedule: Bool = box.lock.withLockValue {
        guard !box.finished else { return false }
        box.timerItem = workItem
        return true
      }
      if shouldSchedule {
        DispatchQueue.global().asyncAfter(deadline: .now() + remaining, execute: workItem)
      }
    }
  }

  /// Shared bounded non-blocking deferral for protected-data reopen failures
  /// across both manifest validation (`validateSavedSegments`) and final
  /// assembly/SHA-256 (`assembleAndVerify`). Each attempt releases its active
  /// mutation reservation before returning/throwing, so no lock, delegate
  /// queue, or `activeFileMutations` is ever held while waiting.
  private func runWithProtectedDataDeferral(
    state: RunState,
    ranges: [(start: Int64, end: Int64)],
    isCancelled: (() -> Bool)?,
    attempt: () throws -> Void
  ) async throws {
    var protectedWaitAttempt = 0
    var lastLockedUnderlying: Error?
    while true {
      if !isActive(state) || isCancelled?() == true {
        throw CancellationError()
      }
      if state.isPastDeadline {
        if let lastLockedUnderlying {
          throw RangeDownloadLogic.ProtectedDataUnavailableError(
            underlyingError: lastLockedUnderlying,
            timedOut: true
          )
        }
        throw FallbackError(
          reason: "deadline exceeded before assembly",
          kind: .budgetExhausted
        )
      }
      do {
        try attempt()
        return
      } catch let error {
        let lockedUnderlying: Error?
        if let protectedErr = error as? RangeDownloadLogic.ProtectedDataUnavailableError {
          lockedUnderlying = protectedErr.underlyingError ?? protectedErr
        } else if shouldWaitForProtectedData(error: error, state: state, ranges: ranges) {
          lockedUnderlying = error
        } else {
          lockedUnderlying = nil
        }
        guard let lockedUnderlying else {
          throw error
        }
        lastLockedUnderlying = lockedUnderlying
        if protectedWaitAttempt >= maxProtectedDataWaitAttempts {
          throw RangeDownloadLogic.ProtectedDataUnavailableError(
            underlyingError: lockedUnderlying,
            timedOut: true
          )
        }
        protectedWaitAttempt += 1
        switch await waitForProtectedDataAvailable(state: state, isCancelled: isCancelled) {
        case .available:
          continue
        case .cancelled:
          throw CancellationError()
        case .timedOut:
          throw RangeDownloadLogic.ProtectedDataUnavailableError(
            underlyingError: lockedUnderlying,
            timedOut: true
          )
        }
      }
    }
  }

  /// Single unified async assembly + SHA-256 verification boundary.
  /// Acquires `beginFileMutation` only for active filesystem work and releases
  /// it before any protected-data availability wait. Incomplete `.partial`
  /// cleanup happens inside `concatenateAndFinish` before releasing mutation
  /// ownership so a cancelled run can never delete a replacement run's `.partial`.
  private func assembleAndVerify(
    state: RunState,
    ranges: [(start: Int64, end: Int64)],
    expectedSha256: String?,
    isCancelled: (() -> Bool)?
  ) async throws {
    try await runWithProtectedDataDeferral(
      state: state,
      ranges: ranges,
      isCancelled: isCancelled
    ) {
      try runAssemblyAttemptLocked(
        state: state,
        ranges: ranges,
        expectedSha256: expectedSha256
      )
    }
  }

  private func runAssemblyAttemptLocked(
    state: RunState,
    ranges: [(start: Int64, end: Int64)],
    expectedSha256: String?
  ) throws {
    guard beginFileMutation(state) else { throw CancellationError() }
    defer { endFileMutation(state) }
    try concatenateAndFinish(
      state: state,
      ranges: ranges,
      expectedSha256: expectedSha256
    )
  }

  private func concatenateAndFinish(state: RunState,
                                    ranges: [(start: Int64, end: Int64)],
                                    expectedSha256: String? = nil) throws {
    let filePath = state.filePath
    let partial = "\(filePath).partial"
    try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
      atPath: partial,
      fileManager: fileManager,
      failOnNonRegular: true
    )
    let partialURL = URL(fileURLWithPath: partial)
    var createdPartial = false
    var out: FileHandle?
    var outClosed = false
    defer {
      if !outClosed {
        try? out?.close()
      }
      if createdPartial {
        try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
          atPath: partial,
          fileManager: fileManager,
          failOnNonRegular: false
        )
      }
    }
    createdPartial = true
    try Data().write(to: partialURL, options: [])
    let writer = try FileHandle(forWritingTo: partialURL)
    out = writer
    // Stream each segment in fixed-size chunks so a full segment is never held
    // in RAM (mirrors the streamed SHA256 backstop below).
    let chunkSize = 1 * 1024 * 1024
    var written: Int64 = 0
    for (idx, range) in ranges.enumerated() {
      let segPath = state.segPath(idx)
      let expectedSize = range.end - range.start + 1
      switch try RangeDownloadLogic.inspectArtifactPath(segPath, fileManager: fileManager) {
      case .absent:
        throw NSError(
          domain: "RangeDownloader",
          code: -3,
          userInfo: [NSLocalizedDescriptionKey: "segment \(idx) missing during assembly"]
        )
      case .nonRegular:
        throw RangeDownloadLogic.ArtifactCollisionError(path: segPath)
      case .regularFile:
        break
      }
      var segmentBytes: Int64 = 0
      let inHandle = try FileHandle(forReadingFrom: URL(fileURLWithPath: segPath))
      defer { try? inHandle.close() }
      while try autoreleasepool(invoking: { () -> Bool in
        guard let data = try inHandle.read(upToCount: chunkSize), !data.isEmpty else {
          return false
        }
        if let maximum = state.maxTotalBytes {
          let count = Int64(data.count)
          try RangeDownloadLogic.validateSize(written: written, incoming: count, maximum: maximum)
          try RangeDownloadLogic.validateSize(written: segmentBytes, incoming: count, maximum: expectedSize)
          written += count
          segmentBytes += count
        }
        try writer.write(contentsOf: data)
        return true
      }) {}
      if state.maxTotalBytes != nil, segmentBytes != expectedSize {
        throw URLError(.networkConnectionLost)
      }
    }
    try writer.close()
    outClosed = true

    // Verify optional SHA-256 on `.partial` BEFORE promoting to `filePath` and
    // BEFORE removing `.segN`, so a protected-data reopen failure never destroys
    // valid adopted segments or reports a false checksum mismatch.
    if let expected = expectedSha256, !expected.isEmpty {
      let actual = try RangeDownloadLogic.calculateSHA256Throwing(partial)
      if actual.lowercased() != expected.lowercased() {
        // Cancellation takes precedence over checksum mismatch: if cancel()
        // reserved the run while hashing, let defer remove our partial and exit
        // as cancelled without emitting or returning a permanent failure.
        guard isActive(state) else {
          throw CancellationError()
        }
        try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
          atPath: partial,
          fileManager: fileManager,
          failOnNonRegular: false
        )
        createdPartial = false
        try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
          atPath: filePath,
          fileManager: fileManager,
          failOnNonRegular: false
        )
        cleanupSegments(state: state, ranges: ranges)
        let reason = "sha256 mismatch (expected \(expected), got \(actual))"
        OneKeyLog.error("RangeDownloader", "\(state.channel.stringValue)/\(state.taskId): \(reason)")
        throw FallbackError(reason: reason, kind: .checksumMismatch)
      }
    }

    try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
      atPath: filePath,
      fileManager: fileManager,
      failOnNonRegular: true
    )
    try fileManager.moveItem(atPath: partial, toPath: filePath)
    createdPartial = false
    cleanupSegments(state: state, ranges: ranges)
  }

  private func cleanupSegments(state: RunState, ranges: [(start: Int64, end: Int64)]) {
    for idx in 0..<ranges.count {
      try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
        atPath: state.segPath(idx),
        fileManager: fileManager,
        failOnNonRegular: false
      )
    }
    try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
      atPath: "\(state.filePath).partial",
      fileManager: fileManager,
      failOnNonRegular: false
    )
    RangeColdResumeManifest.remove(destFilePath: state.filePath, fileManager: fileManager)
    coldStageCache.invalidate(
      channel: state.channel.stringValue,
      taskId: state.taskId,
      destFilePath: state.filePath
    )
  }

  /// Cancels any in-flight background tasks for (channel|taskId) and then
  /// discards all segment artifacts. Cancel-then-delete prevents a still-running
  /// `nsurlsessiond` task from resurrecting a `.segN` we just deleted.
  public func cancel(channel: DownloadChannel, taskId: String,
                     filePath: String) async {
    let session = session(forChannel: channel, segmentCount: Self.defaultSegmentCount)
    let key = Self.runKey(channel: channel, taskId: taskId)
    var state: RunState?
    var pending: CheckedContinuation<Void, Error>?
    var protectedWaitCancel: (() -> Void)?
    let ownsCancellation: Bool = lock.withLockValue {
      guard cancellationWaiters[key] == nil else { return false }
      cancellationWaiters[key] = []
      state = runs[key]
      pending = state?.continuation
      state?.continuation = nil
      protectedWaitCancel = state?.protectedDataWaitCancelHook
      state?.protectedDataWaitCancelHook = nil
      return true
    }
    if !ownsCancellation {
      await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
        lock.lock()
        if cancellationWaiters[key] != nil {
          cancellationWaiters[key]?.append(waiter)
          lock.unlock()
        } else {
          lock.unlock()
          waiter.resume()
        }
      }
      return
    }
    pending?.resume(throwing: CancellationError())
    protectedWaitCancel?()
    // Cancel matching tasks first and wait for getAllTasks to return so the
    // cancels have been issued before we touch the files. The key stays reserved
    // during this asynchronous enumeration, including when no run was registered.
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      session.getAllTasks { tasks in
        for t in tasks {
          if let d = t.taskDescription,
             let decoded = Self.decodeTaskDescription(d),
             decoded.matches(channel: channel.stringValue, taskId: taskId) {
            t.cancel()
          }
        }
        cont.resume()
      }
    }
    // URLSession's serial delegate queue drains callbacks that had already
    // entered before cancellation. Later callbacks fail the run/task owner check.
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      session.delegateQueue.addOperation { cont.resume() }
    }
    if let state = state {
      await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
        lock.lock()
        if state.activeFileMutations == 0 {
          lock.unlock()
          cont.resume()
        } else {
          state.fileMutationWaiters.append(cont)
          lock.unlock()
        }
      }
    }
    discardArtifacts(filePath: filePath)
    coldStageCache.invalidate(
      channel: channel.stringValue,
      taskId: taskId,
      destFilePath: filePath
    )
    let waiters: [CheckedContinuation<Void, Never>] = lock.withLockValue {
      if let state = state, runs[key] === state { runs.removeValue(forKey: key) }
      return cancellationWaiters.removeValue(forKey: key) ?? []
    }
    waiters.forEach { $0.resume() }
  }

  /// True when at least one concurrent segment artifact survives for this file.
  ///
  /// The downloader cleans its `.segN` files itself on every *permanent*
  /// fallback (server returned 200 → `cleanupSegments` in didCompleteWithError;
  /// SHA mismatch → cleanup in concatenateAndFinish; Range unsupported → nothing
  /// was ever stashed) and deliberately RETAINS them on a *transient* one (a
  /// suspend/network drop that left "segment N missing/truncated"). So a
  /// surviving `.segN` is a reliable signal that the fallback is resumable —
  /// the caller uses it to avoid deleting bytes a later attempt can resume.
  public func hasArtifacts(filePath: String) -> Bool {
    for idx in 0..<Self.defaultSegmentCount {
      if hasCanonicalRegularSegment(atPath: "\(filePath).seg\(idx)") { return true }
    }
    return false
  }

  /// Discards all segment artifacts (used by the caller when falling back to
  /// single-stream so the bare slot is clean). Prefer `cancel(...)` when tasks
  /// may still be in flight; this file-only delete is for the post-fallback
  /// case where tasks have already been abandoned.
  public func discardArtifacts(filePath: String) {
    for idx in 0..<Self.defaultSegmentCount {
      try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
        atPath: "\(filePath).seg\(idx)",
        fileManager: fileManager,
        failOnNonRegular: false
      )
    }
    try? RangeDownloadLogic.removeCanonicalRegularFileIfPresent(
      atPath: "\(filePath).partial",
      fileManager: fileManager,
      failOnNonRegular: false
    )
    RangeColdResumeManifest.remove(destFilePath: filePath, fileManager: fileManager)
    coldStageCache.invalidate(destFilePath: filePath)
  }

  // MARK: - SHA256 (streaming backstop)

  // calculateSHA256 (§5.5) now lives on `RangeDownloadLogic`.
}

/// Explicit ObjC-visible bridge for AppDelegate's
/// `application(_:handleEventsForBackgroundURLSession:completionHandler:)`.
///
/// Host apps can invoke this via `NSClassFromString("OneKeyRangeDownloaderBackgroundBridge")`
/// + `perform(NSSelectorFromString("handleBackgroundSession:completionHandler:"), with: id, with: block)`
/// with a `@convention(block) () -> Void` handler without booting Nitro, React Native,
/// or MMKV before first unlock.
@objc(OneKeyRangeDownloaderBackgroundBridge)
public final class OneKeyRangeDownloaderBackgroundBridge: NSObject {
  @objc(handleBackgroundSession:completionHandler:)
  public static func handleBackgroundSession(
    _ identifier: String,
    completionHandler: @escaping () -> Void
  ) -> NSNumber {
    // Reject unknown identifiers statically BEFORE touching lazy `RangeDownloader.shared`
    // or any filesystem/session state.
    guard RangeDownloadLogic.ownedSessionChannelName(forIdentifier: identifier) != nil else {
      return NSNumber(value: false)
    }
    let handled = RangeDownloader.shared.handleBackgroundSession(
      identifier: identifier,
      completionHandler: completionHandler
    )
    return NSNumber(value: handled)
  }
}

private extension NSLock {
  func withLockValue<T>(_ body: () -> T) -> T {
    lock(); defer { unlock() }
    return body()
  }
}
