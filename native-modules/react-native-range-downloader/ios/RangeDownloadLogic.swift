import Foundation
import CommonCrypto

enum FirmwareArtifactStoreError: Error, CustomStringConvertible {
  case invalidInput(String)
  case downloadFailed(String)
  case integrityMismatch(String)
  case readerInvalid(String)
  case archiveInvalid(String)

  var description: String {
    switch self {
    case let .invalidInput(message), let .downloadFailed(message),
      let .integrityMismatch(message), let .readerInvalid(message),
      let .archiveInvalid(message):
      return message
    }
  }
}

enum FirmwareArtifactDeadlineError: Error {
  case exceeded
}

enum FirmwareArtifactWallClockDeadline {
  static func run<T>(
    timeoutSeconds: TimeInterval,
    operation: @escaping @Sendable () async throws -> T
  ) async throws -> T {
    let timeoutNanoseconds = UInt64(max(0.001, timeoutSeconds) * 1_000_000_000.0)
    return try await withThrowingTaskGroup(of: T.self) { group in
      group.addTask {
        try await operation()
      }
      group.addTask {
        try await Task.sleep(nanoseconds: timeoutNanoseconds)
        throw FirmwareArtifactDeadlineError.exceeded
      }
      defer { group.cancelAll() }
      guard let result = try await group.next() else {
        throw FirmwareArtifactDeadlineError.exceeded
      }
      return result
    }
  }
}

func firmwareArtifactDownloadKey(
  transactionId: String,
  taskId: String,
  expectedSize: Int64?,
  expectedSha256: String?,
  downloadToken: String
) -> String {
  "\(transactionId)|\(taskId)|\(expectedSize.map(String.init) ?? "unknown")|\(expectedSha256 ?? "unknown")|\(downloadToken)"
}

enum FirmwareArchiveDiscoveredEntriesIssue: Equatable {
  case empty
  case duplicateName
}

func firmwareArchiveDiscoveredEntriesIssue(
  _ entryNames: [String]
) -> FirmwareArchiveDiscoveredEntriesIssue? {
  guard !entryNames.isEmpty else {
    return .empty
  }
  var names = Set<String>()
  guard entryNames.allSatisfy({ names.insert($0).inserted }) else {
    return .duplicateName
  }
  return nil
}

func firmwareArtifactDownloadToken(
  expectedSha256: String?,
  url: String
) -> String {
  if let expectedSha256 {
    return expectedSha256.lowercased()
  }
  let urlData = Data(url.utf8)
  var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
  urlData.withUnsafeBytes {
    _ = CC_SHA256($0.baseAddress, CC_LONG(urlData.count), &hash)
  }
  return hash.map { String(format: "%02x", $0) }.joined()
}

func firmwareArtifactPartialFileName(
  transactionId: String,
  taskId: String,
  downloadToken: String
) -> String {
  let transactionData = Data(transactionId.utf8)
  var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
  transactionData.withUnsafeBytes {
    _ = CC_SHA256($0.baseAddress, CC_LONG(transactionData.count), &hash)
  }
  let transactionToken = hash
    .prefix(8)
    .map { String(format: "%02x", $0) }
    .joined()
  return "\(downloadToken).\(taskId).\(transactionToken).partial"
}

func firmwareArtifactContentRangeIsValid(
  _ value: String,
  expectedStart: Int64,
  expectedTotal: Int64?,
  maxBytes: Int64
) -> Bool {
  guard value.lowercased().hasPrefix("bytes ") else {
    return false
  }
  guard
    let bounds = RangeDownloadLogic.parseContentRangeBounds(value),
    let total = RangeDownloadLogic.parseContentRangeTotal(value)
  else {
    return false
  }
  let totalMatches = expectedTotal.map { total == $0 } ?? (total > 0 && total <= maxBytes)
  return bounds.start == expectedStart &&
    bounds.end >= bounds.start &&
    bounds.end < total &&
    totalMatches
}

func firmwareArtifactResponseFits(
  expectedContentLength: Int64,
  baseOffset: Int64,
  maxBytes: Int64
) -> Bool {
  guard baseOffset >= 0, baseOffset <= maxBytes else {
    return false
  }
  return expectedContentLength < 0 ||
    expectedContentLength <= maxBytes - baseOffset
}

let firmwareArtifactFinalGrace: TimeInterval = 24 * 60 * 60
let firmwareArtifactPartialGrace: TimeInterval = 7 * 24 * 60 * 60
let firmwareArtifactScratchGrace: TimeInterval = firmwareArtifactPartialGrace
let firmwareArtifactMaxBytes: Int64 = 512 * 1024 * 1024
let firmwareArtifactMaxReadBytes: Int64 = 256 * 1024

func firmwareArtifactExactInt64(
  _ value: Double,
  minimum: Int64,
  maximum: Int64
) -> Int64? {
  guard
    minimum <= maximum,
    value.isFinite,
    value.rounded() == value,
    let converted = Int64(exactly: value),
    converted >= minimum,
    converted <= maximum
  else {
    return nil
  }
  return converted
}

func firmwareArtifactIdentifierIsSafe(_ value: String) -> Bool {
  value.range(
    of: "^[A-Za-z0-9._:-]{1,160}$",
    options: .regularExpression
  ) != nil
}

private func firmwareArtifactScratchNameIsValid(
  _ name: String,
  prefix: String
) -> Bool {
  guard name.hasPrefix(prefix) else {
    return false
  }
  let rawUUID = String(name.dropFirst(prefix.count))
  guard
    rawUUID.count == 36,
    let uuid = UUID(uuidString: rawUUID)
  else {
    return false
  }
  return uuid.uuidString.caseInsensitiveCompare(rawUUID) == .orderedSame
}

private func firmwareArtifactEntrySize(
  _ entryURL: URL,
  values: URLResourceValues,
  fileManager: FileManager
) -> Int64 {
  if values.isRegularFile == true {
    return Int64(values.fileSize ?? 0)
  }
  guard
    values.isDirectory == true,
    let enumerator = fileManager.enumerator(
      at: entryURL,
      includingPropertiesForKeys: [
        .isRegularFileKey,
        .isSymbolicLinkKey,
        .fileSizeKey,
      ],
      options: [],
      errorHandler: nil
    )
  else {
    return 0
  }
  var size: Int64 = 0
  for case let childURL as URL in enumerator {
    guard
      let childValues = try? childURL.resourceValues(
        forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]
      ),
      childValues.isRegularFile == true,
      childValues.isSymbolicLink != true
    else {
      continue
    }
    size += Int64(childValues.fileSize ?? 0)
  }
  return size
}

func sweepFirmwareArtifactOrphansAtRoot(
  _ rootURL: URL,
  retainedSha256: Set<String>,
  activeSha256: Set<String>,
  openPaths: Set<String>,
  now: Date = Date(),
  fileManager: FileManager = .default
) throws -> (deletedFiles: Int, deletedBytes: Int64) {
  var deletedFiles = 0
  var deletedBytes: Int64 = 0
  let resourceKeys: Set<URLResourceKey> = [
    .isRegularFileKey,
    .isDirectoryKey,
    .isSymbolicLinkKey,
    .contentModificationDateKey,
    .fileSizeKey,
  ]
  let entries = try fileManager.contentsOfDirectory(
    at: rootURL,
    includingPropertiesForKeys: Array(resourceKeys),
    options: []
  )
  for entryURL in entries {
    let name = entryURL.lastPathComponent
    let values = try entryURL.resourceValues(forKeys: resourceKeys)
    let isArchiveScratch = firmwareArtifactScratchNameIsValid(
      name,
      prefix: "archive-"
    )
    let isPromoteScratch = firmwareArtifactScratchNameIsValid(
      name,
      prefix: ".promote-"
    )
    let isScratchCandidate = values.isSymbolicLink != true &&
      ((isArchiveScratch && values.isDirectory == true) ||
        (isPromoteScratch && values.isRegularFile == true))
    if isScratchCandidate {
      guard
        let modifiedAt = values.contentModificationDate,
        now.timeIntervalSince(modifiedAt) >= firmwareArtifactScratchGrace
      else {
        continue
      }
      let size = firmwareArtifactEntrySize(
        entryURL,
        values: values,
        fileManager: fileManager
      )
      try fileManager.removeItem(at: entryURL)
      deletedFiles += 1
      deletedBytes += size
      continue
    }

    guard
      values.isRegularFile == true,
      values.isSymbolicLink != true,
      name.count >= 64
    else {
      continue
    }
    let sha256 = String(name.prefix(64))
    guard
      sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
      !retainedSha256.contains(sha256),
      !activeSha256.contains(sha256),
      !openPaths.contains(entryURL.path)
    else {
      continue
    }
    let grace: TimeInterval
    if name.hasSuffix(".bin") {
      grace = firmwareArtifactFinalGrace
    } else if name.hasSuffix(".partial") {
      grace = firmwareArtifactPartialGrace
    } else {
      continue
    }
    guard
      let modifiedAt = values.contentModificationDate,
      now.timeIntervalSince(modifiedAt) >= grace
    else {
      continue
    }
    let size = Int64(values.fileSize ?? 0)
    try fileManager.removeItem(at: entryURL)
    deletedFiles += 1
    deletedBytes += size
  }
  return (deletedFiles, deletedBytes)
}

// MARK: - Dependency-free RangeDownloader logic (OCDS §4 / §5)
//
// This file holds the DETERMINISTIC, dependency-light pieces of the range
// downloader: HTTP-status classification, range planning, Content-Range parsing,
// Retry-After / backoff math, and the SHA-256 integrity hash. They were extracted
// VERBATIM (bodies unchanged) from `ReactNativeRangeDownloader.swift` so they can
// be compiled and unit-tested WITHOUT the NitroModules / ReactNativeNativeLogger
// dependencies or the background `URLSession` (which is device-only).
//
// `RangeDownloader` keeps using them via `RangeDownloadLogic.<fn>`. The Nitro wire
// projections (`wireOutcome` / `wireKind`) stay in the main module file because
// they depend on the codegen enums; everything here is pure Swift + Foundation +
// CommonCrypto.

// MARK: - Typed failure model (OCDS §4)
//
// The IN-PROCESS core returns this Swift-native typed class to its in-process
// caller (BundleUpdate); the Nitro shim maps it onto the regenerated wire enum
// `RangeDownloadOutcome` (completed | fallbackTransient | fallbackPermanent) so
// the failure class crosses the JS boundary as an EXPLICIT value, never inferred
// from incidental on-disk side effects (which §4 forbids). The core enum is a
// SEPARATE type from the generated wire `RangeFallbackKind` (same case set) so
// the core can carry an extra `failureClass` projection without the module-scope
// name colliding with the codegen typealias; `wireOutcome` / `wireKind` (in the
// main module file) do the 1:1 translation onto the generated enums.
public enum RangeDownloadClass: Equatable {
  case completed
  /// Resumable interruption — keep `.segN`, the concurrent path may resume.
  case fallbackTransient
  /// Concurrency fundamentally unusable for this object — segments discarded.
  case fallbackPermanent

  var isFallback: Bool { self != .completed }
}

/// Typed sub-classification of a fallback (in-process mirror of the generated
/// wire `RangeFallbackKind`). Used by the caller/analytics to know WHY without
/// parsing the reason string, and by the core to drive keep-vs-discard. Named
/// distinctly from the codegen `RangeFallbackKind` typealias to avoid a
/// module-scope name clash; `wireKind` (in the main module file) translates onto
/// the wire enum.
public enum RangeFallbackClass: String {
  case serverIgnoredRange
  case rangeUnsupported
  case authExpired
  case notFound
  case redirectRejected
  case checksumMismatch
  case multipartOrBadTotal
  case transientNetwork
  case throttled
  case budgetExhausted

  /// The §4 recovery class implied by this kind.
  var failureClass: RangeDownloadClass {
    switch self {
    case .transientNetwork, .throttled, .budgetExhausted:
      return .fallbackTransient
    case .serverIgnoredRange, .rangeUnsupported, .authExpired, .notFound,
         .redirectRejected, .checksumMismatch, .multipartOrBadTotal:
      return .fallbackPermanent
    }
  }
}

// MARK: - Pure logic namespace

/// Dependency-free static logic for the range downloader. Bodies are a verbatim
/// move from `RangeDownloader`; callsites there now call `RangeDownloadLogic.<fn>`.
public struct RangeDownloadSizeLimitError: Error {
  public init() {}
}

public enum RangeDownloadLogic {
  static func validateSize(written: Int64 = 0, incoming: Int64, maximum: Int64) throws {
    guard incoming >= 0, written >= 0, written <= maximum,
          incoming <= maximum - written else { throw RangeDownloadSizeLimitError() }
  }


  static func isWithinSegmentBounds(received: Int64, expected: Int64, segmentBytes: Int64) -> Bool {
    received >= 0 && received <= segmentBytes && expected <= segmentBytes
  }

  static func canUseRecordedHTTPResponse(completionError: Error?, locallyCancelledBody: Bool) -> Bool {
    guard let error = completionError as NSError? else { return true }
    return locallyCancelledBody && error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled
  }

  // §5.4 backoff knobs (moved here because only `backoffDelay` consumes them).
  static let retryBaseDelaySeconds: Double = 1.0
  static let retryMaxDelaySeconds: Double = 30.0

  // MARK: - Range planning / probing

  static func planRanges(total: Int64, segments: Int) -> [(start: Int64, end: Int64)] {
    var out: [(Int64, Int64)] = []
    let chunk = (total + Int64(segments) - 1) / Int64(segments)
    var i = 0
    while i < segments {
      let start = Int64(i) * chunk
      if start >= total { break }
      let end = min(start + chunk - 1, total - 1)
      out.append((start, end))
      i += 1
    }
    return out
  }

  // MARK: - HTTP status classification (OCDS §4 table + catch-all)

  /// Maps an HTTP status on a Range request to a §4 fallback kind. Used by the
  /// download-finish delegate to decide keep-vs-discard. Status 206 is handled by
  /// the caller (validated, not a fallback); 200 is `serverIgnoredRange`.
  static func classifyStatus(_ status: Int) -> RangeFallbackClass {
    switch status {
    case 200:
      return .serverIgnoredRange
    case 416:
      // §4: 416 to a resume request → Transient (re-evaluate size, keep segments).
      return .transientNetwork
    case 401, 403:
      return .authExpired
    case 404, 410:
      return .notFound
    case 408, 429:
      return .throttled
    case 501, 505:
      // Explicit Permanent carve-outs from the 5xx → Transient default.
      return .rangeUnsupported
    case 500...599:
      return .throttled
    case 400...499:
      // Default 4xx → Permanent (408/429 handled above).
      return .rangeUnsupported
    default:
      // Anything else / unknown → Permanent per the §4 catch-all.
      return .rangeUnsupported
    }
  }

  /// Parses a `Retry-After` header value (delta-seconds form only; HTTP-date form
  /// is treated as absent). Returns nil when missing/unparseable.
  static func parseRetryAfterSeconds(_ value: String?) -> Double? {
    guard let value = value?.trimmingCharacters(in: .whitespaces), !value.isEmpty,
          let seconds = Double(value), seconds >= 0 else { return nil }
    return seconds
  }

  static func parseContentRangeTotal(_ header: String) -> Int64? {
    // "bytes 0-0/65226095"
    guard let slash = header.lastIndex(of: "/") else { return nil }
    let tail = header[header.index(after: slash)...]
    return Int64(tail.trimmingCharacters(in: .whitespaces))
  }

  /// Parses the start/end of a "bytes <start>-<end>/<total>" Content-Range.
  static func parseContentRangeBounds(_ header: String) -> (start: Int64, end: Int64)? {
    // Drop the leading "bytes " and the trailing "/<total>".
    let trimmed = header.trimmingCharacters(in: .whitespaces)
    guard let spaceIdx = trimmed.firstIndex(of: " ") else { return nil }
    var rangePart = String(trimmed[trimmed.index(after: spaceIdx)...])
    if let slash = rangePart.firstIndex(of: "/") {
      rangePart = String(rangePart[..<slash])
    }
    let bounds = rangePart.split(separator: "-", maxSplits: 1).map { String($0) }
    guard bounds.count == 2,
          let start = Int64(bounds[0].trimmingCharacters(in: .whitespaces)),
          let end = Int64(bounds[1].trimmingCharacters(in: .whitespaces)) else { return nil }
    return (start, end)
  }

  /// §5.4: exponential backoff base*2^(attempt-1), capped, with full jitter so N
  /// segments don't retry in lockstep. A server `Retry-After` overrides it.
  static func backoffDelay(attempt: Int, retryAfter: Double?) -> Double {
    if let retryAfter = retryAfter { return min(retryAfter, retryMaxDelaySeconds * 2) }
    let exp = retryBaseDelaySeconds * pow(2.0, Double(max(0, attempt - 1)))
    let capped = min(exp, retryMaxDelaySeconds)
    // Full jitter in [0, capped].
    return Double.random(in: 0...capped)
  }

  // MARK: - Integrity (§5.5)

  static func calculateSHA256(_ filePath: String) -> String? {
    let fm = FileManager.default
    guard fm.fileExists(atPath: filePath),
          let fileHandle = FileHandle(forReadingAtPath: filePath) else { return nil }
    defer { try? fileHandle.close() }
    var context = CC_SHA256_CTX()
    CC_SHA256_Init(&context)
    while autoreleasepool(invoking: { () -> Bool in
      let data = fileHandle.readData(ofLength: 8192)
      if data.isEmpty { return false }
      _ = data.withUnsafeBytes { CC_SHA256_Update(&context, $0.baseAddress, CC_LONG(data.count)) }
      return true
    }) {}
    var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    CC_SHA256_Final(&hash, &context)
    return hash.map { String(format: "%02x", $0) }.joined()
  }

  // MARK: - iOS cold background session recovery helpers

  static let sessionIdentifierPrefix = "so.onekey.rangedownloader.bg."
  static let legacySessionIdentifierPrefix = "so.onekey.bundleupdate.concurrent.bg"
  static let knownChannels: Set<String> = ["bundle", "apk", "chart", "firmware"]

  static func sha256Hex(_ value: String) -> String {
    let data = Data(value.utf8)
    var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    _ = data.withUnsafeBytes {
      CC_SHA256($0.baseAddress, CC_LONG(data.count), &hash)
    }
    return hash.map { String(format: "%02x", $0) }.joined()
  }

  /// Resolves an owned background URLSession identifier to its canonical channel
  /// string (`bundle`, `apk`, `chart`, `firmware`), or `nil` if the identifier
  /// is not owned by this module.
  static func ownedSessionChannelName(forIdentifier identifier: String) -> String? {
    if identifier.hasPrefix(sessionIdentifierPrefix) {
      let raw = String(identifier.dropFirst(sessionIdentifierPrefix.count))
      return knownChannels.contains(raw) ? raw : nil
    }
    if identifier == legacySessionIdentifierPrefix {
      return "bundle"
    }
    if identifier.hasPrefix("\(legacySessionIdentifierPrefix).") {
      let suffix = String(identifier.dropFirst(legacySessionIdentifierPrefix.count + 1))
      guard !suffix.isEmpty,
            suffix.range(of: "^[A-Za-z0-9._-]{1,128}$", options: .regularExpression) != nil else {
        return nil
      }
      return "bundle"
    }
    return nil
  }

  /// Validates and normalizes an RFC 9110 strong ETag (`"..."`). Rejects weak
  /// validators (`W/...`, `w/...`), unquoted values, inner quotes, empty or
  /// oversized (>256 bytes) values, and control characters.
  static func normalizedStrongETag(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.count >= 2,
          trimmed.utf8.count <= 256,
          !trimmed.hasPrefix("W/"),
          !trimmed.hasPrefix("w/"),
          trimmed.first == "\"",
          trimmed.last == "\"" else {
      return nil
    }
    let inner = trimmed.dropFirst().dropLast()
    guard !inner.unicodeScalars.contains(where: {
      $0.value < 0x20 || $0.value == 0x22 || $0.value == 0x7F
    }) else {
      return nil
    }
    return trimmed
  }

  static func canonicalDestinationPath(_ filePath: String) -> String {
    URL(fileURLWithPath: filePath).standardized.path
  }

  static func isLowercaseHex(_ value: String, count: Int) -> Bool {
    value.count == count && value.unicodeScalars.allSatisfy { scalar in
      (scalar.value >= 48 && scalar.value <= 57) || (scalar.value >= 97 && scalar.value <= 102)
    }
  }

  static func isLowercaseSHA256Hex(_ value: String) -> Bool {
    isLowercaseHex(value, count: 64)
  }

  static func isValidColdNonce(_ value: String) -> Bool {
    isLowercaseHex(value, count: 32)
  }

  static func validateColdCompletion(
    descriptor: RangeColdTaskDescriptor,
    originalRequestURL: URL?,
    currentRequestURL: URL?,
    originalRangeHeader: String?,
    originalIfRangeHeader: String?,
    responseURL: URL?,
    statusCode: Int?,
    contentType: String?,
    contentRange: String?,
    responseETag: String?,
    fileSize: Int64?,
    isRegularFile: Bool,
    isSymbolicLink: Bool,
    maxSegmentBytes: Int64
  ) -> Result<RangeColdTaskDescriptor, RangeColdRejectionReason> {
    guard let originalURL = originalRequestURL,
          originalURL.scheme?.lowercased() == "https",
          sha256Hex(originalURL.absoluteString) == descriptor.urlDigest else {
      return .failure(.urlMismatch)
    }
    if let currentURL = currentRequestURL,
       currentURL.scheme?.lowercased() != "https" {
      return .failure(.nonHTTPSRedirect)
    }
    if let respURL = responseURL,
       respURL.scheme?.lowercased() != "https" {
      return .failure(.nonHTTPSRedirect)
    }
    let expectedRange = "bytes=\(descriptor.start)-\(descriptor.end)"
    guard originalRangeHeader == expectedRange else {
      return .failure(.requestRangeMismatch)
    }
    guard let reqIfRange = normalizedStrongETag(originalIfRangeHeader),
          sha256Hex(reqIfRange) == descriptor.etagDigest else {
      return .failure(.validatorMismatch)
    }
    guard statusCode == 206 else {
      return .failure(.nonPartialStatus)
    }
    if let contentType,
       contentType.lowercased().contains("multipart/byteranges") {
      return .failure(.multipartResponse)
    }
    guard let contentRange,
          let bounds = parseContentRangeBounds(contentRange),
          let total = parseContentRangeTotal(contentRange),
          bounds.start == descriptor.start,
          bounds.end == descriptor.end,
          total == descriptor.total else {
      return .failure(.contentRangeMismatch)
    }
    guard let respStrongETag = normalizedStrongETag(responseETag),
          sha256Hex(respStrongETag) == descriptor.etagDigest else {
      return .failure(.validatorMismatch)
    }
    guard isRegularFile, !isSymbolicLink else {
      return .failure(.invalidTempFile)
    }
    guard let fileSize,
          fileSize > 0,
          fileSize == descriptor.expectedLength else {
      return .failure(.lengthMismatch)
    }
    guard fileSize <= maxSegmentBytes else {
      return .failure(.oversizeSegment)
    }
    return .success(descriptor)
  }
}

public enum RangeColdRejectionReason: String, Error, Equatable {
  case urlMismatch
  case nonHTTPSRedirect
  case requestRangeMismatch
  case validatorMismatch
  case nonPartialStatus
  case multipartResponse
  case contentRangeMismatch
  case invalidTempFile
  case lengthMismatch
  case oversizeSegment
}

public struct RangeColdTaskDescriptor: Equatable {
  public static let versionPrefix = "okrd2"
  public static let maxEncodedLength = 512

  public let channel: String
  public let segIndex: Int
  public let start: Int64
  public let end: Int64
  public let total: Int64
  public let urlDigest: String
  public let etagDigest: String
  public let destDigest: String
  public let taskIdDigest: String
  public let nonce: String

  public var expectedLength: Int64 { end - start + 1 }

  public init?(
    channel: String,
    taskId: String,
    segIndex: Int,
    start: Int64,
    end: Int64,
    total: Int64,
    urlString: String,
    strongETag: String,
    destFilePath: String,
    nonce: String
  ) {
    guard RangeDownloadLogic.knownChannels.contains(channel),
          !taskId.isEmpty,
          segIndex >= 0,
          start >= 0,
          end >= start,
          total > end,
          let parsedURL = URL(string: urlString),
          parsedURL.scheme?.lowercased() == "https",
          let normalizedETag = RangeDownloadLogic.normalizedStrongETag(strongETag),
          !destFilePath.isEmpty,
          RangeDownloadLogic.isValidColdNonce(nonce) else {
      return nil
    }
    self.channel = channel
    self.segIndex = segIndex
    self.start = start
    self.end = end
    self.total = total
    self.urlDigest = RangeDownloadLogic.sha256Hex(parsedURL.absoluteString)
    self.etagDigest = RangeDownloadLogic.sha256Hex(normalizedETag)
    self.destDigest = RangeDownloadLogic.sha256Hex(
      RangeDownloadLogic.canonicalDestinationPath(destFilePath)
    )
    self.taskIdDigest = RangeDownloadLogic.sha256Hex(taskId)
    self.nonce = nonce
  }

  private init(
    channel: String,
    segIndex: Int,
    start: Int64,
    end: Int64,
    total: Int64,
    urlDigest: String,
    etagDigest: String,
    destDigest: String,
    taskIdDigest: String,
    nonce: String
  ) {
    self.channel = channel
    self.segIndex = segIndex
    self.start = start
    self.end = end
    self.total = total
    self.urlDigest = urlDigest
    self.etagDigest = etagDigest
    self.destDigest = destDigest
    self.taskIdDigest = taskIdDigest
    self.nonce = nonce
  }

  public func encode() -> String {
    "\(Self.versionPrefix)|\(channel)|\(segIndex)|\(start)-\(end)/\(total)|\(urlDigest)|\(etagDigest)|\(destDigest)|\(taskIdDigest)|\(nonce)"
  }

  public static func decode(_ raw: String) -> RangeColdTaskDescriptor? {
    guard raw.utf8.count <= maxEncodedLength else { return nil }
    let parts = raw.components(separatedBy: "|")
    guard parts.count == 9,
          parts[0] == versionPrefix,
          RangeDownloadLogic.knownChannels.contains(parts[1]),
          let segIndex = Int(parts[2]), segIndex >= 0 else {
      return nil
    }
    let rangeAndTotal = parts[3].split(separator: "/", maxSplits: 1).map(String.init)
    guard rangeAndTotal.count == 2,
          let total = Int64(rangeAndTotal[1]),
          total > 0 else {
      return nil
    }
    let bounds = rangeAndTotal[0].split(separator: "-", maxSplits: 1).map(String.init)
    guard bounds.count == 2,
          let start = Int64(bounds[0]),
          let end = Int64(bounds[1]),
          start >= 0, end >= start, end < total else {
      return nil
    }
    let urlDigest = parts[4]
    let etagDigest = parts[5]
    let destDigest = parts[6]
    let taskIdDigest = parts[7]
    let nonce = parts[8]
    guard RangeDownloadLogic.isLowercaseSHA256Hex(urlDigest),
          RangeDownloadLogic.isLowercaseSHA256Hex(etagDigest),
          RangeDownloadLogic.isLowercaseSHA256Hex(destDigest),
          RangeDownloadLogic.isLowercaseSHA256Hex(taskIdDigest),
          RangeDownloadLogic.isValidColdNonce(nonce) else {
      return nil
    }
    return RangeColdTaskDescriptor(
      channel: parts[1],
      segIndex: segIndex,
      start: start,
      end: end,
      total: total,
      urlDigest: urlDigest,
      etagDigest: etagDigest,
      destDigest: destDigest,
      taskIdDigest: taskIdDigest,
      nonce: nonce
    )
  }

  public func matches(channel: String, taskId: String) -> Bool {
    self.channel == channel && self.taskIdDigest == RangeDownloadLogic.sha256Hex(taskId)
  }

  public static func destGroupDigest(forDestFilePath destFilePath: String) -> String {
    RangeDownloadLogic.sha256Hex(RangeDownloadLogic.canonicalDestinationPath(destFilePath))
  }

  public static func runGroupDigest(channel: String, taskId: String) -> String {
    runGroupDigest(channel: channel, taskIdDigest: RangeDownloadLogic.sha256Hex(taskId))
  }

  public static func runGroupDigest(channel: String, taskIdDigest: String) -> String {
    RangeDownloadLogic.sha256Hex("\(channel)|\(taskIdDigest)")
  }

  public var runGroupDigest: String {
    Self.runGroupDigest(channel: channel, taskIdDigest: taskIdDigest)
  }

  /// Full-digest opaque filename (< 255 bytes):
  /// `<destDigest64>.<runGroupDigest64>.<segIndex>.<entryDigest64>.seg`
  public var stageFileName: String {
    let entryDigest = RangeDownloadLogic.sha256Hex("okrd-stage-v2|\(encode())")
    return "\(destDigest).\(runGroupDigest).\(segIndex).\(entryDigest).seg"
  }
}

public enum RangeColdResumeManifest {
  public static let maxManifestBytes: Int64 = 1024

  private struct Payload: Codable, Equatable {
    let version: Int
    let identityDigest: String
    let nonce: String
  }

  public static func manifestPath(forDestFilePath destFilePath: String) -> String {
    "\(destFilePath).cold-resume"
  }

  public static func identityDigest(
    channel: String,
    taskId: String,
    destFilePath: String,
    urlString: String,
    strongETag: String,
    total: Int64,
    segmentCount: Int
  ) -> String? {
    guard RangeDownloadLogic.knownChannels.contains(channel),
          !taskId.isEmpty,
          !destFilePath.isEmpty,
          total > 0,
          segmentCount > 0,
          let parsedURL = URL(string: urlString),
          parsedURL.scheme?.lowercased() == "https",
          let normalizedETag = RangeDownloadLogic.normalizedStrongETag(strongETag) else {
      return nil
    }
    let taskIdDigest = RangeDownloadLogic.sha256Hex(taskId)
    let destDigest = RangeDownloadLogic.sha256Hex(
      RangeDownloadLogic.canonicalDestinationPath(destFilePath)
    )
    let urlDigest = RangeDownloadLogic.sha256Hex(parsedURL.absoluteString)
    let etagDigest = RangeDownloadLogic.sha256Hex(normalizedETag)
    return RangeDownloadLogic.sha256Hex(
      "okrd-manifest-v1|\(channel)|\(taskIdDigest)|\(destDigest)|\(urlDigest)|\(etagDigest)|\(total)|\(segmentCount)"
    )
  }

  public static func generateNonce() -> String {
    var generator = SystemRandomNumberGenerator()
    var bytes = [UInt8](repeating: 0, count: 16)
    for i in bytes.indices {
      bytes[i] = UInt8.random(in: 0...255, using: &generator)
    }
    return bytes.map { String(format: "%02x", $0) }.joined()
  }

  /// Reads an existing protected `<dest>.cold-resume` manifest and reuses its
  /// nonce ONLY when it is a regular protected file matching `expectedIdentity`.
  /// Otherwise removes any existing stale manifest, runs `beforePublish`
  /// (propagating any failure before creating or publishing a fresh manifest so
  /// stale direct segments can never be paired with a matching manifest), then
  /// creates an empty temp file, applies and verifies Class B or stronger
  /// protection (preserving Class A if the old manifest or temp file was
  /// already stronger) BEFORE writing the tiny encoded JSON via `FileHandle`,
  /// closes and re-verifies protection, installs at `<dest>.cold-resume`, and
  /// re-verifies. If creating, protecting, or moving the new manifest fails
  /// after cleanup succeeds, removes any partial destination and returns `nil`
  /// (safe fallback, disabling cold staging without leaving a stale manifest).
  public static func prepareRunNonce(
    destFilePath: String,
    expectedIdentity: String,
    fileManager: FileManager = .default,
    protection: RangeColdProtectionAdapter = DefaultRangeColdProtectionAdapter(),
    beforePublish: (() throws -> Void)? = nil
  ) throws -> (nonce: String, reused: Bool)? {
    guard RangeDownloadLogic.isLowercaseSHA256Hex(expectedIdentity) else { return nil }
    let path = manifestPath(forDestFilePath: destFilePath)
    let url = URL(fileURLWithPath: path)

    var existingManifestProt: RangeColdFileProtection? = nil
    let existingAttrs = try? fileManager.attributesOfItem(atPath: path)
    if let attrs = existingAttrs,
       attrs[.type] as? FileAttributeType == .typeRegular {
      existingManifestProt = try? protection.currentProtection(at: url)
      if let size = attrs[.size] as? Int64,
         size > 0, size <= maxManifestBytes,
         let currentProt = existingManifestProt,
         currentProt >= .completeUnlessOpen,
         let data = try? Data(contentsOf: url),
         let decoded = try? JSONDecoder().decode(Payload.self, from: data),
         decoded.version == 1,
         decoded.identityDigest == expectedIdentity,
         RangeDownloadLogic.isValidColdNonce(decoded.nonce) {
        return (decoded.nonce, true)
      }
    }

    // Non-reuse path: remove any stale/mismatched/unreadable manifest and run
    // caller cleanup BEFORE creating or publishing a fresh manifest. Failures
    // propagate so the caller fails closed.
    if existingAttrs != nil {
      try fileManager.removeItem(at: url)
    }
    try beforePublish?()

    let freshNonce = generateNonce()
    let payload = Payload(version: 1, identityDigest: expectedIdentity, nonce: freshNonce)
    guard let encoded = try? JSONEncoder().encode(payload) else { return nil }

    let dirURL = url.deletingLastPathComponent()
    let tempURL = dirURL.appendingPathComponent(".cold-resume-\(UUID().uuidString).tmp")
    defer { try? fileManager.removeItem(at: tempURL) }
    do {
      if !fileManager.fileExists(atPath: dirURL.path) {
        try fileManager.createDirectory(at: dirURL, withIntermediateDirectories: true)
      }
      let dirAttrs = try fileManager.attributesOfItem(atPath: dirURL.path)
      guard dirAttrs[.type] as? FileAttributeType == .typeDirectory else { return nil }

      // Create an empty temp file and establish/verify Class B+ protection
      // BEFORE writing any metadata bytes.
      guard fileManager.createFile(atPath: tempURL.path, contents: nil) else { return nil }
      guard let existingTempProt = try protection.currentProtection(at: tempURL) else { return nil }
      let strongerExisting: RangeColdFileProtection = {
        if let existingManifestProt, existingManifestProt > existingTempProt {
          return existingManifestProt
        }
        return existingTempProt
      }()
      let targetProt = RangeColdFileProtection.targetProtection(existing: strongerExisting)
      if existingTempProt < targetProt {
        try protection.setProtection(targetProt, at: tempURL)
      }
      guard let preWriteVerified = try protection.currentProtection(at: tempURL),
            preWriteVerified >= targetProt,
            preWriteVerified >= .completeUnlessOpen else {
        return nil
      }

      let handle = try FileHandle(forWritingTo: tempURL)
      do {
        try handle.write(contentsOf: encoded)
        try handle.close()
      } catch {
        try? handle.close()
        throw error
      }

      guard let verifiedTemp = try protection.currentProtection(at: tempURL),
            verifiedTemp >= targetProt,
            verifiedTemp >= .completeUnlessOpen else {
        return nil
      }
      if (try? fileManager.attributesOfItem(atPath: path)) != nil {
        try fileManager.removeItem(at: url)
      }
      try fileManager.moveItem(at: tempURL, to: url)
      guard let verifiedFinal = try protection.currentProtection(at: url),
            verifiedFinal >= targetProt,
            verifiedFinal >= .completeUnlessOpen else {
        try? fileManager.removeItem(at: url)
        return nil
      }
      return (freshNonce, false)
    } catch {
      try? fileManager.removeItem(at: url)
      return nil
    }
  }

  public static func remove(destFilePath: String, fileManager: FileManager = .default) {
    try? fileManager.removeItem(atPath: manifestPath(forDestFilePath: destFilePath))
  }
}

public enum RangeTaskDescription: Equatable {
  case legacy(channel: String, taskId: String, segIndex: Int)
  case coldV2(RangeColdTaskDescriptor)

  public var channel: String {
    switch self {
    case let .legacy(channel, _, _): return channel
    case let .coldV2(descriptor): return descriptor.channel
    }
  }

  public var segIndex: Int {
    switch self {
    case let .legacy(_, _, segIndex): return segIndex
    case let .coldV2(descriptor): return descriptor.segIndex
    }
  }

  public func matches(channel: String, taskId: String) -> Bool {
    switch self {
    case let .legacy(c, t, _):
      return c == channel && t == taskId
    case let .coldV2(descriptor):
      return descriptor.matches(channel: channel, taskId: taskId)
    }
  }

  public static func decode(_ raw: String) -> RangeTaskDescription? {
    if raw.hasPrefix("\(RangeColdTaskDescriptor.versionPrefix)|") {
      guard let descriptor = RangeColdTaskDescriptor.decode(raw) else { return nil }
      return .coldV2(descriptor)
    }
    let parts = raw.components(separatedBy: "|")
    guard parts.count >= 3,
          RangeDownloadLogic.knownChannels.contains(parts[0]),
          let segIndex = Int(parts[parts.count - 1]),
          segIndex >= 0 else {
      return nil
    }
    let taskId = parts[1..<(parts.count - 1)].joined(separator: "|")
    guard !taskId.isEmpty else { return nil }
    return .legacy(channel: parts[0], taskId: taskId, segIndex: segIndex)
  }
}

public enum RangeColdFileProtection: Int, Comparable, Equatable {
  case none = 0
  case completeUntilFirstUserAuthentication = 1
  case completeUnlessOpen = 2
  case complete = 3

  public static func < (lhs: RangeColdFileProtection, rhs: RangeColdFileProtection) -> Bool {
    lhs.rawValue < rhs.rawValue
  }

  /// Preserves Class A (`.complete`) if already stronger; otherwise requires at
  /// least Class B (`.completeUnlessOpen`). Never downgrades and never selects
  /// Class C or Class D (`.none`).
  public static func targetProtection(existing: RangeColdFileProtection?) -> RangeColdFileProtection {
    if let existing, existing >= .complete {
      return .complete
    }
    return .completeUnlessOpen
  }
}

public protocol RangeColdProtectionAdapter {
  func currentProtection(at url: URL) throws -> RangeColdFileProtection?
  func setProtection(_ protection: RangeColdFileProtection, at url: URL) throws
}

public struct DefaultRangeColdProtectionAdapter: RangeColdProtectionAdapter {
  public init() {}

  public func currentProtection(at url: URL) throws -> RangeColdFileProtection? {
    #if os(iOS)
    let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
    guard let value = attrs[.protectionKey] as? FileProtectionType else {
      return nil
    }
    switch value {
    case .complete:
      return .complete
    case .completeUnlessOpen:
      return .completeUnlessOpen
    case .completeUntilFirstUserAuthentication:
      return .completeUntilFirstUserAuthentication
    case .none:
      return RangeColdFileProtection.none
    default:
      return nil
    }
    #else
    _ = try FileManager.default.attributesOfItem(atPath: url.path)
    return .completeUnlessOpen
    #endif
  }

  public func setProtection(_ protection: RangeColdFileProtection, at url: URL) throws {
    #if os(iOS)
    let mapped: FileProtectionType
    switch protection {
    case .complete:
      mapped = .complete
    case .completeUnlessOpen:
      mapped = .completeUnlessOpen
    case .completeUntilFirstUserAuthentication:
      mapped = .completeUntilFirstUserAuthentication
    case .none:
      mapped = .none
    }
    try FileManager.default.setAttributes([.protectionKey: mapped], ofItemAtPath: url.path)
    #else
    _ = try FileManager.default.attributesOfItem(atPath: url.path)
    #endif
  }
}

public final class RangeColdStageCache {
  public struct Config: Equatable {
    public let maxSegmentBytes: Int64
    public let maxTotalBytes: Int64
    public let maxFileCount: Int
    public let ttlSeconds: TimeInterval

    public static let `default` = Config(
      maxSegmentBytes: 64 * 1024 * 1024,
      maxTotalBytes: 256 * 1024 * 1024,
      maxFileCount: 32,
      ttlSeconds: 24 * 60 * 60
    )

    public init(
      maxSegmentBytes: Int64,
      maxTotalBytes: Int64,
      maxFileCount: Int,
      ttlSeconds: TimeInterval
    ) {
      self.maxSegmentBytes = maxSegmentBytes
      self.maxTotalBytes = maxTotalBytes
      self.maxFileCount = maxFileCount
      self.ttlSeconds = ttlSeconds
    }
  }

  public let rootURL: URL
  public let config: Config
  private let fileManager: FileManager
  private let protection: RangeColdProtectionAdapter
  private let lock = NSLock()

  public static func defaultRootURL(fileManager: FileManager = .default) -> URL {
    let base = fileManager.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? fileManager.temporaryDirectory
    return base.appendingPathComponent("so.onekey.rangedownloader.coldstage", isDirectory: true)
  }

  public init(
    rootURL: URL = RangeColdStageCache.defaultRootURL(),
    config: Config = .default,
    fileManager: FileManager = .default,
    protection: RangeColdProtectionAdapter = DefaultRangeColdProtectionAdapter()
  ) {
    self.rootURL = rootURL
    self.config = config
    self.fileManager = fileManager
    self.protection = protection
  }

  public func precreateDirectoryIfNeeded() {
    lock.lock()
    defer { lock.unlock() }
    _ = try? ensureRootDirectoryLocked()
  }

  /// Fail-closed same-filesystem preflight: returns `true` only when both
  /// `sourceURL` and the existing `destinationParentURL` report equal, non-nil
  /// `.systemNumber` values via `attributesOfFileSystem(forPath:)`.
  private func isSameFileSystemLocked(
    sourceURL: URL,
    destinationParentURL: URL
  ) -> Bool {
    guard let srcAttrs = try? fileManager.attributesOfFileSystem(forPath: sourceURL.path),
          let dstAttrs = try? fileManager.attributesOfFileSystem(forPath: destinationParentURL.path),
          let srcFS = srcAttrs[.systemNumber] as? NSNumber,
          let dstFS = dstAttrs[.systemNumber] as? NSNumber else {
      return false
    }
    return srcFS == dstFS
  }

  /// Validates that `rootURL` already exists as a real directory (not a symlink).
  private func validatedExistingRootDirectoryLocked() -> Bool {
    guard let attrs = try? fileManager.attributesOfItem(atPath: rootURL.path),
          attrs[.type] as? FileAttributeType == .typeDirectory else {
      return false
    }
    return true
  }

  private func ensureRootDirectoryLocked() throws -> Bool {
    if (try? fileManager.attributesOfItem(atPath: rootURL.path)) != nil {
      guard validatedExistingRootDirectoryLocked() else {
        return false
      }
    } else {
      try fileManager.createDirectory(at: rootURL, withIntermediateDirectories: true)
      guard validatedExistingRootDirectoryLocked() else {
        return false
      }
    }
    guard let existing = try protection.currentProtection(at: rootURL) else {
      return false
    }
    let target = RangeColdFileProtection.targetProtection(existing: existing)
    if existing < target {
      try protection.setProtection(target, at: rootURL)
    }
    guard let verified = try protection.currentProtection(at: rootURL),
          verified >= target,
          verified >= .completeUnlessOpen else {
      return false
    }
    return true
  }

  private static func isRecognizedStageFileName(_ name: String) -> Bool {
    // <destDigest64>.<runGroupDigest64>.<segIndex>.<entryDigest64>.seg
    name.range(
      of: "^[a-f0-9]{64}\\.[a-f0-9]{64}\\.[0-9]{1,6}\\.[a-f0-9]{64}\\.seg$",
      options: .regularExpression
    ) != nil
  }

  private struct StageEntry {
    let url: URL
    let size: Int64
    let modifiedAt: Date
  }

  /// Enumerates and sweeps `rootURL`. Returns `nil` if `rootURL` is not a real
  /// directory or enumeration fails, so callers fail closed instead of treating
  /// enumeration failure as an empty cache. Unremovable invalid/expired entries
  /// remain counted toward caps so hard limits cannot be defeated.
  private func sweepLocked(now: Date) -> [StageEntry]? {
    guard validatedExistingRootDirectoryLocked() else {
      return nil
    }
    let entries: [URL]
    do {
      entries = try fileManager.contentsOfDirectory(
        at: rootURL,
        includingPropertiesForKeys: nil,
        options: []
      )
    } catch {
      return nil
    }
    var kept: [StageEntry] = []
    for entryURL in entries {
      let name = entryURL.lastPathComponent
      let attrs = try? fileManager.attributesOfItem(atPath: entryURL.path)
      let isRegular = attrs?[.type] as? FileAttributeType == .typeRegular
      let size = attrs?[.size] as? Int64
      let modifiedAt = attrs?[.modificationDate] as? Date
      let isValid = isRegular
        && Self.isRecognizedStageFileName(name)
        && (size.map { $0 > 0 && $0 <= config.maxSegmentBytes } ?? false)
        && (modifiedAt.map { now.timeIntervalSince($0) < config.ttlSeconds } ?? false)
      if isValid, let size, let modifiedAt {
        kept.append(StageEntry(url: entryURL, size: size, modifiedAt: modifiedAt))
      } else {
        do {
          try fileManager.removeItem(at: entryURL)
        } catch {
          // Unremovable non-regular or unknown-size residue has unknown byte
          // footprint; fail closed so strict total caps cannot be bypassed.
          guard isRegular, let knownSize = size, knownSize >= 0 else {
            return nil
          }
          // Unremovable regular residue stays counted so hard caps hold.
          kept.append(StageEntry(
            url: entryURL,
            size: knownSize,
            modifiedAt: modifiedAt ?? .distantPast
          ))
        }
      }
    }
    return kept
  }

  public func sweep(now: Date = Date()) {
    lock.lock()
    defer { lock.unlock() }
    _ = sweepLocked(now: now)
  }

  /// Moves a verified cold temp file into the private stage cache under Class B
  /// (`completeUnlessOpen`) or stronger existing protection. Upgrades and
  /// verifies protection BEFORE moving (zero Class-D window), verifies again
  /// after move, and fails closed on enumeration/eviction/protection errors.
  @discardableResult
  public func stage(
    tempFileURL: URL,
    descriptor: RangeColdTaskDescriptor,
    now: Date = Date()
  ) -> Bool {
    lock.lock()
    defer { lock.unlock() }

    let expectedSize = descriptor.expectedLength
    guard expectedSize > 0,
          expectedSize <= config.maxSegmentBytes,
          expectedSize <= config.maxTotalBytes,
          config.maxFileCount > 0 else {
      return false
    }

    guard let sourceAttrs = try? fileManager.attributesOfItem(atPath: tempFileURL.path),
          sourceAttrs[.type] as? FileAttributeType == .typeRegular,
          let actualSize = sourceAttrs[.size] as? Int64,
          actualSize == expectedSize else {
      return false
    }

    // Verify/upgrade temp file protection BEFORE moving into the stage cache.
    // Unknown protection or upgrade failure fails closed (OS deletes temp).
    let targetProtection: RangeColdFileProtection
    do {
      guard let existingProtection = try protection.currentProtection(at: tempFileURL) else {
        return false
      }
      targetProtection = RangeColdFileProtection.targetProtection(existing: existingProtection)
      if existingProtection < targetProtection {
        try protection.setProtection(targetProtection, at: tempFileURL)
      }
      guard let preMoveVerified = try protection.currentProtection(at: tempFileURL),
            preMoveVerified >= targetProtection,
            preMoveVerified >= .completeUnlessOpen else {
        return false
      }
    } catch {
      return false
    }

    do {
      guard try ensureRootDirectoryLocked() else { return false }
    } catch {
      return false
    }

    guard isSameFileSystemLocked(sourceURL: tempFileURL, destinationParentURL: rootURL) else {
      return false
    }

    guard var entries = sweepLocked(now: now) else {
      return false
    }

    let destURL = rootURL.appendingPathComponent(descriptor.stageFileName)
    if let existingIdx = entries.firstIndex(where: { $0.url.lastPathComponent == destURL.lastPathComponent }) {
      do {
        try fileManager.removeItem(at: entries[existingIdx].url)
        entries.remove(at: existingIdx)
      } catch {
        return false
      }
    }

    var totalBytes: Int64 = 0
    for entry in entries {
      let (sum, overflow) = totalBytes.addingReportingOverflow(entry.size)
      if overflow {
        return false
      }
      totalBytes = sum
    }
    let fitsTotalBytes = { (current: Int64) -> Bool in
      let (sum, overflow) = current.addingReportingOverflow(expectedSize)
      return !overflow && sum <= self.config.maxTotalBytes
    }
    entries.sort { $0.modifiedAt < $1.modifiedAt }
    var remaining: [StageEntry] = []
    var idx = 0
    while idx < entries.count {
      let currentCount = remaining.count + (entries.count - idx)
      if currentCount < config.maxFileCount && fitsTotalBytes(totalBytes) {
        remaining.append(contentsOf: entries[idx...])
        break
      }
      let candidate = entries[idx]
      idx += 1
      do {
        try fileManager.removeItem(at: candidate.url)
        totalBytes -= candidate.size
      } catch {
        // Keep failed-to-delete entry counted so hard caps are never violated.
        remaining.append(candidate)
      }
    }

    guard remaining.count < config.maxFileCount,
          fitsTotalBytes(totalBytes) else {
      return false
    }

    do {
      if (try? fileManager.attributesOfItem(atPath: destURL.path)) != nil {
        try fileManager.removeItem(at: destURL)
      }
      try fileManager.moveItem(at: tempFileURL, to: destURL)
      guard let postMoveVerified = try protection.currentProtection(at: destURL),
            postMoveVerified >= targetProtection,
            postMoveVerified >= .completeUnlessOpen else {
        try? fileManager.removeItem(at: destURL)
        return false
      }
      try? fileManager.setAttributes([.modificationDate: now], ofItemAtPath: destURL.path)
      return true
    } catch {
      try? fileManager.removeItem(at: destURL)
      return false
    }
  }

  /// Adopts a staged segment into the caller's `.segN` destination using atomic
  /// same-volume `moveItem` only. Re-checks stage protection >= Class B,
  /// refuses to overwrite any existing destination (caller owns safe
  /// validation), and fails closed if same-volume move is impossible. If
  /// post-move protection verification fails, removes the moved destination
  /// file and returns `false`; if that removal also fails, throws so the caller
  /// fails closed and never uses the unsafe destination file.
  @discardableResult
  public func adopt(
    descriptor: RangeColdTaskDescriptor,
    toDestinationPath destPath: String,
    now: Date = Date()
  ) throws -> Bool {
    lock.lock()
    defer { lock.unlock() }

    guard validatedExistingRootDirectoryLocked(),
          sweepLocked(now: now) != nil else {
      return false
    }
    let stageURL = rootURL.appendingPathComponent(descriptor.stageFileName)
    guard let attrs = try? fileManager.attributesOfItem(atPath: stageURL.path),
          attrs[.type] as? FileAttributeType == .typeRegular,
          let size = attrs[.size] as? Int64,
          size == descriptor.expectedLength else {
      try? fileManager.removeItem(at: stageURL)
      return false
    }
    guard let stageProt = try? protection.currentProtection(at: stageURL),
          stageProt >= .completeUnlessOpen else {
      try? fileManager.removeItem(at: stageURL)
      return false
    }

    // Never delete or overwrite an existing destination (including symlinks).
    guard (try? fileManager.attributesOfItem(atPath: destPath)) == nil else {
      return false
    }

    let destURL = URL(fileURLWithPath: destPath)
    let destDir = destURL.deletingLastPathComponent()
    do {
      if !fileManager.fileExists(atPath: destDir.path) {
        try fileManager.createDirectory(at: destDir, withIntermediateDirectories: true)
      }
      guard isSameFileSystemLocked(sourceURL: stageURL, destinationParentURL: destDir) else {
        return false
      }
      try fileManager.moveItem(at: stageURL, to: destURL)
    } catch {
      return false
    }

    let postMoveProt: RangeColdFileProtection?
    do {
      postMoveProt = try protection.currentProtection(at: destURL)
    } catch {
      try fileManager.removeItem(at: destURL)
      return false
    }
    guard let verifiedProt = postMoveProt,
          verifiedProt >= stageProt,
          verifiedProt >= .completeUnlessOpen else {
      try fileManager.removeItem(at: destURL)
      return false
    }
    return true
  }

  public func removeEntry(descriptor: RangeColdTaskDescriptor) {
    lock.lock()
    defer { lock.unlock() }
    guard validatedExistingRootDirectoryLocked() else { return }
    let stageURL = rootURL.appendingPathComponent(descriptor.stageFileName)
    try? fileManager.removeItem(at: stageURL)
  }

  public func invalidate(
    channel: String? = nil,
    taskId: String? = nil,
    destFilePath: String? = nil
  ) {
    lock.lock()
    defer { lock.unlock() }
    guard validatedExistingRootDirectoryLocked() else { return }
    let targetDestDigest = destFilePath.map {
      RangeColdTaskDescriptor.destGroupDigest(forDestFilePath: $0)
    }
    let targetRunDigest: String? = {
      guard let channel, let taskId else { return nil }
      return RangeColdTaskDescriptor.runGroupDigest(channel: channel, taskId: taskId)
    }()
    guard targetDestDigest != nil || targetRunDigest != nil else { return }
    guard let entries = try? fileManager.contentsOfDirectory(
      at: rootURL,
      includingPropertiesForKeys: nil,
      options: []
    ) else {
      return
    }
    for entryURL in entries {
      let name = entryURL.lastPathComponent
      let parts = name.split(separator: ".").map(String.init)
      guard parts.count == 5, parts[4] == "seg" else { continue }
      let matchesDest = targetDestDigest.map { parts[0] == $0 } ?? false
      let matchesRun = targetRunDigest.map { parts[1] == $0 } ?? false
      if matchesDest || matchesRun {
        try? fileManager.removeItem(at: entryURL)
      }
    }
  }
}
