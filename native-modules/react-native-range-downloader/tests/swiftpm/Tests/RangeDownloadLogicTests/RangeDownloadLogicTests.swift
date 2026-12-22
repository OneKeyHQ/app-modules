import XCTest
import Foundation
@testable import RangeDownloadLogic

// MARK: - RangeDownloader deterministic-logic unit tests
//
// These tests cover the DEPENDENCY-FREE logic extracted into
// `ios/RangeDownloadLogic.swift` (a verbatim move from
// `ReactNativeRangeDownloader.swift`). Each test maps to an OCDS section; see the
// `// OCDS:` tag on each method.
//
// ───────────────────────────────────────────────────────────────────────────
// NOT COVERED HERE — DEVICE-ONLY (do NOT attempt to fake in a unit-test process):
//
// The actual concurrent BACKGROUND `URLSession` download is device territory. A
// background session (URLSession(configuration: .background, delegate:)) does NOT
// honor custom URLProtocol and only behaves correctly inside a real app lifecycle
// (nsurlsessiond, app suspend/relaunch, handleEventsForBackgroundURLSession).
// Therefore the following RUNTIME behaviors require a real device + the
// NativeLogger app-latest.log checklist, NOT this harness:
//   - OCDS-T1/T2  : concurrent multi-range segment download + segment stash/concat
//   - OCDS-T8     : resume across app suspend/kill (which `.segN` already exist)
//   - OCDS-T10    : handleEventsForBackgroundURLSession completion delivery
// The PROBE uses an ephemeral FOREGROUND session; even that is an integration
// concern (real network) and is intentionally not exercised here.
// ───────────────────────────────────────────────────────────────────────────
final class RangeDownloadLogicTests: XCTestCase {

  func testArchiveByteLimitIncludesPreviouslyWrittenBytes() throws {
    let limit: Int64 = 512 * 1024 * 1024
    XCTAssertNoThrow(try RangeDownloadLogic.validateSize(incoming: limit, maximum: limit))
    XCTAssertNoThrow(try RangeDownloadLogic.validateSize(written: limit - 1, incoming: 1, maximum: limit))
    XCTAssertThrowsError(try RangeDownloadLogic.validateSize(incoming: limit + 1, maximum: limit)) {
      XCTAssertTrue($0 is RangeDownloadSizeLimitError)
    }
    XCTAssertThrowsError(try RangeDownloadLogic.validateSize(written: limit, incoming: 1, maximum: limit))
    XCTAssertThrowsError(try RangeDownloadLogic.validateSize(written: Int64.max, incoming: 1, maximum: Int64.max))
  }

  func testRangeBodyCannotExceedItsSliceEvenWithoutResponseHeaders() {
    XCTAssertTrue(RangeDownloadLogic.isWithinSegmentBounds(received: 64, expected: -1, segmentBytes: 64))
    XCTAssertFalse(RangeDownloadLogic.isWithinSegmentBounds(received: 65, expected: -1, segmentBytes: 64))
    XCTAssertFalse(RangeDownloadLogic.isWithinSegmentBounds(received: 1, expected: 65, segmentBytes: 64))
    XCTAssertFalse(RangeDownloadLogic.isWithinSegmentBounds(received: -1, expected: 64, segmentBytes: 64))
  }

  func testLocallyDiscardedHTTPBodyPreservesResponseForRetry() {
    XCTAssertTrue(RangeDownloadLogic.canUseRecordedHTTPResponse(
      completionError: URLError(.cancelled), locallyCancelledBody: true
    ))
    XCTAssertFalse(RangeDownloadLogic.canUseRecordedHTTPResponse(
      completionError: URLError(.cancelled), locallyCancelledBody: false
    ))
    XCTAssertFalse(RangeDownloadLogic.canUseRecordedHTTPResponse(
      completionError: URLError(.timedOut), locallyCancelledBody: true
    ))
    XCTAssertTrue(RangeDownloadLogic.canUseRecordedHTTPResponse(
      completionError: nil, locallyCancelledBody: false
    ))
  }

  func testFirmwareArtifactDownloadKeyIsolatesTransactions() {
    let first = firmwareArtifactDownloadKey(
      transactionId: "fwtx:first",
      taskId: "firmware",
      expectedSize: 42,
      expectedSha256: String(repeating: "a", count: 64),
      downloadToken: String(repeating: "a", count: 64)
    )
    let second = firmwareArtifactDownloadKey(
      transactionId: "fwtx:second",
      taskId: "firmware",
      expectedSize: 42,
      expectedSha256: String(repeating: "a", count: 64),
      downloadToken: String(repeating: "a", count: 64)
    )

    XCTAssertNotEqual(first, second)
  }

  func testFirmwareArtifactDownloadKeyIsolatesUnverifiedURLs() {
    let first = firmwareArtifactDownloadKey(
      transactionId: "fwtx:same",
      taskId: "firmware",
      expectedSize: nil,
      expectedSha256: nil,
      downloadToken: firmwareArtifactDownloadToken(
        expectedSha256: nil,
        url: "https://common.onekey-asset.com/first.bin"
      )
    )
    let second = firmwareArtifactDownloadKey(
      transactionId: "fwtx:same",
      taskId: "firmware",
      expectedSize: nil,
      expectedSha256: nil,
      downloadToken: firmwareArtifactDownloadToken(
        expectedSha256: nil,
        url: "https://common.onekey-asset.com/second.bin"
      )
    )

    XCTAssertNotEqual(first, second)
  }

  func testFirmwareArchiveDiscoveredEntriesRejectEmptyAndDuplicateNames() {
    XCTAssertEqual(firmwareArchiveDiscoveredEntriesIssue([]), .empty)
    XCTAssertEqual(
      firmwareArchiveDiscoveredEntriesIssue(["fw.bin", "fw.bin"]),
      .duplicateName
    )
    XCTAssertNil(
      firmwareArchiveDiscoveredEntriesIssue(["fw.bin", "resource.bin"])
    )
  }

  func testFirmwareArtifactPartialFileNameIsolatesTransactions() {
    let sha256 = String(repeating: "a", count: 64)
    let first = firmwareArtifactPartialFileName(
      transactionId: "fwtx:first",
      taskId: "firmware",
      downloadToken: sha256
    )
    let second = firmwareArtifactPartialFileName(
      transactionId: "fwtx:second",
      taskId: "firmware",
      downloadToken: sha256
    )

    XCTAssertNotEqual(first, second)
    XCTAssertTrue(first.hasPrefix("\(sha256).firmware."))
    XCTAssertTrue(first.hasSuffix(".partial"))
  }

  func testFirmwareArtifactContentRangeValidation() {
    XCTAssertTrue(
      firmwareArtifactContentRangeIsValid(
        "bytes 128-255/256",
        expectedStart: 128,
        expectedTotal: 256,
        maxBytes: 256
      )
    )
    XCTAssertFalse(
      firmwareArtifactContentRangeIsValid(
        "bytes 0-255/256",
        expectedStart: 128,
        expectedTotal: 256,
        maxBytes: 256
      )
    )
    XCTAssertFalse(
      firmwareArtifactContentRangeIsValid(
        "bytes 128-256/256",
        expectedStart: 128,
        expectedTotal: 256,
        maxBytes: 256
      )
    )
    XCTAssertFalse(
      firmwareArtifactContentRangeIsValid(
        "items 128-255/256",
        expectedStart: 128,
        expectedTotal: 256,
        maxBytes: 256
      )
    )
  }

  func testFirmwareArtifactContentRangeAcceptsUnknownExpectedTotalWithinBound() {
    XCTAssertTrue(
      firmwareArtifactContentRangeIsValid(
        "bytes 128-255/256",
        expectedStart: 128,
        expectedTotal: nil,
        maxBytes: 512
      )
    )
    XCTAssertFalse(
      firmwareArtifactContentRangeIsValid(
        "bytes 128-1023/1024",
        expectedStart: 128,
        expectedTotal: nil,
        maxBytes: 512
      )
    )
  }

  func testFirmwareArtifactDownloadTokenFallsBackToStableUrlHash() {
    let url = "https://common.onekey-asset.com/firmware.bin"
    let first = firmwareArtifactDownloadToken(expectedSha256: nil, url: url)
    let second = firmwareArtifactDownloadToken(expectedSha256: nil, url: url)

    XCTAssertEqual(first, second)
    XCTAssertEqual(first.count, 64)
    XCTAssertEqual(
      firmwareArtifactDownloadToken(
        expectedSha256: String(repeating: "A", count: 64),
        url: url
      ),
      String(repeating: "a", count: 64)
    )
  }

  func testFirmwareArtifactResponseSizeIsBoundedBeforeStreaming() {
    XCTAssertTrue(
      firmwareArtifactResponseFits(
        expectedContentLength: 128,
        baseOffset: 128,
        maxBytes: 256
      )
    )
    XCTAssertFalse(
      firmwareArtifactResponseFits(
        expectedContentLength: 129,
        baseOffset: 128,
        maxBytes: 256
      )
    )
    XCTAssertTrue(
      firmwareArtifactResponseFits(
        expectedContentLength: -1,
        baseOffset: 128,
        maxBytes: 256
      )
    )
  }

  func testFirmwareArtifactStoreErrorsHaveStableDescriptions() {
    XCTAssertEqual(
      String(describing: FirmwareArtifactStoreError.invalidInput("ARTIFACT_INVALID_INPUT")),
      "ARTIFACT_INVALID_INPUT"
    )
    XCTAssertEqual(
      String(describing: FirmwareArtifactStoreError.downloadFailed("ARTIFACT_CANCELLED")),
      "ARTIFACT_CANCELLED"
    )
    XCTAssertEqual(
      String(
        describing: FirmwareArtifactStoreError.integrityMismatch(
          "ARTIFACT_INTEGRITY_FAILED"
        )
      ),
      "ARTIFACT_INTEGRITY_FAILED"
    )
    XCTAssertEqual(
      String(describing: FirmwareArtifactStoreError.readerInvalid("ARTIFACT_READER_INVALID")),
      "ARTIFACT_READER_INVALID"
    )
    XCTAssertEqual(
      String(describing: FirmwareArtifactStoreError.archiveInvalid("ARTIFACT_ARCHIVE_INVALID")),
      "ARTIFACT_ARCHIVE_INVALID"
    )
  }

  func testFirmwareArtifactIdentifierValidationForSynchronousCancelRejection() {
    XCTAssertTrue(firmwareArtifactIdentifierIsSafe("fwtx:valid-1"))
    XCTAssertFalse(firmwareArtifactIdentifierIsSafe(""))
    XCTAssertFalse(firmwareArtifactIdentifierIsSafe("invalid/path"))
    XCTAssertFalse(
      firmwareArtifactIdentifierIsSafe(String(repeating: "a", count: 161))
    )
  }

  func testFirmwareArtifactExactInt64RejectsRoundedOverflowAndOutOfBoundsValues() {
    XCTAssertNil(
      firmwareArtifactExactInt64(
        pow(2.0, 63.0),
        minimum: 1,
        maximum: firmwareArtifactMaxBytes
      )
    )
    XCTAssertNil(
      firmwareArtifactExactInt64(
        Double(firmwareArtifactMaxBytes) + 1,
        minimum: 1,
        maximum: firmwareArtifactMaxBytes
      )
    )
    XCTAssertNil(
      firmwareArtifactExactInt64(
        1.5,
        minimum: 1,
        maximum: firmwareArtifactMaxBytes
      )
    )
    XCTAssertEqual(
      firmwareArtifactExactInt64(
        Double(firmwareArtifactMaxBytes),
        minimum: 1,
        maximum: firmwareArtifactMaxBytes
      ),
      firmwareArtifactMaxBytes
    )
    XCTAssertEqual(
      firmwareArtifactExactInt64(
        Double(firmwareArtifactMaxReadBytes),
        minimum: 1,
        maximum: firmwareArtifactMaxReadBytes
      ),
      firmwareArtifactMaxReadBytes
    )
  }

  func testFirmwareArtifactOrphanSweepRemovesOnlyStaleRootScratchEntries() throws {
    let fileManager = FileManager.default
    let rootURL = fileManager.temporaryDirectory.appendingPathComponent(
      "firmware-artifact-sweep-\(UUID().uuidString)",
      isDirectory: true
    )
    try fileManager.createDirectory(at: rootURL, withIntermediateDirectories: true)
    defer { try? fileManager.removeItem(at: rootURL) }

    let now = Date(timeIntervalSince1970: 2_000_000_000)
    let staleDate = now.addingTimeInterval(-firmwareArtifactScratchGrace - 1)
    let freshDate = now.addingTimeInterval(-firmwareArtifactScratchGrace + 1)
    let staleArchive = rootURL.appendingPathComponent(
      "archive-00000000-0000-4000-8000-000000000001",
      isDirectory: true
    )
    let stalePromote = rootURL.appendingPathComponent(
      ".promote-00000000-0000-4000-8000-000000000002"
    )
    let freshArchive = rootURL.appendingPathComponent(
      "archive-00000000-0000-4000-8000-000000000003",
      isDirectory: true
    )
    let freshPromote = rootURL.appendingPathComponent(
      ".promote-00000000-0000-4000-8000-000000000004"
    )
    let malformedArchive = rootURL.appendingPathComponent(
      "archive-00000000-0000-4000-8000-000000000005.extra",
      isDirectory: true
    )
    let malformedPromote = rootURL.appendingPathComponent(
      ".promote-00000000-0000-4000-8000-000000000006.tmp"
    )
    let archiveNamedFile = rootURL.appendingPathComponent(
      "archive-00000000-0000-4000-8000-000000000007"
    )
    let promoteNamedDirectory = rootURL.appendingPathComponent(
      ".promote-00000000-0000-4000-8000-000000000008",
      isDirectory: true
    )
    let nestedContainer = rootURL.appendingPathComponent("nested", isDirectory: true)
    let nestedArchive = nestedContainer.appendingPathComponent(
      "archive-00000000-0000-4000-8000-000000000009",
      isDirectory: true
    )

    for directory in [
      staleArchive,
      freshArchive,
      malformedArchive,
      promoteNamedDirectory,
      nestedArchive,
    ] {
      try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
    }
    try Data("archive".utf8).write(
      to: staleArchive.appendingPathComponent("0.entry")
    )
    for file in [stalePromote, freshPromote, malformedPromote, archiveNamedFile] {
      try Data("promote".utf8).write(to: file)
    }
    for entry in [
      staleArchive,
      stalePromote,
      malformedArchive,
      malformedPromote,
      archiveNamedFile,
      promoteNamedDirectory,
      nestedArchive,
    ] {
      try fileManager.setAttributes(
        [.modificationDate: staleDate],
        ofItemAtPath: entry.path
      )
    }
    for entry in [freshArchive, freshPromote] {
      try fileManager.setAttributes(
        [.modificationDate: freshDate],
        ofItemAtPath: entry.path
      )
    }

    let result = try sweepFirmwareArtifactOrphansAtRoot(
      rootURL,
      retainedSha256: [],
      activeSha256: [],
      openPaths: [],
      now: now,
      fileManager: fileManager
    )

    XCTAssertEqual(result.deletedFiles, 2)
    XCTAssertEqual(result.deletedBytes, 14)
    XCTAssertFalse(fileManager.fileExists(atPath: staleArchive.path))
    XCTAssertFalse(fileManager.fileExists(atPath: stalePromote.path))
    for retainedEntry in [
      freshArchive,
      freshPromote,
      malformedArchive,
      malformedPromote,
      archiveNamedFile,
      promoteNamedDirectory,
      nestedArchive,
    ] {
      XCTAssertTrue(
        fileManager.fileExists(atPath: retainedEntry.path),
        "Unexpectedly removed \(retainedEntry.lastPathComponent)"
      )
    }
  }

  func testFirmwareArtifactWallClockDeadlineRejectsSlowOperation() async {
    do {
      _ = try await FirmwareArtifactWallClockDeadline.run(
        timeoutSeconds: 0.01
      ) {
        try await Task.sleep(nanoseconds: 1_000_000_000)
        return true
      }
      XCTFail("Expected the wall-clock deadline to reject")
    } catch FirmwareArtifactDeadlineError.exceeded {
      // Expected.
    } catch {
      XCTFail("Unexpected error: \(error)")
    }
  }

  // MARK: §4 — HTTP status classification
  //
  // OCDS §4. Mirrors Android's IsPermanentHttpStatusTest matrix. Asserts BOTH the
  // RangeFallbackClass kind AND the resolved transient/permanent failureClass.

  func testClassifyStatus_200_serverIgnoredRange_permanent() {
    let k = RangeDownloadLogic.classifyStatus(200)
    XCTAssertEqual(k, .serverIgnoredRange)
    XCTAssertEqual(k.failureClass, .fallbackPermanent)
  }

  func testClassifyStatus_416_transient_regression() {
    // §4 regression guard: 416 to a resume request must be TRANSIENT
    // (re-evaluate size, keep segments) — never permanent.
    let k = RangeDownloadLogic.classifyStatus(416)
    XCTAssertEqual(k, .transientNetwork)
    XCTAssertEqual(k.failureClass, .fallbackTransient)
  }

  func testClassifyStatus_401_403_authExpired_permanent() {
    for status in [401, 403] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .authExpired, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackPermanent, "status \(status)")
    }
  }

  func testClassifyStatus_404_410_notFound_permanent() {
    for status in [404, 410] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .notFound, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackPermanent, "status \(status)")
    }
  }

  func testClassifyStatus_408_429_throttled_transient() {
    for status in [408, 429] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .throttled, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackTransient, "status \(status)")
    }
  }

  func testClassifyStatus_501_505_rangeUnsupported_permanent() {
    // Explicit Permanent carve-outs from the 5xx → Transient default.
    for status in [501, 505] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .rangeUnsupported, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackPermanent, "status \(status)")
    }
  }

  func testClassifyStatus_other5xx_transient() {
    // 5xx (except 501/505) → throttled → Transient.
    for status in [500, 502, 503, 504, 599] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .throttled, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackTransient, "status \(status)")
    }
  }

  func testClassifyStatus_other4xx_permanent() {
    // Default 4xx (other than 401/403/404/408/410/429) → rangeUnsupported → Permanent.
    for status in [400, 402, 405, 418, 451, 499] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .rangeUnsupported, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackPermanent, "status \(status)")
    }
  }

  func testClassifyStatus_unknown_permanent() {
    // §4 catch-all: anything outside the known ranges → Permanent.
    for status in [0, 100, 204, 301, 302, 600, 999, -1] {
      let k = RangeDownloadLogic.classifyStatus(status)
      XCTAssertEqual(k, .rangeUnsupported, "status \(status)")
      XCTAssertEqual(k.failureClass, .fallbackPermanent, "status \(status)")
    }
  }

  // MARK: §4 — failureClass partition sanity (full enum coverage)

  func testFailureClass_fullPartition() {
    let transient: [RangeFallbackClass] = [.transientNetwork, .throttled, .budgetExhausted]
    let permanent: [RangeFallbackClass] = [
      .serverIgnoredRange, .rangeUnsupported, .authExpired, .notFound,
      .redirectRejected, .checksumMismatch, .multipartOrBadTotal,
    ]
    for k in transient {
      XCTAssertEqual(k.failureClass, .fallbackTransient, "\(k)")
    }
    for k in permanent {
      XCTAssertEqual(k.failureClass, .fallbackPermanent, "\(k)")
    }
  }

  func testDownloadClass_isFallback() {
    XCTAssertFalse(RangeDownloadClass.completed.isFallback)
    XCTAssertTrue(RangeDownloadClass.fallbackTransient.isFallback)
    XCTAssertTrue(RangeDownloadClass.fallbackPermanent.isFallback)
  }

  // MARK: §5.5 — Content-Range parsing
  //
  // OCDS §5.5 integrity parsing. Valid / misaligned / '*'-total / malformed.

  func testParseContentRangeTotal_valid() {
    XCTAssertEqual(RangeDownloadLogic.parseContentRangeTotal("bytes 0-0/65226095"), 65226095)
    XCTAssertEqual(RangeDownloadLogic.parseContentRangeTotal("bytes 100-199/200"), 200)
  }

  func testParseContentRangeTotal_starTotal_nil() {
    // "bytes 0-0/*" → unknown total → nil.
    XCTAssertNil(RangeDownloadLogic.parseContentRangeTotal("bytes 0-0/*"))
  }

  func testParseContentRangeTotal_garbage_nil() {
    XCTAssertNil(RangeDownloadLogic.parseContentRangeTotal("bytes 0-0/abc"))
    XCTAssertNil(RangeDownloadLogic.parseContentRangeTotal("no-slash-here"))
    XCTAssertNil(RangeDownloadLogic.parseContentRangeTotal(""))
  }

  func testParseContentRangeBounds_valid() {
    let b = RangeDownloadLogic.parseContentRangeBounds("bytes 0-0/65226095")
    XCTAssertEqual(b?.start, 0)
    XCTAssertEqual(b?.end, 0)
    let b2 = RangeDownloadLogic.parseContentRangeBounds("bytes 1024-2047/4096")
    XCTAssertEqual(b2?.start, 1024)
    XCTAssertEqual(b2?.end, 2047)
  }

  func testParseContentRangeBounds_starTotalIgnored() {
    // The '*' total is dropped (we only need the bounds); bounds still parse.
    let b = RangeDownloadLogic.parseContentRangeBounds("bytes 5-9/*")
    XCTAssertEqual(b?.start, 5)
    XCTAssertEqual(b?.end, 9)
  }

  func testParseContentRangeBounds_malformed_nil() {
    XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds("bytes */1234"))   // no a-b
    XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds("bytes 0/1234"))   // no dash
    XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds("0-9/1234"))       // no leading token/space
    XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds("bytes a-b/1234")) // non-numeric bounds
    XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds(""))
  }

  // MARK: §5.2 / §5.3 — range planning
  //
  // OCDS §5.2/§5.3. ceil-chunk; last segment absorbs remainder; past-EOF dropped.

  func testPlanRanges_normal_8segments() {
    // 8000 bytes / 8 → chunk 1000, contiguous, fully covering [0, 7999].
    let r = RangeDownloadLogic.planRanges(total: 8000, segments: 8)
    XCTAssertEqual(r.count, 8)
    XCTAssertEqual(r.first?.start, 0)
    XCTAssertEqual(r.last?.end, 7999)
    // contiguous, no gaps/overlaps
    for i in 1..<r.count {
      XCTAssertEqual(r[i].start, r[i - 1].end + 1, "gap/overlap at \(i)")
    }
    // exact coverage of the whole file
    let covered = r.reduce(Int64(0)) { $0 + ($1.end - $1.start + 1) }
    XCTAssertEqual(covered, 8000)
  }

  func testPlanRanges_remainder_lastAbsorbsViaCeil() {
    // 10 bytes / 3 → ceil chunk = 4 → [0-3][4-7][8-9]; 3rd is the short remainder.
    let r = RangeDownloadLogic.planRanges(total: 10, segments: 3)
    XCTAssertEqual(r.map { [$0.start, $0.end] }, [[0, 3], [4, 7], [8, 9]])
    let covered = r.reduce(Int64(0)) { $0 + ($1.end - $1.start + 1) }
    XCTAssertEqual(covered, 10)
  }

  func testPlanRanges_tiny_fewerSegmentsThanRequested() {
    // 3 bytes / 8 → ceil chunk = 1 → only 3 non-empty segments; past-EOF dropped.
    let r = RangeDownloadLogic.planRanges(total: 3, segments: 8)
    XCTAssertEqual(r.count, 3)
    XCTAssertEqual(r.map { [$0.start, $0.end] }, [[0, 0], [1, 1], [2, 2]])
  }

  func testPlanRanges_singleByte() {
    let r = RangeDownloadLogic.planRanges(total: 1, segments: 8)
    XCTAssertEqual(r.count, 1)
    XCTAssertEqual(r.first?.start, 0)
    XCTAssertEqual(r.first?.end, 0)
  }

  func testPlanRanges_exactMultiple() {
    // 16 / 8 → chunk 2, exactly 8 segments, last ends at 15.
    let r = RangeDownloadLogic.planRanges(total: 16, segments: 8)
    XCTAssertEqual(r.count, 8)
    XCTAssertEqual(r.last?.start, 14)
    XCTAssertEqual(r.last?.end, 15)
    let covered = r.reduce(Int64(0)) { $0 + ($1.end - $1.start + 1) }
    XCTAssertEqual(covered, 16)
  }

  // MARK: §5.4 — Retry-After parsing + backoff
  //
  // OCDS §5.4. delta-seconds only; backoff = Retry-After override OR exp+jitter cap.

  func testParseRetryAfterSeconds_deltaSeconds() {
    XCTAssertEqual(RangeDownloadLogic.parseRetryAfterSeconds("5"), 5)
    XCTAssertEqual(RangeDownloadLogic.parseRetryAfterSeconds("  30  "), 30)
    XCTAssertEqual(RangeDownloadLogic.parseRetryAfterSeconds("0"), 0)
  }

  func testParseRetryAfterSeconds_absentOrGarbage_nil() {
    XCTAssertNil(RangeDownloadLogic.parseRetryAfterSeconds(nil))
    XCTAssertNil(RangeDownloadLogic.parseRetryAfterSeconds(""))
    XCTAssertNil(RangeDownloadLogic.parseRetryAfterSeconds("   "))
    XCTAssertNil(RangeDownloadLogic.parseRetryAfterSeconds("-3"))            // negative rejected
    XCTAssertNil(RangeDownloadLogic.parseRetryAfterSeconds("soon"))         // non-numeric
    // HTTP-date form is treated as absent (delta-seconds only).
    XCTAssertNil(RangeDownloadLogic.parseRetryAfterSeconds("Wed, 21 Oct 2015 07:28:00 GMT"))
  }

  func testBackoffDelay_retryAfterOverrides() {
    // Retry-After wins, but is clamped to retryMaxDelaySeconds * 2 (= 60).
    XCTAssertEqual(RangeDownloadLogic.backoffDelay(attempt: 1, retryAfter: 5), 5)
    XCTAssertEqual(RangeDownloadLogic.backoffDelay(attempt: 99, retryAfter: 7), 7)
    XCTAssertEqual(RangeDownloadLogic.backoffDelay(attempt: 1, retryAfter: 1000),
                   RangeDownloadLogic.retryMaxDelaySeconds * 2)
  }

  func testBackoffDelay_expGrowthWithinJitteredCap() {
    // Without Retry-After: full jitter in [0, min(base*2^(n-1), max)].
    // base=1, max=30. attempt 1 → cap 1, attempt 2 → cap 2, attempt 4 → cap 8,
    // attempt 6 → cap 32 clamped to 30. Probe each many times; every sample must
    // land in [0, cap].
    let cases: [(attempt: Int, cap: Double)] = [
      (1, 1), (2, 2), (3, 4), (4, 8), (5, 16), (6, 30), (10, 30),
    ]
    for c in cases {
      for _ in 0..<200 {
        let d = RangeDownloadLogic.backoffDelay(attempt: c.attempt, retryAfter: nil)
        XCTAssertGreaterThanOrEqual(d, 0, "attempt \(c.attempt)")
        XCTAssertLessThanOrEqual(d, c.cap, "attempt \(c.attempt) exceeded cap \(c.cap): \(d)")
      }
    }
  }

  func testBackoffDelay_capNeverExceedsMax() {
    // Very large attempt must still respect the absolute cap (30).
    for _ in 0..<500 {
      let d = RangeDownloadLogic.backoffDelay(attempt: 100, retryAfter: nil)
      XCTAssertLessThanOrEqual(d, RangeDownloadLogic.retryMaxDelaySeconds)
      XCTAssertGreaterThanOrEqual(d, 0)
    }
  }

  // MARK: §5.5 — integrity backstop (SHA-256 known vectors)

  func testCalculateSHA256_knownVectors() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-sha-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let vectors: [(content: String, hex: String)] = [
      ("hello", "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"),
      ("", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
      ("The quick brown fox jumps over the lazy dog",
       "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592"),
    ]
    for (i, v) in vectors.enumerated() {
      let file = dir.appendingPathComponent("vec\(i).bin")
      try Data(v.content.utf8).write(to: file)
      XCTAssertEqual(RangeDownloadLogic.calculateSHA256(file.path), v.hex, "vector \(i)")
    }
  }

  func testCalculateSHA256_largeMultiChunk() throws {
    // Larger than the 8192-byte read window to exercise the streaming loop.
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-sha-big-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("big.bin")
    let payload = Data(repeating: 0x61 /* 'a' */, count: 100_000)
    try payload.write(to: file)
    // Reference hash computed by hashing the same payload via a second path.
    let expected = sha256Hex(payload)
    XCTAssertEqual(RangeDownloadLogic.calculateSHA256(file.path), expected)
  }

  func testCalculateSHA256_missingFile_nil() {
    let path = FileManager.default.temporaryDirectory
      .appendingPathComponent("does-not-exist-\(UUID().uuidString).bin").path
    XCTAssertNil(RangeDownloadLogic.calculateSHA256(path))
  }

  // MARK: - iOS cold background session recovery tests

  func testOwnedSessionIdentifierValidationAndLegacyPrefixes() {
    XCTAssertEqual(
      RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.rangedownloader.bg.bundle"),
      "bundle"
    )
    XCTAssertEqual(
      RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.rangedownloader.bg.apk"),
      "apk"
    )
    XCTAssertEqual(
      RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.rangedownloader.bg.chart"),
      "chart"
    )
    XCTAssertEqual(
      RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.rangedownloader.bg.firmware"),
      "firmware"
    )
    XCTAssertEqual(
      RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.bundleupdate.concurrent.bg"),
      "bundle"
    )
    XCTAssertEqual(
      RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.bundleupdate.concurrent.bg.v1"),
      "bundle"
    )
    // Unknown / spoofed / malformed identifiers must be rejected untouched.
    XCTAssertNil(RangeDownloadLogic.ownedSessionChannelName(forIdentifier: ""))
    XCTAssertNil(RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.rangedownloader.bg."))
    XCTAssertNil(RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.rangedownloader.bg.unknown"))
    XCTAssertNil(RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.bundleupdate.concurrent.bgfoo"))
    XCTAssertNil(RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "so.onekey.bundleupdate.concurrent.bg."))
    XCTAssertNil(RangeDownloadLogic.ownedSessionChannelName(forIdentifier: "com.thirdparty.session.bg"))
  }

  func testStrongETagNormalizationRejectsWeakAndMalformed() {
    XCTAssertEqual(RangeDownloadLogic.normalizedStrongETag("\"abc123\""), "\"abc123\"")
    XCTAssertEqual(RangeDownloadLogic.normalizedStrongETag("  \"abc123\" \n"), "\"abc123\"")
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag(nil))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag(""))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("W/\"abc123\""))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("w/\"abc123\""))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("abc123"))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("\""))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("\"bad\r\nheader\""))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("\"inner\"quote\""))
    XCTAssertNil(RangeDownloadLogic.normalizedStrongETag("\"\(String(repeating: "a", count: 255))\""))
  }

  func testColdTaskDescriptorV3RoundTripAndOpaqueIdentity() {
    let secretURL = "https://cdn.onekey.so/private/bundle.zip?token=secret-token-xyz"
    let finalSecretURL = "https://edge-1.onekey.so/objects/final-bundle.zip?sig=final-secret-999"
    let secretDest = "/var/mobile/Containers/Data/Application/UUID/Caches/my-bundle.zip"
    let nonce = RangeColdResumeManifest.generateNonce()
    let descriptor = RangeColdTaskDescriptor(
      channel: "bundle",
      taskId: "ota|task|42",
      segIndex: 3,
      start: 1024,
      end: 2047,
      total: 8192,
      urlString: secretURL,
      finalURLString: finalSecretURL,
      strongETag: "\"etag-v1\"",
      destFilePath: secretDest,
      nonce: nonce
    )
    XCTAssertNotNil(descriptor)
    let encoded = descriptor!.encode()
    XCTAssertTrue(encoded.hasPrefix("okrd3|"))
    XCTAssertLessThanOrEqual(encoded.utf8.count, RangeColdTaskDescriptor.maxEncodedLength)
    XCTAssertLessThan(descriptor!.stageFileName.utf8.count, 255)
    // Full 64-hex digests (no truncation) and zero raw destination, URLs, token, or taskId.
    let fileParts = descriptor!.stageFileName.split(separator: ".")
    XCTAssertEqual(fileParts.count, 5)
    XCTAssertEqual(fileParts[0].count, 64)
    XCTAssertEqual(fileParts[1].count, 64)
    XCTAssertEqual(fileParts[3].count, 64)
    XCTAssertFalse(encoded.contains("secret-token"))
    XCTAssertFalse(encoded.contains("final-secret"))
    XCTAssertFalse(encoded.contains("edge-1.onekey.so"))
    XCTAssertFalse(encoded.contains("my-bundle.zip"))
    XCTAssertFalse(encoded.contains("ota|task|42"))
    XCTAssertFalse(descriptor!.stageFileName.contains("secret-token"))
    XCTAssertFalse(descriptor!.stageFileName.contains("final-secret"))
    XCTAssertFalse(descriptor!.stageFileName.contains("my-bundle.zip"))
    XCTAssertFalse(descriptor!.stageFileName.contains("ota"))

    let decoded = RangeTaskDescription.decode(encoded)
    XCTAssertEqual(decoded, .coldV3(descriptor!))
    XCTAssertTrue(decoded!.matches(channel: "bundle", taskId: "ota|task|42"))
    XCTAssertFalse(decoded!.matches(channel: "bundle", taskId: "other-task"))
    XCTAssertFalse(decoded!.matches(channel: "apk", taskId: "ota|task|42"))

    // Legacy v1 compatibility (including pipe-containing and empty taskId).
    let legacy = RangeTaskDescription.decode("bundle|ota|task|42|3")
    XCTAssertEqual(legacy, .legacy(channel: "bundle", taskId: "ota|task|42", segIndex: 3))
    XCTAssertTrue(legacy!.matches(channel: "bundle", taskId: "ota|task|42"))

    let legacyEmpty = RangeTaskDescription.decode("bundle||0")
    XCTAssertEqual(legacyEmpty, .legacy(channel: "bundle", taskId: "", segIndex: 0))
    XCTAssertTrue(legacyEmpty!.matches(channel: "bundle", taskId: ""))
    XCTAssertFalse(legacyEmpty!.matches(channel: "bundle", taskId: "nonempty"))

    // Deprecated v2 descriptor fails closed for coldV3 decode while remaining identifiable for cancel/reconcile.
    let taskIdDigest = RangeDownloadLogic.sha256Hex("ota|task|42")
    let oldV2 = "okrd2|bundle|3|1024-2047/8192|\(String(repeating: "a", count: 64))|\(String(repeating: "b", count: 64))|\(String(repeating: "c", count: 64))|\(taskIdDigest)|\(nonce)"
    XCTAssertNil(RangeColdTaskDescriptor.decode(oldV2))
    let decodedOldV2 = RangeTaskDescription.decode(oldV2)
    XCTAssertEqual(decodedOldV2, .incompatibleColdV2(channel: "bundle", taskIdDigest: taskIdDigest, segIndex: 3))
    XCTAssertTrue(decodedOldV2!.matches(channel: "bundle", taskId: "ota|task|42"))

    // Rejects malformed / non-HTTPS original or final URL / weak ETag / bad nonce / bad range.
    XCTAssertNil(RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t", segIndex: 0, start: 0, end: 9, total: 10,
      urlString: "http://insecure.example/a.zip", finalURLString: "https://secure.example/a.zip",
      strongETag: "\"e\"", destFilePath: "/tmp/a.zip",
      nonce: nonce
    ))
    XCTAssertNil(RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t", segIndex: 0, start: 0, end: 9, total: 10,
      urlString: "https://secure.example/a.zip", finalURLString: "http://insecure.example/a.zip",
      strongETag: "\"e\"", destFilePath: "/tmp/a.zip",
      nonce: nonce
    ))
    XCTAssertNil(RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t", segIndex: 0, start: 0, end: 9, total: 10,
      urlString: "https://secure.example/a.zip", finalURLString: "https://secure.example/a.zip",
      strongETag: "W/\"e\"", destFilePath: "/tmp/a.zip",
      nonce: nonce
    ))
    XCTAssertNil(RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t", segIndex: 0, start: 0, end: 9, total: 10,
      urlString: "https://secure.example/a.zip", finalURLString: "https://secure.example/a.zip",
      strongETag: "\"e\"", destFilePath: "/tmp/a.zip",
      nonce: "bad-nonce"
    ))
    XCTAssertNil(RangeColdTaskDescriptor.decode("okrd3|bundle|0|10-5/20|\(String(repeating: "a", count: 64))|\(String(repeating: "e", count: 64))|\(String(repeating: "b", count: 64))|\(String(repeating: "c", count: 64))|\(String(repeating: "d", count: 64))|\(nonce)"))
    XCTAssertNil(RangeColdTaskDescriptor.decode("okrd3|bundle|0|0-9/10|nothex|e|b|c|d|\(nonce)"))
  }

  func testValidateColdCompletionAcceptsValidAndRejectsEveryMismatch() {
    let origURL = URL(string: "https://cdn.onekey.so/ota/latest.zip")!
    let finalURL = URL(string: "https://edge-a.onekey.so/releases/v1.zip")!
    let differentFinalURL = URL(string: "https://edge-b.onekey.so/releases/v2.zip")!
    let descriptor = RangeColdTaskDescriptor(
      channel: "bundle",
      taskId: "task-1",
      segIndex: 1,
      start: 100,
      end: 199,
      total: 400,
      urlString: origURL.absoluteString,
      finalURLString: finalURL.absoluteString,
      strongETag: "\"strong-1\"",
      destFilePath: "/tmp/dest/v1.zip",
      nonce: RangeColdResumeManifest.generateNonce()
    )!

    func runCheck(
      origURL: URL? = origURL,
      currURL: URL? = finalURL,
      origRange: String? = "bytes=100-199",
      origIfRange: String? = "\"strong-1\"",
      respURL: URL? = finalURL,
      status: Int? = 206,
      contentType: String? = "application/octet-stream",
      contentRange: String? = "bytes 100-199/400",
      respETag: String? = "\"strong-1\"",
      fileSize: Int64? = 100,
      isRegular: Bool = true,
      isSymlink: Bool = false,
      maxSeg: Int64 = 1024
    ) -> Result<RangeColdTaskDescriptor, RangeColdRejectionReason> {
      RangeDownloadLogic.validateColdCompletion(
        descriptor: descriptor,
        originalRequestURL: origURL,
        currentRequestURL: currURL,
        originalRangeHeader: origRange,
        originalIfRangeHeader: origIfRange,
        responseURL: respURL,
        statusCode: status,
        contentType: contentType,
        contentRange: contentRange,
        responseETag: respETag,
        fileSize: fileSize,
        isRegularFile: isRegular,
        isSymbolicLink: isSymlink,
        maxSegmentBytes: maxSeg
      )
    }

    // Valid HTTPS redirect matching bound original + final URLs.
    XCTAssertEqual(runCheck(), .success(descriptor))
    XCTAssertEqual(runCheck(origURL: URL(string: "https://cdn.onekey.so/ota/other.zip")!), .failure(.urlMismatch))
    // Same original URL, same ETag/length, different final redirected HTTPS resource -> rejected!
    XCTAssertEqual(runCheck(currURL: differentFinalURL, respURL: differentFinalURL), .failure(.finalURLMismatch))
    XCTAssertEqual(runCheck(respURL: differentFinalURL), .failure(.finalURLMismatch))
    XCTAssertEqual(runCheck(respURL: nil), .failure(.finalURLMismatch))
    XCTAssertEqual(runCheck(currURL: URL(string: "http://edge-a.onekey.so/releases/v1.zip")!), .failure(.nonHTTPSRedirect))
    XCTAssertEqual(runCheck(respURL: URL(string: "http://edge-a.onekey.so/releases/v1.zip")!), .failure(.nonHTTPSRedirect))
    XCTAssertEqual(runCheck(origRange: "bytes=0-99"), .failure(.requestRangeMismatch))
    XCTAssertEqual(runCheck(origIfRange: "\"other\""), .failure(.validatorMismatch))
    XCTAssertEqual(runCheck(origIfRange: "W/\"strong-1\""), .failure(.validatorMismatch))
    XCTAssertEqual(runCheck(status: 200), .failure(.nonPartialStatus))
    XCTAssertEqual(runCheck(contentType: "multipart/byteranges; boundary=abc"), .failure(.multipartResponse))
    XCTAssertEqual(runCheck(contentRange: "bytes 100-198/400"), .failure(.contentRangeMismatch))
    XCTAssertEqual(runCheck(contentRange: "bytes 100-199/401"), .failure(.contentRangeMismatch))
    XCTAssertEqual(runCheck(contentRange: "bytes 100-199/*"), .failure(.contentRangeMismatch))
    XCTAssertEqual(runCheck(contentRange: "bytes 100-199/999, bytes 0-0/400"), .failure(.contentRangeMismatch))
    XCTAssertEqual(runCheck(contentRange: "items 100-199/400"), .failure(.contentRangeMismatch))
    XCTAssertEqual(runCheck(contentRange: "bytes */400"), .failure(.contentRangeMismatch))
    XCTAssertEqual(runCheck(respETag: nil), .failure(.validatorMismatch))
    XCTAssertEqual(runCheck(respETag: "W/\"strong-1\""), .failure(.validatorMismatch))
    XCTAssertEqual(runCheck(respETag: "\"other\""), .failure(.validatorMismatch))
    XCTAssertEqual(runCheck(isRegular: false), .failure(.invalidTempFile))
    XCTAssertEqual(runCheck(isSymlink: true), .failure(.invalidTempFile))
    XCTAssertEqual(runCheck(fileSize: 99), .failure(.lengthMismatch))
    XCTAssertEqual(runCheck(fileSize: 101), .failure(.lengthMismatch))
    XCTAssertEqual(runCheck(maxSeg: 50), .failure(.oversizeSegment))
  }

  func testColdStageCacheStageAdoptInvalidateAndBounds() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-stage-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    let destDir = dir.appendingPathComponent("dest", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let cache = RangeColdStageCache(
      rootURL: stageRoot,
      config: .init(maxSegmentBytes: 100, maxTotalBytes: 150, maxFileCount: 2, ttlSeconds: 60)
    )
    let baseTime = Date(timeIntervalSince1970: 1_700_000_000)
    let nonce = RangeColdResumeManifest.generateNonce()

    func makeDescriptor(taskId: String, segIndex: Int, size: Int64) -> RangeColdTaskDescriptor {
      RangeColdTaskDescriptor(
        channel: "bundle",
        taskId: taskId,
        segIndex: segIndex,
        start: 0,
        end: size - 1,
        total: size * 2,
        urlString: "https://cdn.onekey.so/ota/\(taskId).zip",
        finalURLString: "https://cdn.onekey.so/ota/\(taskId).zip",
        strongETag: "\"etag-\(taskId)\"",
        destFilePath: destDir.appendingPathComponent("\(taskId).zip").path,
        nonce: nonce
      )!
    }

    // 1. Oversize segment rejected cleanly.
    let overDesc = makeDescriptor(taskId: "over", segIndex: 0, size: 101)
    let overTemp = dir.appendingPathComponent("over.tmp")
    try Data(repeating: 1, count: 101).write(to: overTemp)
    XCTAssertFalse(cache.stage(tempFileURL: overTemp, descriptor: overDesc, now: baseTime))

    // 2. Stage two 70-byte segments (total 140 <= 150, count 2 <= 2).
    let d0 = makeDescriptor(taskId: "t1", segIndex: 0, size: 70)
    let tmp0 = dir.appendingPathComponent("tmp0")
    let payload0 = Data(repeating: 0xAA, count: 70)
    try payload0.write(to: tmp0)
    XCTAssertTrue(cache.stage(tempFileURL: tmp0, descriptor: d0, now: baseTime))

    let d1 = makeDescriptor(taskId: "t1", segIndex: 1, size: 70)
    let tmp1 = dir.appendingPathComponent("tmp1")
    let payload1 = Data(repeating: 0xBB, count: 70)
    try payload1.write(to: tmp1)
    XCTAssertTrue(cache.stage(tempFileURL: tmp1, descriptor: d1, now: baseTime.addingTimeInterval(5)))

    // 3. Staging a 3rd 70-byte segment evicts oldest (d0) to honor maxFileCount=2 & maxTotalBytes=150.
    let d2 = makeDescriptor(taskId: "t2", segIndex: 0, size: 70)
    let tmp2 = dir.appendingPathComponent("tmp2")
    let payload2 = Data(repeating: 0xCC, count: 70)
    try payload2.write(to: tmp2)
    XCTAssertTrue(cache.stage(tempFileURL: tmp2, descriptor: d2, now: baseTime.addingTimeInterval(10)))

    // d0 was evicted, so adopting d0 fails; adopting d1 refuses if destination already exists.
    let adoptPath0 = destDir.appendingPathComponent("t1.zip.seg0").path
    XCTAssertFalse(try cache.adopt(descriptor: d0, toDestinationPath: adoptPath0, now: baseTime.addingTimeInterval(15)))

    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    let adoptPath1 = destDir.appendingPathComponent("t1.zip.seg1").path
    let existingSentinel = Data(repeating: 0x11, count: 4)
    try existingSentinel.write(to: URL(fileURLWithPath: adoptPath1))
    XCTAssertFalse(try cache.adopt(descriptor: d1, toDestinationPath: adoptPath1, now: baseTime.addingTimeInterval(15)))
    XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: adoptPath1)), existingSentinel)
    try FileManager.default.removeItem(atPath: adoptPath1)

    XCTAssertTrue(try cache.adopt(descriptor: d1, toDestinationPath: adoptPath1, now: baseTime.addingTimeInterval(15)))
    XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: adoptPath1)), payload1)

    // 4. TTL expiration prevents adoption of expired d2.
    let adoptPath2 = destDir.appendingPathComponent("t2.zip.seg0").path
    XCTAssertFalse(try cache.adopt(descriptor: d2, toDestinationPath: adoptPath2, now: baseTime.addingTimeInterval(80)))

    // 5. Invalidation by channel+taskId removes staged entry.
    let tmp3 = dir.appendingPathComponent("tmp3")
    try payload2.write(to: tmp3)
    XCTAssertTrue(cache.stage(tempFileURL: tmp3, descriptor: d2, now: baseTime.addingTimeInterval(90)))
    cache.invalidate(channel: "bundle", taskId: "t2", destFilePath: nil)
    XCTAssertFalse(try cache.adopt(descriptor: d2, toDestinationPath: adoptPath2, now: baseTime.addingTimeInterval(91)))
  }

  func testColdStageCacheEnforcesCapsOnEnumerationAndDeletionFailureAndRejectsSymlinkRoot() throws {
    final class FailingFileManager: FileManager {
      var failEnumeration = false
      var failRemove = false

      override func contentsOfDirectory(
        at url: URL,
        includingPropertiesForKeys keys: [URLResourceKey]?,
        options mask: FileManager.DirectoryEnumerationOptions = []
      ) throws -> [URL] {
        if failEnumeration {
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))
        }
        return try super.contentsOfDirectory(at: url, includingPropertiesForKeys: keys, options: mask)
      }

      override func removeItem(at URL: URL) throws {
        if failRemove {
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        try super.removeItem(at: URL)
      }
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-hardcap-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let nonce = RangeColdResumeManifest.generateNonce()
    let d0 = RangeColdTaskDescriptor(
      channel: "bundle", taskId: "cap", segIndex: 0, start: 0, end: 49, total: 100,
      urlString: "https://cdn.onekey.so/ota/cap.zip",
      finalURLString: "https://cdn.onekey.so/ota/cap.zip",
      strongETag: "\"e\"",
      destFilePath: dir.appendingPathComponent("cap.zip").path, nonce: nonce
    )!
    let d1 = RangeColdTaskDescriptor(
      channel: "bundle", taskId: "cap", segIndex: 1, start: 50, end: 99, total: 100,
      urlString: "https://cdn.onekey.so/ota/cap.zip",
      finalURLString: "https://cdn.onekey.so/ota/cap.zip",
      strongETag: "\"e\"",
      destFilePath: dir.appendingPathComponent("cap.zip").path, nonce: nonce
    )!

    let fm = FailingFileManager()
    let cache = RangeColdStageCache(
      rootURL: stageRoot,
      config: .init(maxSegmentBytes: 60, maxTotalBytes: 60, maxFileCount: 1, ttlSeconds: 60),
      fileManager: fm
    )

    // 1. Stage first 50-byte entry.
    let tmp0 = dir.appendingPathComponent("tmp0")
    try Data(repeating: 1, count: 50).write(to: tmp0)
    XCTAssertTrue(cache.stage(tempFileURL: tmp0, descriptor: d0))

    // 2. Enumeration failure MUST fail closed (never treat as empty cache).
    fm.failEnumeration = true
    let tmpEnum = dir.appendingPathComponent("tmpEnum")
    try Data(repeating: 2, count: 50).write(to: tmpEnum)
    XCTAssertFalse(cache.stage(tempFileURL: tmpEnum, descriptor: d1))
    XCTAssertTrue(FileManager.default.fileExists(atPath: tmpEnum.path))
    fm.failEnumeration = false

    // 3. Eviction deletion failure MUST keep existing entry counted and fail closed.
    fm.failRemove = true
    XCTAssertFalse(cache.stage(tempFileURL: tmpEnum, descriptor: d1))
    XCTAssertFalse(FileManager.default.fileExists(atPath: stageRoot.appendingPathComponent(d1.stageFileName).path))
    fm.failRemove = false

    // 4. Symlink stage root MUST be rejected on stage/adopt/invalidate.
    let realTarget = dir.appendingPathComponent("real-dir", isDirectory: true)
    let symlinkRoot = dir.appendingPathComponent("symlink-stage", isDirectory: true)
    try FileManager.default.createDirectory(at: realTarget, withIntermediateDirectories: true)
    try FileManager.default.createSymbolicLink(at: symlinkRoot, withDestinationURL: realTarget)
    let symlinkCache = RangeColdStageCache(rootURL: symlinkRoot)
    XCTAssertFalse(symlinkCache.stage(tempFileURL: tmpEnum, descriptor: d1))
    XCTAssertFalse(try symlinkCache.adopt(descriptor: d1, toDestinationPath: dir.appendingPathComponent("out.seg1").path))
  }

  func testColdStageProtectionPreMoveUpgradePreservesClassAAndFailsClosedOnUnknownOrClassD() throws {
    final class MockProtectionAdapter: RangeColdProtectionAdapter {
      var levels: [String: RangeColdFileProtection?] = [:]
      var failSetForPath: String?
      var forcePostMoveLevel: RangeColdFileProtection?
      var setCalls: [(path: String, level: RangeColdFileProtection)] = []

      func currentProtection(at url: URL) throws -> RangeColdFileProtection? {
        if let forced = forcePostMoveLevel, url.lastPathComponent.hasSuffix(".seg") {
          return forced
        }
        if let entry = levels[url.path] {
          return entry
        }
        return .completeUnlessOpen
      }

      func setProtection(_ protection: RangeColdFileProtection, at url: URL) throws {
        setCalls.append((url.path, protection))
        if let target = failSetForPath, url.path == target {
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        levels[url.path] = protection
      }
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-prot-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let desc = RangeColdTaskDescriptor(
      channel: "bundle",
      taskId: "bfu-task",
      segIndex: 0,
      start: 0,
      end: 15,
      total: 32,
      urlString: "https://cdn.onekey.so/ota/bfu.zip",
      finalURLString: "https://cdn.onekey.so/ota/bfu.zip",
      strongETag: "\"etag-bfu\"",
      destFilePath: dir.appendingPathComponent("bfu.zip").path,
      nonce: RangeColdResumeManifest.generateNonce()
    )!
    let stagedURL = stageRoot.appendingPathComponent(desc.stageFileName)

    // 1. Existing Class A (.complete) is preserved, never downgraded to Class B.
    let adapterA = MockProtectionAdapter()
    let tmpA = dir.appendingPathComponent("tmpA")
    try Data(repeating: 1, count: 16).write(to: tmpA)
    adapterA.levels[tmpA.path] = .complete
    adapterA.levels[stagedURL.path] = .complete
    let cacheA = RangeColdStageCache(rootURL: stageRoot, protection: adapterA)
    XCTAssertTrue(cacheA.stage(tempFileURL: tmpA, descriptor: desc))
    XCTAssertEqual(adapterA.levels[stagedURL.path] ?? nil, .complete)
    try? FileManager.default.removeItem(at: stagedURL)

    // 2. Unknown source protection (nil) fails closed BEFORE moving temp file.
    let adapterUnknown = MockProtectionAdapter()
    let tmpUnknown = dir.appendingPathComponent("tmpUnknown")
    try Data(repeating: 2, count: 16).write(to: tmpUnknown)
    adapterUnknown.levels[tmpUnknown.path] = .some(nil)
    let cacheUnknown = RangeColdStageCache(rootURL: stageRoot, protection: adapterUnknown)
    XCTAssertFalse(cacheUnknown.stage(tempFileURL: tmpUnknown, descriptor: desc))
    XCTAssertTrue(FileManager.default.fileExists(atPath: tmpUnknown.path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: stagedURL.path))

    // 3. BFU / EPERM error while upgrading temp file protection fails closed BEFORE moving.
    let adapterBFU = MockProtectionAdapter()
    let tmpBFU = dir.appendingPathComponent("tmpBFU")
    try Data(repeating: 2, count: 16).write(to: tmpBFU)
    adapterBFU.levels[tmpBFU.path] = .completeUntilFirstUserAuthentication
    adapterBFU.failSetForPath = tmpBFU.path
    let cacheBFU = RangeColdStageCache(rootURL: stageRoot, protection: adapterBFU)
    XCTAssertFalse(cacheBFU.stage(tempFileURL: tmpBFU, descriptor: desc))
    XCTAssertTrue(FileManager.default.fileExists(atPath: tmpBFU.path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: stagedURL.path))

    // 4. Post-move verification returning Class D (.none) fails closed and removes file.
    let adapterClassD = MockProtectionAdapter()
    adapterClassD.forcePostMoveLevel = RangeColdFileProtection.none
    let tmpD = dir.appendingPathComponent("tmpD")
    try Data(repeating: 3, count: 16).write(to: tmpD)
    let cacheD = RangeColdStageCache(rootURL: stageRoot, protection: adapterClassD)
    XCTAssertFalse(cacheD.stage(tempFileURL: tmpD, descriptor: desc))
    XCTAssertFalse(FileManager.default.fileExists(atPath: stagedURL.path))

    // 5. Adopt re-checks staged file protection >= Class B and removes downgraded file.
    let adapterAdopt = MockProtectionAdapter()
    let tmpAdopt = dir.appendingPathComponent("tmpAdopt")
    try Data(repeating: 4, count: 16).write(to: tmpAdopt)
    let cacheAdopt = RangeColdStageCache(rootURL: stageRoot, protection: adapterAdopt)
    XCTAssertTrue(cacheAdopt.stage(tempFileURL: tmpAdopt, descriptor: desc))
    adapterAdopt.levels[stagedURL.path] = RangeColdFileProtection.none
    XCTAssertFalse(try cacheAdopt.adopt(descriptor: desc, toDestinationPath: dir.appendingPathComponent("bfu.zip.seg0").path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: stagedURL.path))
  }

  func testColdResumeManifestReuseInvalidationAndProtectionFailure() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-manifest-\(UUID().uuidString)", isDirectory: true)
    let downloadDir = dir.appendingPathComponent("onekey-bundle-download", isDirectory: true)
    try FileManager.default.createDirectory(at: downloadDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let destPath = downloadDir.appendingPathComponent("bundle.zip").path
    let id1 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e1\"",
      total: 1000, segmentCount: 4
    )!
    let id2 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e2\"",
      total: 1000, segmentCount: 4
    )!

    // 1. Fresh run creates manifest (reused == false).
    let first = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id1)
    XCTAssertNotNil(first)
    XCTAssertFalse(first!.reused)

    // 2. Same identity reuses exact nonce (reused == true).
    let second = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id1)
    XCTAssertEqual(second?.nonce, first?.nonce)
    XCTAssertEqual(second?.reused, true)

    // 3. Changed validator generates a fresh nonce (reused == false).
    let third = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id2)
    XCTAssertNotNil(third)
    XCTAssertFalse(third!.reused)
    XCTAssertNotEqual(third?.nonce, first?.nonce)

    // 4. Quick Fix removing downloadDir invalidates manifest -> fresh nonce generated.
    try FileManager.default.removeItem(at: downloadDir)
    let afterQuickFix = try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id2)
    XCTAssertNotNil(afterQuickFix)
    XCTAssertFalse(afterQuickFix!.reused)
    XCTAssertNotEqual(afterQuickFix?.nonce, third?.nonce)

    // 5. Manifest file never contains raw destination path or URL.
    let rawManifest = try String(contentsOfFile: RangeColdResumeManifest.manifestPath(forDestFilePath: destPath), encoding: .utf8)
    XCTAssertFalse(rawManifest.contains("bundle.zip"))
    XCTAssertFalse(rawManifest.contains("cdn.onekey.so"))
  }

  func testManifestPreWriteProtectionAndAdoptPostMoveAndUnknownResidue() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-hardening-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    // 1. Manifest creates empty temp and verifies protection BEFORE writing bytes,
    //    and preserves Class A from an existing manifest on replacement.
    final class ManifestOrderAdapter: RangeColdProtectionAdapter {
      var levels: [String: RangeColdFileProtection] = [:]
      var sawEmptyTempBeforeUpgrade = false
      func currentProtection(at url: URL) throws -> RangeColdFileProtection? {
        levels[url.path] ?? .completeUntilFirstUserAuthentication
      }
      func setProtection(_ protection: RangeColdFileProtection, at url: URL) throws {
        let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
        if (attrs[.size] as? Int64) == 0 {
          sawEmptyTempBeforeUpgrade = true
        }
        levels[url.path] = protection
      }
    }

    let destPath = dir.appendingPathComponent("bundle.zip").path
    let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
    let id1 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e1\"",
      total: 1000, segmentCount: 4
    )!
    let id2 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e2\"",
      total: 1000, segmentCount: 4
    )!

    let manifestAdapter = ManifestOrderAdapter()
    manifestAdapter.levels[manifestPath] = .complete
    let first = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath, expectedIdentity: id1, protection: manifestAdapter
    )
    XCTAssertNotNil(first)
    XCTAssertTrue(manifestAdapter.sawEmptyTempBeforeUpgrade)

    // Replace existing Class A manifest with id2: temp must be upgraded to Class A.
    manifestAdapter.levels[manifestPath] = .complete
    let second = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath, expectedIdentity: id2, protection: manifestAdapter
    )
    XCTAssertNotNil(second)
    XCTAssertFalse(second!.reused)
    XCTAssertEqual(manifestAdapter.levels[manifestPath], .complete)

    // 2. Adopt verifies protection at destination after move and removes its own
    //    moved file if post-move protection degrades.
    final class PostMoveDegradeAdapter: RangeColdProtectionAdapter {
      let degradePath: String
      init(degradePath: String) { self.degradePath = degradePath }
      func currentProtection(at url: URL) throws -> RangeColdFileProtection? {
        if url.path == degradePath { return RangeColdFileProtection.none }
        return .completeUnlessOpen
      }
      func setProtection(_ protection: RangeColdFileProtection, at url: URL) throws {}
    }

    let segDest = dir.appendingPathComponent("bundle.zip.seg0").path
    let desc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t1", segIndex: 0,
      start: 0, end: 15, total: 32,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e1\"",
      destFilePath: destPath, nonce: RangeColdResumeManifest.generateNonce()
    )!
    let tmp = dir.appendingPathComponent("tmp-adopt")
    try Data(repeating: 7, count: 16).write(to: tmp)
    let degradeCache = RangeColdStageCache(
      rootURL: stageRoot,
      protection: PostMoveDegradeAdapter(degradePath: segDest)
    )
    XCTAssertTrue(degradeCache.stage(tempFileURL: tmp, descriptor: desc))
    XCTAssertFalse(try degradeCache.adopt(descriptor: desc, toDestinationPath: segDest))
    XCTAssertFalse(FileManager.default.fileExists(atPath: segDest))

    // 3. Unremovable non-regular residue in stageRoot causes sweepLocked/stage to fail closed.
    final class NonRemovableDirFM: FileManager {
      let blockedPath: String
      var blockedRemoveAttempts = 0
      init(blockedPath: String) {
        self.blockedPath = URL(fileURLWithPath: blockedPath).resolvingSymlinksInPath().standardizedFileURL.path
        super.init()
      }
      override func removeItem(at URL: URL) throws {
        if URL.resolvingSymlinksInPath().standardizedFileURL.path == blockedPath {
          blockedRemoveAttempts += 1
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        try super.removeItem(at: URL)
      }
      override func removeItem(atPath path: String) throws {
        if URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path == blockedPath {
          blockedRemoveAttempts += 1
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        try super.removeItem(atPath: path)
      }
    }

    let badSubdir = stageRoot.appendingPathComponent("unremovable-subdir", isDirectory: true)
    try FileManager.default.createDirectory(at: badSubdir, withIntermediateDirectories: true)
    let tmpBlocked = dir.appendingPathComponent("tmp-blocked")
    try Data(repeating: 8, count: 16).write(to: tmpBlocked)
    let blockedFM = NonRemovableDirFM(blockedPath: badSubdir.path)
    let blockedCache = RangeColdStageCache(
      rootURL: stageRoot,
      fileManager: blockedFM
    )
    XCTAssertFalse(blockedCache.stage(tempFileURL: tmpBlocked, descriptor: desc))
    XCTAssertGreaterThan(blockedFM.blockedRemoveAttempts, 0)
  }

  func testManifestBeforePublishThrowPreventsFreshManifestPublication() throws {
    enum CleanupError: Error, Equatable {
      case failedCleanup
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("manifest-before-publish-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let destPath = dir.appendingPathComponent("bundle.zip").path
    let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
    let id1 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e1\"",
      total: 1000, segmentCount: 2
    )!
    let id2 = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e2\"",
      total: 1000, segmentCount: 2
    )!

    // 1. Seed a valid manifest for id1.
    let initial = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath, expectedIdentity: id1
    )
    XCTAssertNotNil(initial)
    XCTAssertTrue(FileManager.default.fileExists(atPath: manifestPath))

    // 2. Reusing the same identity must NOT invoke beforePublish.
    var beforePublishCalls = 0
    let reused = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath,
      expectedIdentity: id1,
      beforePublish: {
        beforePublishCalls += 1
        throw CleanupError.failedCleanup
      }
    )
    XCTAssertEqual(reused?.nonce, initial?.nonce)
    XCTAssertEqual(reused?.reused, true)
    XCTAssertEqual(beforePublishCalls, 0)

    // 3. Mismatched identity invokes beforePublish; if it throws, the error
    //    propagates, the stale manifest is removed, and no fresh manifest is published.
    XCTAssertThrowsError(
      try RangeColdResumeManifest.prepareRunNonce(
        destFilePath: destPath,
        expectedIdentity: id2,
        beforePublish: {
          beforePublishCalls += 1
          throw CleanupError.failedCleanup
        }
      )
    ) { error in
      XCTAssertEqual(error as? CleanupError, .failedCleanup)
    }
    XCTAssertEqual(beforePublishCalls, 1)
    XCTAssertFalse(FileManager.default.fileExists(atPath: manifestPath))
  }

  func testStageAndAdoptRefuseCrossVolumeMove() throws {
    final class CrossVolumeFM: FileManager {
      var systemNumbers: [String: NSNumber] = [:]
      var moveAttempts = 0

      private func canonical(_ path: String) -> String {
        URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
      }

      func setSystemNumber(_ number: NSNumber, forPath path: String) {
        systemNumbers[canonical(path)] = number
      }

      override func attributesOfFileSystem(forPath path: String) throws -> [FileAttributeKey: Any] {
        var attrs = try super.attributesOfFileSystem(forPath: path)
        if let override = systemNumbers[canonical(path)] {
          attrs[.systemNumber] = override
        }
        return attrs
      }

      override func moveItem(at srcURL: URL, to dstURL: URL) throws {
        moveAttempts += 1
        try super.moveItem(at: srcURL, to: dstURL)
      }

      override func moveItem(atPath srcPath: String, toPath dstPath: String) throws {
        moveAttempts += 1
        try super.moveItem(atPath: srcPath, toPath: dstPath)
      }
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("cold-stage-cross-vol-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    let destDir = dir.appendingPathComponent("dest", isDirectory: true)
    let destPath = destDir.appendingPathComponent("bundle.zip").path
    let segDestPath = destDir.appendingPathComponent("bundle.zip.seg0").path
    let desc = RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t1", segIndex: 0,
      start: 0, end: 15, total: 32,
      urlString: "https://cdn.onekey.so/ota/v1.zip",
      finalURLString: "https://cdn.onekey.so/ota/v1.zip",
      strongETag: "\"e1\"",
      destFilePath: destPath, nonce: RangeColdResumeManifest.generateNonce()
    )!

    let tmpFile = dir.appendingPathComponent("tmp-seg0")
    try Data(repeating: 0xAB, count: 16).write(to: tmpFile)

    // 1. stage() refuses when temp file and stageRoot are on different volumes.
    let stageFM = CrossVolumeFM()
    try FileManager.default.createDirectory(at: stageRoot, withIntermediateDirectories: true)
    stageFM.setSystemNumber(NSNumber(value: 101), forPath: tmpFile.path)
    stageFM.setSystemNumber(NSNumber(value: 202), forPath: stageRoot.path)

    let stageCache = RangeColdStageCache(rootURL: stageRoot, fileManager: stageFM)
    XCTAssertFalse(stageCache.stage(tempFileURL: tmpFile, descriptor: desc))
    XCTAssertEqual(stageFM.moveAttempts, 0)
    XCTAssertTrue(FileManager.default.fileExists(atPath: tmpFile.path))
    XCTAssertFalse(
      FileManager.default.fileExists(
        atPath: stageRoot.appendingPathComponent(desc.stageFileName).path
      )
    )

    // 2. Stage normally on the same volume, then adopt() refuses when stage file
    //    and destination parent directory are on different volumes.
    let normalCache = RangeColdStageCache(rootURL: stageRoot)
    XCTAssertTrue(normalCache.stage(tempFileURL: tmpFile, descriptor: desc))

    let stagedFileURL = stageRoot.appendingPathComponent(desc.stageFileName)
    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    let adoptFM = CrossVolumeFM()
    adoptFM.setSystemNumber(NSNumber(value: 202), forPath: stagedFileURL.path)
    adoptFM.setSystemNumber(NSNumber(value: 303), forPath: destDir.path)

    let adoptCache = RangeColdStageCache(rootURL: stageRoot, fileManager: adoptFM)
    XCTAssertFalse(try adoptCache.adopt(descriptor: desc, toDestinationPath: segDestPath))
    XCTAssertEqual(adoptFM.moveAttempts, 0)
    XCTAssertTrue(FileManager.default.fileExists(atPath: stagedFileURL.path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: segDestPath))
  }

  func testCanonicalArtifactNamingInspectionAndSafeRemoval() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-canonical-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let destPath = dir.appendingPathComponent("bundle.zip").path

    // Canonical nonnegative indices accepted; zero-padded & unrelated rejected.
    XCTAssertEqual(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg0", forDestFilePath: destPath), 0)
    XCTAssertEqual(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg9", forDestFilePath: destPath), 9)
    XCTAssertEqual(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg12", forDestFilePath: destPath), 12)
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg0009", forDestFilePath: destPath))
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg00", forDestFilePath: destPath))
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg01", forDestFilePath: destPath))
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg-1", forDestFilePath: destPath))
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg+1", forDestFilePath: destPath))
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "bundle.zip.seg", forDestFilePath: destPath))
    XCTAssertNil(RangeDownloadLogic.canonicalSegmentIndex(fileName: "other.zip.seg0", forDestFilePath: destPath))

    // Regular file removed; directory and symlink NEVER deleted and fail safely.
    let regPath = "\(destPath).seg0"
    try Data("abc".utf8).write(to: URL(fileURLWithPath: regPath))
    XCTAssertEqual(try RangeDownloadLogic.inspectArtifactPath(regPath), .regularFile(size: 3))
    try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(atPath: regPath, failOnNonRegular: true)
    XCTAssertEqual(try RangeDownloadLogic.inspectArtifactPath(regPath), .absent)

    let dirPath = "\(destPath).seg1"
    try FileManager.default.createDirectory(atPath: dirPath, withIntermediateDirectories: true)
    let nestedFile = URL(fileURLWithPath: dirPath).appendingPathComponent("keep.txt")
    try Data("preserve".utf8).write(to: nestedFile)
    XCTAssertThrowsError(
      try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(atPath: dirPath, failOnNonRegular: true)
    ) { error in
      XCTAssertTrue(error is RangeDownloadLogic.ArtifactCollisionError)
    }
    XCTAssertTrue(FileManager.default.fileExists(atPath: nestedFile.path))
    // Best-effort cleanup mode also preserves directories.
    try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(atPath: dirPath, failOnNonRegular: false)
    XCTAssertTrue(FileManager.default.fileExists(atPath: nestedFile.path))

    let targetFile = dir.appendingPathComponent("target.bin")
    try Data("real".utf8).write(to: targetFile)
    let symPath = "\(destPath).seg2"
    try FileManager.default.createSymbolicLink(atPath: symPath, withDestinationPath: targetFile.path)
    XCTAssertThrowsError(
      try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(atPath: symPath, failOnNonRegular: true)
    ) { error in
      XCTAssertTrue(error is RangeDownloadLogic.ArtifactCollisionError)
    }
    XCTAssertNotNil(try? FileManager.default.attributesOfItem(atPath: symPath))
    try RangeDownloadLogic.removeCanonicalRegularFileIfPresent(atPath: symPath, failOnNonRegular: false)
    XCTAssertNotNil(try? FileManager.default.attributesOfItem(atPath: symPath))

    // Manifest directory collision fails safely without deleting directory.
    let manifestDir = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
    try FileManager.default.createDirectory(atPath: manifestDir, withIntermediateDirectories: true)
    let id = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/a.zip", finalURLString: "https://cdn.onekey.so/a.zip",
      strongETag: "\"e1\"", total: 100, segmentCount: 2
    )!
    XCTAssertThrowsError(
      try RangeColdResumeManifest.prepareRunNonce(destFilePath: destPath, expectedIdentity: id)
    ) { error in
      XCTAssertTrue(error is RangeDownloadLogic.ArtifactCollisionError)
    }
    XCTAssertNotNil(try? FileManager.default.attributesOfItem(atPath: manifestDir))
  }

  func testExpiredStageResidueWithRemoveFailureCountedForQuotaAndNeverAdopted() throws {
    final class RemoveFailMoveSucceedFM: FileManager {
      var failRemovePath: String?
      var removeAttempts = 0
      var moveAttempts = 0

      private func norm(_ url: URL) -> String {
        url.resolvingSymlinksInPath().standardizedFileURL.path
      }

      override func removeItem(at URL: URL) throws {
        if let target = failRemovePath, norm(URL) == target {
          removeAttempts += 1
          throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        }
        try super.removeItem(at: URL)
      }

      override func moveItem(at srcURL: URL, to dstURL: URL) throws {
        moveAttempts += 1
        try super.moveItem(at: srcURL, to: dstURL)
      }
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-expired-residue-\(UUID().uuidString)", isDirectory: true)
    let stageRoot = dir.appendingPathComponent("stage", isDirectory: true)
    let destDir = dir.appendingPathComponent("dest", isDirectory: true)
    try FileManager.default.createDirectory(at: destDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let nonce = RangeColdResumeManifest.generateNonce()
    let d0 = RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t1", segIndex: 0, start: 0, end: 49, total: 100,
      urlString: "https://cdn.onekey.so/a.zip", finalURLString: "https://cdn.onekey.so/a.zip",
      strongETag: "\"e1\"", destFilePath: destDir.appendingPathComponent("a.zip").path, nonce: nonce
    )!
    let d1 = RangeColdTaskDescriptor(
      channel: "bundle", taskId: "t1", segIndex: 1, start: 50, end: 99, total: 100,
      urlString: "https://cdn.onekey.so/a.zip", finalURLString: "https://cdn.onekey.so/a.zip",
      strongETag: "\"e1\"", destFilePath: destDir.appendingPathComponent("a.zip").path, nonce: nonce
    )!

    let fm = RemoveFailMoveSucceedFM()
    let cache = RangeColdStageCache(
      rootURL: stageRoot,
      config: .init(maxSegmentBytes: 60, maxTotalBytes: 60, maxFileCount: 1, ttlSeconds: 60),
      fileManager: fm
    )

    let baseTime = Date(timeIntervalSince1970: 1_700_000_000)
    let tmp0 = dir.appendingPathComponent("tmp0")
    try Data(repeating: 0xAA, count: 50).write(to: tmp0)
    XCTAssertTrue(cache.stage(tempFileURL: tmp0, descriptor: d0, now: baseTime))

    let staged0 = stageRoot.appendingPathComponent(d0.stageFileName)
    fm.failRemovePath = staged0.resolvingSymlinksInPath().standardizedFileURL.path

    // Advance to EXACT TTL boundary (60s == ttlSeconds): removeItem fails, so residue
    // stays counted toward cap (blocks staging d1), AND adopt() MUST reject it with 0 moves!
    let exactBoundaryTime = baseTime.addingTimeInterval(60)
    let tmp1 = dir.appendingPathComponent("tmp1")
    try Data(repeating: 0xBB, count: 50).write(to: tmp1)
    XCTAssertFalse(cache.stage(tempFileURL: tmp1, descriptor: d1, now: exactBoundaryTime))
    XCTAssertGreaterThan(fm.removeAttempts, 0)

    let seg0Dest = destDir.appendingPathComponent("a.zip.seg0").path
    fm.moveAttempts = 0
    XCTAssertFalse(try cache.adopt(descriptor: d0, toDestinationPath: seg0Dest, now: exactBoundaryTime))
    XCTAssertEqual(fm.moveAttempts, 0)
    XCTAssertFalse(FileManager.default.fileExists(atPath: seg0Dest))

    // Also verify strictly past TTL behaves identically.
    let expiredTime = baseTime.addingTimeInterval(120)
    XCTAssertFalse(cache.stage(tempFileURL: tmp1, descriptor: d1, now: expiredTime))
    XCTAssertFalse(try cache.adopt(descriptor: d0, toDestinationPath: seg0Dest, now: expiredTime))
    XCTAssertEqual(fm.moveAttempts, 0)
    XCTAssertFalse(FileManager.default.fileExists(atPath: seg0Dest))
  }

  func testStrictContentRangeParserRejectsCombinedMalformedAndAcceptsValidAnd416() {
    // Valid standard 206 ranges
    XCTAssertEqual(RangeDownloadLogic.parseContentRange("bytes 0-9/100"), .range(start: 0, end: 9, total: 100))
    XCTAssertEqual(RangeDownloadLogic.parseContentRange("BYTES 0-0/1"), .range(start: 0, end: 0, total: 1))
    XCTAssertEqual(RangeDownloadLogic.parseContentRange("  bytes 5-9/*  "), .range(start: 5, end: 9, total: nil))
    let complete = RangeDownloadLogic.parseCompleteByteContentRange("bytes 10-19/20")
    XCTAssertEqual(complete?.start, 10)
    XCTAssertEqual(complete?.end, 19)
    XCTAssertEqual(complete?.total, 20)
    XCTAssertNil(RangeDownloadLogic.parseCompleteByteContentRange("bytes 5-9/*"))

    // Valid 416 unsatisfied range
    XCTAssertEqual(RangeDownloadLogic.parseContentRange("bytes */1234"), .unsatisfied(total: 1234))
    XCTAssertEqual(RangeDownloadLogic.parseContentRange("bytes */0"), .unsatisfied(total: 0))
    XCTAssertEqual(RangeDownloadLogic.parseContentRangeTotal("bytes */1234"), 1234)
    XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds("bytes */1234"))
    XCTAssertNil(RangeDownloadLogic.parseCompleteByteContentRange("bytes */1234"))

    // Malformed combined headers, invalid units, extra slashes, overflow, out-of-range
    let malformed = [
      "bytes 0-9/100, bytes 10-19/100",
      "bytes 0-9/999, foo/100",
      "items 0-9/100",
      "bytes 0-9/100/200",
      "bytes 10-5/100",
      "bytes 0-100/100",
      "bytes -1-5/100",
      "bytes +0-5/100",
      "bytes 0-0/0",
      "bytes 0-0/99999999999999999999999",
      "bytes */*",
      "bytes */-5",
      "bytes  0-9/100",
      "bytes 0-9 / 100",
    ]
    for header in malformed {
      XCTAssertNil(RangeDownloadLogic.parseContentRange(header), "should reject: \(header)")
      XCTAssertNil(RangeDownloadLogic.parseCompleteByteContentRange(header), "should reject complete: \(header)")
      XCTAssertNil(RangeDownloadLogic.parseContentRangeTotal(header), "should reject total: \(header)")
      XCTAssertNil(RangeDownloadLogic.parseContentRangeBounds(header), "should reject bounds: \(header)")
    }
  }

  func testManifestV1UpgradeAndFinalURLIdentitySeparation() throws {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-v1-upgrade-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let destPath = dir.appendingPathComponent("bundle.zip").path
    let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)

    // Same original URL + same ETag + same total, different final redirect URL -> distinct identities.
    let idA = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/latest.zip",
      finalURLString: "https://edge-a.onekey.so/v1.zip",
      strongETag: "\"same-etag\"", total: 1000, segmentCount: 2
    )!
    let idB = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/latest.zip",
      finalURLString: "https://edge-b.onekey.so/v2.zip",
      strongETag: "\"same-etag\"", total: 1000, segmentCount: 2
    )!
    XCTAssertNotEqual(idA, idB)

    // Non-HTTPS final URL is rejected.
    XCTAssertNil(RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/latest.zip",
      finalURLString: "http://edge-a.onekey.so/v1.zip",
      strongETag: "\"same-etag\"", total: 1000, segmentCount: 2
    ))

    // Seed an old version-1 manifest on disk (even with matching identityDigest) -> must invalidate & replace with v2!
    let oldNonce = RangeColdResumeManifest.generateNonce()
    let v1JSON = "{\"version\":1,\"identityDigest\":\"\(idA)\",\"nonce\":\"\(oldNonce)\"}"
    try Data(v1JSON.utf8).write(to: URL(fileURLWithPath: manifestPath))

    var cleaned = false
    let prepared = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath,
      expectedIdentity: idA,
      beforePublish: { cleaned = true }
    )
    XCTAssertNotNil(prepared)
    XCTAssertFalse(prepared!.reused)
    XCTAssertNotEqual(prepared!.nonce, oldNonce)
    XCTAssertTrue(cleaned)
    let rawManifest = try String(contentsOfFile: manifestPath, encoding: .utf8)
    XCTAssertTrue(rawManifest.contains("\"version\":2"))
    XCTAssertFalse(rawManifest.contains("edge-a.onekey.so"))
    XCTAssertFalse(rawManifest.contains("cdn.onekey.so"))
  }

  func testProtectedDataAccessErrorClassifier() {
    XCTAssertTrue(RangeDownloadLogic.isProtectedDataAccessError(NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))))
    XCTAssertTrue(RangeDownloadLogic.isProtectedDataAccessError(NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))))
    XCTAssertTrue(RangeDownloadLogic.isProtectedDataAccessError(NSError(domain: NSCocoaErrorDomain, code: NSFileReadNoPermissionError)))
    XCTAssertTrue(RangeDownloadLogic.isProtectedDataAccessError(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteNoPermissionError)))
    let wrapped = NSError(
      domain: NSCocoaErrorDomain,
      code: NSFileReadUnknownError,
      userInfo: [NSUnderlyingErrorKey: NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))]
    )
    XCTAssertTrue(RangeDownloadLogic.isProtectedDataAccessError(wrapped))
    XCTAssertFalse(RangeDownloadLogic.isProtectedDataAccessError(NSError(domain: NSPOSIXErrorDomain, code: Int(ENOENT))))
    XCTAssertFalse(RangeDownloadLogic.isProtectedDataAccessError(URLError(.networkConnectionLost)))

    // CustomNSError bridging compatibility with older consumers (e.g. bundle-update 6.9.0-16):
    // timed-out protected-data deferral bridges to NSURLErrorDomain/URLError.timedOut (TIMEOUT),
    // never UNKNOWN_ERROR or STORAGE_ERROR, and never leaks raw paths in userInfo.
    let timedOutErr = RangeDownloadLogic.ProtectedDataUnavailableError(
      underlyingError: NSError(
        domain: NSCocoaErrorDomain,
        code: NSFileReadNoPermissionError,
        userInfo: [NSFilePathErrorKey: "/private/var/mobile/secret.zip"]
      ),
      timedOut: true
    )
    let bridgedTimedOut = timedOutErr as NSError
    XCTAssertEqual(bridgedTimedOut.domain, NSURLErrorDomain)
    XCTAssertEqual(bridgedTimedOut.code, URLError.timedOut.rawValue)
    XCTAssertFalse(bridgedTimedOut.localizedDescription.contains("secret.zip"))

    let transientErr = RangeDownloadLogic.ProtectedDataUnavailableError(timedOut: false)
    let bridgedTransient = transientErr as NSError
    XCTAssertEqual(bridgedTransient.domain, NSURLErrorDomain)
    XCTAssertEqual(bridgedTransient.code, URLError.networkConnectionLost.rawValue)
  }

  func testLockedManifestReadPreservesManifestAndSkipsBeforePublish() throws {
    final class StaticProtectedDataAdapter: RangeProtectedDataAdapter {
      var isProtectedDataAvailable: Bool
      init(available: Bool) { self.isProtectedDataAvailable = available }
      func observeProtectedDataDidBecomeAvailable(
        _ handler: @escaping @Sendable () -> Void
      ) -> @Sendable () -> Void { {} }
    }

    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("rdlogic-locked-manifest-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let destPath = dir.appendingPathComponent("bundle.zip").path
    let manifestPath = RangeColdResumeManifest.manifestPath(forDestFilePath: destPath)
    defer {
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
      try? FileManager.default.removeItem(at: dir)
    }

    let identity = RangeColdResumeManifest.identityDigest(
      channel: "bundle", taskId: "t1", destFilePath: destPath,
      urlString: "https://cdn.onekey.so/a.zip", finalURLString: "https://cdn.onekey.so/a.zip",
      strongETag: "\"e1\"", total: 100, segmentCount: 2
    )!
    let seeded = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath, expectedIdentity: identity
    )
    XCTAssertNotNil(seeded)

    // Simulate locked device: manifest exists as Class B/A regular file, but read returns EACCES.
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: manifestPath)
    let lockedAdapter = StaticProtectedDataAdapter(available: false)
    var beforePublishCalls = 0
    XCTAssertThrowsError(
      try RangeColdResumeManifest.prepareRunNonce(
        destFilePath: destPath,
        expectedIdentity: identity,
        protectedDataAdapter: lockedAdapter,
        beforePublish: { beforePublishCalls += 1 }
      )
    ) { error in
      XCTAssertTrue(error is RangeDownloadLogic.ProtectedDataUnavailableError)
    }
    XCTAssertEqual(beforePublishCalls, 0)
    XCTAssertNotNil(try? FileManager.default.attributesOfItem(atPath: manifestPath))

    // Once unlocked, reading succeeds and reuses the preserved nonce without running beforePublish.
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: manifestPath)
    lockedAdapter.isProtectedDataAvailable = true
    let resumed = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath,
      expectedIdentity: identity,
      protectedDataAdapter: lockedAdapter,
      beforePublish: { beforePublishCalls += 1 }
    )
    XCTAssertEqual(resumed?.nonce, seeded?.nonce)
    XCTAssertEqual(resumed?.reused, true)
    XCTAssertEqual(beforePublishCalls, 0)

    // When unlocked (isProtectedDataAvailable == true), an unreadable manifest is NOT treated as locked.
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: manifestPath)
    let replaced = try RangeColdResumeManifest.prepareRunNonce(
      destFilePath: destPath,
      expectedIdentity: identity,
      protectedDataAdapter: lockedAdapter,
      beforePublish: { beforePublishCalls += 1 }
    )
    XCTAssertNotNil(replaced)
    XCTAssertEqual(replaced?.reused, false)
    XCTAssertEqual(beforePublishCalls, 1)
  }
}

// MARK: - Local SHA helper (independent reference, not the unit under test)

import CommonCrypto

private func sha256Hex(_ data: Data) -> String {
  var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
  data.withUnsafeBytes { _ = CC_SHA256($0.baseAddress, CC_LONG(data.count), &hash) }
  return hash.map { String(format: "%02x", $0) }.joined()
}
