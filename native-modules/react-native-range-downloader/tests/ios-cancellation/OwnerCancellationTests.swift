final class AuditHeldSegmentProtocol: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    let response = HTTPURLResponse(url: request.url!, statusCode: 206,
                                   httpVersion: nil,
                                   headerFields: ["Content-Range": "bytes 0-99/100"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if request.url?.lastPathComponent != "new" {
      client?.urlProtocol(self, didLoad: Data(repeating: 7, count: 100))
      client?.urlProtocolDidFinishLoading(self)
    }
  }
  override func stopLoading() {}
}

enum AuditEnumeration {
  static let done = DispatchSemaphore(value: 0)
}

/// No-op URLSessionDownloadDelegate used solely to materialize real
/// URLSessionDownloadTask fixtures (request/redirect/response metadata) without
/// racing background callbacks into `RangeDownloader` when a test explicitly
/// drives `downloader.urlSession(_:downloadTask:didFinishDownloadingTo:)`.
final class FixtureDownloadSessionDelegate: NSObject, URLSessionDownloadDelegate {
  private let lock = NSLock()
  private var waiters: [Int: [() -> Void]] = [:]
  private var completed = Set<Int>()

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {}

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didCompleteWithError error: Error?
  ) {
    let callbacks: [() -> Void] = lock.withLockValue {
      completed.insert(task.taskIdentifier)
      return waiters.removeValue(forKey: task.taskIdentifier) ?? []
    }
    callbacks.forEach { $0() }
  }

  func waitUntilCompleted(_ task: URLSessionTask) async {
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      let alreadyDone: Bool = lock.withLockValue {
        if completed.contains(task.taskIdentifier) {
          return true
        }
        waiters[task.taskIdentifier, default: []].append { cont.resume() }
        return false
      }
      if alreadyDone { cont.resume() }
    }
  }
}

extension RangeDownloader {
  static func auditCancelledOwnerCannotReachReplacement() async throws {
    let downloader = RangeDownloader()
    let id = "owner-" + UUID().uuidString
    let key = runKey(channel: .bundle, taskId: id)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let oldPath = dir.appendingPathComponent("old.zip").path
    let newPath = dir.appendingPathComponent("new.zip").path
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    let blockerStarted = DispatchSemaphore(value: 0)
    let releaseQueue = DispatchSemaphore(value: 0)
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [AuditHeldSegmentProtocol.self]
    let session = URLSession(configuration: configuration, delegate: downloader, delegateQueue: queue)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }
    let oldState = RunState(channel: .bundle, taskId: id, filePath: oldPath,
                            segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
                            maxSegmentAttempts: 1, deadline: nil)
    oldState.segmentWritten = [0]
    oldState.totalSize = 100
    oldState.ranges = [(0, 99)]
    let oldTask = session.downloadTask(with: URL(string: "https://audit.invalid/old")!)
    oldTask.taskDescription = encodeTaskDescription(channel: .bundle, taskId: id, segIndex: 0)
    oldState.ownedTaskIdentifiers.insert(oldTask.taskIdentifier)
    downloader.runs[key] = oldState
    try Data([1, 2, 3]).write(to: URL(fileURLWithPath: oldPath + ".seg0"))
    oldTask.resume()
    for _ in 0..<100 {
      if oldTask.response != nil { break }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    precondition((oldTask.response as? HTTPURLResponse)?.statusCode == 206)
    queue.addOperation {
      blockerStarted.signal()
      precondition(releaseQueue.wait(timeout: .now() + 5) == .success)
    }
    precondition(blockerStarted.wait(timeout: .now() + 5) == .success)

    let owner = Task { await downloader.cancel(channel: .bundle, taskId: id, filePath: oldPath) }
    for _ in 0..<100 {
      if downloader.lock.withLockValue({ downloader.cancellationWaiters[key] != nil }) { break }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    precondition(downloader.lock.withLockValue({ downloader.cancellationWaiters[key] != nil }))
    let rejected = await downloader.download(channel: .bundle, taskId: id,
                                             urlString: "https://audit.invalid/new",
                                             filePath: newPath, expectedSha256: nil,
                                             segmentCount: 1, minConcurrentBytes: 1)
    precondition(rejected.0 != .completed && downloader.runs[key] === oldState)
    let joined = DispatchSemaphore(value: 0)
    let second = Task {
      await downloader.cancel(channel: .bundle, taskId: id, filePath: oldPath)
      joined.signal()
    }
    try await Task.sleep(nanoseconds: 10_000_000)
    precondition(joined.wait(timeout: .now()) == .timedOut)
    releaseQueue.signal()
    await owner.value
    await second.value
    precondition(joined.wait(timeout: .now()) == .success)
    precondition(downloader.runs[key] == nil && downloader.cancellationWaiters[key] == nil)
    precondition(oldTask.state != .running)
    precondition(!FileManager.default.fileExists(atPath: oldPath + ".seg0"))

    let newState = RunState(channel: .bundle, taskId: id, filePath: newPath,
                            segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
                            maxSegmentAttempts: 0, deadline: nil)
    newState.segmentWritten = [0]
    newState.totalSize = 100
    newState.ranges = [(0, 99)]
    let newURL = URL(string: "https://audit.invalid/new")!
    let newTask = session.downloadTask(with: URL(string: "https://audit.invalid/new")!)
    newTask.taskDescription = encodeTaskDescription(channel: .bundle, taskId: id, segIndex: 0)
    downloader.runs[key] = newState
    newTask.resume()
    downloader.reconcileAndStartTasks(state: newState, url: newURL, ranges: newState.ranges)
    for _ in 0..<100 {
      if downloader.lock.withLockValue({ newState.ownedTaskIdentifiers.contains(newTask.taskIdentifier) }) { break }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    precondition(downloader.lock.withLockValue({ newState.ownedTaskIdentifiers.contains(newTask.taskIdentifier) }))
    let staleLocation = dir.appendingPathComponent("late-old-body")
    try Data(repeating: 7, count: 100).write(to: staleLocation)
    downloader.urlSession(session, downloadTask: oldTask,
                          didFinishDownloadingTo: staleLocation)
    precondition(!FileManager.default.fileExists(atPath: newPath + ".seg0"))
    let completion = DispatchSemaphore(value: 0)
    let waiter = Task {
      do {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          downloader.lock.withLockValue { newState.continuation = cont }
        }
      } catch {}
      completion.signal()
    }
    for _ in 0..<100 {
      if downloader.lock.withLockValue({ newState.continuation != nil }) { break }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    precondition(downloader.lock.withLockValue({ newState.continuation != nil }))
    let staleProgress = Date(timeIntervalSinceNow: -10)
    downloader.lock.withLockValue { newState.lastProgressAt = staleProgress }
    downloader.stallWatchdogTick(state: oldState, stallSeconds: 1, interval: 100)
    precondition(downloader.lock.withLockValue({ newState.lastProgressAt == staleProgress }))
    downloader.urlSession(session, task: oldTask, didCompleteWithError: URLError(.timedOut))
    try await Task.sleep(nanoseconds: 10_000_000)
    precondition(completion.wait(timeout: .now()) == .timedOut)
    downloader.urlSession(session, downloadTask: oldTask,
                          didWriteData: 20, totalBytesWritten: 20,
                          totalBytesExpectedToWrite: 100)
    precondition(newState.segmentWritten == [0])
    let redirect = HTTPURLResponse(url: URL(string: "https://audit.invalid/old")!,
                                   statusCode: 302, httpVersion: nil, headerFields: nil)!
    downloader.urlSession(session, task: oldTask, willPerformHTTPRedirection: redirect,
                          newRequest: URLRequest(url: URL(string: "http://audit.invalid/old")!),
                          completionHandler: { _ in })
    precondition(!newState.fellBack)
    downloader.urlSession(session, downloadTask: newTask,
                          didWriteData: 20, totalBytesWritten: 20,
                          totalBytesExpectedToWrite: 100)
    precondition(newState.segmentWritten == [20])
    downloader.lock.withLockValue { newState.lastProgressAt = staleProgress }
    downloader.stallWatchdogTick(state: newState, stallSeconds: 1, interval: 100)
    precondition(downloader.lock.withLockValue({ newState.lastProgressAt > staleProgress }))
    downloader.finishContinuation(state: newState, with: CancellationError(), ranges: [])
    await waiter.value
  }

  static func auditCancelWaitsForActualWriter() async throws {
    let downloader = RangeDownloader()
    let id = "writer-" + UUID().uuidString
    let key = runKey(channel: .bundle, taskId: id)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let path = dir.appendingPathComponent("bundle.zip").path
    let session = URLSession(configuration: .ephemeral, delegate: downloader, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }
    let state = RunState(channel: .bundle, taskId: id, filePath: path,
                         segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
                         maxSegmentAttempts: 1, deadline: nil)
    let ranges: [(start: Int64, end: Int64)] = [(0, 2)]
    downloader.runs[key] = state
    try Data([1, 2, 3]).write(to: URL(fileURLWithPath: path + ".seg0"))
    precondition(downloader.beginFileMutation(state))
    let cancelled = DispatchSemaphore(value: 0)
    let cancelTask = Task {
      await downloader.cancel(channel: .bundle, taskId: id, filePath: path)
      cancelled.signal()
    }
    for _ in 0..<100 {
      if downloader.lock.withLockValue({ downloader.cancellationWaiters[key] != nil }) { break }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    precondition(downloader.lock.withLockValue({ downloader.cancellationWaiters[key] != nil }))
    precondition(cancelled.wait(timeout: .now()) == .timedOut)
    try downloader.concatenateAndFinish(state: state, ranges: ranges)
    downloader.endFileMutation(state)
    await cancelTask.value
    precondition(cancelled.wait(timeout: .now()) == .success)
    precondition(!FileManager.default.fileExists(atPath: path + ".seg0"))
    precondition(!FileManager.default.fileExists(atPath: path + ".partial"))
    precondition(downloader.runs[key] == nil)
    let replacement = RunState(channel: .bundle, taskId: id, filePath: path,
                               segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
                               maxSegmentAttempts: 1, deadline: nil)
    downloader.runs[key] = replacement
    try Data([9]).write(to: URL(fileURLWithPath: path + ".seg0"))
    precondition(!downloader.beginFileMutation(state))
    precondition(downloader.beginFileMutation(replacement))
    downloader.endFileMutation(replacement)
    let sentinel = try Data(contentsOf: URL(fileURLWithPath: path + ".seg0"))
    precondition(sentinel == Data([9]))
  }

  static func auditPermanentFallbackKeepsTaskOwner() async throws {
    let downloader = RangeDownloader()
    let id = "fallback-" + UUID().uuidString
    let key = runKey(channel: .bundle, taskId: id)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [AuditHeldSegmentProtocol.self]
    let session = URLSession(configuration: configuration, delegate: downloader, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }
    let oldPath = dir.appendingPathComponent("old.zip").path
    let oldState = RunState(channel: .bundle, taskId: id, filePath: oldPath,
                            segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
                            maxSegmentAttempts: 1, deadline: nil)
    oldState.fellBackKind = .authExpired
    let oldTask = session.downloadTask(with: URL(string: "https://audit.invalid/new")!)
    oldTask.taskDescription = encodeTaskDescription(channel: .bundle, taskId: id, segIndex: 0)
    oldState.ownedTaskIdentifiers.insert(oldTask.taskIdentifier)
    downloader.runs[key] = oldState
    oldTask.resume()
    let fallback = Task {
      do {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          downloader.lock.withLockValue { oldState.continuation = cont }
          downloader.finalizePermanentFallback(state: oldState, session: session, ranges: [])
        }
        preconditionFailure("permanent fallback completed as success")
      } catch is FallbackError {}
    }
    try await fallback.value
    precondition(AuditEnumeration.done.wait(timeout: .now() + 5) == .success)
    precondition(oldTask.state != .running)
    precondition(downloader.clearRun(key: key, state: oldState))

    let newPath = oldPath
    let newState = RunState(channel: .bundle, taskId: id, filePath: newPath,
                            segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
                            maxSegmentAttempts: 1, deadline: nil)
    downloader.runs[key] = newState
    let newTask = session.downloadTask(with: URL(string: "https://audit.invalid/new")!)
    newTask.taskDescription = encodeTaskDescription(channel: .bundle, taskId: id, segIndex: 0)
    newTask.resume()
    try Data([9]).write(to: URL(fileURLWithPath: newPath + ".seg0"))
    downloader.finalizePermanentFallback(state: oldState, session: session,
                                         ranges: [(0, 99)])
    precondition(AuditEnumeration.done.wait(timeout: .now() + 5) == .success)
    precondition(newTask.state == .running)
    let sentinel = try Data(contentsOf: URL(fileURLWithPath: newPath + ".seg0"))
    precondition(sentinel == Data([9]))
  }

  static func auditObjCBridgeAndBackgroundCompletionLifecycle() async throws {
    // 1. Verify ObjC dynamic lookup & perform(_:with:with:) with @convention(block)
    guard let bridgeClass = NSClassFromString("OneKeyRangeDownloaderBackgroundBridge") as? NSObject.Type else {
      preconditionFailure("OneKeyRangeDownloaderBackgroundBridge not visible to ObjC runtime")
    }
    let selector = NSSelectorFromString("handleBackgroundSession:completionHandler:")
    precondition(bridgeClass.responds(to: selector))

    var unknownCalled = false
    let unknownBlock: @convention(block) () -> Void = { unknownCalled = true }
    let unknownUnmanaged = bridgeClass.perform(
      selector,
      with: "com.unrelated.other.bg",
      with: unsafeBitCast(unknownBlock, to: AnyObject.self)
    )
    let unknownResult = unknownUnmanaged?.takeUnretainedValue() as? NSNumber
    precondition(unknownResult?.boolValue == false)
    precondition(!unknownCalled)

    // 2. Owned + duplicate completion handling on a dedicated RangeDownloader instance
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("bridge-audit-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let downloader = RangeDownloader(coldStageCache: RangeColdStageCache(rootURL: dir))
    let ownedId = "so.onekey.rangedownloader.bg.bundle"
    let session = URLSession(configuration: .ephemeral, delegate: downloader, delegateQueue: nil)
    downloader.sessions[ownedId] = session
    defer { session.invalidateAndCancel() }

    precondition(!downloader.handleBackgroundSession(identifier: "com.unknown.session", completionHandler: {
      preconditionFailure("unknown session must never invoke completion handler")
    }))
    precondition(!downloader.handleBackgroundSession(identifier: "so.onekey.bundleupdate.concurrent.bgfoo", completionHandler: {
      preconditionFailure("spoofed legacy prefix must never invoke completion handler")
    }))

    let firstDone = DispatchSemaphore(value: 0)
    var firstCount = 0
    var firstOnMain = false
    precondition(downloader.handleBackgroundSession(identifier: ownedId) {
      firstCount += 1
      firstOnMain = Thread.isMainThread
      firstDone.signal()
    })

    // Duplicate delivery for same identifier must complete prior handler once on main thread.
    let secondDone = DispatchSemaphore(value: 0)
    var secondCount = 0
    var secondOnMain = false
    precondition(downloader.handleBackgroundSession(identifier: ownedId) {
      secondCount += 1
      secondOnMain = Thread.isMainThread
      secondDone.signal()
    })
    precondition(firstDone.wait(timeout: .now() + 2) == .success)
    precondition(firstCount == 1 && firstOnMain)
    precondition(secondCount == 0)

    // Completing stored handler via main-thread drain matches urlSessionDidFinishEvents semantics.
    let stored = downloader.lock.withLockValue { downloader.backgroundCompletionHandlers.removeValue(forKey: ownedId) }
    precondition(stored != nil)
    DispatchQueue.main.async { stored?() }
    precondition(secondDone.wait(timeout: .now() + 2) == .success)
    precondition(secondCount == 1 && secondOnMain)
    precondition(downloader.lock.withLockValue { downloader.backgroundCompletionHandlers[ownedId] == nil })

    // Legacy identifier must also be accepted.
    let legacyId = "so.onekey.bundleupdate.concurrent.bg"
    let legacySession = URLSession(configuration: .ephemeral, delegate: downloader, delegateQueue: nil)
    downloader.sessions[legacyId] = legacySession
    defer { legacySession.invalidateAndCancel() }
    precondition(downloader.handleBackgroundSession(identifier: legacyId) {})
    _ = downloader.lock.withLockValue { downloader.backgroundCompletionHandlers.removeValue(forKey: legacyId) }
  }

  static func auditColdRecoveryStageAdoptAndCancelIsolation() async throws {
    final class ColdSegmentProtocol: URLProtocol {
      override class func canInit(with request: URLRequest) -> Bool { true }
      override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
      override func startLoading() {
        let etag = request.value(forHTTPHeaderField: "If-Range") ?? "\"etag-cold\""
        let status = request.url?.lastPathComponent == "status200" ? 200 : 206
        let respETag = request.url?.lastPathComponent == "badetag" ? "\"wrong\"" : etag
        let response = HTTPURLResponse(
          url: request.url!,
          statusCode: status,
          httpVersion: nil,
          headerFields: [
            "Content-Range": "bytes 0-15/32",
            "ETag": respETag,
          ]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(repeating: 0x42, count: 16))
        client?.urlProtocolDidFinishLoading(self)
      }
      override func stopLoading() {}
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("cold-recovery-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    let destDir = dir.appendingPathComponent("onekey-bundle-download", isDirectory: true)
    let destPath = destDir.appendingPathComponent("bundle.zip").path
    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let stageCache = RangeColdStageCache(rootURL: stageRoot)
    let downloader = RangeDownloader(coldStageCache: stageCache)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ColdSegmentProtocol.self]
    let fixtureDelegate = FixtureDownloadSessionDelegate()
    let session = URLSession(configuration: config, delegate: fixtureDelegate, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }

    let taskId = "cold-task-\(UUID().uuidString)"
    let url = URL(string: "https://cdn.onekey.so/ota/bundle.zip")!
    let strongETag = "\"etag-cold\""

    // Prepare initial run manifest so a persisted nonce exists before cold relaunch.
    let initialIdentity = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: taskId, destFilePath: destPath,
      urlString: url.absoluteString, finalURLString: url.absoluteString,
      strongETag: strongETag,
      total: 32, segmentCount: 2
    )!
    guard let initialPrepared = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath, expectedIdentity: initialIdentity
    ) else {
      preconditionFailure("failed to prepare initial cold resume manifest")
    }
    let nonce = initialPrepared.nonce
    let descriptor = RangeColdTaskDescriptor(
      channel: "bundle",
      taskId: taskId,
      segIndex: 0,
      start: 0,
      end: 15,
      total: 32,
      urlString: url.absoluteString,
      finalURLString: url.absoluteString,
      strongETag: strongETag,
      destFilePath: destPath,
      nonce: nonce
    )!

    func makeCompletedTask(url: URL, taskDesc: String, ifRange: String = strongETag) async throws -> URLSessionDownloadTask {
      var req = URLRequest(url: url)
      req.setValue("bytes=0-15", forHTTPHeaderField: "Range")
      req.setValue(ifRange, forHTTPHeaderField: "If-Range")
      let task = session.downloadTask(with: req)
      task.taskDescription = taskDesc
      task.resume()
      await fixtureDelegate.waitUntilCompleted(task)
      precondition(task.response != nil)
      return task
    }

    // 1. Valid cold completion stages into private cache, NOT caller destPath.
    let validTask = try await makeCompletedTask(url: url, taskDesc: descriptor.encode())
    let tempBody = dir.appendingPathComponent("temp-valid")
    let expectedBytes = Data(repeating: 0x5A, count: 16)
    try expectedBytes.write(to: tempBody)
    downloader.urlSession(session, downloadTask: validTask, didFinishDownloadingTo: tempBody)

    let stagedPath = stageRoot.appendingPathComponent(descriptor.stageFileName).path
    precondition(FileManager.default.fileExists(atPath: stagedPath))
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"))

    // 2. Fresh run with exact matching manifest + identity adopts staged segment into <dest>.seg0.
    let state = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil, maxTotalBytes: 32
    )
    state.totalSize = 32
    state.etag = strongETag
    state.hasValidator = true
    state.url = url
    state.finalURL = url
    state.ranges = [(0, 15), (16, 31)]
    let key = runKey(channel: .bundle, taskId: taskId)
    downloader.lock.withLockValue { downloader.runs[key] = state }
    try downloader.validateSavedSegments(state: state, ranges: state.ranges)
    precondition(state.coldRunNonce == nonce)
    precondition(FileManager.default.fileExists(atPath: destPath + ".seg0"))
    precondition(!FileManager.default.fileExists(atPath: stagedPath))
    let adoptedBytes = try Data(contentsOf: URL(fileURLWithPath: destPath + ".seg0"))
    precondition(adoptedBytes == expectedBytes)

    // 3. While active run exists, a stale/unowned task CANNOT stage into cold cache.
    let staleTemp = dir.appendingPathComponent("temp-stale")
    try Data(repeating: 0x99, count: 16).write(to: staleTemp)
    downloader.urlSession(session, downloadTask: validTask, didFinishDownloadingTo: staleTemp)
    precondition(!FileManager.default.fileExists(atPath: stagedPath))
    _ = downloader.clearRun(key: key, state: state)

    // 4. Legacy v1 cold completion fails closed (does not stage).
    let legacyTask = try await makeCompletedTask(
      url: url,
      taskDesc: encodeTaskDescription(channel: .bundle, taskId: taskId, segIndex: 0)
    )
    let legacyTemp = dir.appendingPathComponent("temp-legacy")
    try expectedBytes.write(to: legacyTemp)
    downloader.urlSession(session, downloadTask: legacyTask, didFinishDownloadingTo: legacyTemp)
    precondition(!FileManager.default.fileExists(atPath: stagedPath))

    // 5. Mismatched ETag cold completion fails closed.
    let badEtagURL = URL(string: "https://cdn.onekey.so/ota/badetag")!
    let badEtagDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 15, total: 32,
      urlString: badEtagURL.absoluteString, finalURLString: badEtagURL.absoluteString,
      strongETag: strongETag, destFilePath: destPath,
      nonce: nonce
    )!
    let badEtagTask = try await makeCompletedTask(url: badEtagURL, taskDesc: badEtagDesc.encode())
    let badTemp = dir.appendingPathComponent("temp-badetag")
    try expectedBytes.write(to: badTemp)
    downloader.urlSession(session, downloadTask: badEtagTask, didFinishDownloadingTo: badTemp)
    precondition(!FileManager.default.fileExists(atPath: stageRoot.appendingPathComponent(badEtagDesc.stageFileName).path))

    // 6. Cancel invalidates manifest & staged data; a late cold callback with old nonce
    //    cannot be adopted by a subsequent fresh run (new nonce generated).
    await downloader.cancel(channel: .bundle, taskId: taskId, filePath: destPath)
    precondition(!FileManager.default.fileExists(atPath: RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)))
    let postCancelTemp = dir.appendingPathComponent("temp-post-cancel")
    try expectedBytes.write(to: postCancelTemp)
    downloader.urlSession(session, downloadTask: validTask, didFinishDownloadingTo: postCancelTemp)
    precondition(FileManager.default.fileExists(atPath: stagedPath))

    let freshAfterCancel = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    freshAfterCancel.totalSize = 32
    freshAfterCancel.etag = strongETag
    freshAfterCancel.hasValidator = true
    freshAfterCancel.url = url
    freshAfterCancel.finalURL = url
    freshAfterCancel.ranges = [(0, 15), (16, 31)]
    downloader.lock.withLockValue { downloader.runs[key] = freshAfterCancel }
    try downloader.validateSavedSegments(state: freshAfterCancel, ranges: freshAfterCancel.ranges)
    precondition(freshAfterCancel.coldRunNonce != nil && freshAfterCancel.coldRunNonce != nonce)
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"))
    let secondNonce = freshAfterCancel.coldRunNonce!
    _ = downloader.clearRun(key: key, state: freshAfterCancel)

    // 7. Quick Fix removes onekey-bundle-download directory -> manifest gone ->
    //    late cold completion with secondNonce CANNOT be adopted by next run.
    let secondDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 15, total: 32,
      urlString: url.absoluteString, finalURLString: url.absoluteString,
      strongETag: strongETag, destFilePath: destPath,
      nonce: secondNonce
    )!
    let secondTask = try await makeCompletedTask(url: url, taskDesc: secondDesc.encode())
    try FileManager.default.removeItem(at: destDir)
    let postQuickFixTemp = dir.appendingPathComponent("temp-post-quickfix")
    try expectedBytes.write(to: postQuickFixTemp)
    downloader.urlSession(session, downloadTask: secondTask, didFinishDownloadingTo: postQuickFixTemp)

    let afterQuickFixState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    afterQuickFixState.totalSize = 32
    afterQuickFixState.etag = strongETag
    afterQuickFixState.hasValidator = true
    afterQuickFixState.url = url
    afterQuickFixState.finalURL = url
    afterQuickFixState.ranges = [(0, 15), (16, 31)]
    downloader.lock.withLockValue { downloader.runs[key] = afterQuickFixState }
    try downloader.validateSavedSegments(state: afterQuickFixState, ranges: afterQuickFixState.ranges)
    precondition(afterQuickFixState.coldRunNonce != nil && afterQuickFixState.coldRunNonce != secondNonce)
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"))
    let thirdNonce = afterQuickFixState.coldRunNonce!
    _ = downloader.clearRun(key: key, state: afterQuickFixState)

    // 8. Validator mismatch (new ETag) -> fresh nonce generated -> old staged bytes NOT adopted.
    let thirdDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 15, total: 32,
      urlString: url.absoluteString, finalURLString: url.absoluteString,
      strongETag: strongETag, destFilePath: destPath,
      nonce: thirdNonce
    )!
    let thirdTask = try await makeCompletedTask(url: url, taskDesc: thirdDesc.encode())
    let preChangeTemp = dir.appendingPathComponent("temp-pre-change")
    try expectedBytes.write(to: preChangeTemp)
    downloader.urlSession(session, downloadTask: thirdTask, didFinishDownloadingTo: preChangeTemp)

    let newEtagState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    newEtagState.totalSize = 32
    newEtagState.etag = "\"etag-new-version\""
    newEtagState.hasValidator = true
    newEtagState.url = url
    newEtagState.finalURL = url
    newEtagState.ranges = [(0, 15), (16, 31)]
    downloader.lock.withLockValue { downloader.runs[key] = newEtagState }
    try downloader.validateSavedSegments(state: newEtagState, ranges: newEtagState.ranges)
    precondition(newEtagState.coldRunNonce != nil && newEtagState.coldRunNonce != thirdNonce)
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"))
    _ = downloader.clearRun(key: key, state: newEtagState)

    // 9. Live v2 reconciliation (maxTotalBytes == nil): rejects mismatched nonce /
    //    If-Range / Range / duplicate segment, adopts only exact match.
    let heldConfig = URLSessionConfiguration.ephemeral
    heldConfig.protocolClasses = [AuditHeldSegmentProtocol.self]
    let heldSession = URLSession(configuration: heldConfig, delegate: downloader, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = heldSession
    defer { heldSession.invalidateAndCancel() }

    let liveURL = URL(string: "https://audit.invalid/new")!
    let liveState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil, maxTotalBytes: nil
    )
    liveState.totalSize = 100
    liveState.etag = "\"etag-live\""
    liveState.hasValidator = true
    liveState.url = liveURL
    liveState.finalURL = liveURL
    liveState.ranges = [(0, 99)]
    let liveNonce = RangeColdResumeManifest.generateNonce()
    liveState.coldRunNonce = liveNonce
    downloader.lock.withLockValue { downloader.runs[key] = liveState }

    let goodDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 99, total: 100,
      urlString: liveURL.absoluteString, finalURLString: liveURL.absoluteString,
      strongETag: "\"etag-live\"", destFilePath: destPath,
      nonce: liveNonce
    )!
    let badNonceDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 99, total: 100,
      urlString: liveURL.absoluteString, finalURLString: liveURL.absoluteString,
      strongETag: "\"etag-live\"", destFilePath: destPath,
      nonce: RangeColdResumeManifest.generateNonce()
    )!

    func startHeldV2(desc: String, range: String = "bytes=0-99", ifRange: String = "\"etag-live\"") -> URLSessionDownloadTask {
      var req = URLRequest(url: liveURL)
      req.setValue(range, forHTTPHeaderField: "Range")
      req.setValue(ifRange, forHTTPHeaderField: "If-Range")
      let t = heldSession.downloadTask(with: req)
      t.taskDescription = desc
      t.resume()
      return t
    }

    let wrongNonceTask = startHeldV2(desc: badNonceDesc.encode())
    let wrongIfRangeTask = startHeldV2(desc: goodDesc.encode(), ifRange: "\"other\"")
    let goodTask1 = startHeldV2(desc: goodDesc.encode())
    let duplicateGoodTask = startHeldV2(desc: goodDesc.encode())

    downloader.reconcileAndStartTasks(state: liveState, url: liveURL, ranges: liveState.ranges)
    for _ in 0..<200 {
      let adopted = downloader.lock.withLockValue { liveState.ownedTaskIdentifiers }
      if !adopted.isEmpty && wrongNonceTask.state != .running && wrongIfRangeTask.state != .running {
        break
      }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    let adoptedIds = downloader.lock.withLockValue { liveState.ownedTaskIdentifiers }
    precondition(adoptedIds.count == 1)
    precondition(adoptedIds.contains(goodTask1.taskIdentifier) || adoptedIds.contains(duplicateGoodTask.taskIdentifier))
    precondition(!adoptedIds.contains(wrongNonceTask.taskIdentifier))
    precondition(!adoptedIds.contains(wrongIfRangeTask.taskIdentifier))
    _ = downloader.clearRun(key: key, state: liveState)
  }

  static func auditDirectSegmentResumeMismatchAndCleanupFailure() async throws {
    final class FailingDirectSegFM: FileManager {
      let blockedPath: String
      var blockedAttempts = 0

      init(blockedPath: String) {
        self.blockedPath = URL(fileURLWithPath: blockedPath).resolvingSymlinksInPath().standardizedFileURL.path
        super.init()
      }

      override func removeItem(atPath path: String) throws {
        if URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path == blockedPath {
          blockedAttempts += 1
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        try super.removeItem(atPath: path)
      }

      override func removeItem(at URL: URL) throws {
        if URL.resolvingSymlinksInPath().standardizedFileURL.path == blockedPath {
          blockedAttempts += 1
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        try super.removeItem(at: URL)
      }
    }

    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("direct-seg-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    let destDir = root.appendingPathComponent("dest", isDirectory: true)
    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }

    let destPath = destDir.appendingPathComponent("bundle.zip").path
    let seg0Path = destPath + ".seg0"
    let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
    let url = URL(string: "https://cdn.onekey.so/ota/v1.zip")!
    let taskId = "direct-seg-task"
    let key = runKey(channel: .bundle, taskId: taskId)
    let ranges: [(Int64, Int64)] = [(0, 15), (16, 31)]
    let expectedSeg0 = Data(repeating: 0x3A, count: 16)

    // 1. Seed a valid manifest and direct .seg0 for ETag "v1".
    let idV1 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: taskId, destFilePath: destPath,
      urlString: url.absoluteString, finalURLString: url.absoluteString,
      strongETag: "\"v1\"",
      total: 32, segmentCount: 2
    )!
    guard let seeded = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath, expectedIdentity: idV1
    ) else {
      preconditionFailure("failed to seed v1 manifest")
    }
    try expectedSeg0.write(to: URL(fileURLWithPath: seg0Path))

    let downloader = RangeDownloader(coldStageCache: RangeColdStageCache(rootURL: stageRoot))

    // 2. Same identity: preserves direct .seg0 and reuses persisted nonce.
    let sameState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    sameState.totalSize = 32
    sameState.etag = "\"v1\""
    sameState.hasValidator = true
    sameState.url = url
    sameState.finalURL = url
    sameState.ranges = ranges
    downloader.lock.withLockValue { downloader.runs[key] = sameState }
    try downloader.validateSavedSegments(state: sameState, ranges: ranges)
    precondition(sameState.coldRunNonce == seeded.nonce)
    precondition(FileManager.default.fileExists(atPath: seg0Path))
    let preservedSeg0 = try Data(contentsOf: URL(fileURLWithPath: seg0Path))
    precondition(preservedSeg0 == expectedSeg0)
    _ = downloader.clearRun(key: key, state: sameState)

    // 3. Mismatched ETag with injected FileManager removal failure: fails closed,
    //    invokes the injected failure, and does NOT publish a fresh manifest.
    let failingFM = FailingDirectSegFM(blockedPath: seg0Path)
    let failingDownloader = RangeDownloader(
      coldStageCache: RangeColdStageCache(rootURL: stageRoot),
      fileManager: failingFM
    )
    let failState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    failState.totalSize = 32
    failState.etag = "\"v2\""
    failState.hasValidator = true
    failState.url = url
    failState.finalURL = url
    failState.ranges = ranges
    failingDownloader.lock.withLockValue { failingDownloader.runs[key] = failState }
    var threwCleanupError = false
    do {
      _ = try failingDownloader.validateSavedSegments(state: failState, ranges: ranges)
    } catch {
      threwCleanupError = true
    }
    precondition(threwCleanupError)
    precondition(failingFM.blockedAttempts > 0)
    precondition(failState.coldRunNonce == nil)
    precondition(!FileManager.default.fileExists(atPath: manifestPath))
    precondition(FileManager.default.fileExists(atPath: seg0Path))
    _ = failingDownloader.clearRun(key: key, state: failState)

    // 4. Mismatched ETag with normal FileManager: removes stale direct .seg0 and
    //    publishes a fresh manifest for "v2".
    let cleanState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    cleanState.totalSize = 32
    cleanState.etag = "\"v2\""
    cleanState.hasValidator = true
    cleanState.url = url
    cleanState.finalURL = url
    cleanState.ranges = ranges
    downloader.lock.withLockValue { downloader.runs[key] = cleanState }
    try downloader.validateSavedSegments(state: cleanState, ranges: ranges)
    precondition(cleanState.coldRunNonce != nil && cleanState.coldRunNonce != seeded.nonce)
    precondition(!FileManager.default.fileExists(atPath: seg0Path))
    precondition(FileManager.default.fileExists(atPath: manifestPath))
    _ = downloader.clearRun(key: key, state: cleanState)
  }

  static func auditBoundNonceCancelsLegacyV1TasksAndPreservesUnboundV1() async throws {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("legacy-v1-reconcile-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    let destDir = root.appendingPathComponent("dest", isDirectory: true)
    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }

    let downloader = RangeDownloader(coldStageCache: RangeColdStageCache(rootURL: stageRoot))
    let url = URL(string: "https://audit.invalid/new")!
    let destPath = destDir.appendingPathComponent("bundle.zip").path
    let taskId = "legacy-v1-reconcile"
    let key = runKey(channel: .bundle, taskId: taskId)

    func makeHeldSession() -> URLSession {
      let config = URLSessionConfiguration.ephemeral
      config.protocolClasses = [AuditHeldSegmentProtocol.self]
      let session = URLSession(configuration: config, delegate: downloader, delegateQueue: nil)
      downloader.sessions[sessionIdentifier(for: .bundle)] = session
      return session
    }

    func fetchAllTasks(in session: URLSession) async -> [URLSessionTask] {
      await withCheckedContinuation { cont in
        session.getAllTasks { tasks in cont.resume(returning: tasks) }
      }
    }

    // 1 & 2. Both unbounded (maxTotalBytes == nil) and bounded (maxTotalBytes != nil)
    // strong-ETag runs with a bound coldRunNonce MUST cancel any matching legacy v1
    // task (even with identical taskId, URL, and Range), without claiming ownership
    // or marking liveIndexes, enqueue a fresh v2 task, preserve unrelated taskIds,
    // and reject any racing didFinishDownloadingTo from the canceled legacy task.
    for maxTotalBytes: Int64? in [nil, 1024] {
      let session = makeHeldSession()
      defer { session.invalidateAndCancel() }

      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil, maxTotalBytes: maxTotalBytes
      )
      state.totalSize = 100
      state.etag = "\"etag-new\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = [(0, 99)]
      let boundNonce = RangeColdResumeManifest.generateNonce()
      state.coldRunNonce = boundNonce
      downloader.lock.withLockValue { downloader.runs[key] = state }
      let waiter = Task<Void, Never> {
        _ = try? await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          downloader.lock.withLockValue { state.continuation = cont }
        }
      }
      for _ in 0..<100 {
        if downloader.lock.withLockValue({ state.continuation != nil }) { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      defer {
        let pending = downloader.lock.withLockValue { () -> CheckedContinuation<Void, Error>? in
          let c = state.continuation
          state.continuation = nil
          return c
        }
        pending?.resume(returning: ())
        waiter.cancel()
      }

      var legacyReq = URLRequest(url: url)
      legacyReq.setValue("bytes=0-99", forHTTPHeaderField: "Range")
      legacyReq.setValue("\"etag-old\"", forHTTPHeaderField: "If-Range")
      let legacyTask = session.downloadTask(with: legacyReq)
      legacyTask.taskDescription = "bundle|\(taskId)|0"
      legacyTask.resume()

      var unrelatedReq = URLRequest(url: url)
      unrelatedReq.setValue("bytes=0-99", forHTTPHeaderField: "Range")
      let unrelatedTask = session.downloadTask(with: unrelatedReq)
      unrelatedTask.taskDescription = "bundle|unrelated-task|0"
      unrelatedTask.resume()

      downloader.reconcileAndStartTasks(state: state, url: url, ranges: state.ranges)
      for _ in 0..<200 {
        let owned = downloader.lock.withLockValue { state.ownedTaskIdentifiers }
        if !owned.isEmpty && legacyTask.state != .running {
          break
        }
        try await Task.sleep(nanoseconds: 1_000_000)
      }

      let owned = downloader.lock.withLockValue { state.ownedTaskIdentifiers }
      precondition(legacyTask.state != .running, "legacy v1 task must be cancelled when coldRunNonce is bound")
      precondition(!owned.contains(legacyTask.taskIdentifier), "canceled legacy v1 task must not be owned")
      precondition(!owned.contains(unrelatedTask.taskIdentifier), "unrelated task must not be owned")
      precondition(unrelatedTask.state == .running, "unrelated task must remain running")
      precondition(owned.count == 1, "exactly one fresh v2 task must be enqueued and owned")

      let allTasks = await fetchAllTasks(in: session)
      let freshTask = allTasks.first { owned.contains($0.taskIdentifier) }
      precondition(freshTask != nil, "fresh v2 task must exist in session")
      let freshDesc = freshTask?.taskDescription ?? ""
      precondition(freshDesc.hasPrefix("okrd3|"), "fresh task must use v3 taskDescription")
      precondition(freshDesc.hasSuffix("|\(boundNonce)"), "fresh v3 task must carry current bound coldRunNonce")
      precondition(freshTask?.originalRequest?.value(forHTTPHeaderField: "If-Range") == "\"etag-new\"")

      // Simulate a racing didFinishDownloadingTo for the canceled legacy v1 task:
      // neither direct .seg0 nor cold stage cache may adopt/copy its stale bytes.
      let staleTemp = root.appendingPathComponent("stale-v1-\(UUID().uuidString).tmp")
      try Data(repeating: 0xAA, count: 100).write(to: staleTemp)
      downloader.urlSession(session, downloadTask: legacyTask, didFinishDownloadingTo: staleTemp)
      precondition(!FileManager.default.fileExists(atPath: state.segPath(0)),
                   "racing canceled legacy v1 callback must not write direct segment")
      let stagedEntries = (try? FileManager.default.contentsOfDirectory(atPath: stageRoot.path)) ?? []
      precondition(stagedEntries.isEmpty,
                   "racing canceled legacy v1 callback must not stage bytes")

      _ = downloader.clearRun(key: key, state: state)
    }

    // 3. Existing unbound v1 behavior (coldRunNonce == nil, both unbounded and bounded):
    //    matching legacy v1 task is adopted and no duplicate task is enqueued.
    for maxTotalBytes: Int64? in [nil, 1024] {
      let session = makeHeldSession()
      defer { session.invalidateAndCancel() }

      let unboundState = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil, maxTotalBytes: maxTotalBytes
      )
      unboundState.totalSize = 100
      unboundState.etag = nil
      unboundState.hasValidator = false
      unboundState.url = url
      unboundState.ranges = [(0, 99)]
      unboundState.coldRunNonce = nil
      downloader.lock.withLockValue { downloader.runs[key] = unboundState }

      var legacyReq = URLRequest(url: url)
      legacyReq.setValue("bytes=0-99", forHTTPHeaderField: "Range")
      let legacyTask = session.downloadTask(with: legacyReq)
      legacyTask.taskDescription = "bundle|\(taskId)|0"
      legacyTask.resume()

      downloader.reconcileAndStartTasks(state: unboundState, url: url, ranges: unboundState.ranges)
      for _ in 0..<200 {
        let owned = downloader.lock.withLockValue { unboundState.ownedTaskIdentifiers }
        if !owned.isEmpty { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }

      let owned = downloader.lock.withLockValue { unboundState.ownedTaskIdentifiers }
      precondition(owned == [legacyTask.taskIdentifier],
                   "unbound legacy run must still adopt matching v1 task")
      precondition(legacyTask.state == .running,
                   "adopted legacy v1 task must remain running")
      let allTasks = await fetchAllTasks(in: session)
      precondition(allTasks.count == 1,
                   "unbound legacy run must not enqueue a duplicate task")

      _ = downloader.clearRun(key: key, state: unboundState)
    }
  }

  static func auditCanonicalArtifactCollisionsAndZeroPaddedPreservation() async throws {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("canonical-artifact-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    let destDir = root.appendingPathComponent("dest", isDirectory: true)
    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }

    let downloader = RangeDownloader(coldStageCache: RangeColdStageCache(rootURL: stageRoot))
    let destPath = destDir.appendingPathComponent("bundle.zip").path
    let url = URL(string: "https://cdn.onekey.so/ota/v1.zip")!
    let taskId = "canonical-task"
    let key = runKey(channel: .bundle, taskId: taskId)
    let ranges: [(Int64, Int64)] = [(0, 15), (16, 31)]

    // Create zero-padded unrelated file & directory siblings plus ordinary canonical .seg0.
    let zeroPaddedFile = destPath + ".seg0009"
    let zeroPaddedDir = destPath + ".seg0010"
    let zeroPaddedNested = URL(fileURLWithPath: zeroPaddedDir).appendingPathComponent("keep.txt")
    try Data("keep-file".utf8).write(to: URL(fileURLWithPath: zeroPaddedFile))
    try FileManager.default.createDirectory(atPath: zeroPaddedDir, withIntermediateDirectories: true)
    try Data("keep-dir".utf8).write(to: zeroPaddedNested)
    try Data(repeating: 0x11, count: 16).write(to: URL(fileURLWithPath: destPath + ".seg0"))

    // 1. Mismatch cleanup removes canonical regular .seg0 but preserves zero-padded file & dir.
    let mismatchState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    mismatchState.totalSize = 32
    mismatchState.etag = "\"v1\""
    mismatchState.hasValidator = true
    mismatchState.url = url
    mismatchState.finalURL = url
    mismatchState.ranges = ranges
    downloader.lock.withLockValue { downloader.runs[key] = mismatchState }
    try downloader.validateSavedSegments(state: mismatchState, ranges: ranges)
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"))
    precondition(FileManager.default.fileExists(atPath: zeroPaddedFile))
    precondition(FileManager.default.fileExists(atPath: zeroPaddedNested.path))
    _ = downloader.clearRun(key: key, state: mismatchState)

    // 2. Canonical directory collision at .seg0 fails safely in BOTH bounded and unbounded modes,
    //    and is never deleted by validateSavedSegments, cleanupSegments, or discardArtifacts.
    let canonicalDir = destPath + ".seg0"
    let canonicalNested = URL(fileURLWithPath: canonicalDir).appendingPathComponent("important.txt")
    try FileManager.default.createDirectory(atPath: canonicalDir, withIntermediateDirectories: true)
    try Data("never-delete".utf8).write(to: canonicalNested)

    for maxTotal: Int64? in [nil, 64] {
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil, maxTotalBytes: maxTotal
      )
      state.totalSize = 32
      state.etag = "\"v1\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }
      var caughtCollision = false
      do {
        try downloader.validateSavedSegments(state: state, ranges: ranges)
      } catch is RangeDownloadLogic.ArtifactCollisionError {
        caughtCollision = true
      }
      precondition(caughtCollision, "canonical directory collision must fail safely (maxTotalBytes=\(String(describing: maxTotal)))")
      precondition(FileManager.default.fileExists(atPath: canonicalNested.path), "canonical directory must never be deleted")
      downloader.cleanupSegments(state: state, ranges: ranges)
      downloader.discardArtifacts(filePath: destPath)
      precondition(FileManager.default.fileExists(atPath: canonicalNested.path), "cleanup/discard must never delete canonical directory")
      _ = downloader.clearRun(key: key, state: state)
    }
    try FileManager.default.removeItem(atPath: canonicalDir)

    // 3. Canonical symlink collision at .seg0 and .partial fails safely in bounded/unbounded modes.
    let realTarget = root.appendingPathComponent("real-target.bin")
    try Data(repeating: 0x22, count: 16).write(to: realTarget)
    try FileManager.default.createSymbolicLink(atPath: destPath + ".seg0", withDestinationPath: realTarget.path)
    for maxTotal: Int64? in [nil, 64] {
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil, maxTotalBytes: maxTotal
      )
      state.totalSize = 32
      state.etag = "\"v1\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }
      var caughtSymlink = false
      do {
        try downloader.validateSavedSegments(state: state, ranges: ranges)
      } catch is RangeDownloadLogic.ArtifactCollisionError {
        caughtSymlink = true
      }
      precondition(caughtSymlink, "canonical symlink collision must fail safely")
      precondition((try? FileManager.default.attributesOfItem(atPath: destPath + ".seg0")) != nil)
      precondition(FileManager.default.fileExists(atPath: realTarget.path))
      _ = downloader.clearRun(key: key, state: state)
    }
    try FileManager.default.removeItem(atPath: destPath + ".seg0")

    // .partial directory collision fails safely before accepting or writing.
    let partialDir = destPath + ".partial"
    try FileManager.default.createDirectory(atPath: partialDir, withIntermediateDirectories: true)
    let partialState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    partialState.totalSize = 32
    partialState.etag = "\"v1\""
    partialState.hasValidator = true
    partialState.url = url
    partialState.finalURL = url
    partialState.ranges = ranges
    downloader.lock.withLockValue { downloader.runs[key] = partialState }
    var caughtPartial = false
    do {
      try downloader.validateSavedSegments(state: partialState, ranges: ranges)
    } catch is RangeDownloadLogic.ArtifactCollisionError {
      caughtPartial = true
    }
    precondition(caughtPartial, "canonical .partial directory collision must fail safely")
    precondition(FileManager.default.fileExists(atPath: partialDir))
    _ = downloader.clearRun(key: key, state: partialState)
  }

  static func auditLegacyEmptyTaskIdCallbacksAndCancel() async throws {
    final class EmptyTaskIdProtocol: URLProtocol {
      override class func canInit(with request: URLRequest) -> Bool { true }
      override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
      override func startLoading() {
        let resp = HTTPURLResponse(
          url: request.url!,
          statusCode: 206,
          httpVersion: "HTTP/1.1",
          headerFields: ["Content-Range": "bytes 0-15/16"]
        )!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(repeating: 0x42, count: 16))
        client?.urlProtocolDidFinishLoading(self)
      }
      override func stopLoading() {}
    }

    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("empty-taskid-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    let destPath = root.appendingPathComponent("bundle.zip").path
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }

    let downloader = RangeDownloader(coldStageCache: RangeColdStageCache(rootURL: stageRoot))
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [EmptyTaskIdProtocol.self]
    let session = URLSession(configuration: config, delegate: downloader, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }

    let url = URL(string: "https://cdn.onekey.so/ota/empty-id.zip")!
    let taskId = ""
    let key = runKey(channel: .bundle, taskId: taskId)
    let state = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    state.totalSize = 16
    state.url = url
    state.finalURL = url
    state.ranges = [(0, 15)]
    downloader.lock.withLockValue { downloader.runs[key] = state }

    var req = URLRequest(url: url)
    req.setValue("bytes=0-15", forHTTPHeaderField: "Range")
    let task = session.downloadTask(with: req)
    let encodedDesc = encodeTaskDescription(channel: .bundle, taskId: taskId, segIndex: 0)
    precondition(encodedDesc == "bundle||0")
    task.taskDescription = encodedDesc

    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
      downloader.lock.withLockValue {
        state.continuation = cont
        _ = state.ownedTaskIdentifiers.insert(task.taskIdentifier)
      }
      task.resume()
    }
    precondition(FileManager.default.fileExists(atPath: destPath + ".seg0"),
                 "legacy empty taskId callback must stash segment and resume continuation without hanging")
    await downloader.cancel(channel: .bundle, taskId: taskId, filePath: destPath)
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"))
  }

  static func auditFinalRedirectURLBindingLiveAndColdAndDeprecatedV2() async throws {
    final class RedirectProtocol: URLProtocol {
      static var targetFinalURL = URL(string: "https://edge-a.onekey.so/v1.zip")!
      override class func canInit(with request: URLRequest) -> Bool { true }
      override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
      override func startLoading() {
        let resp = HTTPURLResponse(
          url: Self.targetFinalURL,
          statusCode: 206,
          httpVersion: "HTTP/1.1",
          headerFields: [
            "Content-Range": "bytes 0-15/32",
            "ETag": "\"same-etag\"",
          ]
        )!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(repeating: 0x66, count: 16))
        client?.urlProtocolDidFinishLoading(self)
      }
      override func stopLoading() {}
    }

    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("redirect-binding-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    let destPath = root.appendingPathComponent("bundle.zip").path
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }

    let stageCache = RangeColdStageCache(rootURL: stageRoot)
    let downloader = RangeDownloader(coldStageCache: stageCache)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [RedirectProtocol.self]
    let fixtureDelegate = FixtureDownloadSessionDelegate()
    let session = URLSession(configuration: config, delegate: fixtureDelegate, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }

    let origURL = URL(string: "https://cdn.onekey.so/latest.zip")!
    let finalURLA = URL(string: "https://edge-a.onekey.so/v1.zip")!
    let finalURLB = URL(string: "https://edge-b.onekey.so/v2.zip")!
    let taskId = "redirect-task"
    let key = runKey(channel: .bundle, taskId: taskId)
    let nonce = RangeColdResumeManifest.generateNonce()

    // 1. Cold completion where responseURL redirects to edge-b instead of bound edge-a
    //    (same original URL, same ETag, same length) MUST NOT stage.
    RedirectProtocol.targetFinalURL = finalURLB
    let boundDescA = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 15, total: 32,
      urlString: origURL.absoluteString, finalURLString: finalURLA.absoluteString,
      strongETag: "\"same-etag\"", destFilePath: destPath, nonce: nonce
    )!
    var req = URLRequest(url: origURL)
    req.setValue("bytes=0-15", forHTTPHeaderField: "Range")
    req.setValue("\"same-etag\"", forHTTPHeaderField: "If-Range")
    let coldMismatchTask = session.downloadTask(with: req)
    coldMismatchTask.taskDescription = boundDescA.encode()
    coldMismatchTask.resume()
    await fixtureDelegate.waitUntilCompleted(coldMismatchTask)
    precondition(coldMismatchTask.response != nil)
    let tmpCold = root.appendingPathComponent("cold-redirect.tmp")
    try Data(repeating: 0x66, count: 16).write(to: tmpCold)
    downloader.urlSession(session, downloadTask: coldMismatchTask, didFinishDownloadingTo: tmpCold)
    precondition(!FileManager.default.fileExists(atPath: stageRoot.appendingPathComponent(boundDescA.stageFileName).path),
                 "cold completion with changed final redirect URL must not stage")

    // 2. Live didFinishDownloadingTo where responseURL changed to edge-b MUST reject
    //    before stashing bytes (permanent fallback).
    let liveState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    liveState.totalSize = 32
    liveState.etag = "\"same-etag\""
    liveState.hasValidator = true
    liveState.url = origURL
    liveState.finalURL = finalURLA
    liveState.coldRunNonce = nonce
    liveState.ranges = [(0, 15), (16, 31)]
    downloader.lock.withLockValue {
      downloader.runs[key] = liveState
      _ = liveState.ownedTaskIdentifiers.insert(coldMismatchTask.taskIdentifier)
    }
    let tmpLive = root.appendingPathComponent("live-redirect.tmp")
    try Data(repeating: 0x66, count: 16).write(to: tmpLive)
    downloader.urlSession(session, downloadTask: coldMismatchTask, didFinishDownloadingTo: tmpLive)
    precondition(downloader.lock.withLockValue({ liveState.fellBack }),
                 "live response from changed final redirect URL must mark permanent fallback")
    precondition(!FileManager.default.fileExists(atPath: destPath + ".seg0"),
                 "live response from changed final redirect URL must not stash bytes")
    _ = downloader.clearRun(key: key, state: liveState)

    // 3. Deprecated okrd2 task is cancelled during live reconciliation (never adopted).
    let heldConfig = URLSessionConfiguration.ephemeral
    heldConfig.protocolClasses = [AuditHeldSegmentProtocol.self]
    let heldSession = URLSession(configuration: heldConfig, delegate: downloader, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = heldSession
    defer { heldSession.invalidateAndCancel() }

    let recState = RunState(
      channel: .bundle, taskId: taskId, filePath: destPath,
      segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
      maxSegmentAttempts: 1, deadline: nil
    )
    recState.totalSize = 32
    recState.etag = "\"same-etag\""
    recState.hasValidator = true
    recState.url = origURL
    recState.finalURL = finalURLA
    recState.coldRunNonce = nonce
    recState.ranges = [(0, 31)]
    downloader.lock.withLockValue { downloader.runs[key] = recState }

    let oldV2Desc = "okrd2|bundle|0|0-31/32|\(RangeDownloadLogic.sha256Hex(origURL.absoluteString))|\(RangeDownloadLogic.sha256Hex("\"same-etag\""))|\(RangeDownloadLogic.sha256Hex(RangeDownloadLogic.canonicalDestinationPath(destPath)))|\(RangeDownloadLogic.sha256Hex(taskId))|\(nonce)"
    var oldReq = URLRequest(url: origURL)
    oldReq.setValue("bytes=0-31", forHTTPHeaderField: "Range")
    oldReq.setValue("\"same-etag\"", forHTTPHeaderField: "If-Range")
    let oldV2Task = heldSession.downloadTask(with: oldReq)
    oldV2Task.taskDescription = oldV2Desc
    oldV2Task.resume()

    downloader.reconcileAndStartTasks(state: recState, url: origURL, ranges: recState.ranges)
    for _ in 0..<200 {
      if oldV2Task.state != .running { break }
      try await Task.sleep(nanoseconds: 1_000_000)
    }
    precondition(oldV2Task.state != .running, "deprecated okrd2 task must be cancelled during live reconciliation")
    precondition(!downloader.lock.withLockValue({ recState.ownedTaskIdentifiers.contains(oldV2Task.taskIdentifier) }))
    _ = downloader.clearRun(key: key, state: recState)
  }

  static func auditProtectedDataLockedAssemblyWaitRetryCancelAndDeadline() async throws {
    final class MockProtectedDataAdapter: RangeProtectedDataAdapter, @unchecked Sendable {
      private let lock = NSLock()
      private var _available: Bool
      private var observers: [UUID: @Sendable () -> Void] = [:]
      var onObserve: (() -> Void)?

      init(available: Bool) {
        self._available = available
      }

      var isProtectedDataAvailable: Bool {
        lock.withLockValue { _available }
      }

      func observeProtectedDataDidBecomeAvailable(
        _ handler: @escaping @Sendable () -> Void
      ) -> @Sendable () -> Void {
        let id = UUID()
        let callback = lock.withLockValue { () -> (() -> Void)? in
          observers[id] = handler
          return onObserve
        }
        callback?()
        return { [weak self] in
          self?.lock.withLockValue { _ = self?.observers.removeValue(forKey: id) }
        }
      }

      func setAvailable(_ available: Bool) {
        let handlers: [@Sendable () -> Void] = lock.withLockValue {
          _available = available
          guard available else { return [] }
          let list = Array(observers.values)
          observers.removeAll()
          return list
        }
        handlers.forEach { $0() }
      }
    }

    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("protected-assembly-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer {
      // Restore permissions before cleanup in case a test left a chmod 000 file.
      if let items = try? FileManager.default.contentsOfDirectory(atPath: root.path) {
        for item in items {
          try? FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: root.appendingPathComponent(item).path
          )
        }
      }
      try? FileManager.default.removeItem(at: root)
    }

    let seg0Bytes = Data("0123456789abcdef".utf8)
    let seg1Bytes = Data("fedcba9876543210".utf8)
    let fullBytes = seg0Bytes + seg1Bytes
    let expectedSha = RangeDownloadLogic.sha256Hex(String(data: fullBytes, encoding: .utf8)!)
    let ranges: [(Int64, Int64)] = [(0, 15), (16, 31)]

    // 1. Locked Class B/A segment (EACCES via chmod 000 while isProtectedDataAvailable == false):
    //    releases activeFileMutations, waits for unlock, retries assembly + SHA-256, and succeeds!
    do {
      let destPath = root.appendingPathComponent("unlock-ok.zip").path
      let seg0Path = destPath + ".seg0"
      let seg1Path = destPath + ".seg1"
      try seg0Bytes.write(to: URL(fileURLWithPath: seg0Path))
      try seg1Bytes.write(to: URL(fileURLWithPath: seg1Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: seg0Path)

      let adapter = MockProtectedDataAdapter(available: false)
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 2.0,
        maxProtectedDataWaitAttempts: 2
      )
      let taskId = "unlock-ok"
      let key = runKey(channel: .bundle, taskId: taskId)
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: Date().addingTimeInterval(5)
      )
      state.totalSize = 32
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      var observedZeroMutationsDuringWait = false
      adapter.onObserve = {
        observedZeroMutationsDuringWait = downloader.lock.withLockValue { state.activeFileMutations == 0 }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.03) {
          try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: seg0Path)
          adapter.setAvailable(true)
        }
      }

      try await downloader.assembleAndVerify(
        state: state, ranges: ranges, expectedSha256: expectedSha, isCancelled: nil
      )
      precondition(observedZeroMutationsDuringWait, "must release activeFileMutations while waiting for protected data")
      let assembledBytes = try Data(contentsOf: URL(fileURLWithPath: destPath))
      precondition(assembledBytes == fullBytes)
      _ = downloader.clearRun(key: key, state: state)
    }

    // 2. Unlocked filesystem error (isProtectedDataAvailable == true, chmod 000):
    //    must fail immediately WITHOUT waiting!
    do {
      let destPath = root.appendingPathComponent("unlocked-err.zip").path
      let seg0Path = destPath + ".seg0"
      let seg1Path = destPath + ".seg1"
      try seg0Bytes.write(to: URL(fileURLWithPath: seg0Path))
      try seg1Bytes.write(to: URL(fileURLWithPath: seg1Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: seg0Path)

      let adapter = MockProtectedDataAdapter(available: true)
      var enteredWait = false
      adapter.onObserve = { enteredWait = true }
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 5.0
      )
      let taskId = "unlocked-err"
      let key = runKey(channel: .bundle, taskId: taskId)
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      state.totalSize = 32
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      var threw = false
      do {
        try await downloader.assembleAndVerify(
          state: state, ranges: ranges, expectedSha256: expectedSha, isCancelled: nil
        )
      } catch {
        threw = true
      }
      precondition(threw)
      precondition(!enteredWait, "unlocked filesystem permission error must never wait for protected data")
      _ = downloader.clearRun(key: key, state: state)
    }

    // 3. Cancel while waiting for protected data: wakes immediately, returns CancellationError once,
    //    does NOT delete unrelated sibling file.
    do {
      let destPath = root.appendingPathComponent("cancel-wait.zip").path
      let seg0Path = destPath + ".seg0"
      let seg1Path = destPath + ".seg1"
      let unrelatedSibling = destPath + ".seg0009"
      try seg0Bytes.write(to: URL(fileURLWithPath: seg0Path))
      try seg1Bytes.write(to: URL(fileURLWithPath: seg1Path))
      try Data("keep-me".utf8).write(to: URL(fileURLWithPath: unrelatedSibling))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: seg0Path)

      let adapter = MockProtectedDataAdapter(available: false)
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 10.0
      )
      let cancelSession = URLSession(configuration: .ephemeral, delegate: downloader, delegateQueue: nil)
      downloader.sessions[sessionIdentifier(for: .bundle)] = cancelSession
      defer { cancelSession.invalidateAndCancel() }
      let taskId = "cancel-wait"
      let key = runKey(channel: .bundle, taskId: taskId)
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      state.totalSize = 32
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      adapter.onObserve = {
        Task {
          try? await Task.sleep(nanoseconds: 20_000_000)
          await downloader.cancel(channel: .bundle, taskId: taskId, filePath: destPath)
        }
      }

      var caughtCancel = false
      do {
        try await downloader.assembleAndVerify(
          state: state, ranges: ranges, expectedSha256: expectedSha, isCancelled: nil
        )
      } catch is CancellationError {
        caughtCancel = true
      }
      precondition(caughtCancel, "cancellation during protected-data wait must throw CancellationError")
      precondition(FileManager.default.fileExists(atPath: unrelatedSibling),
                   "cancellation must not delete unrelated sibling files")
    }

    // 4. Wall-clock deadline expiry while locked: returns transient FallbackError and preserves valid .segN!
    do {
      let destPath = root.appendingPathComponent("deadline-wait.zip").path
      let seg0Path = destPath + ".seg0"
      let seg1Path = destPath + ".seg1"
      try seg0Bytes.write(to: URL(fileURLWithPath: seg0Path))
      try seg1Bytes.write(to: URL(fileURLWithPath: seg1Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: seg0Path)

      let adapter = MockProtectedDataAdapter(available: false)
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 5.0
      )
      let taskId = "deadline-wait"
      let key = runKey(channel: .bundle, taskId: taskId)
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: Date().addingTimeInterval(0.08)
      )
      state.totalSize = 32
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      var caughtProtectedTimeout = false
      do {
        try await downloader.assembleAndVerify(
          state: state, ranges: ranges, expectedSha256: expectedSha, isCancelled: nil
        )
      } catch let err as RangeDownloadLogic.ProtectedDataUnavailableError {
        let bridged = err as NSError
        caughtProtectedTimeout = err.timedOut
          && bridged.domain == NSURLErrorDomain
          && bridged.code == URLError.timedOut.rawValue
      }
      precondition(caughtProtectedTimeout, "deadline expiry while locked must throw typed ProtectedDataUnavailableError(timedOut: true)")
      precondition((try? FileManager.default.attributesOfItem(atPath: seg0Path)) != nil,
                   "valid adopted segments must be preserved on locked deadline expiry")
      precondition((try? FileManager.default.attributesOfItem(atPath: seg1Path)) != nil)
      _ = downloader.clearRun(key: key, state: state)
    }
  }

  static func auditFollowupRacesLiveETagAndLockedManifest() async throws {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("followup-audit-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer {
      if let items = try? FileManager.default.contentsOfDirectory(atPath: root.path) {
        for item in items {
          try? FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: root.appendingPathComponent(item).path
          )
        }
      }
      try? FileManager.default.removeItem(at: root)
    }

    let ranges: [(Int64, Int64)] = [(0, 15)]
    let seg0Bytes = Data(repeating: 0x41, count: 16)

    // 1. Cancel + replacement `.partial` ownership isolation:
    //    When old run's assembly fails with EACCES while locked, `.partial` cleanup
    //    must already have happened inside activeFileMutations, so a replacement run
    //    starting right after release NEVER loses its `.partial`!
    do {
      final class ReplacementRaceAdapter: RangeProtectedDataAdapter, @unchecked Sendable {
        var onAvailabilityCheck: (() -> Void)?
        var isProtectedDataAvailable: Bool {
          onAvailabilityCheck?()
          return false
        }
        func observeProtectedDataDidBecomeAvailable(
          _ handler: @escaping @Sendable () -> Void
        ) -> @Sendable () -> Void { {} }
      }

      let destPath = root.appendingPathComponent("replace-partial.zip").path
      let seg0Path = destPath + ".seg0"
      let partialPath = destPath + ".partial"
      try seg0Bytes.write(to: URL(fileURLWithPath: seg0Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: seg0Path)

      let adapter = ReplacementRaceAdapter()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 1.0
      )
      let taskId = "replace-partial"
      let key = runKey(channel: .bundle, taskId: taskId)
      let oldState = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      oldState.totalSize = 16
      oldState.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = oldState }

      let replacementBytes = Data("replacement-run-partial".utf8)
      var firedReplacement = false
      adapter.onAvailabilityCheck = {
        guard !firedReplacement else { return }
        firedReplacement = true
        precondition(downloader.lock.withLockValue { oldState.activeFileMutations == 0 })
        // Old run's incomplete `.partial` was already cleaned up inside activeFileMutations.
        precondition(!FileManager.default.fileExists(atPath: partialPath))
        // Simulate cancel completing + replacement run starting and writing its own `.partial`.
        let replacementState = RunState(
          channel: .bundle, taskId: taskId, filePath: destPath,
          segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
          maxSegmentAttempts: 1, deadline: nil
        )
        downloader.lock.withLockValue { downloader.runs[key] = replacementState }
        try! replacementBytes.write(to: URL(fileURLWithPath: partialPath))
      }

      var caughtCancel = false
      do {
        try await downloader.assembleAndVerify(
          state: oldState, ranges: ranges, expectedSha256: nil, isCancelled: nil
        )
      } catch is CancellationError {
        caughtCancel = true
      }
      precondition(caughtCancel, "superseded old run must fail with CancellationError")
      let survivingPartial = try Data(contentsOf: URL(fileURLWithPath: partialPath))
      precondition(survivingPartial == replacementBytes,
                   "old run must never delete replacement run's .partial")
    }

    // 2. Synchronous / early observer callback & cancel/notification race:
    //    cleanup closure returned after synchronous firing must run immediately,
    //    protectedDataWaitCancelHook must be nil (no leak), continuation resumed once.
    do {
      final class SyncFiringAdapter: RangeProtectedDataAdapter, @unchecked Sendable {
        let lock = NSLock()
        var cleanupCalls = 0
        var fireSynchronously = true
        var alsoTriggerCancel: (() -> Void)?
        var isProtectedDataAvailable: Bool { false }

        func observeProtectedDataDidBecomeAvailable(
          _ handler: @escaping @Sendable () -> Void
        ) -> @Sendable () -> Void {
          if let cancelAction = alsoTriggerCancel {
            cancelAction()
          }
          if fireSynchronously {
            handler()
          }
          return { [weak self] in
            self?.lock.withLockValue { self?.cleanupCalls += 1 }
          }
        }
      }

      // 2a: Synchronous notification before observer returns cleanup.
      let syncAdapter = SyncFiringAdapter()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: syncAdapter,
        protectedDataWaitTimeoutSeconds: 2.0
      )
      let taskId = "sync-observer"
      let key = runKey(channel: .bundle, taskId: taskId)
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: root.appendingPathComponent("sync.zip").path,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      downloader.lock.withLockValue { downloader.runs[key] = state }

      let outcome1 = await downloader.waitForProtectedDataAvailable(state: state, isCancelled: nil)
      precondition(outcome1 == .available)
      precondition(syncAdapter.lock.withLockValue { syncAdapter.cleanupCalls == 1 },
                   "cleanup returned after synchronous observer firing must execute immediately")
      precondition(downloader.lock.withLockValue { state.protectedDataWaitCancelHook == nil },
                   "cancel hook must not leak after synchronous observer firing")

      // 2b: Cancel hook invoked concurrently with synchronous observer firing.
      syncAdapter.lock.withLockValue { syncAdapter.cleanupCalls = 0 }
      syncAdapter.alsoTriggerCancel = {
        let hook = downloader.lock.withLockValue { () -> (() -> Void)? in
          let h = state.protectedDataWaitCancelHook
          state.protectedDataWaitCancelHook = nil
          return h
        }
        hook?()
      }
      let outcome2 = await downloader.waitForProtectedDataAvailable(state: state, isCancelled: nil)
      precondition(outcome2 == .cancelled)
      precondition(syncAdapter.lock.withLockValue { syncAdapter.cleanupCalls == 1 },
                   "cleanup must run when cancel races observer registration")
      precondition(downloader.lock.withLockValue { state.protectedDataWaitCancelHook == nil })
      _ = downloader.clearRun(key: key, state: state)
    }

    // 3. Live didFinishDownloadingTo explicit ETag conflict, bound absent ETag,
    //    valid HTTPS redirect with matching strong ETag, and unbound legacy compatibility.
    do {
      final class LiveETagProtocol: URLProtocol {
        static var originURL = URL(string: "https://cdn.onekey.so/latest.zip")!
        static var responseURL = URL(string: "https://edge-a.onekey.so/v1.zip")!
        static var responseETag: String? = "\"v1\""
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
          if request.url == Self.originURL && Self.originURL != Self.responseURL {
            let redirectResp = HTTPURLResponse(
              url: Self.originURL,
              statusCode: 302,
              httpVersion: "HTTP/1.1",
              headerFields: ["Location": Self.responseURL.absoluteString]
            )!
            var redirectedReq = request
            redirectedReq.url = Self.responseURL
            client?.urlProtocol(self, wasRedirectedTo: redirectedReq, redirectResponse: redirectResp)
            return
          }
          var headers = ["Content-Range": "bytes 0-15/16"]
          if let etag = Self.responseETag {
            headers["ETag"] = etag
          }
          let resp = HTTPURLResponse(
            url: request.url ?? Self.responseURL,
            statusCode: 206,
            httpVersion: "HTTP/1.1",
            headerFields: headers
          )!
          client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
          client?.urlProtocol(self, didLoad: Data(repeating: 0x55, count: 16))
          client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
      }

      let downloader = RangeDownloader(coldStageCache: RangeColdStageCache(rootURL: stageRoot))
      let config = URLSessionConfiguration.ephemeral
      config.protocolClasses = [LiveETagProtocol.self]
      let fixtureDelegate = FixtureDownloadSessionDelegate()
      let session = URLSession(configuration: config, delegate: fixtureDelegate, delegateQueue: nil)
      downloader.sessions[sessionIdentifier(for: .bundle)] = session
      defer { session.invalidateAndCancel() }

      let origURL = URL(string: "https://cdn.onekey.so/latest.zip")!
      let finalURL = URL(string: "https://edge-a.onekey.so/v1.zip")!
      LiveETagProtocol.responseURL = finalURL

      func runLiveETagCase(
        name: String,
        probedETag: String?,
        boundNonce: String?,
        responseETag: String?,
        expectStash: Bool
      ) async throws {
        let destPath = root.appendingPathComponent("\(name).zip").path
        let taskId = "etag-\(name)"
        let key = runKey(channel: .bundle, taskId: taskId)
        let state = RunState(
          channel: .bundle, taskId: taskId, filePath: destPath,
          segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
          maxSegmentAttempts: 1, deadline: nil
        )
        state.totalSize = 16
        state.etag = probedETag
        state.hasValidator = (probedETag != nil)
        state.url = origURL
        state.finalURL = finalURL
        state.coldRunNonce = boundNonce
        state.ranges = ranges
        LiveETagProtocol.responseETag = responseETag

        let task = session.downloadTask(with: origURL)
        task.taskDescription = encodeTaskDescription(channel: .bundle, taskId: taskId, segIndex: 0)
        // Materialize response/redirect metadata on the fixture delegate before manually
        // driving production didFinishDownloadingTo.
        task.resume()
        await fixtureDelegate.waitUntilCompleted(task)
        precondition(task.response != nil)

        downloader.lock.withLockValue {
          downloader.runs[key] = state
          _ = state.ownedTaskIdentifiers.insert(task.taskIdentifier)
        }
        let tmp = root.appendingPathComponent("\(name).tmp")
        try seg0Bytes.write(to: tmp)
        downloader.urlSession(session, downloadTask: task, didFinishDownloadingTo: tmp)
        let fellBack = downloader.lock.withLockValue { state.fellBack }
        let stashed = FileManager.default.fileExists(atPath: destPath + ".seg0")
        precondition(stashed == expectStash, "case \(name): expected stashed=\(expectStash), got \(stashed)")
        precondition(fellBack == !expectStash, "case \(name): expected fellBack=\(!expectStash), got \(fellBack)")
        _ = downloader.clearRun(key: key, state: state)
      }

      let nonce = RangeColdResumeManifest.generateNonce()
      // 3a: Bound strong run + explicit conflicting ETag on same finalURL/size -> rejected.
      try await runLiveETagCase(name: "bound-conflict", probedETag: "\"v1\"", boundNonce: nonce, responseETag: "\"v2\"", expectStash: false)
      // 3b: Bound strong run + weak ETag -> rejected.
      try await runLiveETagCase(name: "bound-weak", probedETag: "\"v1\"", boundNonce: nonce, responseETag: "W/\"v1\"", expectStash: false)
      // 3c: Bound strong run + absent ETag -> rejected (bound nonce requires validator evidence).
      try await runLiveETagCase(name: "bound-absent", probedETag: "\"v1\"", boundNonce: nonce, responseETag: nil, expectStash: false)
      // 3d: Bound strong run + valid HTTPS redirect + matching strong ETag -> accepted!
      try await runLiveETagCase(name: "bound-valid-redirect", probedETag: "\"v1\"", boundNonce: nonce, responseETag: "\"v1\"", expectStash: true)
      // 3e: Unbound strong run + explicit conflicting ETag -> rejected!
      try await runLiveETagCase(name: "unbound-conflict", probedETag: "\"v1\"", boundNonce: nil, responseETag: "\"v2\"", expectStash: false)
      // 3f: Unbound strong run + absent ETag -> compatible!
      try await runLiveETagCase(name: "unbound-absent", probedETag: "\"v1\"", boundNonce: nil, responseETag: nil, expectStash: true)
      // 3g: Unbound legacy run with no ETag -> compatible!
      try await runLiveETagCase(name: "legacy-no-etag", probedETag: nil, boundNonce: nil, responseETag: nil, expectStash: true)
    }

    // 4. Locked manifest read in validateSavedSegments preserves manifest & valid .seg0.
    do {
      final class LockedManifestAdapter: RangeProtectedDataAdapter, @unchecked Sendable {
        var isProtectedDataAvailable = false
        func observeProtectedDataDidBecomeAvailable(
          _ handler: @escaping @Sendable () -> Void
        ) -> @Sendable () -> Void { {} }
      }

      let destPath = root.appendingPathComponent("locked-manifest.zip").path
      let seg0Path = destPath + ".seg0"
      let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
      let url = URL(string: "https://cdn.onekey.so/locked.zip")!
      let taskId = "locked-manifest-task"
      let key = runKey(channel: .bundle, taskId: taskId)

      let id = RangeColdResumeManifest.identityDigest(
        channel: "bundle", taskId: taskId, destFilePath: destPath,
        urlString: url.absoluteString, finalURLString: url.absoluteString,
        strongETag: "\"v1\"", total: 16, segmentCount: 1
      )!
      let seeded = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)!
      try seg0Bytes.write(to: URL(fileURLWithPath: seg0Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: manifestPath)

      let adapter = LockedManifestAdapter()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter
      )
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      state.totalSize = 16
      state.etag = "\"v1\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      var caughtProtected = false
      do {
        try downloader.validateSavedSegments(state: state, ranges: ranges)
      } catch is RangeDownloadLogic.ProtectedDataUnavailableError {
        caughtProtected = true
      }
      precondition(caughtProtected, "locked manifest read must throw ProtectedDataUnavailableError")
      precondition((try? FileManager.default.attributesOfItem(atPath: manifestPath)) != nil,
                   "locked manifest must not be deleted")
      precondition((try? FileManager.default.attributesOfItem(atPath: seg0Path)) != nil,
                   "valid .seg0 must not be deleted when manifest is locked")

      // Unlock and re-run validateSavedSegments: reuses nonce & preserves .seg0.
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
      adapter.isProtectedDataAvailable = true
      try downloader.validateSavedSegments(state: state, ranges: ranges)
      precondition(state.coldRunNonce == seeded.nonce)
      precondition(FileManager.default.fileExists(atPath: seg0Path))
      _ = downloader.clearRun(key: key, state: state)
    }
  }

  static func auditProtectedDataLifecycleDeferralAndChecksumCancelPrecedence() async throws {
    final class LifecycleProtectedAdapter: RangeProtectedDataAdapter, @unchecked Sendable {
      private let lock = NSLock()
      private var _available: Bool
      private var observers: [UUID: @Sendable () -> Void] = [:]
      var onObserve: (() -> Void)?

      init(available: Bool) { self._available = available }

      var isProtectedDataAvailable: Bool {
        lock.withLockValue { _available }
      }

      func observeProtectedDataDidBecomeAvailable(
        _ handler: @escaping @Sendable () -> Void
      ) -> @Sendable () -> Void {
        let id = UUID()
        let cb = lock.withLockValue { () -> (() -> Void)? in
          observers[id] = handler
          return onObserve
        }
        cb?()
        return { [weak self] in
          self?.lock.withLockValue { _ = self?.observers.removeValue(forKey: id) }
        }
      }

      func setAvailable(_ available: Bool) {
        let handlers: [@Sendable () -> Void] = lock.withLockValue {
          _available = available
          guard available else { return [] }
          let list = Array(observers.values)
          observers.removeAll()
          return list
        }
        handlers.forEach { $0() }
      }
    }

    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("p1-p2-lifecycle-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer {
      if let items = try? FileManager.default.contentsOfDirectory(atPath: root.path) {
        for item in items {
          try? FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: root.appendingPathComponent(item).path
          )
        }
      }
      try? FileManager.default.removeItem(at: root)
    }

    let segBytes = Data("0123456789abcdef".utf8)
    let expectedSha = RangeDownloadLogic.sha256Hex("0123456789abcdef")
    let ranges: [(Int64, Int64)] = [(0, 15)]
    let url = URL(string: "https://cdn.onekey.so/p1-p2.zip")!

    // P1-A: Locked manifest read in runDownloadLifecycle defers cleanly, releases
    //       activeFileMutations while waiting, and completes once unlocked!
    do {
      let destPath = root.appendingPathComponent("manifest-defer-ok.zip").path
      let seg0Path = destPath + ".seg0"
      let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
      let taskId = "p1-manifest-ok"
      let key = runKey(channel: .bundle, taskId: taskId)

      let id = RangeColdResumeManifest.identityDigest(
        channel: "bundle", taskId: taskId, destFilePath: destPath,
        urlString: url.absoluteString, finalURLString: url.absoluteString,
        strongETag: "\"v1\"", total: 16, segmentCount: 1
      )!
      _ = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)!
      try segBytes.write(to: URL(fileURLWithPath: seg0Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: manifestPath)

      let adapter = LifecycleProtectedAdapter(available: false)
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 2.0
      )
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      state.totalSize = 16
      state.etag = "\"v1\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      var zeroMutationsWhileWaiting = false
      adapter.onObserve = {
        zeroMutationsWhileWaiting = downloader.lock.withLockValue { state.activeFileMutations == 0 }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.03) {
          try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
          adapter.setAvailable(true)
        }
      }

      let (klass, outPath, reason, kind, err) = await downloader.runDownloadLifecycle(
        state: state, url: url, expectedSha256: expectedSha, stallSeconds: 30, isCancelled: nil
      )
      precondition(zeroMutationsWhileWaiting, "locked manifest deferral must release activeFileMutations before waiting")
      precondition(klass == .completed && outPath == destPath && reason == nil && kind == nil && err == nil)
      let assembled = try Data(contentsOf: URL(fileURLWithPath: destPath))
      precondition(assembled == segBytes)
    }

    // P1-B: Locked manifest deferral timeout returns .fallbackTransient + .transientNetwork
    //       + ProtectedDataUnavailableError(timedOut: true) bridging to NSURLErrorTimedOut (TIMEOUT)
    //       for both old 6.9.0-16 and new bundle-update, preserving manifest & .seg0.
    do {
      let destPath = root.appendingPathComponent("manifest-defer-timeout.zip").path
      let seg0Path = destPath + ".seg0"
      let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
      let taskId = "p1-manifest-timeout"
      let key = runKey(channel: .bundle, taskId: taskId)

      let id = RangeColdResumeManifest.identityDigest(
        channel: "bundle", taskId: taskId, destFilePath: destPath,
        urlString: url.absoluteString, finalURLString: url.absoluteString,
        strongETag: "\"v1\"", total: 16, segmentCount: 1
      )!
      _ = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)!
      try segBytes.write(to: URL(fileURLWithPath: seg0Path))
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: manifestPath)

      let adapter = LifecycleProtectedAdapter(available: false)
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 0.08
      )
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      state.totalSize = 16
      state.etag = "\"v1\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = state }

      let (klass, _, _, kind, err) = await downloader.runDownloadLifecycle(
        state: state, url: url, expectedSha256: expectedSha, stallSeconds: 30, isCancelled: nil
      )
      precondition(klass == .fallbackTransient)
      precondition(kind == .transientNetwork)
      let protectedErr = err as? RangeDownloadLogic.ProtectedDataUnavailableError
      precondition(protectedErr?.timedOut == true)
      let bridged = err! as NSError
      precondition(bridged.domain == NSURLErrorDomain && bridged.code == URLError.timedOut.rawValue)
      precondition((try? FileManager.default.attributesOfItem(atPath: manifestPath)) != nil)
      precondition((try? FileManager.default.attributesOfItem(atPath: seg0Path)) != nil)
    }

    // P1-C: Locked assembly timeout returns ProtectedDataUnavailableError(timedOut: true)
    //       (NOT raw NSCocoaErrorDomain/NSPOSIXErrorDomain), while genuine unlocked EACCES
    //       still surfaces raw storage error (never misclassified as timeout).
    do {
      for (name, unlocked) in [("assembly-locked-timeout", false), ("assembly-unlocked-perm", true)] {
        let destPath = root.appendingPathComponent("\(name).zip").path
        let seg0Path = destPath + ".seg0"
        let taskId = "p1-\(name)"
        let key = runKey(channel: .bundle, taskId: taskId)
        try segBytes.write(to: URL(fileURLWithPath: seg0Path))
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: seg0Path)

        let adapter = LifecycleProtectedAdapter(available: unlocked)
        let downloader = RangeDownloader(
          coldStageCache: RangeColdStageCache(rootURL: stageRoot),
          protectedDataAdapter: adapter,
          protectedDataWaitTimeoutSeconds: 0.08
        )
        let state = RunState(
          channel: .bundle, taskId: taskId, filePath: destPath,
          segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
          maxSegmentAttempts: 1, deadline: nil
        )
        state.totalSize = 16
        state.hasValidator = false
        state.url = url
        state.finalURL = url
        state.ranges = ranges
        // Seed manifest-less run so validateSavedSegments doesn't delete seg0 when testing assembly:
        state.etag = "\"v1\""
        state.hasValidator = true
        let id = RangeColdResumeManifest.identityDigest(
          channel: "bundle", taskId: taskId, destFilePath: destPath,
          urlString: url.absoluteString, finalURLString: url.absoluteString,
          strongETag: "\"v1\"", total: 16, segmentCount: 1
        )!
        _ = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)!
        downloader.lock.withLockValue { downloader.runs[key] = state }

        let (klass, _, _, kind, err) = await downloader.runDownloadLifecycle(
          state: state, url: url, expectedSha256: expectedSha, stallSeconds: 30, isCancelled: nil
        )
        if unlocked {
          precondition(klass == .fallbackPermanent, "genuine unlocked permission error must remain permanent")
          precondition(!(err is RangeDownloadLogic.ProtectedDataUnavailableError))
          let nsErr = err! as NSError
          precondition(nsErr.domain == NSCocoaErrorDomain || nsErr.domain == NSPOSIXErrorDomain)
        } else {
          precondition(klass == .fallbackTransient && kind == .transientNetwork)
          let protectedErr = err as? RangeDownloadLogic.ProtectedDataUnavailableError
          precondition(protectedErr?.timedOut == true)
          let bridged = err! as NSError
          precondition(bridged.domain == NSURLErrorDomain && bridged.code == URLError.timedOut.rawValue)
          precondition((try? FileManager.default.attributesOfItem(atPath: seg0Path)) != nil)
        }
      }
    }

    // P2: Cancellation precedence when SHA-256 verification fails!
    //     Deterministic ownership barrier: cancel() reserves the key while
    //     concatenateAndFinish is handling a SHA-256 mismatch (under activeFileMutations).
    //     Original run MUST return transient cancellation (NOT permanent checksumMismatch),
    //     MUST NOT emit any stale "fallback" event, and MUST NOT mutate a replacement run.
    do {
      final class ChecksumCancelBarrierFM: FileManager {
        let triggerPath: String
        var onFirstRemove: (() -> Void)?
        private var fired = false
        private let hookLock = NSLock()

        init(triggerPath: String) {
          self.triggerPath = URL(fileURLWithPath: triggerPath).resolvingSymlinksInPath().standardizedFileURL.path
          super.init()
        }

        override func removeItem(atPath path: String) throws {
          let normalized = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
          let shouldFire: Bool = hookLock.withLockValue {
            guard !fired, normalized == triggerPath else { return false }
            fired = true
            return true
          }
          if shouldFire {
            onFirstRemove?()
          }
          try super.removeItem(atPath: path)
        }
      }

      let destPath = root.appendingPathComponent("checksum-cancel-race.zip").path
      let seg0Path = destPath + ".seg0"
      let partialPath = destPath + ".partial"
      let taskId = "p2-checksum-cancel"
      let key = runKey(channel: .bundle, taskId: taskId)

      let id = RangeColdResumeManifest.identityDigest(
        channel: "bundle", taskId: taskId, destFilePath: destPath,
        urlString: url.absoluteString, finalURLString: url.absoluteString,
        strongETag: "\"v1\"", total: 16, segmentCount: 1
      )!
      _ = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)!
      try segBytes.write(to: URL(fileURLWithPath: seg0Path))

      let barrierFM = ChecksumCancelBarrierFM(triggerPath: partialPath)
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        fileManager: barrierFM
      )
      let ephemeralSession = URLSession(configuration: .ephemeral, delegate: downloader, delegateQueue: nil)
      downloader.sessions[sessionIdentifier(for: .bundle)] = ephemeralSession
      defer { ephemeralSession.invalidateAndCancel() }

      let eventLock = NSLock()
      var emittedTypes: [String] = []
      let listenerId = downloader.addListener { event in
        if event.taskId == taskId {
          eventLock.withLockValue { emittedTypes.append(event.type) }
        }
      }
      defer { downloader.removeListener(listenerId) }

      let oldState = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      oldState.totalSize = 16
      oldState.etag = "\"v1\""
      oldState.hasValidator = true
      oldState.url = url
      oldState.finalURL = url
      oldState.ranges = ranges
      downloader.lock.withLockValue { downloader.runs[key] = oldState }

      var cancelTask: Task<Void, Never>?
      let cancelReserved = DispatchSemaphore(value: 0)
      barrierFM.onFirstRemove = {
        // Trigger cancel() while concatenateAndFinish holds activeFileMutations on
        // the SHA-256 mismatch path, and wait until cancel() has reserved the key.
        cancelTask = Task {
          await downloader.cancel(channel: .bundle, taskId: taskId, filePath: destPath)
        }
        for _ in 0..<500 {
          if downloader.lock.withLockValue({ downloader.cancellationWaiters[key] != nil }) {
            break
          }
          Thread.sleep(forTimeInterval: 0.001)
        }
        cancelReserved.signal()
      }

      let wrongSha = String(repeating: "0", count: 64)
      let (klass, _, reason, kind, err) = await downloader.runDownloadLifecycle(
        state: oldState, url: url, expectedSha256: wrongSha, stallSeconds: 30, isCancelled: nil
      )
      precondition(cancelReserved.wait(timeout: .now() + 2) == .success)
      await cancelTask?.value

      // Verify cancellation precedence: transient cancelled, NEVER permanent checksumMismatch,
      // and ZERO stale "fallback" events emitted!
      precondition(klass == .fallbackTransient, "cancelled SHA-256 mismatch must return transient, got \(klass)")
      precondition(kind == .transientNetwork, "cancelled SHA-256 mismatch must not return checksumMismatch, got \(String(describing: kind))")
      precondition(reason == "cancelled")
      precondition(err is CancellationError)
      let events = eventLock.withLockValue { emittedTypes }
      precondition(!events.contains("fallback"), "cancelled run must not emit stale fallback event: \(events)")
      precondition(!events.contains("complete"))

      // Also verify cancel concurrent with hashing a larger file (no custom FM barrier)
      // leaves a subsequent replacement run untouched.
      let largeDest = root.appendingPathComponent("checksum-large-cancel.zip").path
      let largeSeg0 = largeDest + ".seg0"
      let largeTaskId = "p2-large-hash-cancel"
      let largeKey = runKey(channel: .bundle, taskId: largeTaskId)
      let largeSize = 12 * 1024 * 1024 // 12 MiB
      let largeData = Data(repeating: 0x7E, count: largeSize)
      let largeId = RangeColdResumeManifest.identityDigest(
        channel: "bundle", taskId: largeTaskId, destFilePath: largeDest,
        urlString: url.absoluteString, finalURLString: url.absoluteString,
        strongETag: "\"v-large\"", total: Int64(largeSize), segmentCount: 1
      )!
      _ = try RangeColdResumeManifest.prepareRunNonce(destFilePath: largeDest, expectedIdentity: largeId)!
      try largeData.write(to: URL(fileURLWithPath: largeSeg0))

      let largeState = RunState(
        channel: .bundle, taskId: largeTaskId, filePath: largeDest,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      largeState.totalSize = Int64(largeSize)
      largeState.etag = "\"v-large\""
      largeState.hasValidator = true
      largeState.url = url
      largeState.finalURL = url
      largeState.ranges = [(0, Int64(largeSize - 1))]
      downloader.lock.withLockValue { downloader.runs[largeKey] = largeState }

      let largeEventsLock = NSLock()
      var largeEvents: [String] = []
      let largeListener = downloader.addListener { event in
        if event.taskId == largeTaskId {
          largeEventsLock.withLockValue { largeEvents.append(event.type) }
        }
      }
      defer { downloader.removeListener(largeListener) }

      let runTask = Task {
        await downloader.runDownloadLifecycle(
          state: largeState, url: url, expectedSha256: wrongSha, stallSeconds: 30, isCancelled: nil
        )
      }
      // Wait until assembly/hashing enters activeFileMutations and creates .partial, then cancel.
      for _ in 0..<2000 {
        if FileManager.default.fileExists(atPath: largeDest + ".partial") { break }
        try await Task.sleep(nanoseconds: 500_000)
      }
      await downloader.cancel(channel: .bundle, taskId: largeTaskId, filePath: largeDest)
      // Immediately register a replacement run and write its own segment file.
      let replacementState = RunState(
        channel: .bundle, taskId: largeTaskId, filePath: largeDest,
        segmentCount: 1, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: 1, deadline: nil
      )
      let replacementMarker = Data("replacement-intact".utf8)
      try replacementMarker.write(to: URL(fileURLWithPath: largeSeg0))
      downloader.lock.withLockValue { downloader.runs[largeKey] = replacementState }

      let largeResult = await runTask.value
      if largeResult.0 == .fallbackTransient {
        precondition(largeResult.3 == .transientNetwork)
        precondition(largeResult.4 is CancellationError)
        let captured = largeEventsLock.withLockValue { largeEvents }
        precondition(!captured.contains("fallback"))
      }
      // Replacement run and its file MUST remain completely untouched regardless of timing.
      precondition(downloader.lock.withLockValue { downloader.runs[largeKey] === replacementState })
      let survivingReplacement = try Data(contentsOf: URL(fileURLWithPath: largeSeg0))
      precondition(survivingReplacement == replacementMarker)
      _ = downloader.clearRun(key: largeKey, state: replacementState)
    }
  }

  static func auditStallWatchdogDeferredUntilMissingSegmentNetworkPhase() async throws {
    final class WatchdogProtectedAdapter: RangeProtectedDataAdapter, @unchecked Sendable {
      private let lock = NSLock()
      private var _available: Bool
      private var _observeCount = 0
      private var observers: [UUID: @Sendable () -> Void] = [:]

      init(available: Bool) { self._available = available }

      var isProtectedDataAvailable: Bool {
        lock.withLockValue { _available }
      }

      var observeCount: Int {
        lock.withLockValue { _observeCount }
      }

      func observeProtectedDataDidBecomeAvailable(
        _ handler: @escaping @Sendable () -> Void
      ) -> @Sendable () -> Void {
        let id = UUID()
        lock.withLockValue {
          _observeCount += 1
          observers[id] = handler
        }
        return { [weak self] in
          self?.lock.withLockValue { _ = self?.observers.removeValue(forKey: id) }
        }
      }

      func setAvailable(_ available: Bool) {
        let handlers: [@Sendable () -> Void] = lock.withLockValue {
          _available = available
          guard available else { return [] }
          let list = Array(observers.values)
          observers.removeAll()
          return list
        }
        handlers.forEach { $0() }
      }
    }

    final class WatchdogSchedulerBox: @unchecked Sendable {
      private let lock = NSLock()
      private var _scheduleCount = 0
      private var _recordedIntervals: [TimeInterval] = []
      private var pendingWork: [() -> Void] = []
      var onSchedule: ((Int, TimeInterval) -> Void)?

      var scheduleCount: Int { lock.withLockValue { _scheduleCount } }
      var recordedIntervals: [TimeInterval] { lock.withLockValue { _recordedIntervals } }
      var pendingCount: Int { lock.withLockValue { pendingWork.count } }

      func schedule(_ delay: TimeInterval, _ work: @escaping () -> Void) {
        let (count, cb) = lock.withLockValue { () -> (Int, ((Int, TimeInterval) -> Void)?) in
          _scheduleCount += 1
          _recordedIntervals.append(delay)
          pendingWork.append(work)
          return (_scheduleCount, onSchedule)
        }
        cb?(count, delay)
      }

      @discardableResult
      func firePendingTicks() -> Int {
        let batch: [() -> Void] = lock.withLockValue {
          let copy = pendingWork
          pendingWork.removeAll()
          return copy
        }
        for work in batch { work() }
        return batch.count
      }
    }

    final class StallRetryProtocol: URLProtocol {
      private static let stateLock = NSLock()
      private static var _requestCount = 0
      private static var _cancelledStalledCount = 0
      private static var _stallRequestCount = 1
      private static var _payload = Data()
      private static var _contentRange = "bytes 16-31/32"
      private static var _etag = "\"v1\""

      private let instanceLock = NSLock()
      private var finishedNormally = false

      static func reset(
        stallRequestCount: Int,
        payload: Data,
        contentRange: String,
        etag: String = "\"v1\""
      ) {
        stateLock.withLockValue {
          _requestCount = 0
          _cancelledStalledCount = 0
          _stallRequestCount = stallRequestCount
          _payload = payload
          _contentRange = contentRange
          _etag = etag
        }
      }

      static var requestCount: Int { stateLock.withLockValue { _requestCount } }
      static var cancelledStalledCount: Int { stateLock.withLockValue { _cancelledStalledCount } }

      override class func canInit(with request: URLRequest) -> Bool { true }
      override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

      override func startLoading() {
        let (attempt, stallLimit, payload, contentRange, etag) = Self.stateLock.withLockValue {
          Self._requestCount += 1
          return (
            Self._requestCount,
            Self._stallRequestCount,
            Self._payload,
            Self._contentRange,
            Self._etag
          )
        }
        let response = HTTPURLResponse(
          url: request.url!,
          statusCode: 206,
          httpVersion: "HTTP/1.1",
          headerFields: [
            "Content-Range": contentRange,
            "ETag": etag,
          ]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if attempt <= stallLimit {
          // Stall indefinitely with zero body bytes until cancelled by watchdog or cancel().
          return
        }
        client?.urlProtocol(self, didLoad: payload)
        instanceLock.withLockValue { finishedNormally = true }
        client?.urlProtocolDidFinishLoading(self)
      }

      override func stopLoading() {
        let wasFinished = instanceLock.withLockValue { finishedNormally }
        if !wasFinished {
          Self.stateLock.withLockValue { Self._cancelledStalledCount += 1 }
        }
      }
    }

    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("watchdog-deferral-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = root.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer {
      if let items = try? FileManager.default.contentsOfDirectory(atPath: root.path) {
        for item in items {
          try? FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: root.appendingPathComponent(item).path
          )
        }
      }
      try? FileManager.default.removeItem(at: root)
    }

    let seg0Bytes = Data("0123456789abcdef".utf8)
    let seg1Bytes = Data("fedcba9876543210".utf8)
    let fullBytes = seg0Bytes + seg1Bytes
    let expectedSha = RangeDownloadLogic.sha256Hex(String(decoding: fullBytes, as: UTF8.self))
    let ranges: [(Int64, Int64)] = [(0, 15), (16, 31)]
    let url = URL(string: "https://cdn.onekey.so/watchdog-deferral.zip")!

    func makeSession(delegate: RangeDownloader) -> URLSession {
      let cfg = URLSessionConfiguration.ephemeral
      cfg.protocolClasses = [StallRetryProtocol.self]
      return URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
    }

    func seedLockedManifest(destPath: String, taskId: String) throws -> String {
      let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
      let id = RangeColdResumeManifest.identityDigest(
        channel: "bundle", taskId: taskId, destFilePath: destPath,
        urlString: url.absoluteString, finalURLString: url.absoluteString,
        strongETag: "\"v1\"", total: Int64(fullBytes.count), segmentCount: 2
      )!
      _ = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)!
      try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: manifestPath)
      return manifestPath
    }

    func makeState(destPath: String, taskId: String, maxSegmentAttempts: Int = 2) -> RunState {
      let state = RunState(
        channel: .bundle, taskId: taskId, filePath: destPath,
        segmentCount: 2, sessionIdentifier: sessionIdentifier(for: .bundle),
        maxSegmentAttempts: maxSegmentAttempts, deadline: nil
      )
      state.totalSize = Int64(fullBytes.count)
      state.etag = "\"v1\""
      state.hasValidator = true
      state.url = url
      state.finalURL = url
      state.ranges = ranges
      state.segmentWritten = [0, 0]
      return state
    }

    // 1. Long manifest deferral (> stallSeconds) + unlock + missing segment 1 +
    //    actual stalled network task: watchdog MUST NOT start during lock wait,
    //    MUST start once after unlock with continuation set and lastProgressAt
    //    reset (so lock delay is not falsely charged), and MUST cancel the stalled
    //    task to trigger the existing in-place retry path to completion.
    do {
      let destPath = root.appendingPathComponent("defer-unlock-stall-retry.zip").path
      let taskId = "watchdog-defer-retry"
      let key = runKey(channel: .bundle, taskId: taskId)
      try seg0Bytes.write(to: URL(fileURLWithPath: destPath + ".seg0"))
      let manifestPath = try seedLockedManifest(destPath: destPath, taskId: taskId)

      StallRetryProtocol.reset(
        stallRequestCount: 1,
        payload: seg1Bytes,
        contentRange: "bytes 16-31/32"
      )
      let adapter = WatchdogProtectedAdapter(available: false)
      let scheduler = WatchdogSchedulerBox()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 5.0,
        stallWatchdogScheduler: scheduler.schedule
      )
      let session = makeSession(delegate: downloader)
      downloader.sessions[sessionIdentifier(for: .bundle)] = session
      defer { session.invalidateAndCancel() }

      let state = makeState(destPath: destPath, taskId: taskId, maxSegmentAttempts: 2)
      downloader.lock.withLockValue { downloader.runs[key] = state }

      let probeLock = NSLock()
      var continuationSetAtFirstSchedule = false
      var lastProgressAtFirstSchedule: Date?
      scheduler.onSchedule = { count, _ in
        if count == 1 {
          let snapshot: (Bool, Date) = downloader.lock.withLockValue {
            (state.continuation != nil, state.lastProgressAt)
          }
          probeLock.withLockValue {
            continuationSetAtFirstSchedule = snapshot.0
            lastProgressAtFirstSchedule = snapshot.1
          }
        }
      }

      let stallSeconds = 0.20
      let runTask = Task {
        await downloader.runDownloadLifecycle(
          state: state, url: url, expectedSha256: expectedSha,
          stallSeconds: stallSeconds, isCancelled: nil
        )
      }

      // Wait until manifest deferral is parked on protectedDataDidBecomeAvailable,
      // then remain locked longer than stallSeconds.
      for _ in 0..<2000 {
        if adapter.observeCount == 1 { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      precondition(adapter.observeCount == 1, "expected run to park on locked manifest deferral")
      try await Task.sleep(nanoseconds: 240_000_000) // > stallSeconds (200ms)
      precondition(scheduler.scheduleCount == 0,
                   "stall watchdog must not start before protected-data deferral finishes")
      precondition(StallRetryProtocol.requestCount == 0,
                   "network tasks must not start before unlock")

      // Unlock protected data and let missing segment 1 enter the network phase.
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
      let unlockedAt = Date()
      adapter.setAvailable(true)

      for _ in 0..<2000 {
        if scheduler.scheduleCount == 1 && StallRetryProtocol.requestCount == 1 { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      precondition(scheduler.scheduleCount == 1,
                   "exactly one stall watchdog must start on missing-segment network phase")
      precondition(scheduler.recordedIntervals == [5.0],
                   "production watchdog interval formula must remain unchanged")
      precondition(StallRetryProtocol.requestCount == 1,
                   "expected stalled network attempt 1 for missing segment 1")
      let (contSet, firstProgressAt) = probeLock.withLockValue {
        (continuationSetAtFirstSchedule, lastProgressAtFirstSchedule)
      }
      precondition(contSet, "continuation must be installed before watchdog starts")
      precondition(firstProgressAt != nil && firstProgressAt! >= unlockedAt,
                   "lastProgressAt must reset at network phase start so lock wait is not charged")

      // Early tick right after unlock (< stallSeconds) must NOT falsely cancel attempt 1,
      // and must keep the watchdog alive by rescheduling.
      precondition(scheduler.firePendingTicks() == 1)
      try await Task.sleep(nanoseconds: 20_000_000)
      precondition(scheduler.pendingCount == 1, "watchdog must reschedule while network task is active")
      precondition(StallRetryProtocol.cancelledStalledCount == 0,
                   "lock delay must not falsely charge stall window on early tick")
      precondition(downloader.lock.withLockValue({ state.stallCancelledIndexes.isEmpty }))

      // Now let attempt 1 genuinely stall past stallSeconds, then fire the next tick.
      try await Task.sleep(nanoseconds: 230_000_000)
      precondition(scheduler.firePendingTicks() == 1)

      let (klass, outPath, reason, kind, err) = await runTask.value
      precondition(klass == .completed && outPath == destPath && reason == nil && kind == nil && err == nil,
                   "stalled segment retry after unlock must complete cleanly, got \(klass) \(String(describing: reason))")
      precondition(StallRetryProtocol.cancelledStalledCount == 1,
                   "watchdog must cancel the stalled network task once")
      precondition(StallRetryProtocol.requestCount == 2,
                   "expected stalled attempt 1 followed by retried attempt 2")
      precondition(downloader.lock.withLockValue({ state.segmentAttempts[1] == 1 }),
                   "stalled task cancellation must route through retrySegmentIfUnderBudget")
      let assembled = try Data(contentsOf: URL(fileURLWithPath: destPath))
      precondition(assembled == fullBytes, "assembled payload must match seg0 + retried seg1")

      // Any tick already scheduled before completion must observe cleared continuation and stop.
      _ = scheduler.firePendingTicks()
      precondition(scheduler.pendingCount == 0, "watchdog must stop after run completion")
    }

    // 2. Cancelled while awaiting unlock: no watchdog, no network tasks, and
    //    a subsequent unlock MUST NOT restart anything.
    do {
      let destPath = root.appendingPathComponent("cancel-awaiting-unlock.zip").path
      let taskId = "watchdog-cancel-locked"
      let key = runKey(channel: .bundle, taskId: taskId)
      try seg0Bytes.write(to: URL(fileURLWithPath: destPath + ".seg0"))
      let manifestPath = try seedLockedManifest(destPath: destPath, taskId: taskId)

      StallRetryProtocol.reset(
        stallRequestCount: 1,
        payload: seg1Bytes,
        contentRange: "bytes 16-31/32"
      )
      let adapter = WatchdogProtectedAdapter(available: false)
      let scheduler = WatchdogSchedulerBox()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 5.0,
        stallWatchdogScheduler: scheduler.schedule
      )
      let session = makeSession(delegate: downloader)
      downloader.sessions[sessionIdentifier(for: .bundle)] = session
      defer { session.invalidateAndCancel() }

      let state = makeState(destPath: destPath, taskId: taskId)
      downloader.lock.withLockValue { downloader.runs[key] = state }

      let runTask = Task {
        await downloader.runDownloadLifecycle(
          state: state, url: url, expectedSha256: expectedSha,
          stallSeconds: 0.20, isCancelled: nil
        )
      }

      for _ in 0..<2000 {
        if adapter.observeCount == 1 { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      precondition(adapter.observeCount == 1)
      precondition(scheduler.scheduleCount == 0)
      precondition(StallRetryProtocol.requestCount == 0)

      await downloader.cancel(channel: .bundle, taskId: taskId, filePath: destPath)
      let (klass, _, reason, kind, err) = await runTask.value
      precondition(klass == .fallbackTransient && kind == .transientNetwork)
      precondition(reason == "cancelled" && err is CancellationError)

      // Later unlock must not restart watchdog or network tasks.
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
      adapter.setAvailable(true)
      try await Task.sleep(nanoseconds: 30_000_000)
      precondition(scheduler.scheduleCount == 0,
                   "cancelled run awaiting unlock must never start a watchdog")
      precondition(StallRetryProtocol.requestCount == 0,
                   "cancelled run awaiting unlock must never start network tasks after unlock")
      precondition(downloader.lock.withLockValue({ downloader.runs[key] == nil }))
    }

    // 3. All segments already on disk (post-unlock assembly-only path):
    //    no stall watchdog is ever started.
    do {
      let destPath = root.appendingPathComponent("all-on-disk-no-watchdog.zip").path
      let taskId = "watchdog-all-on-disk"
      let key = runKey(channel: .bundle, taskId: taskId)
      try seg0Bytes.write(to: URL(fileURLWithPath: destPath + ".seg0"))
      try seg1Bytes.write(to: URL(fileURLWithPath: destPath + ".seg1"))
      let manifestPath = try seedLockedManifest(destPath: destPath, taskId: taskId)

      StallRetryProtocol.reset(
        stallRequestCount: 0,
        payload: seg1Bytes,
        contentRange: "bytes 16-31/32"
      )
      let adapter = WatchdogProtectedAdapter(available: false)
      let scheduler = WatchdogSchedulerBox()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        protectedDataWaitTimeoutSeconds: 5.0,
        stallWatchdogScheduler: scheduler.schedule
      )
      let state = makeState(destPath: destPath, taskId: taskId)
      downloader.lock.withLockValue { downloader.runs[key] = state }

      let runTask = Task {
        await downloader.runDownloadLifecycle(
          state: state, url: url, expectedSha256: expectedSha,
          stallSeconds: 0.20, isCancelled: nil
        )
      }
      for _ in 0..<2000 {
        if adapter.observeCount == 1 { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      precondition(adapter.observeCount == 1)
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
      adapter.setAvailable(true)

      let (klass, outPath, reason, kind, err) = await runTask.value
      precondition(klass == .completed && outPath == destPath && reason == nil && kind == nil && err == nil)
      precondition(scheduler.scheduleCount == 0,
                   "all-segments-on-disk assembly path must not start a stall watchdog")
      precondition(StallRetryProtocol.requestCount == 0)
    }

    // 4. Cancellation during network phase + replacement run: old watchdog tick
    //    stops immediately without rescheduling and never cancels replacement tasks.
    do {
      let destPath = root.appendingPathComponent("cancel-network-owner-isolation.zip").path
      let taskId = "watchdog-owner-isolation"
      let key = runKey(channel: .bundle, taskId: taskId)
      try seg0Bytes.write(to: URL(fileURLWithPath: destPath + ".seg0"))
      let manifestPath = try seedLockedManifest(destPath: destPath, taskId: taskId)
      try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)

      StallRetryProtocol.reset(
        stallRequestCount: 2,
        payload: seg1Bytes,
        contentRange: "bytes 16-31/32"
      )
      let adapter = WatchdogProtectedAdapter(available: true)
      let scheduler = WatchdogSchedulerBox()
      let downloader = RangeDownloader(
        coldStageCache: RangeColdStageCache(rootURL: stageRoot),
        protectedDataAdapter: adapter,
        stallWatchdogScheduler: scheduler.schedule
      )
      let session = makeSession(delegate: downloader)
      downloader.sessions[sessionIdentifier(for: .bundle)] = session
      defer { session.invalidateAndCancel() }

      let oldState = makeState(destPath: destPath, taskId: taskId)
      downloader.lock.withLockValue { downloader.runs[key] = oldState }

      let runTask = Task {
        await downloader.runDownloadLifecycle(
          state: oldState, url: url, expectedSha256: expectedSha,
          stallSeconds: 0.05, isCancelled: nil
        )
      }
      for _ in 0..<2000 {
        if scheduler.scheduleCount == 1 && StallRetryProtocol.requestCount == 1 { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      precondition(scheduler.scheduleCount == 1 && StallRetryProtocol.requestCount == 1)

      await downloader.cancel(channel: .bundle, taskId: taskId, filePath: destPath)
      let (klass, _, reason, kind, err) = await runTask.value
      precondition(klass == .fallbackTransient && kind == .transientNetwork)
      precondition(reason == "cancelled" && err is CancellationError)

      // Register a replacement run with its own running task under the same key.
      let replacementState = makeState(destPath: destPath, taskId: taskId)
      let replacementTask = session.downloadTask(with: url)
      replacementTask.taskDescription = encodeTaskDescription(
        channel: .bundle, taskId: taskId, segIndex: 1
      )
      downloader.lock.withLockValue {
        oldState.lastProgressAt = Date().addingTimeInterval(-60)
        replacementState.lastProgressAt = Date().addingTimeInterval(-60)
        replacementState.ownedTaskIdentifiers.insert(replacementTask.taskIdentifier)
        downloader.runs[key] = replacementState
      }
      replacementTask.resume()
      for _ in 0..<2000 {
        if StallRetryProtocol.requestCount == 2 { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
      precondition(StallRetryProtocol.requestCount == 2)
      precondition(replacementTask.state == .running)

      // Fire the cancelled old run's pending watchdog tick: must stop and leave
      // replacement run completely untouched.
      precondition(scheduler.firePendingTicks() == 1)
      try await Task.sleep(nanoseconds: 30_000_000)
      precondition(scheduler.pendingCount == 0,
                   "cancelled run's watchdog must stop without rescheduling")
      precondition(replacementTask.state == .running,
                   "cancelled run's watchdog must never cancel replacement run's task")
      precondition(downloader.lock.withLockValue({ replacementState.stallCancelledIndexes.isEmpty }))

      replacementTask.cancel()
      _ = downloader.clearRun(key: key, state: replacementState)
    }
  }
}
