package com.margelo.nitro.reactnativebundlecrypto

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.util.Date
import org.bouncycastle.bcpg.ArmoredOutputStream
import org.bouncycastle.bcpg.HashAlgorithmTags
import org.bouncycastle.bcpg.PublicKeyAlgorithmTags
import org.bouncycastle.bcpg.sig.KeyFlags
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.openpgp.PGPKeyPair
import org.bouncycastle.openpgp.PGPKeyRingGenerator
import org.bouncycastle.openpgp.PGPPublicKey
import org.bouncycastle.openpgp.PGPSignature
import org.bouncycastle.openpgp.PGPSignatureGenerator
import org.bouncycastle.openpgp.PGPSignatureSubpacketGenerator
import org.bouncycastle.openpgp.operator.jcajce.JcaPGPContentSignerBuilder
import org.bouncycastle.openpgp.operator.jcajce.JcaPGPDigestCalculatorProviderBuilder
import org.bouncycastle.openpgp.operator.jcajce.JcaPGPKeyPair
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BundleCryptoCoreTest {
  @get:Rule val temporaryFolder = TemporaryFolder()

  private val expectedSignedHash = "2ada9c871104fc40649fa3de67a7d8e33faadc18e9abd587e8bb85be0a003eba"

  // Existing release-key test vector, also used by BundleUpdate.testVerification.
  private val signedMetadata = """-----BEGIN PGP SIGNED MESSAGE-----
Hash: SHA256

{
  "fileName": "metadata.json",
  "sha256": "2ada9c871104fc40649fa3de67a7d8e33faadc18e9abd587e8bb85be0a003eba",
  "size": 158590,
  "generatedAt": "2025-09-19T07:49:13.000Z"
}
-----BEGIN PGP SIGNATURE-----

iQJCBAEBCAAsFiEE62iuVE8f3YzSZGJPs2mmepC/OHsFAmjNJ1IOHGRldkBvbmVr
ZXkuc28ACgkQs2mmepC/OHs6Rw/9FKHl5aNsE7V0IsFf/l+h16BYKFwVsL69alMk
CFLna8oUn0+tyECF6wKBKw5pHo5YR27o2pJfYbAER6dygDF6WTZ1lZdf5QcBMjGA
LCeXC0hzUBzSSOH4bKBTa3fHp//HdSV1F2OnkymbXqYN7WXvuQPLZ0nV6aU88hCk
HgFifcvkXAnWKoosUtj0Bban/YBRyvmQ5C2akxUPEkr4Yck1QXwzJeNRd7wMXHjH
JFK6lJcuABiB8wpJDXJkFzKs29pvHIK2B2vdOjU2rQzKOUwaKHofDi5C4+JitT2b
2pSeYP3PAxXYw6XDOmKTOiC7fPnfLjtcPjNYNFCezVKZT6LKvZW9obnW8Q9LNJ4W
okMPgHObkabv3OqUaTA9QNVfI/X9nvggzlPnaKDUrDWTf7n3vlrdexugkLtV/tJA
uguPlI5hY7Ue5OW7ckWP46hfmq1+UaIdeUY7dEO+rPZDz6KcArpaRwBiLPBhneIr
/X3KuMzS272YbPbavgCZGN9xJR5kZsEQE5HhPCbr6Nf0qDnh+X8mg0tAB/U6F+ZE
o90sJL1ssIaYvST+VWVaGRr4V5nMDcgHzWSF9Q/wm22zxe4alDaBdvOlUseW0iaM
n2DMz6gqk326W6SFynYtvuiXo7wG4Cmn3SuIU8xfv9rJqunpZGYchMd7nZektmEJ
91Js0rQ=
=A/Ii
-----END PGP SIGNATURE-----"""

  @Test
  fun directoryVerificationPreservesFilesystemErrorsUntilCryptoBoundary() {
    val bundle = temporaryFolder.newFolder()
    val child = File(bundle, "payload")
    child.writeText("fixture")
    val failure = BundleFileSystemException(IOException("read failed"))
    for (failingPath in listOf(bundle.canonicalFile, child.canonicalFile)) {
      val fileSystem = object : BundleFileSystem by JvmBundleFileSystem {
        override fun lstat(file: File): BundleFileStat? {
          if (file == failingPath) throw failure
          return JvmBundleFileSystem.lstat(file)
        }
      }
      assertSame(failure, assertThrows(BundleFileSystemException::class.java) {
        verifyBundleDirectory(bundle.canonicalFile, emptyMap(), fileSystem, { _, _ -> true }, {})
      })
      assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, emptyList(), fileSystem))
    }
  }

  @Test
  fun signedMetadataAcceptsReleaseKeyAndRejectsChangedBodyAndUnsignedInput() {
    val verified = BundleCryptoCore.verifyGpgCleartext(signedMetadata)
    assertTrue(verified.valid)
    assertEquals(expectedSignedHash, verified.sha256)
    assertNull(verified.reason)

    val missingBinding = BundleCryptoCore.verifyGpgCleartext(
      signedMetadata, expectedAppVersion = "5.12.0"
    )
    assertFalse(missingBinding.valid)
    assertNull(missingBinding.sha256)
    assertEquals("METADATA_APPVERSION_MISMATCH", missingBinding.reason)
    assertEquals(
      "METADATA_APPTYPE_MISMATCH",
      BundleCryptoCore.verifyGpgCleartext(signedMetadata, expectedAppType = "mobile").reason
    )
    assertEquals(
      "METADATA_BUNDLEVERSION_MISMATCH",
      BundleCryptoCore.verifyGpgCleartext(signedMetadata, expectedBundleVersion = "20250919").reason
    )

    val tampered = signedMetadata.replace("158590", "158591")
    val rejected = BundleCryptoCore.verifyGpgCleartext(tampered)
    assertFalse(rejected.valid)
    assertNull(rejected.sha256)
    assertEquals("SIGNATURE_INVALID", rejected.reason)

    val unsigned = BundleCryptoCore.verifyGpgCleartext("{\"sha256\":\"$expectedSignedHash\"}")
    assertFalse(unsigned.valid)
    assertNull(unsigned.sha256)
    assertEquals("NOT_PGP_SIGNED_MESSAGE", unsigned.reason)
  }

  @Test
  fun expectedFileNameValidationForDiffManifest() {
    val rejectedMismatch = BundleCryptoCore.verifyGpgCleartext(
      signedMetadata,
      expectedFileName = "diff-manifest.json",
    )
    assertFalse(rejectedMismatch.valid)
    assertNull(rejectedMismatch.sha256)
    assertEquals("INVALID_METADATA_FILENAME", rejectedMismatch.reason)

    val testPublicKey = """-----BEGIN PGP PUBLIC KEY BLOCK-----

mQENBGr9TcEBCADqhPZEGynHy8F6Zs0n/ayUQZgTTocdnZupAbatptQDf4ajCYNk
AmE44GUZhaoUaRepBDlrEr4aEjkcfL1Zx9iGoRu1jbiEBSJnZAdhN8wMQZsG7usG
ydg/H9XparEPyHq6aqYu5Eq5OIJ99Vbe5sY0fEYVnBJHQSRpuH09B/RZYj+Up3aj
Vs84InZGAlpRABsjW6cKDGxI4qqxd6lcuPzzqKZBp0NqeEzIE/I24GbGA4BJTd8S
9gaJXB9Totuxy/uv+4+NLcAG4BDrQz0H0KXMrU9UmSUl4ZWp/iA13aHoZdoEsdv2
aA8HQ3yb5qHElwEAvRapspzYL8MFZm2ak3NHABEBAAG0HlRlc3QgU2lnbmVyIDx0
ZXN0QGV4YW1wbGUuY29tPokBUgQTAQgAPBYhBJtb/2ZyaVZpVQloADBHSIn7JD1z
BQJq/U3BAxsvBAULCQgHAgIiAgYVCgkICwIEFgIDAQIeBwIXgAAKCRAwR0iJ+yQ9
c2xACADEewfGtSOEtSkNCx1r23tfx2iBmAPy5sd0cuIszgg4qlbF01pU9OXJM9/d
slQd+DGFbE2fKSnO0Zu1K84pRULcDCKETf0uXEYYH/K+t4k4PSFnyq3bA5DOHX7w
xPq8jV/4CNcKwpQ40mhmv85q46mJO4ll/NQEN4ZFQliJswyZodfpjzVKz695usOp
W0FD+Sgy2x6iauNrxBtm7ILNWWFCRW9J7+Y7Uc/RMNRpj9BuHk/xkh2QQt9twd95
r2i2Fzn8IuFa2budqTzwea87p9VQdYnzmthHGt6Xzety4frFUBThwix85VIpoROj
DCy0Hhtw6dfpxwWXGeFERjK0xCbs
=ITXe
-----END PGP PUBLIC KEY BLOCK-----"""

    val signedDiffManifest = """-----BEGIN PGP SIGNED MESSAGE-----
Hash: SHA256

{
  "fileName": "diff-manifest.json",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "appType": "ios",
  "appVersion": "6.8.0",
  "bundleVersion": "20260101"
}
-----BEGIN PGP SIGNATURE-----

iQEzBAEBCAAdFiEEm1v/ZnJpVmlVCWgAMEdIifskPXMFAmr9TcIACgkQMEdIifsk
PXML3Af/VKdIMeq/vP6i5dfv8SpjQcDwuNlYuQD9pFGqXtG2AADSmufv/9ojc3LZ
QvGzd8Q9EVl+l1AfKSLTV/3kgsVUsEQP+iJCQVXN4OCZvrfEQiXX9VxMM2Rkevmu
XaIoQlURsGOBuLyTZS4ECm/iFUaEp8s0ajCKUNAHcKiXBzwgqYThGF+FM3ahbIb0
5u5IvfVdRnxHBPf9Nd+lH6EFnzIvKHuDMyIR7J9PAfuMnt0AZ1dZ8bHpj6A5yDIu
2/vYjpGvHnqMzobhznsEEty5yLxP57SatrF0FXgRe6hM41MNQlLDKY1QiHn9Sqsg
XHxbRRW2slQi8HEQtq1BY3MPmO0G9Q==
=vF1w
-----END PGP SIGNATURE-----"""

    val acceptedDiff = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedDiffManifest,
      expectedAppVersion = "6.8.0",
      expectedBundleVersion = "20260101",
      expectedAppType = "ios",
      expectedFileName = "diff-manifest.json",
      publicKeyArmored = testPublicKey,
    )
    assertTrue(acceptedDiff.valid)
    assertEquals("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", acceptedDiff.sha256)
    assertNull(acceptedDiff.reason)

    val rejectedDefault = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedDiffManifest,
      expectedAppVersion = "6.8.0",
      expectedBundleVersion = "20260101",
      expectedAppType = "ios",
      publicKeyArmored = testPublicKey,
    )
    assertFalse(rejectedDefault.valid)
    assertNull(rejectedDefault.sha256)
    assertEquals("INVALID_METADATA_FILENAME", rejectedDefault.reason)
  }

  @Test
  fun validSignatureWithWrongAscBodyIsRejectedAfterVerification() {
    val result = BundleCryptoCore.verifyDetachedAsc(signedMetadata, "OneKey.apk")
    assertFalse(result.valid)
    assertNull(result.sha256)
    assertEquals("SHA256_TOKEN_INVALID", result.reason)

    assertEquals(expectedSignedHash, BundleCryptoCore.extractDetachedAscSha256(expectedSignedHash, null))
    assertEquals("", BundleCryptoCore.extractDetachedAscSha256(expectedSignedHash, "OneKey.apk"))
    assertEquals(
      expectedSignedHash,
      BundleCryptoCore.extractDetachedAscSha256("$expectedSignedHash  *OneKey.apk", "OneKey.apk")
    )
    assertEquals(
      "",
      BundleCryptoCore.extractDetachedAscSha256("$expectedSignedHash  *Other.apk", "OneKey.apk")
    )
  }

  @Test
  fun directoryHashesRejectChangedMissingAndUnlistedFiles() {
    val bundle = temporaryFolder.newFolder("bundle")
    val nested = File(bundle, "nested/bundle").apply { mkdirs() }
    val file = File(nested, "index.js").apply { writeText("abc") }
    File(bundle, "metadata.json").writeText("ignored")

    val hashes = BundleCryptoCore.hashDir(bundle.absolutePath, JvmBundleFileSystem)
    assertEquals(1, hashes.size)
    assertEquals("nested/bundle/index.js", hashes.single().relativePath)
    assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", hashes.single().sha256)
    assertTrue(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))

    file.writeText("changed")
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))
    file.delete()
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))

    file.writeText("abc")
    File(bundle, "evil-metadata.json").writeText("unlisted")
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))
  }

  @Test
  fun directoryHashesOnlyExemptUnlistedRootMetadataAndFinderFiles() {
    val bundle = temporaryFolder.newFolder("metadata")
    val nested = File(bundle, "assets").apply { mkdirs() }
    val nestedMetadata = File(nested, "metadata.json").apply { writeText("asset manifest") }
    File(bundle, "metadata.json").writeText("bundle manifest")
    val finderFile = File(nested, ".DS_Store").apply { writeText("finder metadata") }

    val hashes = BundleCryptoCore.hashDir(bundle.absolutePath, JvmBundleFileSystem)
    assertEquals("assets/metadata.json", hashes.single().relativePath)
    assertTrue(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, emptyList(), JvmBundleFileSystem))
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(
      bundle.absolutePath,
      hashes + BundleCryptoCore.DirHash("assets", "0".repeat(64)),
      JvmBundleFileSystem,
    ))
    val finderHash = requireNotNull(BundleCryptoCore.sha256OfFile(finderFile.absolutePath).sha256)
    val manifest = hashes + BundleCryptoCore.DirHash("assets/.DS_Store", finderHash)
    assertTrue(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, manifest, JvmBundleFileSystem))
    finderFile.writeText("tampered")
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, manifest, JvmBundleFileSystem))
    nestedMetadata.writeText("tampered")
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))
    nestedMetadata.delete()
    nestedMetadata.mkdir()
    assertFalse(BundleCryptoCore.verifyDirAgainstHashes(bundle.absolutePath, hashes, JvmBundleFileSystem))
  }

  @Test
  fun directoryHashesRejectExpectedPathsOutsideBundle() {
    val root = temporaryFolder.newFolder("root")
    val bundle = File(root, "bundle").apply { mkdirs() }
    val outside = File(root, "outside.txt").apply { writeText("outside") }
    val wrongHash = "0".repeat(64)

    assertFalse(
      BundleCryptoCore.verifyDirAgainstHashes(
        bundle.absolutePath,
        listOf(BundleCryptoCore.DirHash("../outside.txt", wrongHash)),
        JvmBundleFileSystem,
      )
    )
    assertFalse(
      BundleCryptoCore.verifyDirAgainstHashes(
        bundle.absolutePath,
        listOf(BundleCryptoCore.DirHash(outside.absolutePath, wrongHash)),
        JvmBundleFileSystem,
      )
    )
    Files.createSymbolicLink(File(bundle, "link.txt").toPath(), outside.toPath())
    assertFalse(
      BundleCryptoCore.verifyDirAgainstHashes(
        bundle.absolutePath,
        listOf(BundleCryptoCore.DirHash("link.txt", wrongHash)),
        JvmBundleFileSystem,
      )
    )
    assertFalse(
      BundleCryptoCore.verifyDirAgainstHashes(
        bundle.absolutePath,
        listOf(BundleCryptoCore.DirHash("", wrongHash)),
        JvmBundleFileSystem,
      )
    )
  }

  @Test
  fun atomicWriteReplacesTargetAndSafeRenamePromotesDirectory() {
    val root = temporaryFolder.newFolder("file-operations")
    val staging = File(root, "staging").apply { mkdir() }
    val metadata = File(staging, "metadata.json").apply { writeText("original") }
    BundleCryptoCore.atomicWriteFile(metadata.absolutePath, "replacement", JvmBundleFileSystem)
    assertEquals("replacement", metadata.readText())
    assertEquals(listOf("metadata.json"), staging.listFiles().orEmpty().map { it.name })

    val destination = File(root, "destination").apply { mkdir() }
    File(destination, "old").writeText("old content")
    BundleCryptoCore.safeRename(staging.absolutePath, destination.absolutePath, JvmBundleFileSystem)
    assertFalse(staging.exists())
    assertFalse(File(destination, "old").exists())
    assertEquals("replacement", File(destination, "metadata.json").readText())
  }

  @Test
  fun extractedPathSafetyRejectsSymlinks() {
    val bundle = temporaryFolder.newFolder("extracted")
    val outside = temporaryFolder.newFile("outside.txt").apply { writeText("outside") }
    File(bundle, "index.js").writeText("inside")
    assertTrue(BundleCryptoCore.validateExtractedPathSafety(bundle.absolutePath, JvmBundleFileSystem))

    Files.createSymbolicLink(File(bundle, "escape").toPath(), outside.toPath())
    assertFalse(BundleCryptoCore.validateExtractedPathSafety(bundle.absolutePath, JvmBundleFileSystem))
  }

  @Test
  fun sha256OfFileMatchesKnownVectorsAndMultiChunkFiles() {
    val emptyFile = temporaryFolder.newFile("empty.bin")
    assertEquals(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      BundleCryptoCore.sha256OfFile(emptyFile.absolutePath).sha256,
    )

    val abcFile = temporaryFolder.newFile("abc.txt").apply { writeText("abc") }
    assertEquals(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      BundleCryptoCore.sha256OfFile(abcFile.absolutePath).sha256,
    )

    // Multi-chunk (> 64 KiB) binary payload exercising buffer reuse & hex lookup table (incl. 0x00..0x0f nibbles)
    val largeFile = temporaryFolder.newFile("large.bin")
    val payload = ByteArray(150_000) { idx -> ((idx * 17 + 3) and 0xFF).toByte() }
    largeFile.writeBytes(payload)
    val expected = java.security.MessageDigest.getInstance("SHA-256")
      .digest(payload)
      .joinToString("") { "%02x".format(it) }
    val actual = BundleCryptoCore.sha256OfFile(largeFile.absolutePath)
    assertNull(actual.failureReason)
    assertEquals(expected, actual.sha256)
    assertEquals(expected, BundleCryptoCore.sha256OfBytes(payload))
  }

  @Test
  fun extractedPathSafetyFailsClosedOnMissingNonDirSymlinkRootAndUnreadableDir() {
    val missing = File(temporaryFolder.root, "does-not-exist")
    assertFalse(BundleCryptoCore.validateExtractedPathSafety(missing.absolutePath, JvmBundleFileSystem))

    val regularFile = temporaryFolder.newFile("plain.txt").apply { writeText("hi") }
    assertFalse(BundleCryptoCore.validateExtractedPathSafety(regularFile.absolutePath, JvmBundleFileSystem))

    val validDir = temporaryFolder.newFolder("valid-bundle")
    File(validDir, "index.js").writeText("ok")
    val symlinkRoot = File(temporaryFolder.root, "bundle-symlink")
    Files.createSymbolicLink(symlinkRoot.toPath(), validDir.toPath())
    assertFalse(BundleCryptoCore.validateExtractedPathSafety(symlinkRoot.absolutePath, JvmBundleFileSystem))

    val danglingRoot = File(temporaryFolder.root, "dangling-symlink")
    Files.createSymbolicLink(danglingRoot.toPath(), File(temporaryFolder.root, "absent").toPath())
    assertFalse(BundleCryptoCore.validateExtractedPathSafety(danglingRoot.absolutePath, JvmBundleFileSystem))

    // Unreadable directory: listFiles() returns null -> must fail closed (false).
    val unreadableDir = temporaryFolder.newFolder("unreadable-bundle")
    File(unreadableDir, "secret.js").writeText("data")
    if (unreadableDir.setReadable(false, false)) {
      try {
        if (unreadableDir.listFiles() == null) {
          assertFalse(BundleCryptoCore.validateExtractedPathSafety(unreadableDir.absolutePath, JvmBundleFileSystem))
        }
      } finally {
        unreadableDir.setReadable(true, false)
      }
    }
  }

  @Test
  fun safeRenameDoesNotFollowSymlinksWhenReplacingTarget() {
    val root = temporaryFolder.newFolder("safe-rename-symlinks")
    val outsideDir = File(root, "outside").apply { mkdir() }
    val outsideFile = File(outsideDir, "precious.txt").apply { writeText("do-not-delete") }

    // 1. Target itself is a symlink to an outside directory.
    val staging1 = File(root, "staging1").apply { mkdir() }
    File(staging1, "metadata.json").writeText("new-1")
    val targetSymlink = File(root, "target-symlink")
    Files.createSymbolicLink(targetSymlink.toPath(), outsideDir.toPath())
    BundleCryptoCore.safeRename(staging1.absolutePath, targetSymlink.absolutePath, JvmBundleFileSystem)
    assertTrue(outsideFile.exists())
    assertEquals("do-not-delete", outsideFile.readText())
    assertEquals("new-1", File(targetSymlink, "metadata.json").readText())

    // 2. Target is a directory containing a nested symlink to outsideDir.
    val staging2 = File(root, "staging2").apply { mkdir() }
    File(staging2, "metadata.json").writeText("new-2")
    val targetDir = File(root, "target-dir").apply { mkdir() }
    Files.createSymbolicLink(File(targetDir, "escape").toPath(), outsideDir.toPath())
    BundleCryptoCore.safeRename(staging2.absolutePath, targetDir.absolutePath, JvmBundleFileSystem)
    assertTrue(outsideFile.exists())
    assertEquals("do-not-delete", outsideFile.readText())
    assertEquals("new-2", File(targetDir, "metadata.json").readText())

    // 3. Target is a dangling symlink.
    val staging3 = File(root, "staging3").apply { mkdir() }
    File(staging3, "metadata.json").writeText("new-3")
    val danglingTarget = File(root, "dangling-target")
    Files.createSymbolicLink(danglingTarget.toPath(), File(root, "missing-target").toPath())
    BundleCryptoCore.safeRename(staging3.absolutePath, danglingTarget.absolutePath, JvmBundleFileSystem)
    assertEquals("new-3", File(danglingTarget, "metadata.json").readText())
  }

  private fun generateRsaKeyPair(createdAt: Date): PGPKeyPair {
    val kpg = KeyPairGenerator.getInstance("RSA", BouncyCastleProvider())
    kpg.initialize(2048, SecureRandom())
    return JcaPGPKeyPair(PublicKeyAlgorithmTags.RSA_GENERAL, kpg.generateKeyPair(), createdAt)
  }

  private fun armorPublicKeyRing(pubRingBytes: ByteArray): String {
    val out = ByteArrayOutputStream()
    ArmoredOutputStream(out).use { it.write(pubRingBytes) }
    return out.toString(Charsets.UTF_8.name())
  }

  private fun signCleartextMessage(
    body: String,
    signingKeyPair: PGPKeyPair,
    createdAt: Date,
    signatureExpirationSeconds: Long = 0L,
  ): String {
    val provider = BouncyCastleProvider()
    val sigGen = PGPSignatureGenerator(
      JcaPGPContentSignerBuilder(signingKeyPair.publicKey.algorithm, HashAlgorithmTags.SHA256).setProvider(provider)
    )
    sigGen.init(PGPSignature.CANONICAL_TEXT_DOCUMENT, signingKeyPair.privateKey)
    val subGen = PGPSignatureSubpacketGenerator()
    subGen.setSignatureCreationTime(false, createdAt)
    if (signatureExpirationSeconds > 0L) {
      subGen.setSignatureExpirationTime(false, signatureExpirationSeconds)
    }
    sigGen.setHashedSubpackets(subGen.generate())

    // Canonicalize lines for signature calculation (RFC 4880 §7.1) and dash-escape armor body.
    val rawLines = body.lines()
    val canonical = rawLines.joinToString("\r\n") { it.trimEnd(' ', '\t') }
    sigGen.update(canonical.toByteArray(Charsets.UTF_8))
    val sig = sigGen.generate()

    val armoredSigOut = ByteArrayOutputStream()
    ArmoredOutputStream(armoredSigOut).use { sig.encode(it) }
    val dashEscapedBody = rawLines.joinToString("\n") { line ->
      if (line.startsWith("-")) "- $line" else line
    }
    return buildString {
      append("-----BEGIN PGP SIGNED MESSAGE-----\n")
      append("Hash: SHA256\n\n")
      append(dashEscapedBody)
      append("\n")
      append(armoredSigOut.toString(Charsets.UTF_8.name()).trim())
    }
  }

  @Test
  fun pgpCleartextHardeningArmorFramingJsonTypesDashEscapeAndExpiration() {
    val provider = BouncyCastleProvider()
    val baseTimeMs = 1_700_000_000_000L
    val createdAt = Date(baseTimeMs)

    // 1. Reject leading/trailing garbage outside armor, while tolerating trailing blank newline.
    assertTrue(BundleCryptoCore.verifyGpgCleartext(signedMetadata + "\n").valid)
    val leadingGarbage = "INJECTED HEADER\n$signedMetadata"
    assertEquals("INVALID_FORMAT", BundleCryptoCore.verifyGpgCleartext(leadingGarbage).reason)
    val trailingGarbage = "$signedMetadata\nTRAILING GARBAGE"
    assertEquals("INVALID_FORMAT", BundleCryptoCore.verifyGpgCleartext(trailingGarbage).reason)
    assertEquals("INVALID_FORMAT", BundleCryptoCore.verifyDetachedAsc(trailingGarbage).reason)
    val duplicateArmor = "$signedMetadata\n$signedMetadata"
    assertEquals("INVALID_FORMAT", BundleCryptoCore.verifyGpgCleartext(duplicateArmor).reason)

    // 2. Reject expired release key (OneKey release key expires ~2030).
    val year2040Ms = 2_210_000_000_000L
    val expiredRelease = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = signedMetadata,
      publicKeyArmored = run {
        val coreFile = File("android/src/main/java/com/margelo/nitro/reactnativebundlecrypto/BundleCryptoCore.kt")
        Regex("-----BEGIN PGP PUBLIC KEY BLOCK-----[\\s\\S]*?-----END PGP PUBLIC KEY BLOCK-----")
          .find(coreFile.readText())!!.value
      },
      nowMs = year2040Ms,
    )
    assertFalse(expiredRelease.valid)
    assertEquals("KEY_EXPIRED", expiredRelease.reason)

    // 3. Build a fresh master key (expires after 60s), a signing subkey, and an encryption-only subkey.
    val masterPair = generateRsaKeyPair(createdAt)
    val signSubPair = generateRsaKeyPair(createdAt)
    val encSubPair = generateRsaKeyPair(createdAt)

    val masterSubpackets = PGPSignatureSubpacketGenerator().apply {
      setKeyFlags(false, KeyFlags.CERTIFY_OTHER or KeyFlags.SIGN_DATA)
      setKeyExpirationTime(false, 60L)
    }
    val keyRingGen = PGPKeyRingGenerator(
      PGPSignature.POSITIVE_CERTIFICATION,
      masterPair,
      "test@onekey.so",
      JcaPGPDigestCalculatorProviderBuilder().setProvider(provider).build().get(HashAlgorithmTags.SHA256),
      masterSubpackets.generate(),
      null,
      JcaPGPContentSignerBuilder(masterPair.publicKey.algorithm, HashAlgorithmTags.SHA256).setProvider(provider),
      null,
    )
    keyRingGen.addSubKey(
      signSubPair,
      PGPSignatureSubpacketGenerator().apply {
        setKeyFlags(false, KeyFlags.SIGN_DATA)
      }.generate(),
      null,
    )
    keyRingGen.addSubKey(
      encSubPair,
      PGPSignatureSubpacketGenerator().apply {
        setKeyFlags(false, KeyFlags.ENCRYPT_COMMS or KeyFlags.ENCRYPT_STORAGE)
      }.generate(),
      null,
    )
    val pubRing = keyRingGen.generatePublicKeyRing()
    val pubKeyArmored = armorPublicKeyRing(pubRing.encoded)

    val validHash = "c".repeat(64)
    val validJson = """{"fileName":"metadata.json","sha256":"$validHash","appVersion":"6.9.0","bundleVersion":"20260402","appType":"android"}"""

    // 3a. Valid signing subkey accepted before expiration.
    val subSigned = signCleartextMessage(validJson, signSubPair, createdAt)
    val subVerified = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = subSigned,
      expectedAppVersion = "6.9.0",
      expectedBundleVersion = "20260402",
      expectedAppType = "android",
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 10_000L,
    )
    assertTrue("signing subkey should verify, got reason=${subVerified.reason}", subVerified.valid)
    assertEquals(validHash, subVerified.sha256)

    // 3b. Expired master key rejects both master and subkey signatures after expiration.
    val expiredKeyRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = subSigned,
      expectedAppVersion = "6.9.0",
      expectedBundleVersion = "20260402",
      expectedAppType = "android",
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 120_000L,
    )
    assertFalse(expiredKeyRes.valid)
    assertEquals("KEY_EXPIRED", expiredKeyRes.reason)

    // 3c. Encryption-only subkey (no KeyFlags.SIGN_DATA) is rejected.
    val encSubSigned = signCleartextMessage(validJson, encSubPair, createdAt)
    val encSubRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = encSubSigned,
      expectedAppVersion = "6.9.0",
      expectedBundleVersion = "20260402",
      expectedAppType = "android",
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 10_000L,
    )
    assertFalse(encSubRes.valid)
    assertEquals("KEY_CANNOT_SIGN", encSubRes.reason)

    // 3d. Expired signature is rejected even while the key is still valid.
    val expSigMsg = signCleartextMessage(validJson, masterPair, createdAt, signatureExpirationSeconds = 15L)
    val expSigRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = expSigMsg,
      expectedAppVersion = "6.9.0",
      expectedBundleVersion = "20260402",
      expectedAppType = "android",
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 30_000L,
    )
    assertFalse(expSigRes.valid)
    assertEquals("SIGNATURE_EXPIRED", expSigRes.reason)

    // 3e. Non-string JSON fields are NOT coerced into strings by parseMetadataJsonFields.
    val numericAppVersionJson = """{"fileName":"metadata.json","sha256":"$validHash","appVersion":690,"bundleVersion":true}"""
    val numericSigned = signCleartextMessage(numericAppVersionJson, masterPair, createdAt)
    val numericRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = numericSigned,
      expectedAppVersion = "690",
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 10_000L,
    )
    assertFalse(numericRes.valid)
    assertEquals("METADATA_APPVERSION_MISMATCH", numericRes.reason)

    val numericShaJson = """{"fileName":"metadata.json","sha256":123456}"""
    val numericShaSigned = signCleartextMessage(numericShaJson, masterPair, createdAt)
    val numericShaRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = numericShaSigned,
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 10_000L,
    )
    assertFalse(numericShaRes.valid)
    assertEquals("NO_SHA256_FIELD", numericShaRes.reason)

    // 3f. Dash-escaped cleartext line is parsed from the verified canonicalized/unescaped cleartext.
    // A negative number on its own line in pretty JSON is valid JSON ONLY after RFC 4880 dash-unescaping!
    val dashEscapedJson = "{\n  \"fileName\": \"metadata.json\",\n  \"sha256\": \"$validHash\",\n  \"offset\":\n-1\n}"
    val dashSigned = signCleartextMessage(dashEscapedJson, masterPair, createdAt)
    assertTrue("test precondition: armor contains dash-escaped '- -1'", dashSigned.contains("\n- -1\n"))
    val dashRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = dashSigned,
      publicKeyArmored = pubKeyArmored,
      nowMs = baseTimeMs + 10_000L,
    )
    assertTrue("canonicalized dash-unescaped JSON must verify & parse, got ${dashRes.reason}", dashRes.valid)
    assertEquals(validHash, dashRes.sha256)

    // 3g. Revoked master key is rejected with KEY_REVOKED.
    val revSigGen = PGPSignatureGenerator(
      JcaPGPContentSignerBuilder(masterPair.publicKey.algorithm, HashAlgorithmTags.SHA256).setProvider(provider)
    )
    revSigGen.init(PGPSignature.KEY_REVOCATION, masterPair.privateKey)
    val revSig = revSigGen.generateCertification(masterPair.publicKey)
    val revokedMaster = PGPPublicKey.addCertification(pubRing.publicKey, revSig)
    val revokedRing = org.bouncycastle.openpgp.PGPPublicKeyRing.insertPublicKey(pubRing, revokedMaster)
    val revokedArmored = armorPublicKeyRing(revokedRing.encoded)
    val revokedRes = BundleCryptoCore.verifyGpgCleartextWithKey(
      signedMessage = subSigned,
      expectedAppVersion = "6.9.0",
      expectedBundleVersion = "20260402",
      expectedAppType = "android",
      publicKeyArmored = revokedArmored,
      nowMs = baseTimeMs + 10_000L,
    )
    assertFalse(revokedRes.valid)
    assertEquals("KEY_REVOKED", revokedRes.reason)
  }
}
