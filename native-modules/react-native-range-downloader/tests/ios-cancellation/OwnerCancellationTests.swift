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
    let session = URLSession(configuration: config, delegate: downloader, delegateQueue: nil)
    downloader.sessions[sessionIdentifier(for: .bundle)] = session
    defer { session.invalidateAndCancel() }

    let taskId = "cold-task-\(UUID().uuidString)"
    let url = URL(string: "https://cdn.onekey.so/ota/bundle.zip")!
    let strongETag = "\"etag-cold\""

    // Prepare initial run manifest so a persisted nonce exists before cold relaunch.
    let initialIdentity = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: taskId, destFilePath: destPath,
      urlString: url.absoluteString, strongETag: strongETag,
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
      for _ in 0..<200 {
        if task.response != nil { break }
        try await Task.sleep(nanoseconds: 1_000_000)
      }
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
      urlString: badEtagURL.absoluteString, strongETag: strongETag, destFilePath: destPath,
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
      urlString: url.absoluteString, strongETag: strongETag, destFilePath: destPath,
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
      urlString: url.absoluteString, strongETag: strongETag, destFilePath: destPath,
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
    liveState.ranges = [(0, 99)]
    let liveNonce = RangeColdResumeManifest.generateNonce()
    liveState.coldRunNonce = liveNonce
    downloader.lock.withLockValue { downloader.runs[key] = liveState }

    let goodDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 99, total: 100,
      urlString: liveURL.absoluteString, strongETag: "\"etag-live\"", destFilePath: destPath,
      nonce: liveNonce
    )!
    let badNonceDesc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: taskId, segIndex: 0, start: 0, end: 99, total: 100,
      urlString: liveURL.absoluteString, strongETag: "\"etag-live\"", destFilePath: destPath,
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
      urlString: url.absoluteString, strongETag: "\"v1\"",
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
      precondition(freshDesc.hasPrefix("okrd2|"), "fresh task must use v2 taskDescription")
      precondition(freshDesc.hasSuffix("|\(boundNonce)"), "fresh v2 task must carry current bound coldRunNonce")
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
}
