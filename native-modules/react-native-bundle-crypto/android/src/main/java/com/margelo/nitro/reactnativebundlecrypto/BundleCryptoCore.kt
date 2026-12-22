package com.margelo.nitro.reactnativebundlecrypto

import com.margelo.nitro.nativelogger.OneKeyLog
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.lang.ref.SoftReference
import java.security.MessageDigest
import org.bouncycastle.bcpg.HashAlgorithmTags
import org.bouncycastle.bcpg.PublicKeyAlgorithmTags
import org.bouncycastle.bcpg.SignatureSubpacketTags
import org.bouncycastle.bcpg.sig.KeyFlags
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.openpgp.PGPPublicKey
import org.bouncycastle.openpgp.PGPPublicKeyRing
import org.bouncycastle.openpgp.PGPPublicKeyRingCollection
import org.bouncycastle.openpgp.PGPSignature
import org.bouncycastle.openpgp.PGPSignatureList
import org.bouncycastle.openpgp.PGPUtil
import org.bouncycastle.openpgp.jcajce.JcaPGPObjectFactory
import org.bouncycastle.openpgp.operator.jcajce.JcaKeyFingerprintCalculator
import org.bouncycastle.openpgp.operator.jcajce.JcaPGPContentVerifierBuilderProvider
import org.json.JSONObject

// ============================================================================
// BundleCryptoCore (Android)
//
// P3a refactor: the real BouncyCastle GPG cleartext verify, detached ASC verify,
// java MessageDigest sha256 (with failureReason taxonomy), per-entry dir hashing,
// constant-time compare, symlink/traversal guard, and safe file ops now live
// here as plain functions returning plain Kotlin types (data class / Boolean /
// List). This is the single source of truth for the security logic — the Nitro
// HybridObject (ReactNativeBundleCrypto) is a thin shell that calls these and
// assembles the generated Nitro Result structs.
//
// This split lets other native code (e.g. the bundle-update downloader) call the
// security core directly and synchronously, without going through a Nitro Promise.
//
// Behavior is IDENTICAL to the previous in-method implementation:
//   - Verification failures always return invalid + reason — never a false pass.
//   - sha256 failureReason taxonomy preserved verbatim (FILE_NOT_FOUND /
//     FILE_DISAPPEARED / FILE_TRUNCATED / PERMISSION_DENIED / OOM / IO_<class> /
//     UNEXPECTED_<class>).
//
// Single source of truth for the OneKey GPG public key + BouncyCastle provider
// lives here. This module does NOT expose the public key to JS.
//
// Cleartext form (verifyGpgCleartext) <- ReactNativeBundleUpdate.kt
//                                        verifyGPGAndExtractSha256
//                                        (body JSON -> sha256)
// Detached form  (verifyDetachedAsc)  <- ReactNativeAppUpdate.kt
//                                        verifyAscContentAndExtractSha256
//                                        (cleartext-signed SHA256SUMS, first
//                                        hex token)
// Both forms are PGP CLEARTEXT SIGNED MESSAGEs; they share the same manual
// BouncyCastle cleartext parsing and differ only in body extraction.
// ============================================================================

// OneKey GPG public key for signature verification.
// SINGLE AUTHORITATIVE COPY for the bundle-crypto module.
private const val GPG_PUBLIC_KEY = """-----BEGIN PGP PUBLIC KEY BLOCK-----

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
=HlTQ
-----END PGP PUBLIC KEY BLOCK-----"""

/**
 * Plain security core for the bundle-crypto module. The Nitro HybridObject
 * delegates to these functions. Functions return plain Kotlin types and throw
 * on hard failures; verification helpers always fail safe (invalid + reason).
 */
object BundleCryptoCore {

  // Single BouncyCastle provider instance for this module (mirrors source).
  private val bcProvider = BouncyCastleProvider()

  // Plain value type mirroring the (relativePath, sha256) pair the Nitro layer
  // exposes as `DirHashEntry`. Kept separate so the core has zero Nitro deps.
  data class DirHash(val relativePath: String, val sha256: String)

  // Plain result of a GPG/ASC cleartext verification.
  data class VerifyResult(val valid: Boolean, val sha256: String?, val reason: String?)

  // Plain result of a sha256 computation (sha256 xor failureReason).
  data class Sha256ResultData(val sha256: String?, val failureReason: String?)

  // MARK: - GPG cleartext (bundle form): body JSON -> sha256
  // Ported verbatim from ReactNativeBundleUpdate.verifyGPGAndExtractSha256.

  private fun parseMetadataJsonFields(jsonText: String): Map<String, String> {
    val json = JSONObject(jsonText)
    val result = mutableMapOf<String, String>()
    val keys = json.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      val raw = json.opt(key)
      if (raw is String && raw.isNotEmpty()) {
        result[key] = raw
      }
    }
    return result
  }

  private fun isHex64(token: String): Boolean {
    return token.length == 64 && token.all { it in '0'..'9' || it in 'a'..'f' }
  }

  internal fun extractDetachedAscSha256(cleartextBody: String, expectedFileName: String?): String? {
    val trimmed = cleartextBody.trim()
    if (expectedFileName.isNullOrEmpty()) {
      return trimmed.split("\\s+".toRegex()).firstOrNull()?.lowercase() ?: ""
    }
    val nonEmptyLines = trimmed.lines().map { it.trim() }.filter { it.isNotEmpty() }
    if (nonEmptyLines.isEmpty()) {
      return ""
    }
    val matchedHashes = mutableSetOf<String>()
    for (line in nonEmptyLines) {
      val tokens = line.split("\\s+".toRegex())
      if (tokens.size >= 2) {
        val rawName = tokens[1].removePrefix("*")
        val fileName = File(rawName).name
        if (fileName == expectedFileName) {
          val candidate = tokens[0].lowercase()
          if (!isHex64(candidate)) {
            return ""
          }
          matchedHashes.add(candidate)
        }
      }
    }
    if (matchedHashes.size == 1) {
      return matchedHashes.single()
    }
    return ""
  }

  private fun hasValidSha256LineWithoutMatchingFile(cleartextBody: String, expectedFileName: String?): Boolean {
    if (expectedFileName.isNullOrEmpty()) return false
    val nonEmptyLines = cleartextBody.trim().lines().map { it.trim() }.filter { it.isNotEmpty() }
    var sawValidHashLine = false
    for (line in nonEmptyLines) {
      val tokens = line.split("\\s+".toRegex())
      if (tokens.isNotEmpty()) {
        val candidate = tokens[0].lowercase()
        if (isHex64(candidate)) {
          sawValidHashLine = true
        }
        if (tokens.size >= 2) {
          val fileName = File(tokens[1].removePrefix("*")).name
          if (fileName == expectedFileName) {
            return false
          }
        }
      }
    }
    return sawValidHashLine
  }

  private fun isSigningCapableAlgorithm(algorithm: Int): Boolean {
    return algorithm != PublicKeyAlgorithmTags.RSA_ENCRYPT &&
      algorithm != PublicKeyAlgorithmTags.ELGAMAL_ENCRYPT &&
      algorithm != PublicKeyAlgorithmTags.ECDH
  }

  private fun isKeyExpiredAt(key: PGPPublicKey, timeMs: Long): Boolean {
    val validSeconds = key.validSeconds
    if (validSeconds <= 0L) return false
    val creationMs = key.creationTime?.time ?: return true
    val expiresMs = try {
      Math.addExact(creationMs, Math.multiplyExact(validSeconds, 1000L))
    } catch (_: ArithmeticException) {
      return false
    }
    return timeMs > expiresMs
  }

  private fun isSignatureExpiredAt(sig: PGPSignature, timeMs: Long): Boolean {
    val expirationSeconds = sig.hashedSubPackets?.signatureExpirationTime ?: 0L
    if (expirationSeconds <= 0L) return false
    val creationMs = sig.creationTime?.time ?: return true
    val expiresMs = try {
      Math.addExact(creationMs, Math.multiplyExact(expirationSeconds, 1000L))
    } catch (_: ArithmeticException) {
      return false
    }
    return timeMs > expiresMs
  }

  private fun isKeyRevoked(key: PGPPublicKey, masterKey: PGPPublicKey): Boolean {
    if (key.hasRevocation()) return true
    val revType = if (key.isMasterKey) PGPSignature.KEY_REVOCATION else PGPSignature.SUBKEY_REVOCATION
    val sigs = key.getSignaturesOfType(revType)
    while (sigs.hasNext()) {
      val sig = sigs.next() ?: continue
      if (sig.keyID == masterKey.keyID) {
        return true
      }
    }
    return false
  }

  private fun keyCanSign(keyRing: PGPPublicKeyRing, publicKey: PGPPublicKey, nowMs: Long): Boolean {
    if (!isSigningCapableAlgorithm(publicKey.algorithm)) return false
    val masterKey = keyRing.publicKey ?: return false
    if (publicKey.isMasterKey) {
      var latestCert: PGPSignature? = null
      val sigs = publicKey.signatures
      while (sigs.hasNext()) {
        val sig = sigs.next() ?: continue
        if (sig.keyID != masterKey.keyID) continue
        val type = sig.signatureType
        if (type != PGPSignature.DEFAULT_CERTIFICATION &&
            type != PGPSignature.NO_CERTIFICATION &&
            type != PGPSignature.CASUAL_CERTIFICATION &&
            type != PGPSignature.POSITIVE_CERTIFICATION &&
            type != PGPSignature.DIRECT_KEY) {
          continue
        }
        val created = sig.creationTime?.time ?: continue
        val prevCreated = latestCert?.creationTime?.time ?: Long.MIN_VALUE
        if (created >= prevCreated) {
          latestCert = sig
        }
      }
      val cert = latestCert ?: return true
      val hashed = cert.hashedSubPackets ?: return true
      if (!hashed.hasSubpacket(SignatureSubpacketTags.KEY_FLAGS)) {
        return true
      }
      return (hashed.keyFlags and KeyFlags.SIGN_DATA) != 0
    } else {
      // Subkeys must have a valid, non-expired SUBKEY_BINDING signature from the master key
      // explicitly granting KeyFlags.SIGN_DATA.
      var latestBinding: PGPSignature? = null
      val bindingSigs = publicKey.getSignaturesOfType(PGPSignature.SUBKEY_BINDING)
      while (bindingSigs.hasNext()) {
        val sig = bindingSigs.next() ?: continue
        if (sig.keyID != masterKey.keyID) continue
        val created = sig.creationTime?.time ?: continue
        val prevCreated = latestBinding?.creationTime?.time ?: Long.MIN_VALUE
        if (created >= prevCreated) {
          latestBinding = sig
        }
      }
      val binding = latestBinding ?: return false
      if (isSignatureExpiredAt(binding, nowMs)) return false
      val verifiedBinding = try {
        binding.init(JcaPGPContentVerifierBuilderProvider().setProvider(bcProvider), masterKey)
        binding.verifyCertification(masterKey, publicKey)
      } catch (_: Exception) {
        false
      }
      if (!verifiedBinding) return false
      val hashed = binding.hashedSubPackets ?: return false
      if (!hashed.hasSubpacket(SignatureSubpacketTags.KEY_FLAGS)) return false
      return (hashed.keyFlags and KeyFlags.SIGN_DATA) != 0
    }
  }

  private fun validateSigningKeyAndSignature(
    keyRing: PGPPublicKeyRing,
    publicKey: PGPPublicKey,
    sig: PGPSignature,
    nowMs: Long,
  ): String? {
    val masterKey = keyRing.publicKey ?: return "PUBKEY_NOT_FOUND"
    if (isKeyRevoked(masterKey, masterKey) || isKeyRevoked(publicKey, masterKey)) {
      return "KEY_REVOKED"
    }
    val sigTimeMs = sig.creationTime?.time ?: return "SIGNATURE_INVALID"
    if (isKeyExpiredAt(masterKey, nowMs) || isKeyExpiredAt(publicKey, nowMs) ||
        isKeyExpiredAt(masterKey, sigTimeMs) || isKeyExpiredAt(publicKey, sigTimeMs)) {
      return "KEY_EXPIRED"
    }
    if (isSignatureExpiredAt(sig, nowMs)) {
      return "SIGNATURE_EXPIRED"
    }
    if (!keyCanSign(keyRing, publicKey, nowMs)) {
      return "KEY_CANNOT_SIGN"
    }
    return null
  }

  private fun verifyCleartextSignature(
    sig: PGPSignature,
    publicKey: PGPPublicKey,
    canonicalCleartext: String,
  ): Boolean {
    if (sig.signatureType != PGPSignature.CANONICAL_TEXT_DOCUMENT) return false
    if (sig.hashAlgorithm != HashAlgorithmTags.SHA256 &&
        sig.hashAlgorithm != HashAlgorithmTags.SHA384 &&
        sig.hashAlgorithm != HashAlgorithmTags.SHA512) return false

    sig.init(JcaPGPContentVerifierBuilderProvider().setProvider(bcProvider), publicKey)
    val dataToVerify = canonicalCleartext.toByteArray(Charsets.UTF_8)
    sig.update(dataToVerify)
    return sig.verify()
  }

  private data class VerifiedCleartextPayload(
    val canonicalCleartext: String?,
    val failureReason: String?,
  )

  private fun verifyAndExtractCanonicalCleartext(
    signedMessage: String,
    publicKeyArmored: String,
    nowMs: Long,
  ): VerifiedCleartextPayload {
    if (!signedMessage.contains("-----BEGIN PGP SIGNED MESSAGE-----")) {
      return VerifiedCleartextPayload(null, "NOT_PGP_SIGNED_MESSAGE")
    }

    val pubKeyStream = PGPUtil.getDecoderStream(publicKeyArmored.byteInputStream())
    val pgpPubKeyRingCollection = PGPPublicKeyRingCollection(pubKeyStream, JcaKeyFingerprintCalculator())

    val lines = signedMessage.lines()
    val framed = frameCleartext(lines)
      ?: return VerifiedCleartextPayload(null, "INVALID_FORMAT")
    val canonicalCleartext = canonicalizeCleartext(framed.body)

    val sigInputStream = PGPUtil.getDecoderStream(framed.signatureBlock.byteInputStream())
    val sigFactory = JcaPGPObjectFactory(sigInputStream)
    val signatureList = sigFactory.nextObject()
    if (signatureList !is PGPSignatureList || signatureList.isEmpty) {
      return VerifiedCleartextPayload(null, "NO_SIGNATURE")
    }
    if (sigFactory.nextObject() != null) {
      return VerifiedCleartextPayload(null, "INVALID_FORMAT")
    }

    val pgpSignature = signatureList[0]
    val keyId = pgpSignature.keyID
    val keyRing = pgpPubKeyRingCollection.getPublicKeyRing(keyId)
    val publicKey = keyRing?.getPublicKey(keyId)
    if (keyRing == null || publicKey == null) {
      OneKeyLog.error("BundleCrypto", "Public key not found for keyId: ${java.lang.Long.toHexString(keyId)}")
      return VerifiedCleartextPayload(null, "PUBKEY_NOT_FOUND")
    }

    val policyError = validateSigningKeyAndSignature(keyRing, publicKey, pgpSignature, nowMs)
    if (policyError != null) {
      OneKeyLog.error("BundleCrypto", "PGP key/signature policy rejected: $policyError")
      return VerifiedCleartextPayload(null, policyError)
    }

    if (!verifyCleartextSignature(pgpSignature, publicKey, canonicalCleartext)) {
      OneKeyLog.error("BundleCrypto", "GPG signature verification failed")
      return VerifiedCleartextPayload(null, "SIGNATURE_INVALID")
    }

    return VerifiedCleartextPayload(canonicalCleartext, null)
  }

  @JvmOverloads
  fun verifyGpgCleartext(
    signedMessage: String,
    expectedAppVersion: String? = null,
    expectedBundleVersion: String? = null,
    expectedAppType: String? = null,
    expectedFileName: String = "metadata.json",
  ): VerifyResult = verifyGpgCleartextWithKey(
    signedMessage = signedMessage,
    expectedAppVersion = expectedAppVersion,
    expectedBundleVersion = expectedBundleVersion,
    expectedAppType = expectedAppType,
    expectedFileName = expectedFileName,
    publicKeyArmored = GPG_PUBLIC_KEY,
  )

  internal fun verifyGpgCleartextWithKey(
    signedMessage: String,
    expectedAppVersion: String? = null,
    expectedBundleVersion: String? = null,
    expectedAppType: String? = null,
    expectedFileName: String = "metadata.json",
    publicKeyArmored: String,
    nowMs: Long = System.currentTimeMillis(),
  ): VerifyResult {
    if (!signedMessage.contains("-----BEGIN PGP SIGNED MESSAGE-----")) {
      return VerifyResult(false, null, "NOT_PGP_SIGNED_MESSAGE")
    }

    return try {
      val verified = verifyAndExtractCanonicalCleartext(signedMessage, publicKeyArmored, nowMs)
      val canonicalCleartext = verified.canonicalCleartext
      if (canonicalCleartext == null) {
        return VerifyResult(false, null, verified.failureReason ?: "SIGNATURE_INVALID")
      }

      // Signature verified, parse the verified canonicalized/dash-unescaped cleartext JSON.
      val fields = parseMetadataJsonFields(canonicalCleartext.trim())
      val sha256 = fields["sha256"].orEmpty()
      if (sha256.isEmpty()) {
        OneKeyLog.error("BundleCrypto", "No sha256 field in signed cleartext JSON")
        return VerifyResult(false, null, "NO_SHA256_FIELD")
      }

      val signedFileName = fields["fileName"].orEmpty()
      if (expectedFileName.isEmpty() || signedFileName != expectedFileName) {
        OneKeyLog.error("BundleCrypto", "Invalid signed metadata fileName: $signedFileName (expected=$expectedFileName)")
        return VerifyResult(false, null, "INVALID_METADATA_FILENAME")
      }

      val signedAppType = fields["appType"].orEmpty()
      if (!expectedAppType.isNullOrEmpty() && signedAppType != expectedAppType) {
        OneKeyLog.error("BundleCrypto", "Signed metadata appType mismatch: expected=$expectedAppType, actual=$signedAppType")
        return VerifyResult(false, null, "METADATA_APPTYPE_MISMATCH")
      }

      val signedAppVersion = fields["appVersion"].orEmpty()
      if (!expectedAppVersion.isNullOrEmpty() && signedAppVersion != expectedAppVersion) {
        OneKeyLog.error("BundleCrypto", "Signed metadata appVersion mismatch: expected=$expectedAppVersion, actual=$signedAppVersion")
        return VerifyResult(false, null, "METADATA_APPVERSION_MISMATCH")
      }

      val signedBundleVersion = fields["bundleVersion"].orEmpty()
      if (!expectedBundleVersion.isNullOrEmpty() && signedBundleVersion != expectedBundleVersion) {
        OneKeyLog.error("BundleCrypto", "Signed metadata bundleVersion mismatch: expected=$expectedBundleVersion, actual=$signedBundleVersion")
        return VerifyResult(false, null, "METADATA_BUNDLEVERSION_MISMATCH")
      }

      OneKeyLog.info("BundleCrypto", "GPG cleartext verification succeeded")
      VerifyResult(true, sha256, null)
    } catch (e: Exception) {
      OneKeyLog.error("BundleCrypto", "GPG verification error: ${e.javaClass.simpleName}: ${e.message}")
      VerifyResult(false, null, "ERROR_${e.javaClass.simpleName}")
    }
  }

  // MARK: - Detached ASC (APK form): cleartext-signed SHA256SUMS -> first hex token
  // Ported verbatim from ReactNativeAppUpdate.verifyAscContentAndExtractSha256.
  // The on-disk SHA256SUMS.asc is itself a PGP CLEARTEXT SIGNED MESSAGE; the
  // only difference from verifyGpgCleartext is the body parsing (no JSON — first
  // whitespace token must be a 64-char lowercase hex sha256).

  @JvmOverloads
  fun verifyDetachedAsc(
    ascContent: String,
    expectedFileName: String? = null,
  ): VerifyResult {
    if (!ascContent.contains("-----BEGIN PGP SIGNED MESSAGE-----")) {
      return VerifyResult(false, null, "NOT_PGP_SIGNED_MESSAGE")
    }

    return try {
      val verified = verifyAndExtractCanonicalCleartext(ascContent, GPG_PUBLIC_KEY, System.currentTimeMillis())
      val canonicalCleartext = verified.canonicalCleartext
      if (canonicalCleartext == null) {
        return VerifyResult(false, null, verified.failureReason ?: "SIGNATURE_INVALID")
      }

      // Extract SHA256 from verified canonicalized cleartext.
      val sha256 = extractDetachedAscSha256(canonicalCleartext, expectedFileName)
        ?: return VerifyResult(false, null, "FILENAME_MISMATCH")
      if (!isHex64(sha256)) {
        if (hasValidSha256LineWithoutMatchingFile(canonicalCleartext, expectedFileName)) {
          return VerifyResult(false, null, "FILENAME_MISMATCH")
        }
        return VerifyResult(false, null, "SHA256_TOKEN_INVALID")
      }

      OneKeyLog.info("BundleCrypto", "ASC detached verification succeeded")
      VerifyResult(true, sha256, null)
    } catch (e: Exception) {
      OneKeyLog.error("BundleCrypto", "ASC verification error: ${e.javaClass.simpleName}: ${e.message}")
      VerifyResult(false, null, "ERROR_${e.javaClass.simpleName}")
    }
  }

  // MARK: - PGP cleartext framing + canonicalization (RFC 4880 §7.1)
  // Shared by verifyGpgCleartext and verifyDetachedAsc so both forms parse and
  // canonicalize identically.

  private data class FramedCleartext(val body: String, val signatureBlock: String)

  // Frame a PGP CLEARTEXT SIGNED MESSAGE per RFC 4880 §7: a header section
  // (one-or-more "Key: value" lines such as Hash:) terminated by the FIRST blank
  // line, then the cleartext body, then the ASCII-armored signature block.
  // Rejects leading/trailing non-blank garbage outside the armor and duplicate
  // armor delimiters. Returns null if the message is not well-formed.
  private fun frameCleartext(lines: List<String>): FramedCleartext? {
    val msgStartIdx = lines.indexOfFirst { it == "-----BEGIN PGP SIGNED MESSAGE-----" }
    val sigStartIdx = lines.indexOfFirst { it == "-----BEGIN PGP SIGNATURE-----" }
    val sigEndIdx = lines.indexOfFirst { it == "-----END PGP SIGNATURE-----" }
    if (msgStartIdx < 0 || sigStartIdx < 0 || sigEndIdx < 0) return null
    if (sigStartIdx <= msgStartIdx || sigEndIdx <= sigStartIdx) return null

    // Reject any non-blank garbage before the armor header or after the armor footer.
    for (i in 0 until msgStartIdx) {
      if (lines[i].isNotBlank()) return null
    }
    for (i in (sigEndIdx + 1) until lines.size) {
      if (lines[i].isNotBlank()) return null
    }

    // Reject duplicate armor boundary lines anywhere in the message.
    if (lines.lastIndexOf("-----BEGIN PGP SIGNED MESSAGE-----") != msgStartIdx) return null
    if (lines.lastIndexOf("-----BEGIN PGP SIGNATURE-----") != sigStartIdx) return null
    if (lines.lastIndexOf("-----END PGP SIGNATURE-----") != sigEndIdx) return null

    // Header lines run from just after the BEGIN line until the first blank line;
    // the body starts immediately after that blank line. If there is no blank
    // line before the signature, the format is invalid.
    var blankIdx = -1
    for (i in (msgStartIdx + 1) until sigStartIdx) {
      if (lines[i].isEmpty()) { blankIdx = i; break }
    }
    if (blankIdx < 0) return null

    val bodyStartIdx = blankIdx + 1
    val bodyLines = lines.subList(bodyStartIdx, sigStartIdx)
    val body = bodyLines.joinToString("\r\n")
    val signatureBlock = lines.subList(sigStartIdx, sigEndIdx + 1).joinToString("\n")
    return FramedCleartext(body, signatureBlock)
  }

  // Canonicalize cleartext for signature verification per RFC 4880 §7.1, matching
  // iOS Gopenpgp:
  //   - dash-unescape: a line beginning with "- " has that prefix removed;
  //   - trailing whitespace is stripped from each line;
  //   - lines are rejoined with CRLF.
  // Fail-safe: a stricter canonicalization can only reject otherwise-valid
  // signatures, never accept an invalid one.
  private fun canonicalizeCleartext(body: String): String {
    return body.lines().joinToString("\r\n") { line ->
      val unescaped = if (line.startsWith("- ")) line.substring(2) else line
      unescaped.trimEnd(' ', '\t')
    }
  }

  // MARK: - sha256 (java MessageDigest streaming) — ported from calculateSHA256.
  // failureReason taxonomy preserved verbatim (FILE_NOT_FOUND / FILE_DISAPPEARED
  // / FILE_TRUNCATED / PERMISSION_DENIED / OOM / IO_<class> / UNEXPECTED_<class>).

  fun sha256OfBytes(bytes: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256")
    return bytesToHex(digest.digest(bytes))
  }

  fun sha256OfFile(filePath: String): Sha256ResultData {
    return calculateSHA256(filePath)
  }

  private const val HASH_READ_BUFFER_SIZE = 65536
  private val HEX_CHARS = "0123456789abcdef".toCharArray()
  private val hashBufferPool = ThreadLocal<SoftReference<ByteArray>>()

  private fun acquireHashBuffer(): ByteArray {
    val cached = hashBufferPool.get()?.get()
    if (cached != null) return cached
    val created = ByteArray(HASH_READ_BUFFER_SIZE)
    hashBufferPool.set(SoftReference(created))
    return created
  }

  private fun calculateSHA256(filePath: String): Sha256ResultData {
    val file = File(filePath)
    if (!file.exists()) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: file not found: $filePath")
      return Sha256ResultData(null, "FILE_NOT_FOUND")
    }
    return try {
      val digest = MessageDigest.getInstance("SHA-256")
      val buffer = acquireHashBuffer()
      FileInputStream(filePath).use { fis ->
        var count: Int
        while (fis.read(buffer).also { count = it } > 0) {
          digest.update(buffer, 0, count)
        }
      }
      Sha256ResultData(bytesToHex(digest.digest()), null)
    } catch (e: java.io.FileNotFoundException) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: file disappeared during read: ${e.message}")
      Sha256ResultData(null, "FILE_DISAPPEARED")
    } catch (e: java.io.EOFException) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: truncated file: ${e.message}")
      Sha256ResultData(null, "FILE_TRUNCATED")
    } catch (e: SecurityException) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: permission denied: ${e.message}")
      Sha256ResultData(null, "PERMISSION_DENIED")
    } catch (e: OutOfMemoryError) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: OutOfMemoryError on ${file.length()} bytes")
      Sha256ResultData(null, "OOM")
    } catch (e: java.io.IOException) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: ${e.javaClass.simpleName}: ${e.message}")
      Sha256ResultData(null, "IO_${e.javaClass.simpleName}")
    } catch (e: Exception) {
      OneKeyLog.error("BundleCrypto", "calculateSHA256: ${e.javaClass.simpleName}: ${e.message}")
      Sha256ResultData(null, "UNEXPECTED_${e.javaClass.simpleName}")
    }
  }

  private fun bytesToHex(bytes: ByteArray): String {
    val chars = CharArray(bytes.size * 2)
    var i = 0
    for (b in bytes) {
      val v = b.toInt() and 0xFF
      chars[i++] = HEX_CHARS[v ushr 4]
      chars[i++] = HEX_CHARS[v and 0x0F]
    }
    return String(chars)
  }

  // MARK: - Constant-time hex compare — ported from secureCompare.

  fun secureEqualHex(a: String, b: String): Boolean {
    return secureCompare(a, b)
  }

  private fun secureCompare(a: String, b: String): Boolean {
    val aBytes = a.toByteArray(Charsets.UTF_8)
    val bBytes = b.toByteArray(Charsets.UTF_8)
    if (aBytes.size != bBytes.size) return false
    var result = 0
    for (i in aBytes.indices) {
      result = result or (aBytes[i].toInt() xor bBytes[i].toInt())
    }
    return result == 0
  }

  // MARK: - Per-entry directory hash verification — ported from
  // validateAllFilesInDir / validateFilesRecursive. Caller passes the expected
  // relativePath -> sha256 entries (JS derives these from verified metadata).
  // Verifies every on-disk file matches AND every expected entry exists.

  @JvmOverloads
  fun verifyDirAgainstHashes(
    dirPath: String,
    entries: List<DirHash>,
    fileSystem: BundleFileSystem = AndroidBundleFileSystem,
  ): Boolean {
    val dir = File(dirPath)
    if (!dir.exists() || !dir.isDirectory) {
      OneKeyLog.error("BundleCrypto", "[bundle-verify] dir not found: $dirPath")
      return false
    }
    val canonicalDir = try { dir.canonicalFile } catch (_: IOException) { return false }
    val rootPrefix = canonicalDir.path.trimEnd(File.separatorChar) + File.separator
    val remaining = HashMap<String, String>()
    for (entry in entries) {
      if (entry.relativePath.isEmpty() || File(entry.relativePath).isAbsolute) return false
      val resolvedFile = try { File(dir, entry.relativePath).canonicalPath } catch (_: IOException) { return false }
      if (resolvedFile == rootPrefix || !resolvedFile.startsWith(rootPrefix)) return false
      if (remaining.put(entry.relativePath, entry.sha256) != null) return false
    }

    return try {
      verifyBundleDirectory(
        directory = canonicalDir,
        metadata = remaining,
        fileSystem = fileSystem,
        verifyHash = { file, expected ->
          calculateSHA256(file.absolutePath).sha256?.let { secureCompare(expected, it) } ?: false
        },
        logError = { OneKeyLog.error("BundleCrypto", "[bundle-verify] $it") },
      )
    } catch (error: IOException) {
      OneKeyLog.error("BundleCrypto", "[bundle-verify] filesystem read failed: ${error.javaClass.simpleName}")
      false
    }
  }

  // MARK: - Hash every regular payload file. Throws if the walk or a hash fails.

  @JvmOverloads
  fun hashDir(dirPath: String, fileSystem: BundleFileSystem = AndroidBundleFileSystem): List<DirHash> {
    val dir = File(dirPath)
    if (!dir.exists() || !dir.isDirectory) return emptyList()
    val results = ArrayList<DirHash>()
    val hashed = walkRegularBundleFiles(dir, "", fileSystem) { file, relativePath ->
      if (!isUnlistedBundleControlFile(file, relativePath)) {
        val sha256 = calculateSHA256(file.absolutePath).sha256
          ?: throw Exception("HASH_FAILED:$relativePath")
        results.add(DirHash(relativePath, sha256))
      }
      true
    }
    if (!hashed) throw Exception("HASH_DIRECTORY_WALK_FAILED")
    return results
  }

  // MARK: - Extracted directory and path safety

  @JvmOverloads
  fun validateExtractedPathSafety(
    destination: String,
    fileSystem: BundleFileSystem = AndroidBundleFileSystem,
  ): Boolean {
    val destDir = File(destination)
    return try {
      val destStat = fileSystem.lstat(destDir) ?: return false
      if (destStat.type == BundleFileType.SYMLINK) {
        OneKeyLog.error("BundleCrypto", "Symlink detected at extracted bundle root: $destination")
        return false
      }
      if (destStat.type != BundleFileType.DIRECTORY) {
        OneKeyLog.error("BundleCrypto", "Extracted bundle root is not a directory: $destination")
        return false
      }
      val rootPrefix = destDir.canonicalPath.trimEnd(File.separatorChar) + File.separator
      validatePathSafetyRecursive(destDir, rootPrefix, fileSystem)
    } catch (_: IOException) {
      false
    }
  }

  private fun validatePathSafetyRecursive(dir: File, rootPrefix: String, fileSystem: BundleFileSystem): Boolean {
    val files = dir.listFiles() ?: return false
    for (file in files) {
      val type = fileSystem.lstat(file)?.type ?: return false
      if (type == BundleFileType.SYMLINK) {
        OneKeyLog.error("BundleCrypto", "Symlink detected in extracted bundle: ${file.name}")
        return false
      }
      if (type != BundleFileType.REGULAR && type != BundleFileType.DIRECTORY) {
        OneKeyLog.error("BundleCrypto", "Unsupported entry type in extracted bundle: ${file.name}")
        return false
      }
      if (!file.canonicalPath.startsWith(rootPrefix)) {
        OneKeyLog.error("BundleCrypto", "Path traversal detected in extracted bundle: ${file.name}")
        return false
      }
      if (type == BundleFileType.DIRECTORY && !validatePathSafetyRecursive(file, rootPrefix, fileSystem)) return false
    }
    return true
  }

  // MARK: - Safe file verbs — atomic write / safe rename / version-dir listing.

  @JvmOverloads
  fun atomicWriteFile(
    filePath: String,
    contentUtf8: String,
    fileSystem: BundleFileSystem = AndroidBundleFileSystem,
  ) {
    val target = File(filePath).absoluteFile
    val parent = target.parentFile ?: throw IOException("atomicWriteFile: target has no parent")
    parent.mkdirs()
    // Write to a temp file in the same directory, then atomically rename.
    val tmp = File.createTempFile("bundle-crypto-", ".tmp", parent)
    try {
      FileOutputStream(tmp).use { stream ->
        stream.write(contentUtf8.toByteArray(Charsets.UTF_8))
        stream.fd.sync()
      }
      fileSystem.rename(tmp, target)
    } finally {
      tmp.delete()
    }
  }

  private fun deleteWithoutFollowingLinks(entry: File, fileSystem: BundleFileSystem): Boolean {
    val rootStat = try { fileSystem.lstat(entry) } catch (_: IOException) { return false }
    if (rootStat == null) return true
    val pending = ArrayDeque<Pair<File, Boolean>>()
    pending.addLast(entry to false)
    var allDeleted = true
    while (pending.isNotEmpty()) {
      val (file, visited) = pending.removeLast()
      val stat = try { fileSystem.lstat(file) } catch (_: IOException) { return false }
      if (stat == null) continue
      if (!visited && stat.type == BundleFileType.DIRECTORY) {
        val children = file.listFiles() ?: return false
        pending.addLast(file to true)
        for (child in children) pending.addLast(child to false)
      } else {
        if (!file.delete() && try { fileSystem.lstat(file) != null } catch (_: IOException) { true }) {
          allDeleted = false
        }
      }
    }
    return allDeleted && try { fileSystem.lstat(entry) == null } catch (_: IOException) { false }
  }

  @JvmOverloads
  fun safeRename(
    fromPath: String,
    toPath: String,
    fileSystem: BundleFileSystem = AndroidBundleFileSystem,
  ) {
    val from = File(fromPath)
    val to = File(toPath)
    to.parentFile?.mkdirs()
    // A replacement directory may already contain an uninstalled bundle.
    // Remove without following symlinks (including dangling symlinks).
    val existing = try { fileSystem.lstat(to) } catch (e: IOException) {
      throw IOException("safeRename: failed to stat existing target: $toPath", e)
    }
    if (existing != null && !deleteWithoutFollowingLinks(to, fileSystem)) {
      throw IOException("safeRename: failed to remove existing target: $toPath")
    }
    fileSystem.rename(from, to)
  }

  fun listVersionDirs(parentDir: String): List<String> {
    val dir = File(parentDir)
    val children = dir.listFiles() ?: return emptyList()
    return children.filter { it.isDirectory }.map { it.name }
  }
}
