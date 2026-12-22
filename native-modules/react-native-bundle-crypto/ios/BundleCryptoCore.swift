import Foundation
import CommonCrypto
import Gopenpgp
import ReactNativeNativeLogger

// ============================================================================
// BundleCryptoCore (iOS)
//
// P3a refactor: the real GPG/sha256/path-safety/secure-file logic lives here as
// plain, synchronous, throwing static functions returning plain Swift types
// (tuples / [DirHashEntry-like] / Bool / throws). This is the single source of
// truth for the security logic — the Nitro HybridObject (ReactNativeBundleCrypto)
// is a thin shell that calls these functions and assembles the generated Nitro
// Result structs.
//
// This split lets other native code (e.g. the bundle-update downloader) call the
// security core directly and synchronously, without going through a Nitro Promise.
//
// Behavior is IDENTICAL to the previous in-method implementation:
//   - Verification failures always return invalid + reason — never a false pass.
//   - sha256 failureReason taxonomy preserved verbatim
//     (FILE_NOT_FOUND / FILE_DISAPPEARED / IO_<code>).
//
// Single source of truth for the OneKey GPG public key lives here (below).
// This module does NOT expose the public key to JS.
//
// Cleartext form  (verifyGpgCleartext)  <- ReactNativeBundleUpdate.swift
//                                          verifyGPGAndExtractSha256 (CryptoPGP
//                                          verifyCleartext, body JSON -> sha256)
// Detached form   (verifyDetachedAsc)   <- aligned to Android
//                                          ReactNativeAppUpdate.kt
//                                          verifyAscContentAndExtractSha256
//                                          (cleartext-signed SHA256SUMS, first
//                                          hex token). The on-disk SHA256SUMS.asc
//                                          is a PGP CLEARTEXT SIGNED MESSAGE, so
//                                          Gopenpgp verifyCleartext is reused;
//                                          only the body parsing differs.
// ============================================================================

// OneKey GPG public key for signature verification.
// SINGLE AUTHORITATIVE COPY for the bundle-crypto module.
private let GPG_PUBLIC_KEY = """
-----BEGIN PGP PUBLIC KEY BLOCK-----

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
=HlTQ
-----END PGP PUBLIC KEY BLOCK-----
"""

/// Plain, synchronous, throwing security core for the bundle-crypto module.
/// The Nitro HybridObject delegates to these functions.
public enum BundleCryptoCore {

  // Plain value type mirroring the (relativePath, sha256) pair the Nitro layer
  // exposes as `DirHashEntry`. Kept separate so the core has zero Nitro deps.
  // `public` (incl. an explicit public init) so other modules — e.g.
  // react-native-bundle-update — can construct entries to pass into
  // verifyDirAgainstHashes across the module boundary.
  public struct DirHash {
    public let relativePath: String
    public let sha256: String

    public init(relativePath: String, sha256: String) {
      self.relativePath = relativePath
      self.sha256 = sha256
    }
  }

  // MARK: - GPG cleartext (bundle form): body JSON -> sha256
  // Ported verbatim from ReactNativeBundleUpdate.verifyGPGAndExtractSha256.

  private static func isHex64(_ token: String) -> Bool {
    return token.count == 64 && token.unicodeScalars.allSatisfy {
      ($0 >= "0" && $0 <= "9") || ($0 >= "a" && $0 <= "f")
    }
  }

  public static func extractDetachedAscSha256(_ cleartextBody: String, expectedFileName: String?) -> String? {
    let trimmed = cleartextBody.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let expectedFileName = expectedFileName, !expectedFileName.isEmpty else {
      return trimmed
        .split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" })
        .first
        .map { String($0).lowercased() } ?? ""
    }
    let lines = trimmed
      .components(separatedBy: .newlines)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    if lines.isEmpty {
      return ""
    }
    var matchedHashes = Set<String>()
    for line in lines {
      let tokens = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
      if tokens.count >= 2 {
        let rawToken = String(tokens[1])
        let stripped = rawToken.hasPrefix("*") ? String(rawToken.dropFirst()) : rawToken
        let fileName = (stripped as NSString).lastPathComponent
        if fileName == expectedFileName {
          let candidate = String(tokens[0]).lowercased()
          if !isHex64(candidate) {
            return ""
          }
          matchedHashes.insert(candidate)
        }
      }
    }
    if matchedHashes.count == 1, let single = matchedHashes.first {
      return single
    }
    return ""
  }

  private static func hasValidSha256LineWithoutMatchingFile(_ cleartextBody: String, expectedFileName: String?) -> Bool {
    guard let expectedFileName = expectedFileName, !expectedFileName.isEmpty else { return false }
    let lines = cleartextBody
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .components(separatedBy: .newlines)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    var sawValidHashLine = false
    for line in lines {
      let tokens = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
      if !tokens.isEmpty {
        let candidate = String(tokens[0]).lowercased()
        if isHex64(candidate) {
          sawValidHashLine = true
        }
        if tokens.count >= 2 {
          let rawToken = String(tokens[1])
          let stripped = rawToken.hasPrefix("*") ? String(rawToken.dropFirst()) : rawToken
          let fileName = (stripped as NSString).lastPathComponent
          if fileName == expectedFileName {
            return false
          }
        }
      }
    }
    return sawValidHashLine
  }

  public static func verifyGpgCleartext(
    _ signedMessage: String,
    expectedAppVersion: String? = nil,
    expectedBundleVersion: String? = nil,
    expectedAppType: String? = nil,
    expectedFileName: String = "metadata.json"
  ) -> (valid: Bool, sha256: String?, reason: String?) {
    return verifyGpgCleartextWithKey(
      signedMessage,
      expectedAppVersion: expectedAppVersion,
      expectedBundleVersion: expectedBundleVersion,
      expectedAppType: expectedAppType,
      expectedFileName: expectedFileName,
      publicKeyArmored: GPG_PUBLIC_KEY
    )
  }

  internal static func verifyGpgCleartextWithKey(
    _ signedMessage: String,
    expectedAppVersion: String? = nil,
    expectedBundleVersion: String? = nil,
    expectedAppType: String? = nil,
    expectedFileName: String = "metadata.json",
    publicKeyArmored: String
  ) -> (valid: Bool, sha256: String?, reason: String?) {
    // Check if this looks like a PGP signed message
    guard signedMessage.contains("-----BEGIN PGP SIGNED MESSAGE-----") else {
      return (false, nil, "NOT_PGP_SIGNED_MESSAGE")
    }

    // 1. Load public key
    guard let pubKey = CryptoKey(fromArmored: publicKeyArmored) else {
      OneKeyLog.error("BundleCrypto", "Failed to parse GPG public key")
      return (false, nil, "PUBKEY_PARSE_FAILED")
    }

    // 2. Get PGP handle
    guard let pgp = CryptoPGP() else {
      OneKeyLog.error("BundleCrypto", "Failed to create PGPHandle")
      return (false, nil, "PGP_HANDLE_FAILED")
    }

    // 3. Build verify handle: pgp.verify().verificationKey(pubKey).new()
    guard let verifyBuilder = pgp.verify() else {
      OneKeyLog.error("BundleCrypto", "Failed to get verify builder")
      return (false, nil, "VERIFY_BUILDER_FAILED")
    }
    guard let builderWithKey = verifyBuilder.verificationKey(pubKey) else {
      OneKeyLog.error("BundleCrypto", "Failed to set verification key")
      return (false, nil, "VERIFY_KEY_FAILED")
    }

    let verifyHandle: any CryptoPGPVerifyProtocol
    do {
      verifyHandle = try builderWithKey.new()
    } catch {
      OneKeyLog.error("BundleCrypto", "Failed to create verify handle: \(error.localizedDescription)")
      return (false, nil, "VERIFY_HANDLE_FAILED")
    }

    // 4. Verify cleartext
    guard let signatureData = signedMessage.data(using: .utf8) else {
      return (false, nil, "ENCODING_FAILED")
    }

    let cleartextResult: CryptoVerifyCleartextResult
    do {
      cleartextResult = try verifyHandle.verifyCleartext(signatureData)
    } catch {
      OneKeyLog.error("BundleCrypto", "GPG verification error: \(error.localizedDescription)")
      return (false, nil, "VERIFY_ERROR")
    }

    // 5. Check signature error
    do {
      try cleartextResult.signatureError()
    } catch {
      OneKeyLog.error("BundleCrypto", "GPG signature invalid: \(error.localizedDescription)")
      return (false, nil, "SIGNATURE_INVALID")
    }

    // 6. Get cleartext
    guard let cleartextData = cleartextResult.cleartext() else {
      OneKeyLog.error("BundleCrypto", "Failed to extract cleartext from GPG result")
      return (false, nil, "CLEARTEXT_EXTRACT_FAILED")
    }

    guard let text = String(data: cleartextData, encoding: .utf8) else {
      return (false, nil, "CLEARTEXT_DECODE_FAILED")
    }

    // 7. Parse JSON and extract sha256
    guard let jsonData = text.data(using: .utf8),
          let json = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
          let sha256 = json["sha256"] as? String,
          !sha256.isEmpty else {
      OneKeyLog.error("BundleCrypto", "Failed to parse cleartext JSON")
      return (false, nil, "JSON_PARSE_FAILED")
    }

    if expectedFileName.isEmpty || json["fileName"] as? String != expectedFileName {
      OneKeyLog.error("BundleCrypto", "Invalid signed metadata fileName")
      return (false, nil, "INVALID_METADATA_FILENAME")
    }

    if let expectedAppType = expectedAppType, !expectedAppType.isEmpty,
       json["appType"] as? String != expectedAppType {
      OneKeyLog.error("BundleCrypto", "Signed metadata appType mismatch")
      return (false, nil, "METADATA_APPTYPE_MISMATCH")
    }

    if let expectedAppVersion = expectedAppVersion, !expectedAppVersion.isEmpty,
       json["appVersion"] as? String != expectedAppVersion {
      OneKeyLog.error("BundleCrypto", "Signed metadata appVersion mismatch")
      return (false, nil, "METADATA_APPVERSION_MISMATCH")
    }

    if let expectedBundleVersion = expectedBundleVersion, !expectedBundleVersion.isEmpty,
       json["bundleVersion"] as? String != expectedBundleVersion {
      OneKeyLog.error("BundleCrypto", "Signed metadata bundleVersion mismatch")
      return (false, nil, "METADATA_BUNDLEVERSION_MISMATCH")
    }

    OneKeyLog.info("BundleCrypto", "GPG cleartext verification succeeded")
    return (true, sha256, nil)
  }

  // MARK: - Detached ASC (APK form): cleartext-signed SHA256SUMS -> first hex token
  // The SHA256SUMS.asc on disk is a PGP CLEARTEXT SIGNED MESSAGE, so the same
  // Gopenpgp verifyCleartext path is reused; only the body parsing differs
  // (no JSON — the verified body's first whitespace token must be a 64-char
  // lowercase hex sha256).

  public static func verifyDetachedAsc(
    _ ascContent: String,
    expectedFileName: String? = nil
  ) -> (valid: Bool, sha256: String?, reason: String?) {
    guard ascContent.contains("-----BEGIN PGP SIGNED MESSAGE-----") else {
      return (false, nil, "NOT_PGP_SIGNED_MESSAGE")
    }

    guard let pubKey = CryptoKey(fromArmored: GPG_PUBLIC_KEY) else {
      OneKeyLog.error("BundleCrypto", "Failed to parse GPG public key")
      return (false, nil, "PUBKEY_PARSE_FAILED")
    }
    guard let pgp = CryptoPGP() else {
      return (false, nil, "PGP_HANDLE_FAILED")
    }
    guard let verifyBuilder = pgp.verify() else {
      return (false, nil, "VERIFY_BUILDER_FAILED")
    }
    guard let builderWithKey = verifyBuilder.verificationKey(pubKey) else {
      return (false, nil, "VERIFY_KEY_FAILED")
    }
    let verifyHandle: any CryptoPGPVerifyProtocol
    do {
      verifyHandle = try builderWithKey.new()
    } catch {
      return (false, nil, "VERIFY_HANDLE_FAILED")
    }

    guard let signatureData = ascContent.data(using: .utf8) else {
      return (false, nil, "ENCODING_FAILED")
    }

    let cleartextResult: CryptoVerifyCleartextResult
    do {
      cleartextResult = try verifyHandle.verifyCleartext(signatureData)
    } catch {
      OneKeyLog.error("BundleCrypto", "ASC verification error: \(error.localizedDescription)")
      return (false, nil, "VERIFY_ERROR")
    }

    do {
      try cleartextResult.signatureError()
    } catch {
      OneKeyLog.error("BundleCrypto", "ASC signature invalid: \(error.localizedDescription)")
      return (false, nil, "SIGNATURE_INVALID")
    }

    guard let cleartextData = cleartextResult.cleartext(),
          let text = String(data: cleartextData, encoding: .utf8) else {
      return (false, nil, "CLEARTEXT_EXTRACT_FAILED")
    }

    guard let sha256 = extractDetachedAscSha256(text, expectedFileName: expectedFileName) else {
      OneKeyLog.error("BundleCrypto", "ASC signed filename mismatch for expected: \(expectedFileName ?? "")")
      return (false, nil, "FILENAME_MISMATCH")
    }
    guard isHex64(sha256) else {
      if hasValidSha256LineWithoutMatchingFile(text, expectedFileName: expectedFileName) {
        OneKeyLog.error("BundleCrypto", "ASC signed filename mismatch for expected: \(expectedFileName ?? "")")
        return (false, nil, "FILENAME_MISMATCH")
      }
      OneKeyLog.error("BundleCrypto", "ASC body sha256 token invalid")
      return (false, nil, "SHA256_TOKEN_INVALID")
    }

    OneKeyLog.info("BundleCrypto", "ASC detached verification succeeded")
    return (true, sha256, nil)
  }

  // MARK: - sha256 (CommonCrypto streaming) — ported from calculateSHA256
  // + lastSHA256FailureReason. failureReason taxonomy preserved verbatim
  // (FILE_NOT_FOUND / FILE_DISAPPEARED / IO_<code>).

  private static let hashReadChunkSize = 65536
  private static let hashMinChunkSize = 4096
  private static let hexDigits: [UInt8] = Array("0123456789abcdef".utf8)

  private static func encodeHexLowercase(_ bytes: [UInt8]) -> String {
    var out = [UInt8]()
    out.reserveCapacity(bytes.count * 2)
    for b in bytes {
      out.append(hexDigits[Int(b >> 4)])
      out.append(hexDigits[Int(b & 0x0f)])
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func hashChunkSizeForDescriptor(_ fd: Int32) -> Int {
    var st = stat()
    if fstat(fd, &st) == 0 && st.st_size > 0 {
      let size = Int(min(st.st_size, Int64(hashReadChunkSize)))
      return max(hashMinChunkSize, size)
    }
    return hashReadChunkSize
  }

  private static func streamFileSHA256(fd: Int32) -> (sha256: String?, errnoCode: Int32?) {
    var context = CC_SHA256_CTX()
    CC_SHA256_Init(&context)
    let bufSize = hashChunkSizeForDescriptor(fd)
    var buffer = [UInt8](repeating: 0, count: bufSize)
    var readError: Int32?
    buffer.withUnsafeMutableBytes { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      while true {
        let n = Darwin.read(fd, base, bufSize)
        if n > 0 {
          CC_SHA256_Update(&context, base, CC_LONG(n))
        } else if n == 0 {
          break
        } else {
          let err = errno
          if err == EINTR { continue }
          readError = err
          break
        }
      }
    }
    if let err = readError {
      return (nil, err)
    }
    var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    CC_SHA256_Final(&hash, &context)
    return (Self.encodeHexLowercase(hash), nil)
  }

  public static func sha256OfData(_ data: Data) -> String {
    var context = CC_SHA256_CTX()
    CC_SHA256_Init(&context)
    data.withUnsafeBytes { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      var offset = 0
      let total = rawBuf.count
      while offset < total {
        let chunk = min(total - offset, Int(CC_LONG.max))
        CC_SHA256_Update(&context, base.advanced(by: offset), CC_LONG(chunk))
        offset += chunk
      }
    }
    var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    CC_SHA256_Final(&hash, &context)
    return Self.encodeHexLowercase(hash)
  }

  public static func sha256OfFile(_ filePath: String) -> (sha256: String?, failureReason: String?) {
    let fm = FileManager.default
    if !fm.fileExists(atPath: filePath) {
      OneKeyLog.error("BundleCrypto", "sha256OfFile: file not found: \(filePath)")
      return (nil, "FILE_NOT_FOUND")
    }
    guard let fileHandle = FileHandle(forReadingAtPath: filePath) else {
      OneKeyLog.error("BundleCrypto", "sha256OfFile: open failed (file disappeared between stat and open): \(filePath)")
      return (nil, "FILE_DISAPPEARED")
    }
    defer { fileHandle.closeFile() }

    let (hex, errCode) = Self.streamFileSHA256(fd: fileHandle.fileDescriptor)
    if let err = errCode {
      // Keep failure tag low-cardinality (`IO_<code>`); full detail logged locally.
      OneKeyLog.error("BundleCrypto", "sha256OfFile: read failed: POSIX \(err)")
      return (nil, "IO_\(err)")
    }
    return (hex, nil)
  }

  // MARK: - Constant-time hex compare — ported from String.secureCompare.

  public static func secureEqualHex(_ a: String, _ b: String) -> Bool {
    return secureCompare(a, b)
  }

  private static func secureCompare(_ a: String, _ b: String) -> Bool {
    let lhs = Array(a.utf8)
    let rhs = Array(b.utf8)
    guard lhs.count == rhs.count else { return false }
    var result: UInt8 = 0
    for i in 0..<lhs.count {
      result |= lhs[i] ^ rhs[i]
    }
    return result == 0
  }

  /// Synchronous sha256 used internally by dir hashing — returns nil on any
  /// failure (used where only the hex/nil distinction matters).
  private static func calculateSHA256Sync(_ filePath: String) -> String? {
    let fm = FileManager.default
    guard fm.fileExists(atPath: filePath),
          let fileHandle = FileHandle(forReadingAtPath: filePath) else { return nil }
    defer { fileHandle.closeFile() }
    let (hex, errCode) = Self.streamFileSHA256(fd: fileHandle.fileDescriptor)
    return errCode == nil ? hex : nil
  }

  // MARK: - Per-entry directory hash verification — ported from
  // validateAllFilesInDir. Caller passes the expected relativePath -> sha256
  // entries (the JS layer derives these from verified metadata). Verifies every
  // on-disk file matches AND every expected entry exists (completeness).

  public static func verifyDirAgainstHashes(dirPath: String, entries: [DirHash]) -> Bool {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: dirPath, isDirectory: &isDir), isDir.boolValue else {
      OneKeyLog.error("BundleCrypto", "[bundle-verify] dir not found: \(dirPath)")
      return false
    }
    let resolvedDir = (dirPath as NSString).resolvingSymlinksInPath
    let resolvedPrefix = resolvedDir == "/" ? "/" : resolvedDir + "/"

    var expected: [String: String] = [:]
    for entry in entries {
      guard !entry.relativePath.isEmpty,
            !(entry.relativePath as NSString).isAbsolutePath else { return false }
      let resolvedFile = ((resolvedPrefix + entry.relativePath) as NSString).resolvingSymlinksInPath
      guard resolvedFile.hasPrefix(resolvedPrefix), expected[entry.relativePath] == nil else { return false }
      expected[entry.relativePath] = entry.sha256
    }

    guard let enumerator = fm.enumerator(atPath: resolvedDir) else { return false }
    while let relativePath = enumerator.nextObject() as? String {
      let fullPath = (resolvedDir as NSString).appendingPathComponent(relativePath)
      let type = enumerator.fileAttributes?[.type] as? FileAttributeType
      if type == .typeDirectory { continue }
      guard type == .typeRegular else {
        OneKeyLog.error("BundleCrypto", "[bundle-verify] Expected a regular file: \(relativePath)")
        return false
      }
      let expectedSHA256 = expected[relativePath]
      if expectedSHA256 == nil && isUnlistedControlFile(relativePath) { continue }
      guard let expectedSHA256 else {
        OneKeyLog.error("BundleCrypto", "[bundle-verify] File on disk not found in metadata: \(relativePath)")
        return false
      }
      guard let actualSHA256 = Self.calculateSHA256Sync(fullPath) else {
        OneKeyLog.error("BundleCrypto", "[bundle-verify] Failed to calculate SHA256 for file: \(relativePath)")
        return false
      }
      guard Self.secureCompare(expectedSHA256, actualSHA256) else {
        OneKeyLog.error("BundleCrypto", "[bundle-verify] SHA256 mismatch for \(relativePath)")
        return false
      }
      expected.removeValue(forKey: relativePath)
    }

    if let missing = expected.keys.first {
      OneKeyLog.error("BundleCrypto", "[bundle-verify] File listed in metadata but not verified: \(missing)")
      return false
    }
    return true
  }

  private static func isUnlistedControlFile(_ relativePath: String) -> Bool {
    relativePath == "metadata.json" || (relativePath as NSString).lastPathComponent == ".DS_Store"
  }

  public static func hashDir(_ dirPath: String) throws -> [DirHash] {
    let resolvedDir = (dirPath as NSString).resolvingSymlinksInPath
    var results: [DirHash] = []
    guard let enumerator = FileManager.default.enumerator(atPath: resolvedDir) else { return [] }
    while let relativePath = enumerator.nextObject() as? String {
      let type = enumerator.fileAttributes?[.type] as? FileAttributeType
      if type == .typeDirectory { continue }
      let fullPath = (resolvedDir as NSString).appendingPathComponent(relativePath)
      guard type == .typeRegular else {
        OneKeyLog.error("BundleCrypto", "hashDir: expected a regular file at \(relativePath)")
        throw NSError(domain: "BundleCrypto", code: -1, userInfo: [NSLocalizedDescriptionKey: "HASH_FAILED"])
      }
      if isUnlistedControlFile(relativePath) { continue }
      guard let sha256 = Self.calculateSHA256Sync(fullPath) else {
        OneKeyLog.error("BundleCrypto", "hashDir: failed to hash \(relativePath)")
        throw NSError(domain: "BundleCrypto", code: -1, userInfo: [NSLocalizedDescriptionKey: "HASH_FAILED"])
      }
      results.append(DirHash(relativePath: relativePath, sha256: sha256))
    }
    return results
  }

  // MARK: - Symlink / path-traversal guard — ported from
  // validateExtractedPathSafety.

  public static func validateExtractedPathSafety(_ destination: String) -> Bool {
    let fm = FileManager.default
    guard let destAttrs = try? fm.attributesOfItem(atPath: destination) else {
      OneKeyLog.error("BundleCrypto", "validateExtractedPathSafety: failed to stat destination: \(destination)")
      return false
    }
    let destType = destAttrs[.type] as? FileAttributeType
    if destType == .typeSymbolicLink {
      OneKeyLog.error("BundleCrypto", "Symlink detected at extracted bundle root: \(destination)")
      return false
    }
    guard destType == .typeDirectory else {
      OneKeyLog.error("BundleCrypto", "Extracted bundle root is not a directory: \(destination)")
      return false
    }
    let resolvedDestination = (destination as NSString).resolvingSymlinksInPath

    guard let enumerator = fm.enumerator(atPath: destination) else {
      OneKeyLog.error("BundleCrypto", "validateExtractedPathSafety: failed to enumerate destination: \(destination)")
      return false
    }
    while let file = enumerator.nextObject() as? String {
      let fullPath = (destination as NSString).appendingPathComponent(file)
      guard let attrs = try? fm.attributesOfItem(atPath: fullPath) else {
        OneKeyLog.error("BundleCrypto", "validateExtractedPathSafety: failed to stat entry: \(file)")
        return false
      }
      let fileType = attrs[.type] as? FileAttributeType
      if fileType == .typeSymbolicLink {
        OneKeyLog.error("BundleCrypto", "Symlink detected in extracted bundle: \(file)")
        return false
      }
      if fileType != .typeRegular && fileType != .typeDirectory {
        OneKeyLog.error("BundleCrypto", "Unsupported entry type in extracted bundle: \(file)")
        return false
      }
      let resolvedPath = (fullPath as NSString).resolvingSymlinksInPath
      // Require a path-separator boundary (or exact match) so a sibling dir like
      // "/Bundles/v1-evil" cannot pass the "/Bundles/v1" prefix check. Mirrors
      // the tight Android canonicalPath check.
      if resolvedPath != resolvedDestination && !resolvedPath.hasPrefix(resolvedDestination + "/") {
        OneKeyLog.error("BundleCrypto", "Path traversal detected in extracted bundle: \(file)")
        return false
      }
    }
    return true
  }

  // MARK: - Safe file verbs — atomic write / safe rename / version-dir listing.
  // Consolidates the FileManager write/move/enumerate patterns scattered through
  // ReactNativeBundleUpdate (writeSignatureFile atomic write, downloadBundle
  // remove-then-move, listLocalBundles contentsOfDirectory) into explicit APIs.

  public static func atomicWriteFile(filePath: String, contentUtf8: String) throws {
    let dir = (filePath as NSString).deletingLastPathComponent
    let fm = FileManager.default
    if !fm.fileExists(atPath: dir) {
      try fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
    }
    // Foundation's atomically:true writes to a temp file then renames into place.
    try contentUtf8.write(toFile: filePath, atomically: true, encoding: .utf8)
  }

  public static func safeRename(fromPath: String, toPath: String) throws {
    let fm = FileManager.default
    let destDir = (toPath as NSString).deletingLastPathComponent
    if !fm.fileExists(atPath: destDir) {
      try fm.createDirectory(atPath: destDir, withIntermediateDirectories: true)
    }
    // Same pattern as downloadBundle: remove existing target, then move.
    if fm.fileExists(atPath: toPath) {
      try fm.removeItem(atPath: toPath)
    }
    try fm.moveItem(at: URL(fileURLWithPath: fromPath), to: URL(fileURLWithPath: toPath))
  }

  public static func listVersionDirs(_ parentDir: String) -> [String] {
    let fm = FileManager.default
    guard let contents = try? fm.contentsOfDirectory(atPath: parentDir) else {
      return []
    }
    var results: [String] = []
    for name in contents {
      let fullPath = (parentDir as NSString).appendingPathComponent(name)
      var isDir: ObjCBool = false
      guard fm.fileExists(atPath: fullPath, isDirectory: &isDir), isDir.boolValue else { continue }
      results.append(name)
    }
    return results
  }
}
