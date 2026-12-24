package com.margelo.nitro.reactnativebundleupdate

import com.margelo.nitro.reactnativebundlecrypto.BundleFileSystem
import com.margelo.nitro.reactnativebundlecrypto.JvmBundleFileSystem
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.Deflater

private fun checkSharedBsDiffVectors(dir: File, expect: (Boolean, String) -> Unit) {
    val decoder = Base64.getDecoder()
    fun expand(size: Int, pattern: String): ByteArray {
        if (size == 0) return ByteArray(0)
        val bytes = decoder.decode(pattern)
        return ByteArray(size) { bytes[it % bytes.size] }
    }

    val rows = File("tests/fixtures/bsdiffz1.tsv").readLines().drop(1)
    expect(rows.size == 76, "shared BSDIFFZ1 corpus size")
    val old = File(dir, "vector.old")
    val delta = File(dir, "vector.patch")
    for ((index, row) in rows.withIndex()) {
        val fields = row.split('\t')
        require(fields.size == 7)
        val (name, result, baseSize, basePattern, targetSize) = fields
        val size = targetSize.toInt()
        val base = expand(baseSize.toInt(), basePattern)
        val patch = decoder.decode(fields[6])
        val output = File(dir, "vector-$index.out")
        old.writeBytes(base)
        delta.writeBytes(patch)

        val memory = runCatching { BundleBsPatch.apply(base, patch, expectedNewSize = size) }
        val file = runCatching { BundleBsPatch.applyToFile(old, delta, output, expectedNewSize = size) }
        if (result == "ok") {
            val expected = expand(size, fields[5])
            expect(memory.getOrThrow().contentEquals(expected), "$name in memory")
            expect(file.getOrThrow() == size, "$name written size")
            expect(output.readBytes().contentEquals(expected), "$name on disk")
        } else {
            fun matches(error: Throwable?) = when (result) {
                "corrupt" -> error is BundleDiffReconstructionException.FallbackRequired
                "security" -> error is BundleDiffReconstructionException.SecurityRejected
                else -> error("Unknown BSDIFFZ1 result: $result")
            }
            expect(matches(memory.exceptionOrNull()), "$name expected $result in memory, got ${memory.exceptionOrNull()}")
            expect(matches(file.exceptionOrNull()), "$name expected $result on disk, got ${file.exceptionOrNull()}")
            expect(!output.exists(), "$name left a partial file")
        }
    }
}

// Dependency-free JVM tests compile the shipping BundleDiffReconstruction.kt directly.
fun main() {
    var assertions = 0
    fun expect(condition: Boolean, scenario: String) {
        check(condition) { "Assertion failed: $scenario" }
        assertions += 1
    }

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun sha256OfFile(path: String): String? {
        val f = File(path)
        if (!f.exists() || !f.isFile) return null
        return sha256Hex(f.readBytes())
    }

    // 1. isUsableDiffParams checks
    val hashA = "a".repeat(64)
    val hashB = "b".repeat(64)
    val hashMeta = "c".repeat(64)
    expect(
        BundleDiffReconstruction.isUsableDiffParams(
            "https://cdn.example.com/diff.zip",
            hashA,
            "-----BEGIN PGP SIGNED MESSAGE-----",
            false,
        ),
        "usable diff params accepted",
    )
    expect(
        !BundleDiffReconstruction.isUsableDiffParams(
            "https://cdn.example.com/diff.zip",
            hashA,
            "sig",
            true,
        ),
        "fallback-marked version rejected",
    )
    expect(
        !BundleDiffReconstruction.isUsableDiffParams(
            "http://cdn.example.com/diff.zip",
            hashA,
            "sig",
            false,
        ),
        "non-HTTPS diff url rejected",
    )
    expect(
        !BundleDiffReconstruction.isUsableDiffParams(
            "https://cdn.example.com/diff.zip",
            "badhash",
            "sig",
            false,
        ),
        "non-64-hex sha256 rejected",
    )

    // 2. parseAndValidateManifest checks
    val validJson = """
        {
          "schemaVersion": 1,
          "patchAlgorithm": "bsdiff-zlib-1",
          "appType": "android",
          "appVersion": "6.8.0",
          "baseAppVersion": "6.8.0",
          "baseMetadataSha256": "$hashA",
          "targetBundleVersion": "20260102",
          "targetMetadataSha256": "${hashMeta.uppercase()}",
          "hashAlgorithm": "sha256",
          "changedFiles": {
            "main.jsbundle.hbc": "$hashA"
          },
          "reusedFiles": {
            "segments/chunk.seg.hbc": "$hashB"
          },
          "patchedFiles": {},
          "deletedFiles": ["segments/old.seg.hbc"]
        }
    """.trimIndent()

    val parsed = BundleDiffReconstruction.parseAndValidateManifest(
        jsonContent = validJson,
        expectedAppType = "android",
        expectedAppVersion = "6.8.0",
        expectedBundleVersion = "20260102",
    )
    expect(parsed.targetMetadataSha256 == hashMeta, "targetMetadataSha256 lowercased")
    expect(parsed.changedFiles["main.jsbundle.hbc"] == hashA, "changedFiles parsed")
    expect(parsed.reusedFiles["segments/chunk.seg.hbc"] == hashB, "reusedFiles parsed")
    expect(parsed.deletedFiles == listOf("segments/old.seg.hbc"), "deletedFiles parsed")

    val wrongAppType = runCatching {
        BundleDiffReconstruction.parseAndValidateManifest(
            jsonContent = validJson.replace("\"android\"", "\"ios\""),
            expectedAppType = "android",
            expectedAppVersion = "6.8.0",
            expectedBundleVersion = "20260102",
        )
    }.exceptionOrNull()
    expect(wrongAppType is BundleDiffReconstructionException.IntegrityFailed, "appType mismatch -> IntegrityFailed")

    val wrongSchema = runCatching {
        BundleDiffReconstruction.parseAndValidateManifest(
            jsonContent = validJson.replace("\"schemaVersion\": 1", "\"schemaVersion\": 2"),
            expectedAppType = "android",
            expectedAppVersion = "6.8.0",
            expectedBundleVersion = "20260102",
        )
    }.exceptionOrNull()
    expect(wrongSchema is BundleDiffReconstructionException.FallbackRequired, "schemaVersion != 1 -> FallbackRequired")

    val traversal = runCatching {
        BundleDiffReconstruction.parseAndValidateManifest(
            jsonContent = validJson.replace("segments/chunk.seg.hbc", "../evil.js"),
            expectedAppType = "android",
            expectedAppVersion = "6.8.0",
            expectedBundleVersion = "20260102",
        )
    }.exceptionOrNull()
    expect(traversal is BundleDiffReconstructionException.SecurityRejected, "path traversal -> SecurityRejected")

    // 3. reconstruct + fallback checks
    val tempRoot = Files.createTempDirectory("bundle-diff-reconstruct").toFile()
    try {
        checkSharedBsDiffVectors(tempRoot, ::expect)
        val staging = File(tempRoot, "staging").apply { mkdirs() }
        val activeOta = File(tempRoot, "activeOta").apply { mkdirs() }
        val olderOta = File(tempRoot, "olderOta").apply { mkdirs() }
        val builtin = File(tempRoot, "builtin").apply { mkdirs() }

        val changedBytes = "new-main".toByteArray()
        val changedHash = sha256Hex(changedBytes)
        File(staging, "main.jsbundle.hbc").writeBytes(changedBytes)

        val segBytes = "reused-segment".toByteArray()
        val segHash = sha256Hex(segBytes)
        File(activeOta, "segments").mkdirs()
        File(olderOta, "segments").mkdirs()
        File(activeOta, "segments/a.seg.hbc").writeText("corrupt")
        File(olderOta, "segments/a.seg.hbc").writeBytes(segBytes)

        val commonBytes = "builtin-common".toByteArray()
        val commonHash = sha256Hex(commonBytes)
        File(builtin, "common.bundle").writeBytes(commonBytes)

        val manifest = BundleDiffManifest(
            schemaVersion = 1,
            patchAlgorithm = BundleBsPatch.PATCH_ALGORITHM,
            appType = "android",
            appVersion = "6.8.0",
            baseAppVersion = "6.8.0",
            baseMetadataSha256 = changedHash,
            targetBundleVersion = "20260102",
            targetMetadataSha256 = changedHash,
            hashAlgorithm = "sha256",
            changedFiles = mapOf("main.jsbundle.hbc" to changedHash),
            reusedFiles = mapOf(
                "segments/a.seg.hbc" to segHash,
                "common.bundle" to commonHash,
            ),
            reuseSources = emptyMap(),
            patchedFiles = emptyMap(),
            deletedFiles = emptyList(),
        )

        val oldOta = File(tempRoot, "oldOta").apply { mkdir() }
        File(oldOta, "segments").writeText("old release used a file where the target uses a directory")
        BundleDiffReconstruction.reconstruct(
            stagingDir = staging,
            manifest = manifest,
            candidateBundleDirs = listOf(oldOta, activeOta, olderOta),
            sha256OfFile = ::sha256OfFile,
            fileSystem = JvmBundleFileSystem,
            builtinCopy = { relPath, _, destFile, expectedHash ->
                val src = File(builtin, relPath)
                if (!src.exists() || sha256OfFile(src.absolutePath) != expectedHash) {
                    false
                } else {
                    src.copyTo(destFile, overwrite = true)
                    true
                }
            },
        )

        expect(
            sha256OfFile(File(staging, "segments/a.seg.hbc").absolutePath) == segHash,
            "reused segment copied from fallback OTA dir",
        )
        expect(
            sha256OfFile(File(staging, "common.bundle").absolutePath) == commonHash,
            "reused common.bundle copied from builtin fallback",
        )

        val missingErr = runCatching {
            BundleDiffReconstruction.reconstruct(
                stagingDir = staging,
                manifest = manifest.copy(reusedFiles = mapOf("missing.bundle" to "f".repeat(64))),
                candidateBundleDirs = listOf(activeOta, olderOta),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
            )
        }.exceptionOrNull()
        expect(missingErr is BundleDiffReconstructionException.FallbackRequired, "missing reused file -> FallbackRequired")

        // 4. validateManifestAgainstTargetMetadata + full 8-category Android reconstruction
        val targetFileEntries = mapOf(
            "main.jsbundle.hbc" to changedHash,
            "segments/a.seg.hbc" to segHash,
            "common.bundle" to commonHash,
        )
        BundleDiffReconstruction.validateManifestAgainstTargetMetadata(manifest, targetFileEntries)
        assertions += 1

        val omittedErr = runCatching {
            BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest,
                mapOf("main.jsbundle.hbc" to changedHash),
            )
        }.exceptionOrNull()
        expect(omittedErr is BundleDiffReconstructionException.FallbackRequired, "partition count mismatch rejected")

        val hashMismatchErr = runCatching {
            BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest,
                targetFileEntries + ("common.bundle" to "e".repeat(64)),
            )
        }.exceptionOrNull()
        expect(hashMismatchErr is BundleDiffReconstructionException.FallbackRequired, "partition hash mismatch rejected")

        // 5. Verify special Android built-in path mappings (main.jsbundle.hbc, assets/drawable-*, assets/raw/*, web-embed/*)
        expect(
            BundleDiffReconstruction.builtinCandidateAssetPaths("main.jsbundle.hbc") ==
                listOf("main.jsbundle.hbc", "index.android.bundle"),
            "Android main.jsbundle.hbc maps to index.android.bundle",
        )
        expect(
            BundleDiffReconstruction.builtinCandidateAssetPaths("assets/drawable-xhdpi/icon.png") ==
                listOf("assets/drawable-xhdpi/icon.png", "drawable-xhdpi/icon.png", "assets/assets/drawable-xhdpi/icon.png"),
            "Android assets/drawable-xhdpi candidate asset paths",
        )
        expect(
            BundleDiffReconstruction.builtinCandidateApkResZipEntries("assets/drawable-xhdpi/icon.png") ==
                listOf("res/drawable-xhdpi/icon.png", "res/drawable-xhdpi-v4/icon.png"),
            "Android APK res zip entries for drawable",
        )
        expect(
            BundleDiffReconstruction.builtinCandidateApkResZipEntries("assets/raw/sound.mp3") ==
                listOf("res/raw/sound.mp3", "res/raw-v4/sound.mp3"),
            "Android APK res zip entries for raw",
        )
        expect(
            BundleDiffReconstruction.builtinCandidateAssetPaths("web-embed/index.html") ==
                listOf("web-embed/index.html"),
            "Android web-embed stays at web-embed/index.html",
        )

        // 6. Version sanitization rejects leading/trailing dots (isolating .diff and .diff-staging)
        // while preserving compatibility with legacy installed version names such as "42-diff"
        expect(BundleDiffReconstruction.isSafeVersionComponent("6.8.0"), "valid appVersion accepted")
        expect(BundleDiffReconstruction.isSafeVersionComponent("42-diff"), "legacy 42-diff version accepted")
        expect(BundleDiffReconstruction.isSafeVersionComponent("123.diff-staging"), "legacy 123.diff-staging accepted")
        expect(!BundleDiffReconstruction.isSafeVersionComponent(".diff-staging"), "leading dot rejected")
        expect(!BundleDiffReconstruction.isSafeVersionComponent(".diff"), "leading dot .diff rejected")
        expect(!BundleDiffReconstruction.isSafeVersionComponent("123."), "trailing dot rejected")

        // 7. Uppercase sha256 normalization and retryable diff error classification
        val upperHex = "A1B2C3D4".repeat(8)
        expect(BundleDiffReconstruction.normalizeSha256(upperHex) == upperHex.lowercase(), "uppercase sha256 normalized to lowercase")
        expect(BundleDiffReconstruction.normalizeSha256("invalid") == null, "invalid sha256 returns null")
        expect(BundleDiffReconstruction.isRetryableDiffDownloadError("NETWORK_ERROR"), "NETWORK_ERROR is retryable")
        expect(BundleDiffReconstruction.isRetryableDiffDownloadError("TIMEOUT"), "TIMEOUT is retryable")
        expect(!BundleDiffReconstruction.isRetryableDiffDownloadError("HTTP_ERROR"), "HTTP_ERROR is not retryable")

        val transport = File("tests/fixtures/diff-transport.tsv").readLines().drop(1)
        expect(transport.size == 13, "shared transport cases")
        for (row in transport) {
            val fields = row.split('\t')
            val retry = BundleDiffReconstruction.isRetryableDiffDownloadError(fields[0])
            expect((if (retry) "Transient" else "TransportUnavailable") == fields[2], row)
        }

        // 8. Cumulative entry count and byte limits across changedFiles + reusedFiles
        val entryLimitErr = runCatching {
            BundleDiffReconstruction.reconstruct(
                stagingDir = staging,
                manifest = manifest,
                candidateBundleDirs = listOf(activeOta, olderOta),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                maxEntries = 2,
                maxTotalBytes = 1024L * 1024L,
            )
        }.exceptionOrNull()
        expect(
            entryLimitErr is BundleDiffReconstructionException.SecurityRejected,
            "entry count limit exceeded -> SecurityRejected",
        )

        val byteLimitErr = runCatching {
            BundleDiffReconstruction.reconstruct(
                stagingDir = staging,
                manifest = manifest,
                candidateBundleDirs = listOf(activeOta, olderOta),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                maxEntries = 10,
                maxTotalBytes = 15L,
            )
        }.exceptionOrNull()
        expect(
            byteLimitErr is BundleDiffReconstructionException.SecurityRejected,
            "cumulative byte limit exceeded -> SecurityRejected",
        )

        // Unmatched oversized reuse candidate in first dir does not block smaller matching candidate in second dir
        File(activeOta, "segments/a.seg.hbc").writeBytes(ByteArray(128) { 0x41 })
        BundleDiffReconstruction.reconstruct(
            stagingDir = staging,
            manifest = manifest,
            candidateBundleDirs = listOf(activeOta, olderOta),
            sha256OfFile = ::sha256OfFile,
            fileSystem = JvmBundleFileSystem,
            builtinCopy = { relPath, _, destFile, expectedHash ->
                val src = File(builtin, relPath)
                if (!src.exists() || sha256OfFile(src.absolutePath) != expectedHash) {
                    false
                } else {
                    src.copyTo(destFile, overwrite = true)
                    true
                }
            },
            maxEntries = 10,
            maxTotalBytes = 50L,
        )
        expect(
            sha256OfFile(File(staging, "segments/a.seg.hbc").absolutePath) == segHash,
            "unmatched oversized reuse candidate skipped in favor of smaller matching candidate",
        )

        // Split APK resource resolution (base APK + splitSourceDirs)
        val baseApk = File(tempRoot, "base.apk")
        val splitXhdpiApk = File(tempRoot, "split_config.xhdpi.apk")
        val iconBytes = "split-xhdpi-icon-bytes".toByteArray()
        val iconHash = sha256Hex(iconBytes)
        java.util.zip.ZipOutputStream(baseApk.outputStream()).use { zos ->
            zos.putNextEntry(java.util.zip.ZipEntry("AndroidManifest.xml"))
            zos.write("manifest".toByteArray())
            zos.closeEntry()
        }
        java.util.zip.ZipOutputStream(splitXhdpiApk.outputStream()).use { zos ->
            zos.putNextEntry(java.util.zip.ZipEntry("res/drawable-xhdpi-v4/icon.png"))
            zos.write(iconBytes)
            zos.closeEntry()
        }
        val apkPaths = BundleDiffReconstruction.collectInstalledApkPaths(
            sourceDir = baseApk.absolutePath,
            splitSourceDirs = arrayOf(splitXhdpiApk.absolutePath),
        )
        expect(apkPaths.size == 2, "collectInstalledApkPaths includes base and split APKs")
        val copiedIconDest = File(tempRoot, "copied-icon.png")
        val copiedFromSplit = BundleDiffReconstruction.copyMatchingZipEntryFromApks(
            apkPaths = apkPaths,
            candidateEntryNames = BundleDiffReconstruction.builtinCandidateApkResZipEntries("assets/drawable-xhdpi/icon.png"),
            destinationFile = copiedIconDest,
            expectedHash = iconHash,
            sha256OfFile = ::sha256OfFile,
        )
        expect(copiedFromSplit && sha256OfFile(copiedIconDest.absolutePath) == iconHash, "copied drawable resource from split configuration APK")

        val archiveLimit = BundleDiffReconstruction.MAX_BUNDLE_ARCHIVE_BYTES
        expect(archiveLimit == 512L * 1024 * 1024, "OTA archive cap is 512 MiB")
        expect(BundleDiffReconstruction.requireArchiveBytes(archiveLimit - 1, 1) == archiveLimit, "single-stream accepts the exact archive limit")
        expect(
            runCatching { BundleDiffReconstruction.requireArchiveBytes(archiveLimit, 1) }.exceptionOrNull() is
                BundleDiffReconstruction.ArchiveSizeLimitExceeded,
            "single-stream rejects a chunk crossing the archive limit",
        )
        expect(
            runCatching { BundleDiffReconstruction.requireArchiveBytes(archiveLimit, Long.MAX_VALUE) }.exceptionOrNull() is
                BundleDiffReconstruction.ArchiveSizeLimitExceeded,
            "size validation cannot wrap a declared resume length",
        )
        expect(BundleDiffReconstruction.singleStreamRangeTotal("bytes 0-63/64", 0) == 64L, "fresh 206 begins at zero")
        expect(BundleDiffReconstruction.singleStreamRangeTotal("bytes 16-63/64", 16) == 64L, "resumed 206 begins at the requested offset")
        expect(BundleDiffReconstruction.singleStreamRangeTotal("bytes 16-63/64", 0) == null, "fresh 206 rejects a nonzero offset")
        expect(BundleDiffReconstruction.singleStreamRangeTotal("bytes 0-63/64", 16) == null, "resumed 206 rejects a zero offset")
        expect(BundleDiffReconstruction.singleStreamRangeTotal(null, 0) == null, "206 must provide a Content-Range")
        expect(BundleDiffReconstruction.singleStreamRangeTotal("bytes 0-63/64 junk", 0) == null, "206 rejects an invalid Content-Range suffix")
        expect(BundleDiffReconstruction.singleStreamRangeTotal("bytes 0-64/64", 0) == null, "206 rejects an end outside the advertised archive")

        val target = File(tempRoot, "diff-verification-target")
        val targetMetadata = File(target, "metadata.json")
        fun metadataSize() = BundleDiffReconstruction.targetMetadataSizeIfPresent(target, targetMetadata, JvmBundleFileSystem)
        expect(metadataSize() == null, "absent target uses archive verification")
        target.writeText("not a directory")
        expect(
            runCatching { metadataSize() }.exceptionOrNull() is BundleDiffReconstructionException.IntegrityFailed,
            "target occupied by a file fails integrity verification",
        )
        check(target.delete() && target.mkdir())
        expect(
            runCatching { metadataSize() }.exceptionOrNull() is BundleDiffReconstructionException.IntegrityFailed,
            "existing target without metadata fails integrity verification",
        )
        check(targetMetadata.mkdir())
        expect(
            runCatching { metadataSize() }.exceptionOrNull() is BundleDiffReconstructionException.IntegrityFailed,
            "metadata directory fails integrity verification",
        )
        check(targetMetadata.delete())
        targetMetadata.writeText("{}")
        expect(metadataSize() == 2L, "existing target with regular metadata uses tree verification")

        // 9. Descriptor persistence, signature preservation on cache hit, pre-ASC verifyBundle, post-restart fail-closed verifyBundle, and fallback resolution
        val fullSha = "1".repeat(64)
        val diffSha = "2".repeat(64)
        val metaSha = "3".repeat(64)
        val wrongSha = "9".repeat(64)
        val metaFile = File(tempRoot, "6.8.0-20260103.diff.zip.meta.json")
        val desc = BundleDiffReconstruction.DiffArchiveDescriptor(
            appVersion = "6.8.0",
            bundleVersion = "20260103",
            downloadUrl = "https://cdn.onekey.so/full.zip",
            fileSize = 4096.0,
            sha256 = fullSha,
            diffSha256 = diffSha.uppercase(),
            signature = null,
        )
        BundleDiffReconstruction.writeDescriptor(desc, metaFile, JvmBundleFileSystem)
        val loadedDesc = BundleDiffReconstruction.readDescriptor(metaFile, "6.8.0", "20260103")
        expect(BundleDiffReconstruction.matchForReconstruction(fullSha, diffSha, null) == null,
            "missing descriptor cannot authorize fallback")
        expect(BundleDiffReconstruction.matchForReconstruction(fullSha, wrongSha, loadedDesc) == null,
            "changed diff cannot authorize fallback")
        expect(BundleDiffReconstruction.matchForReconstruction(fullSha, diffSha, loadedDesc) == loadedDesc,
            "matching descriptor permits reconstruction")
        expect(loadedDesc != null && loadedDesc.diffSha256 == diffSha && !loadedDesc.fallbackRequired, "descriptor persisted and normalized")

        expect(
            BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(
                suppliedFullSha256 = fullSha.uppercase(),
                suppliedDiffSha256 = null,
                descriptor = loadedDesc,
            ) == diffSha,
            "pre-ASC verifyBundle resolves diffSha256 from descriptor",
        )
        expect(
            BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(
                suppliedFullSha256 = wrongSha,
                suppliedDiffSha256 = null,
                descriptor = loadedDesc,
            ) == null,
            "pre-ASC verifyBundle rejects mismatched fullSha256",
        )
        expect(
            BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                suppliedFullSha256 = fullSha,
                suppliedSignature = null,
                inMemoryVerified = null,
                descriptor = loadedDesc,
                persistedAscSignature = null,
                verifySignatureAndExtractMetadataSha256 = { metaSha },
            ) == null,
            "post-restart verifyBundle fails closed without verified signature",
        )

        expect(
            BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(fullSha, diffSha, null) == null,
            "an explicit diff digest cannot replace the download record",
        )
        expect(
            BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(fullSha, wrongSha, loadedDesc) == null,
            "an explicit diff digest must match the download record",
        )
        expect(
            BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                suppliedFullSha256 = wrongSha,
                suppliedSignature = "VALID_PGP_SIGNATURE",
                inMemoryVerified = null,
                descriptor = null,
                persistedAscSignature = null,
                verifySignatureAndExtractMetadataSha256 = { metaSha },
            ) == null,
            "a valid version-bound signature cannot establish the full archive digest",
        )
        val liveRecord = BundleDiffReconstruction.VerifiedDiffMetadata(fullSha, diffSha, metaSha)
        expect(liveRecord.matches(fullSha, diffSha), "verified record matches both digests")
        expect(!liveRecord.matches(fullSha, wrongSha), "verified record rejects a different diff digest")

        val signedDesc = desc.copy(signature = "VALID_PGP_SIGNATURE", fallbackRequired = true)
        val failedRename = object : BundleFileSystem by JvmBundleFileSystem {
            override fun rename(source: File, destination: File) {
                expect(source.parentFile == destination.parentFile, "descriptor temp is on the destination filesystem")
                expect(source.readText().contains("\"fallbackRequired\":true"), "renamed file contains the complete fallback descriptor")
                throw IOException("simulated rename failure")
            }
        }
        expect(
            !BundleDiffReconstruction.writeDescriptor(signedDesc, metaFile, failedRename),
            "descriptor rename failure is reported",
        )
        expect(
            metaFile.parentFile.listFiles().orEmpty().none { it.name.startsWith("diff-descriptor-") },
            "descriptor rename failure removes its temporary file",
        )
        expect(
            BundleDiffReconstruction.readDescriptor(metaFile, "6.8.0", "20260103") == loadedDesc,
            "failed fallback descriptor write preserves the previous download record",
        )
        expect(BundleDiffReconstruction.writeDescriptor(signedDesc, metaFile, JvmBundleFileSystem), "atomically replace an existing descriptor")
        val reloadedSigned = BundleDiffReconstruction.readDescriptor(metaFile, "6.8.0", "20260103")
        expect(reloadedSigned?.signature == "VALID_PGP_SIGNATURE" && reloadedSigned.fallbackRequired, "signed descriptor with fallbackRequired persisted")

        val diffDownloads = File(tempRoot, ".diff").apply { mkdir() }
        val staleDesc = desc.copy(appVersion = "6.7.0-beta", bundleVersion = "b".repeat(220))
        val staleTarget = File(diffDownloads, "${staleDesc.appVersion}-${staleDesc.bundleVersion}${BundleDiffReconstruction.DIFF_META_EXTENSION}")
        expect(BundleDiffReconstruction.writeDescriptor(staleDesc, staleTarget, JvmBundleFileSystem), "write a long versioned descriptor")
        val currentTarget = File(diffDownloads, "6.8.0-rc-2026-01-03.diff.zip.meta.json").apply { createNewFile() }
        val abandonedTemp = File(diffDownloads, "diff-descriptor-1234.tmp").apply { createNewFile() }
        val legacyTemp = File(diffDownloads, "${currentTarget.name}.tmp").apply { createNewFile() }
        fun prune(entry: File) = BundleDiffReconstruction.pruneDownload(entry, diff = true) { stem, unlink ->
            if (stem == null || !stem.startsWith("6.8.0-rc-")) unlink()
        }
        for (suffix in listOf(".zip.partial.seg2", ".diff.zip.resume", ".diff.zip.meta.json")) {
            val stage = File(diffDownloads, "6.7.0-123$suffix").apply { createNewFile() }
            BundleDiffReconstruction.pruneDownload(stage, suffix.startsWith(".diff")) { stem, _ ->
                expect(stem == "6.7.0-123", "pruning uses the registered release for $suffix")
            }
            expect(stage.exists(), "retained active file $suffix")
            stage.delete()
        }

        val readyToRename = CountDownLatch(1)
        val resumeRename = CountDownLatch(1)
        lateinit var activeTemp: File
        val pausedRename = object : BundleFileSystem by JvmBundleFileSystem {
            override fun rename(source: File, destination: File) {
                activeTemp = source
                readyToRename.countDown()
                check(resumeRename.await(5, TimeUnit.SECONDS)) { "Timed out waiting for prune" }
                JvmBundleFileSystem.rename(source, destination)
                prune(destination)
                check(destination.exists()) { "Prune removed the published descriptor before the writer exited" }
            }
        }
        val worker = Executors.newSingleThreadExecutor()
        try {
            val updated = staleDesc.copy(signature = "VALID_PGP_SIGNATURE", fallbackRequired = true)
            val writing = worker.submit<Boolean> { BundleDiffReconstruction.writeDescriptor(updated, staleTarget, pausedRename) }
            expect(readyToRename.await(5, TimeUnit.SECONDS), "writer reaches rename before prune")
            val original = staleTarget.readText()
            diffDownloads.listFiles().orEmpty().forEach(::prune)
            expect(activeTemp.parentFile == diffDownloads.canonicalFile, "active temp remains on the destination filesystem")
            expect(activeTemp.isFile && activeTemp.name.length < 64, "prune protects the bounded temporary name")
            expect(staleTarget.readText() == original, "prune protects the stale-version destination during replacement")
            expect(currentTarget.isFile, "prune preserves a completed descriptor under the exact current app-version prefix")
            expect(!abandonedTemp.exists(), "prune reclaims an abandoned random temporary descriptor")
            expect(!legacyTemp.exists(), "prune reclaims an abandoned legacy temporary descriptor")
            resumeRename.countDown()
            expect(writing.get(5, TimeUnit.SECONDS), "the descriptor write publishes successfully after concurrent prune")
            val written = BundleDiffReconstruction.readDescriptor(staleTarget, updated.appVersion, updated.bundleVersion)
            expect(written == updated.copy(diffSha256 = diffSha), "published descriptor retains its exact version fields and updated state")
            expect(!activeTemp.exists(), "successful publication leaves no temporary file")
            prune(staleTarget)
            expect(!staleTarget.exists(), "prune can remove the stale descriptor after the writer exits")
        } finally {
            resumeRename.countDown()
            worker.shutdownNow()
        }

        val mergedDesc = BundleDiffReconstruction.descriptorPreservingVerifiedSignature(
            newDescriptor = desc,
            existingDescriptor = reloadedSigned,
        )
        expect(mergedDesc.signature == "VALID_PGP_SIGNATURE" && mergedDesc.fallbackRequired, "cached download preserves verified signature and fallbackRequired")

        expect(
            BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                suppliedFullSha256 = fullSha,
                suppliedSignature = null,
                inMemoryVerified = null,
                descriptor = mergedDesc.copy(fallbackRequired = false),
                persistedAscSignature = null,
                verifySignatureAndExtractMetadataSha256 = { sig -> if (sig == "VALID_PGP_SIGNATURE") metaSha else null },
            ) == metaSha,
            "post-restart verifyBundle re-establishes trust from preserved signature",
        )
        expect(
            BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(fullSha, diffSha, reloadedSigned) == null,
            "a full-fallback record cannot authorize a diff reconstruction",
        )
        expect(
            BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                suppliedFullSha256 = wrongSha,
                suppliedSignature = null,
                inMemoryVerified = liveRecord,
                descriptor = signedDesc,
                persistedAscSignature = null,
                verifySignatureAndExtractMetadataSha256 = { metaSha },
            ) == null,
            "verifyBundle rejects mismatched suppliedFullSha256",
        )

        val fallback = BundleDiffReconstruction.resolveFallbackDownloadParams(
            expectedFullSha256 = fullSha,
            expectedDiffSha256 = null,
            explicitDownloadUrl = null,
            explicitFileSize = null,
            inMemoryFullParams = null,
            descriptor = reloadedSigned,
        )
        expect(
            fallback == ("https://cdn.onekey.so/full.zip" to 4096.0),
            "fallback download params recovered from persisted descriptor on verifyBundleASC retry",
        )
        val fallbackWithChangedDiff = BundleDiffReconstruction.resolveFallbackDownloadParams(
            expectedFullSha256 = fullSha,
            expectedDiffSha256 = wrongSha,
            explicitDownloadUrl = null,
            explicitFileSize = null,
            inMemoryFullParams = null,
            descriptor = reloadedSigned,
        )
        expect(
            fallbackWithChangedDiff == ("https://cdn.onekey.so/full.zip" to 4096.0),
            "persisted fallbackRequired descriptor recovers full fallback even if expectedDiffSha256 changed",
        )

        val diffTask42 = BundleDiffReconstruction.rangeTaskId("6.8.0-42", isDiff = true)
        val fullTask42Diff = BundleDiffReconstruction.rangeTaskId("6.8.0-42.diff", isDiff = false)
        expect(diffTask42 == "diff:6.8.0-42", "diff rangeTaskId prefix")
        expect(fullTask42Diff == "full:6.8.0-42.diff", "full rangeTaskId prefix")
        expect(diffTask42 != fullTask42Diff, "diff task 42 and full task 42.diff do not collide")
        expect(
            BundleDiffReconstruction.rangeTaskIdForFilePath("/tmp/onekey-bundle-download/.diff/6.8.0-42.diff.zip") == diffTask42,
            "rangeTaskIdForFilePath resolves diff task id",
        )
        expect(
            BundleDiffReconstruction.rangeTaskIdForFilePath("/tmp/onekey-bundle-download/6.8.0-42.diff.zip") == fullTask42Diff,
            "rangeTaskIdForFilePath resolves full task id",
        )

        expect(
            BundleDiffReconstruction.isRetryableNetworkIOException(java.io.EOFException("unexpected end of stream")),
            "EOFException classified as retryable network error",
        )
        expect(
            !BundleDiffReconstruction.isRetryableNetworkIOException(java.io.FileNotFoundException("missing")),
            "FileNotFoundException is not classified as network error",
        )

        expect(
            !BundleDiffReconstruction.isRetryableNetworkIOException(java.io.IOException("stream was reset: CANCEL")),
            "generic IOException remains unclassified even when its prose resembles a stream reset",
        )

        val stagingRoot = File(tempRoot, BundleDiffReconstruction.STAGING_ROOT_DIR_NAME).apply { mkdir() }
        val abandoned = File(stagingRoot, "6.8.0-42-abandoned").apply { mkdir() }
        File(abandoned, "partial").writeText("data")
        val outsideStaging = File(tempRoot, "outside-staging").apply { mkdir() }
        val outsideFile = File(outsideStaging, "keep").apply { writeText("kept") }
        val abandonedLink = File(abandoned, "external")
        Files.createSymbolicLink(abandonedLink.toPath(), outsideStaging.toPath())
        val live = File(stagingRoot, "6.8.0-43-live").apply { mkdir() }
        val liveFile = File(live, "partial").apply { writeText("data") }
        BundleDiffReconstruction.retainStagingDirectory(live)
        try {
            BundleDiffReconstruction.sweepStagingDirectory(stagingRoot, JvmBundleFileSystem)
            expect(!abandoned.exists(), "sweep reclaims abandoned current-version staging")
            expect(outsideFile.readText() == "kept", "sweep removes an abandoned symlink without following it")
            expect(liveFile.exists(), "sweep preserves a registered live staging tree")
        } finally {
            BundleDiffReconstruction.releaseStagingDirectory(live, JvmBundleFileSystem)
        }
        expect(!live.exists(), "settled staging is removed")

        val zipWithRootEntry = File(tempRoot, "with-root-entry.zip")
        java.util.zip.ZipOutputStream(zipWithRootEntry.outputStream()).use { output ->
            output.putNextEntry(java.util.zip.ZipEntry("./"))
            output.closeEntry()
            output.putNextEntry(java.util.zip.ZipEntry("payload"))
            output.write("content".toByteArray())
            output.closeEntry()
        }
        val rootEntryOutput = File(tempRoot, "with-root-entry")
        BundleDiffReconstruction.unzipFile(zipWithRootEntry.path, rootEntryOutput.path, JvmBundleFileSystem)
        expect(File(rootEntryOutput, "payload").readText() == "content", "extraction accepts a ZIP root directory entry")

        val zipWithDirectoryPayload = File(tempRoot, "directory-payload.zip")
        java.util.zip.ZipOutputStream(zipWithDirectoryPayload.outputStream()).use { output ->
            output.putNextEntry(java.util.zip.ZipEntry("assets/"))
            output.write(ByteArray(8))
            output.closeEntry()
        }
        val directoryPayloadOutput = File(tempRoot, "directory-payload")
        val directoryPayloadError = runCatching {
            BundleDiffReconstruction.unzipFile(
                zipWithDirectoryPayload.path,
                directoryPayloadOutput.path,
                JvmBundleFileSystem,
                maxUncompressedBytes = 16,
            )
        }.exceptionOrNull()
        expect(directoryPayloadError is SecurityException, "extraction rejects payloads even on directory entries")
        expect(!File(directoryPayloadOutput, "assets").exists(), "directory payload fails before materialization")

        val symlinkOutput = File(tempRoot, "with-symlink").apply { mkdir() }
        val missingTarget = File(symlinkOutput, "missing")
        Files.createSymbolicLink(File(symlinkOutput, "payload").toPath(), missingTarget.toPath())
        val symlinkError = runCatching {
            BundleDiffReconstruction.unzipFile(zipWithRootEntry.path, symlinkOutput.path, JvmBundleFileSystem)
        }.exceptionOrNull()
        expect(symlinkError is SecurityException && !missingTarget.exists(), "extraction rejects dangling symlink entries")

        val zip = File(tempRoot, "extraction-budget.zip")
        java.util.zip.ZipOutputStream(zip.outputStream()).use { output ->
            for (name in listOf("a", "b")) {
                output.putNextEntry(java.util.zip.ZipEntry(name))
                output.write(ByteArray(8))
                output.closeEntry()
            }
        }
        BundleDiffReconstruction.unzipFile(zip.path, File(tempRoot, "at-budget").path, JvmBundleFileSystem, maxUncompressedBytes = 16)
        expect(File(tempRoot, "at-budget/b").length() == 8L, "extraction accepts the exact cumulative byte limit")
        val overBudget = runCatching {
            BundleDiffReconstruction.unzipFile(zip.path, File(tempRoot, "over-budget").path, JvmBundleFileSystem, maxUncompressedBytes = 15)
        }
        expect(overBudget.exceptionOrNull() is SecurityException, "extraction byte limit raises a terminal security error")
        val overEntryLimit = runCatching {
            BundleDiffReconstruction.unzipFile(zip.path, File(tempRoot, "over-entries").path, JvmBundleFileSystem, maxEntries = 1)
        }
        expect(overEntryLimit.exceptionOrNull() is SecurityException, "extraction entry limit raises a terminal security error")

        // 10. Streaming BSDIFFZ1 bspatch + trailing-byte rejection + ApkAssetIndex + patchedFiles reconstruction
        fun zlibCompress(input: ByteArray): ByteArray {
            val deflater = Deflater(Deflater.BEST_COMPRESSION)
            deflater.setInput(input)
            deflater.finish()
            val out = ByteArrayOutputStream()
            val buf = ByteArray(4096)
            while (!deflater.finished()) {
                val n = deflater.deflate(buf)
                if (n > 0) out.write(buf, 0, n)
            }
            deflater.end()
            return out.toByteArray()
        }
        fun encodeUInt64LE(v: Long): ByteArray = ByteArray(8) { i -> ((v ushr (i * 8)) and 0xFFL).toByte() }
        fun encodeSignMag64LE(v: Long): ByteArray {
            var mag = if (v < 0L) -v else v
            if (v < 0L) mag = mag or Long.MIN_VALUE
            return encodeUInt64LE(mag)
        }
        fun buildPatch(
            triples: List<Triple<Long, Long, Long>>,
            diffBytes: ByteArray,
            extraBytes: ByteArray,
            newSize: Long,
            ctrlSuffix: ByteArray = ByteArray(0),
            diffSuffix: ByteArray = ByteArray(0),
            extraSuffix: ByteArray = ByteArray(0),
        ): ByteArray {
            val ctrlRaw = ByteArrayOutputStream()
            for ((a, c, s) in triples) {
                ctrlRaw.write(encodeSignMag64LE(a))
                ctrlRaw.write(encodeSignMag64LE(c))
                ctrlRaw.write(encodeSignMag64LE(s))
            }
            val ctrlComp = zlibCompress(ctrlRaw.toByteArray()) + ctrlSuffix
            val diffComp = zlibCompress(diffBytes) + diffSuffix
            val extraComp = zlibCompress(extraBytes) + extraSuffix
            val out = ByteArrayOutputStream()
            out.write("BSDIFFZ1".toByteArray(Charsets.US_ASCII))
            out.write(encodeUInt64LE(ctrlComp.size.toLong()))
            out.write(encodeUInt64LE(diffComp.size.toLong()))
            out.write(encodeUInt64LE(newSize))
            out.write(ctrlComp)
            out.write(diffComp)
            out.write(extraComp)
            return out.toByteArray()
        }

        val chunkLen = 140_000
        val oldBin = ByteArray(chunkLen) { i -> ((i * 31 + 7) and 0xFF).toByte() }
        val prefixDiff = ByteArray(70_000) { i -> if (i % 5 == 0) 3.toByte() else 0.toByte() }
        val insertedExtra = "--MIDDLE-INSERT--".toByteArray()
        val suffixStart = 20_000
        val suffixLen = 65_000
        val suffixDiff = ByteArray(suffixLen) { i -> if (i % 7 == 0) 1.toByte() else 0.toByte() }
        val expectedNewOut = ByteArrayOutputStream()
        for (i in prefixDiff.indices) expectedNewOut.write((oldBin[i].toInt() + prefixDiff[i].toInt()) and 0xFF)
        expectedNewOut.write(insertedExtra)
        for (i in 0 until suffixLen) expectedNewOut.write((oldBin[suffixStart + i].toInt() + suffixDiff[i].toInt()) and 0xFF)
        val expectedNew = expectedNewOut.toByteArray()

        val validPatch = buildPatch(
            triples = listOf(
                Triple(prefixDiff.size.toLong(), insertedExtra.size.toLong(), (suffixStart - prefixDiff.size).toLong()),
                Triple(suffixLen.toLong(), 0L, 0L),
            ),
            diffBytes = prefixDiff + suffixDiff,
            extraBytes = insertedExtra,
            newSize = expectedNew.size.toLong(),
        )
        expect(
            BundleBsPatch.apply(oldBin, validPatch, expectedNewSize = expectedNew.size).contentEquals(expectedNew),
            "BundleBsPatch.apply multi-chunk negative-seek roundtrip",
        )
        val oldFile = File(tempRoot, "old.bin").apply { writeBytes(oldBin) }
        val patchFile = File(tempRoot, "patch.bsdiff").apply { writeBytes(validPatch) }
        val outFile = File(tempRoot, "patched.bin")
        val written = BundleBsPatch.applyToFile(oldFile, patchFile, outFile, expectedNewSize = expectedNew.size)
        expect(written == expectedNew.size && outFile.readBytes().contentEquals(expectedNew), "BundleBsPatch.applyToFile roundtrip")

        val mismatchOut = File(tempRoot, "mismatch.bin")
        val mismatchErr = runCatching {
            BundleBsPatch.applyToFile(oldFile, patchFile, mismatchOut, expectedNewSize = expectedNew.size + 1)
        }.exceptionOrNull()
        expect(mismatchErr is BundleDiffReconstructionException.FallbackRequired && !mismatchOut.exists(), "upfront newSize mismatch fails before creating dest")

        val junk = "junk".toByteArray()
        val secondFrame = zlibCompress("second".toByteArray())
        val tamperedList = listOf(
            buildPatch(listOf(Triple(1L, 0L, 0L)), byteArrayOf(0), ByteArray(0), 1L, ctrlSuffix = junk),
            buildPatch(listOf(Triple(1L, 0L, 0L)), byteArrayOf(0), ByteArray(0), 1L, ctrlSuffix = secondFrame),
            buildPatch(listOf(Triple(1L, 0L, 0L)), byteArrayOf(0), ByteArray(0), 1L, diffSuffix = junk),
            buildPatch(listOf(Triple(1L, 0L, 0L)), byteArrayOf(0), ByteArray(0), 1L, diffSuffix = secondFrame),
            buildPatch(listOf(Triple(1L, 0L, 0L)), byteArrayOf(0), ByteArray(0), 1L, extraSuffix = junk),
            buildPatch(listOf(Triple(1L, 0L, 0L)), byteArrayOf(0), ByteArray(0), 1L, extraSuffix = secondFrame),
        )
        for ((idx, tampered) in tamperedList.withIndex()) {
            expect(
                runCatching { BundleBsPatch.apply(byteArrayOf(42), tampered) }.exceptionOrNull() is BundleDiffReconstructionException.FallbackRequired,
                "reject trailing bytes in-memory case $idx",
            )
            val badPatchFile = File(tempRoot, "bad-$idx.bsdiff").apply { writeBytes(tampered) }
            val badOut = File(tempRoot, "bad-out-$idx.bin")
            expect(
                runCatching { BundleBsPatch.applyToFile(oldFile, badPatchFile, badOut) }.exceptionOrNull() is BundleDiffReconstructionException.FallbackRequired,
                "reject trailing bytes file case $idx",
            )
            expect(!badOut.exists(), "failed file patch leaves no output case $idx")
        }

        val bombPatch = buildPatch(listOf(Triple(1L, 0L, 0L)), ByteArray(1024), ByteArray(0), 1L)
        expect(
            runCatching { BundleBsPatch.apply(byteArrayOf(42), bombPatch) }.exceptionOrNull() is BundleDiffReconstructionException.SecurityRejected,
            "zlib bomb rejected as SecurityRejected",
        )

        val emptyTargetPatch = buildPatch(emptyList(), ByteArray(0), ByteArray(0), 0L)
        expect(
            BundleBsPatch.apply(oldBin, emptyTargetPatch, expectedNewSize = 0).isEmpty(),
            "empty target (newSize=0) in-memory roundtrip",
        )
        val emptyPatchFile = File(tempRoot, "empty-target.bsdiff").apply { writeBytes(emptyTargetPatch) }
        val emptyOutFile = File(tempRoot, "empty-target.bin")
        expect(
            BundleBsPatch.applyToFile(oldFile, emptyPatchFile, emptyOutFile, expectedNewSize = 0) == 0 && emptyOutFile.length() == 0L,
            "empty target (newSize=0) applyToFile roundtrip",
        )
        val emptyTargetBomb = buildPatch(emptyList(), byteArrayOf(1), ByteArray(0), 0L)
        expect(
            runCatching { BundleBsPatch.apply(oldBin, emptyTargetBomb, expectedNewSize = 0) }.exceptionOrNull() is BundleDiffReconstructionException.SecurityRejected,
            "empty target bomb rejected as SecurityRejected",
        )

        // ApkAssetIndex: renamed AAPT2 resource (res/VT.mp4) + split APK + BSDiff patched PNG from APK
        val renamedRawBytes = "renamed-aapt2-mp4-bytes".toByteArray()
        val renamedRawHash = sha256Hex(renamedRawBytes)
        val apkWithAssets = File(tempRoot, "app-base.apk")
        java.util.zip.ZipOutputStream(apkWithAssets.outputStream()).use { zos ->
            zos.putNextEntry(java.util.zip.ZipEntry("res/VT.mp4"))
            zos.write(renamedRawBytes)
            zos.closeEntry()
            zos.putNextEntry(java.util.zip.ZipEntry("assets/index.android.bundle"))
            zos.write(oldBin)
            zos.closeEntry()
        }
        val apkIndex = BundleDiffReconstruction.ApkAssetIndex(listOf(apkWithAssets.absolutePath, splitXhdpiApk.absolutePath))
        val patchStaging = File(tempRoot, "staging-bsdiff").apply { mkdirs() }
        File(patchStaging, ".patches").mkdirs()
        File(patchStaging, ".patches/p0000.bsdiff").writeBytes(validPatch)

        val targetMainHash = sha256Hex(expectedNew)
        val baseMainHash = sha256Hex(oldBin)
        val patchMainHash = sha256Hex(validPatch)
        val bsdiffManifestJson = """
            {
              "schemaVersion": 1,
              "patchAlgorithm": "bsdiff-zlib-1",
              "appType": "android",
              "appVersion": "6.9.0",
              "targetBundleVersion": "30382002",
              "targetMetadataSha256": "$targetMainHash",
              "hashAlgorithm": "sha256",
              "changedFiles": {},
              "reusedFiles": {
                "assets/raw/video.mp4": "$renamedRawHash",
                "assets/drawable-xhdpi/icon.png": "$iconHash"
              },
              "reuseSources": {
                "assets/raw/video.mp4": ["res/VT.mp4"]
              },
              "patchedFiles": {
                "main.jsbundle.hbc": {
                  "hash": "$targetMainHash",
                  "basePath": "main.jsbundle.hbc",
                  "baseSha256": "$baseMainHash",
                  "baseSize": ${oldBin.size},
                  "baseSourcePaths": ["assets/index.android.bundle"],
                  "patchPath": ".patches/p0000.bsdiff",
                  "patchSha256": "$patchMainHash",
                  "patchSize": ${validPatch.size},
                  "targetSize": ${expectedNew.size}
                }
              },
              "deletedFiles": []
            }
        """.trimIndent()
        val parsedBsdiff = BundleDiffReconstruction.parseAndValidateManifest(bsdiffManifestJson, "android", "6.9.0", "30382002")
        BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
            parsedBsdiff,
            mapOf(
                "assets/raw/video.mp4" to renamedRawHash,
                "assets/drawable-xhdpi/icon.png" to iconHash,
                "main.jsbundle.hbc" to targetMainHash,
            ),
        )
        BundleDiffReconstruction.reconstruct(
            stagingDir = patchStaging,
            manifest = parsedBsdiff,
            candidateBundleDirs = emptyList(),
            sha256OfFile = ::sha256OfFile,
            fileSystem = JvmBundleFileSystem,
            builtinCopy = { relPath, hints, dest, expectedHash ->
                apkIndex.copyMatchingEntry(
                    candidateEntryNames = hints + BundleDiffReconstruction.builtinCandidateApkResZipEntries(relPath),
                    destinationFile = dest,
                    expectedHash = expectedHash,
                    expectedSize = null,
                    sha256OfFile = ::sha256OfFile,
                )
            },
            builtinExtractBase = { basePath, _, hints, dest, expectedSha, expectedSize ->
                apkIndex.copyMatchingEntry(
                    candidateEntryNames = hints + BundleDiffReconstruction.builtinCandidateApkResZipEntries(basePath),
                    destinationFile = dest,
                    expectedHash = expectedSha,
                    expectedSize = expectedSize.toLong(),
                    sha256OfFile = ::sha256OfFile,
                )
            },
        )
        BundleDiffReconstruction.removePatchesDirectory(patchStaging, JvmBundleFileSystem)
        expect(!File(patchStaging, ".patches").exists(), ".patches directory removed after reconstruction")
        expect(sha256OfFile(File(patchStaging, "assets/raw/video.mp4").absolutePath) == renamedRawHash, "renamed AAPT2 raw asset reconstructed")
        expect(sha256OfFile(File(patchStaging, "assets/drawable-xhdpi/icon.png").absolutePath) == iconHash, "split APK drawable reconstructed")
        expect(sha256OfFile(File(patchStaging, "main.jsbundle.hbc").absolutePath) == targetMainHash, "BSDIFFZ1 patched main.jsbundle.hbc reconstructed")

        // Verify lazy content-hash fallback works even WITHOUT reuseSources hint
        val hashFallbackDest = File(tempRoot, "hash-fallback-video.mp4")
        expect(
            apkIndex.copyMatchingEntry(
                candidateEntryNames = emptyList(),
                destinationFile = hashFallbackDest,
                expectedHash = renamedRawHash,
                expectedSize = null,
                sha256OfFile = ::sha256OfFile,
            ) && sha256OfFile(hashFallbackDest.absolutePath) == renamedRawHash,
            "lazy APK content-hash index finds renamed AAPT2 resource without explicit hint",
        )

        // Regression: patchPath literally named .patches/.base.tmp must NOT collide with APK base temp extraction
        val collisionStaging = File(tempRoot, "patch-collision-staging").apply { mkdirs() }
        File(collisionStaging, ".patches").mkdirs()
        File(collisionStaging, ".patches/.base.tmp").writeBytes(validPatch)
        val collisionManifestJson = """
            {
              "schemaVersion": 1,
              "patchAlgorithm": "${BundleBsPatch.PATCH_ALGORITHM}",
              "appType": "android",
              "appVersion": "6.9.0",
              "targetBundleVersion": "30382002",
              "targetMetadataSha256": "$targetMainHash",
              "hashAlgorithm": "sha256",
              "changedFiles": {},
              "reusedFiles": {},
              "patchedFiles": {
                "main.jsbundle.hbc": {
                  "hash": "$targetMainHash",
                  "basePath": "main.jsbundle.hbc",
                  "baseSha256": "$baseMainHash",
                  "baseSize": ${oldBin.size},
                  "baseSourcePaths": ["assets/index.android.bundle"],
                  "patchPath": ".patches/.base.tmp",
                  "patchSha256": "$patchMainHash",
                  "patchSize": ${validPatch.size},
                  "targetSize": ${expectedNew.size}
                }
              },
              "deletedFiles": []
            }
        """.trimIndent()
        val parsedCollision = BundleDiffReconstruction.parseAndValidateManifest(
            collisionManifestJson,
            "android",
            "6.9.0",
            "30382002",
        )
        BundleDiffReconstruction.reconstruct(
            stagingDir = collisionStaging,
            manifest = parsedCollision,
            candidateBundleDirs = emptyList(),
            sha256OfFile = ::sha256OfFile,
            fileSystem = JvmBundleFileSystem,
            builtinCopy = { _, _, _, _ -> false },
            builtinExtractBase = { basePath, _, hints, dest, expectedSha, expectedSize ->
                apkIndex.copyMatchingEntry(
                    candidateEntryNames = hints + BundleDiffReconstruction.builtinCandidateApkResZipEntries(basePath),
                    destinationFile = dest,
                    expectedHash = expectedSha,
                    expectedSize = expectedSize.toLong(),
                    sha256OfFile = ::sha256OfFile,
                )
            },
        )
        expect(
            sha256OfFile(File(collisionStaging, "main.jsbundle.hbc").absolutePath) == targetMainHash,
            "patchPath .patches/.base.tmp does not collide with unique APK base temp file",
        )

        // =========================================================================
        // 8. Destination path collision rejection (case-insensitive & file/dir)
        // =========================================================================
        val dummyBytes = "collision-test".toByteArray()
        val dummyHash = sha256Hex(dummyBytes)
        val caseCollisionManifest = BundleDiffManifest(
            schemaVersion = 1,
            patchAlgorithm = BundleBsPatch.PATCH_ALGORITHM,
            appType = "android",
            appVersion = "6.9.0",
            baseAppVersion = "6.9.0",
            baseMetadataSha256 = "",
            targetBundleVersion = "30382003",
            targetMetadataSha256 = dummyHash,
            hashAlgorithm = "sha256",
            changedFiles = emptyMap(),
            reusedFiles = linkedMapOf("assets/Icon.png" to dummyHash, "assets/icon.png" to dummyHash),
            reuseSources = emptyMap(),
            patchedFiles = emptyMap(),
            deletedFiles = emptyList(),
        )
        // Android default (case-sensitive FS): distinct-case files are valid (not rejected as collision)
        BundleDiffReconstruction.validateDestinationPathsDisjoint(caseCollisionManifest)
        // Case-insensitive FS mode: distinct-case files collide -> SecurityRejected
        var caseCollisionCaught = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = File(tempRoot, "case-collision").apply { mkdirs() },
                manifest = caseCollisionManifest,
                candidateBundleDirs = emptyList(),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                caseInsensitivePaths = true,
            )
        } catch (_: BundleDiffReconstructionException.SecurityRejected) {
            caseCollisionCaught = true
        }
        expect(caseCollisionCaught, "case-insensitive destination path collision throws SecurityRejected when enabled")

        val prefixCollisionManifest = caseCollisionManifest.copy(
            reusedFiles = linkedMapOf("assets/sub" to dummyHash, "assets/sub/file.png" to dummyHash),
        )
        var prefixCollisionCaught = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = File(tempRoot, "prefix-collision").apply { mkdirs() },
                manifest = prefixCollisionManifest,
                candidateBundleDirs = emptyList(),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
            )
        } catch (_: BundleDiffReconstructionException.SecurityRejected) {
            prefixCollisionCaught = true
        }
        expect(prefixCollisionCaught, "file-vs-directory prefix conflict throws SecurityRejected")

        // =========================================================================
        // 9. Explicit APK hint priority + historical fallback on miss
        // =========================================================================
        val hintDir = File(tempRoot, "hint-priority-history").apply { mkdirs() }
        val hintStaging = File(tempRoot, "hint-priority-staging").apply { mkdirs() }
        val hintBytesA = "apk-hint-file-a".toByteArray()
        val hintBytesB = "apk-hint-file-b".toByteArray()
        val hintHashA = sha256Hex(hintBytesA)
        val hintHashB = sha256Hex(hintBytesB)
        File(hintDir, "assets/raw").mkdirs()
        File(hintDir, "assets/raw/a.bin").writeBytes(hintBytesA)
        File(hintDir, "assets/raw/b.bin").writeBytes(hintBytesB)

        val callOrder = java.util.Collections.synchronizedList(ArrayList<String>())
        val hintTelemetry = BundleDiffPerfTelemetry()
        val hintManifest = BundleDiffManifest(
            schemaVersion = 1,
            patchAlgorithm = BundleBsPatch.PATCH_ALGORITHM,
            appType = "android",
            appVersion = "6.9.0",
            baseAppVersion = "6.9.0",
            baseMetadataSha256 = "",
            targetBundleVersion = "30382003",
            targetMetadataSha256 = hintHashA,
            hashAlgorithm = "sha256",
            changedFiles = emptyMap(),
            reusedFiles = linkedMapOf(
                "assets/raw/a.bin" to hintHashA,
                "assets/raw/b.bin" to hintHashB,
            ),
            reuseSources = linkedMapOf(
                "assets/raw/a.bin" to listOf("res/a_.bin"),
                "assets/raw/b.bin" to listOf("res/b_.bin"),
            ),
            patchedFiles = emptyMap(),
            deletedFiles = emptyList(),
        )
        BundleDiffReconstruction.reconstruct(
            stagingDir = hintStaging,
            manifest = hintManifest,
            candidateBundleDirs = listOf(hintDir),
            sha256OfFile = { p ->
                if (p.startsWith(hintDir.absolutePath)) callOrder.add("history:${File(p).name}")
                sha256OfFile(p)
            },
            fileSystem = JvmBundleFileSystem,
            builtinCopy = { relPath, _, dest, _ ->
                callOrder.add("builtin:$relPath")
                if (relPath == "assets/raw/a.bin") {
                    dest.writeBytes(hintBytesA)
                    true
                } else {
                    false // Force fallback to historical OTA dir for b.bin
                }
            },
            reuseConcurrency = 1,
            telemetry = hintTelemetry,
        )
        expect(
            !callOrder.contains("history:a.bin") && callOrder.contains("builtin:assets/raw/a.bin"),
            "explicit APK hint tries builtin BEFORE history and skips history scan on hit",
        )
        expect(
            callOrder.indexOf("builtin:assets/raw/b.bin") < callOrder.indexOf("history:b.bin"),
            "explicit APK hint miss cleanly falls back to historical candidateBundleDirs",
        )
        val hintLogLine = hintTelemetry.formatLogLine(
            platform = "android",
            appVersion = "6.9.0",
            bundleVersion = "30382003",
            outcome = "success",
            fallback = false,
        )
        expect(hintLogLine.startsWith("[ota-diff-perf] {"), "telemetry log line has [ota-diff-perf] JSON prefix")
        expect(hintLogLine.contains("\"reuseHitHintFirst\":1"), "telemetry records reuseHitHintFirst=1")
        expect(hintLogLine.contains("\"reuseHitBuiltin\":1"), "telemetry records reuseHitBuiltin=1")
        expect(hintLogLine.contains("\"reuseHitHistory\":1"), "telemetry records reuseHitHistory=1")
        expect(!hintLogLine.contains(tempRoot.absolutePath), "telemetry log line contains no filesystem paths")
        expect(!hintLogLine.contains(hintHashA) && !hintLogLine.contains(hintHashB), "telemetry log line contains no file hashes")

        // =========================================================================
        // 10. Dual-worker reuse + atomic byte budget + built-in byte limit
        // =========================================================================
        val multiHistory = File(tempRoot, "dual-history").apply { mkdirs() }
        val multiStaging = File(tempRoot, "dual-staging").apply { mkdirs() }
        val multiReused = LinkedHashMap<String, String>()
        val multiPayloads = HashMap<String, ByteArray>()
        for (i in 0 until 8) {
            val rel = "assets/item-$i.bin"
            val bytes = ByteArray(256) { ((i * 31 + it) and 0xFF).toByte() }
            multiPayloads[rel] = bytes
            multiReused[rel] = sha256Hex(bytes)
            val f = File(multiHistory, rel)
            f.parentFile?.mkdirs()
            f.writeBytes(bytes)
        }
        val dualManifest = hintManifest.copy(reusedFiles = multiReused, reuseSources = emptyMap())
        val dualTelemetry = BundleDiffPerfTelemetry()
        BundleDiffReconstruction.reconstruct(
            stagingDir = multiStaging,
            manifest = dualManifest,
            candidateBundleDirs = listOf(multiHistory),
            sha256OfFile = ::sha256OfFile,
            fileSystem = JvmBundleFileSystem,
            builtinCopy = { _, _, _, _ -> false },
            reuseConcurrency = 2,
            telemetry = dualTelemetry,
        )
        for ((rel, expectedHash) in multiReused) {
            expect(
                sha256OfFile(File(multiStaging, rel).absolutePath) == expectedHash,
                "dual-worker reused $rel matches expected hash",
            )
        }
        val dualLog = dualTelemetry.formatLogLine("android", "6.9.0", "30382003", "success", false)
        expect(dualLog.contains("\"workers\":2") && dualLog.contains("\"reused\":8"), "dual-worker telemetry reports workers=2, reused=8")

        // Atomic byte budget exceeded under dual-worker history reuse -> SecurityRejected
        var historyBudgetRejected = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = File(tempRoot, "dual-budget-history").apply { mkdirs() },
                manifest = dualManifest,
                candidateBundleDirs = listOf(multiHistory),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                maxTotalBytes = 1000L, // 8 * 256 = 2048 > 1000
                reuseConcurrency = 2,
            )
        } catch (_: BundleDiffReconstructionException.SecurityRejected) {
            historyBudgetRejected = true
        }
        expect(historyBudgetRejected, "dual-worker atomic byte budget rejects oversized history reuse")

        // Built-in reuse exceeding maxTotalBytes -> SecurityRejected & destination cleaned up
        val builtinBudgetStaging = File(tempRoot, "dual-budget-builtin").apply { mkdirs() }
        var builtinBudgetRejected = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = builtinBudgetStaging,
                manifest = dualManifest,
                candidateBundleDirs = emptyList(),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { relPath, _, dest, _ ->
                    val payload = multiPayloads[relPath] ?: return@reconstruct false
                    dest.writeBytes(payload)
                    true
                },
                maxTotalBytes = 1000L,
                reuseConcurrency = 2,
            )
        } catch (_: BundleDiffReconstructionException.SecurityRejected) {
            builtinBudgetRejected = true
        }
        expect(builtinBudgetRejected, "dual-worker atomic byte budget rejects oversized builtin reuse")

        // Pre-write built-in reservation: stops BEFORE writing file bytes when budget is exceeded,
        // and releases reservation when candidate is discarded.
        val preWriteStaging = File(tempRoot, "prewrite-builtin-budget").apply { mkdirs() }
        val preWriteBytesWritten = java.util.concurrent.atomic.AtomicInteger(0)
        var preWriteRejected = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = preWriteStaging,
                manifest = dualManifest,
                candidateBundleDirs = emptyList(),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                maxTotalBytes = 600L, // fits at most 2 * 256 = 512 bytes
                reuseConcurrency = 2,
                builtinCopyWithBudget = { relPath, _, dest, _, reserveBytes, _ ->
                    val payload = multiPayloads[relPath] ?: return@reconstruct false
                    if (!reserveBytes(payload.size.toLong())) {
                        throw BundleDiffReconstructionException.SecurityRejected("pre-write budget exceeded")
                    }
                    dest.writeBytes(payload)
                    preWriteBytesWritten.addAndGet(payload.size)
                    true
                },
            )
        } catch (_: BundleDiffReconstructionException.SecurityRejected) {
            preWriteRejected = true
        }
        expect(preWriteRejected, "pre-write built-in budget rejects oversized write before touching disk")
        expect(
            preWriteBytesWritten.get() <= 600,
            "pre-write built-in reservation never writes more than maxTotalBytes (${preWriteBytesWritten.get()} <= 600)",
        )

        // Regression (PRRT_kwDOQmw97c7G7N3i): oversized UNMATCHED APK candidate must NOT throw SecurityRejected
        // or block a smaller matching candidate; oversized MATCHING APK candidate MUST throw SecurityRejected without writing.
        val budgetApk = File(tempRoot, "budget-candidates.apk")
        val oversizedUnmatched = ByteArray(500) { 0x55 }
        val smallMatching = ByteArray(100) { 0x33 }
        val smallMatchingHash = sha256Hex(smallMatching)
        val oversizedMatching = ByteArray(500) { 0x77 }
        val oversizedMatchingHash = sha256Hex(oversizedMatching)
        java.util.zip.ZipOutputStream(java.io.FileOutputStream(budgetApk)).use { zos ->
            for ((name, bytes) in listOf(
                "res/wrong_big.bin" to oversizedUnmatched,
                "res/good_small.bin" to smallMatching,
                "res/match_big.bin" to oversizedMatching,
            )) {
                zos.putNextEntry(java.util.zip.ZipEntry(name))
                zos.write(bytes)
                zos.closeEntry()
            }
        }
        val destSkipBig = File(tempRoot, "dest-skip-big.bin")
        var remainingA = 200L
        val skippedOk = BundleDiffReconstruction.copyMatchingZipEntryFromApks(
            apkPaths = listOf(budgetApk.absolutePath),
            candidateEntryNames = listOf("res/wrong_big.bin", "res/good_small.bin"),
            destinationFile = destSkipBig,
            expectedHash = smallMatchingHash,
            sha256OfFile = ::sha256OfFile,
            reserveBytes = { bytes ->
                if (bytes > remainingA) false else { remainingA -= bytes; true }
            },
            releaseBytes = { bytes -> remainingA += bytes },
        )
        expect(
            skippedOk && sha256OfFile(destSkipBig.absolutePath) == smallMatchingHash && remainingA == 100L,
            "oversized unmatched APK candidate is skipped without SecurityRejected so smaller matching candidate succeeds",
        )

        val destRejectBigMatch = File(tempRoot, "dest-reject-big-match.bin")
        var remainingB = 200L
        var bigMatchRejected = false
        try {
            BundleDiffReconstruction.copyMatchingZipEntryFromApks(
                apkPaths = listOf(budgetApk.absolutePath),
                candidateEntryNames = listOf("res/match_big.bin"),
                destinationFile = destRejectBigMatch,
                expectedHash = oversizedMatchingHash,
                sha256OfFile = ::sha256OfFile,
                reserveBytes = { bytes ->
                    if (bytes > remainingB) false else { remainingB -= bytes; true }
                },
                releaseBytes = { bytes -> remainingB += bytes },
            )
        } catch (_: BundleDiffReconstructionException.SecurityRejected) {
            bigMatchRejected = true
        }
        expect(
            bigMatchRejected && !destRejectBigMatch.exists() && remainingB == 200L,
            "oversized matching APK candidate throws SecurityRejected without writing to staging",
        )

        // =========================================================================
        // 11. Regression: Dual-worker callback exceptions caught, joined, propagated
        // =========================================================================
        // 11a. sha256OfFile throws IllegalStateException in one worker while another is active
        val activeWorkersA = java.util.concurrent.atomic.AtomicInteger(0)
        val shaCallsA = java.util.concurrent.atomic.AtomicInteger(0)
        var shaExceptionPropagated = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = File(tempRoot, "dual-exc-sha").apply { mkdirs() },
                manifest = dualManifest,
                candidateBundleDirs = listOf(multiHistory),
                sha256OfFile = { p ->
                    activeWorkersA.incrementAndGet()
                    try {
                        val n = shaCallsA.incrementAndGet()
                        if (n == 1) {
                            throw IllegalStateException("injected-sha256-boom")
                        }
                        Thread.sleep(25)
                        sha256OfFile(p)
                    } finally {
                        activeWorkersA.decrementAndGet()
                    }
                },
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                reuseConcurrency = 2,
            )
        } catch (e: BundleDiffReconstructionException.FallbackRequired) {
            shaExceptionPropagated = e.message?.contains("injected-sha256-boom") == true
        }
        expect(shaExceptionPropagated, "dual-worker sha256 callback exception surfaces as recoverable FallbackRequired")
        expect(activeWorkersA.get() == 0, "all dual workers joined before sha256 exception returns")

        // 11b. builtinCopy throws SecurityRejected while another worker throws RuntimeException -> SecurityRejected wins
        val activeWorkersB = java.util.concurrent.atomic.AtomicInteger(0)
        val startedLatchB = java.util.concurrent.CountDownLatch(2)
        val builtinCallsB = java.util.concurrent.atomic.AtomicInteger(0)
        var secExceptionWon = false
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = File(tempRoot, "dual-exc-builtin").apply { mkdirs() },
                manifest = dualManifest,
                candidateBundleDirs = emptyList(),
                sha256OfFile = ::sha256OfFile,
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ ->
                    activeWorkersB.incrementAndGet()
                    try {
                        val n = builtinCallsB.incrementAndGet()
                        startedLatchB.countDown()
                        startedLatchB.await(2, java.util.concurrent.TimeUnit.SECONDS)
                        if (n == 1) {
                            throw RuntimeException("secondary-runtime-error")
                        } else {
                            Thread.sleep(15)
                            throw BundleDiffReconstructionException.SecurityRejected("injected-security-rejected")
                        }
                    } finally {
                        activeWorkersB.decrementAndGet()
                    }
                },
                reuseConcurrency = 2,
            )
        } catch (e: BundleDiffReconstructionException.SecurityRejected) {
            secExceptionWon = e.message == "injected-security-rejected"
        }
        expect(secExceptionWon, "SecurityRejected from dual-worker builtinCopy takes precedence over RuntimeException")
        expect(activeWorkersB.get() == 0, "all dual workers joined before builtinCopy exception returns")

        // 11c. fileSystem.lstat throws IOException during worker reuse
        val activeWorkersC = java.util.concurrent.atomic.AtomicInteger(0)
        val lstatCallsC = java.util.concurrent.atomic.AtomicInteger(0)
        var fsExceptionPropagated = false
        val throwingFs = object : BundleFileSystem by JvmBundleFileSystem {
            override fun lstat(file: File): com.margelo.nitro.reactnativebundlecrypto.BundleFileStat? {
                if (file.absolutePath.startsWith(multiHistory.absolutePath)) {
                    activeWorkersC.incrementAndGet()
                    try {
                        if (lstatCallsC.incrementAndGet() == 1) {
                            throw java.io.IOException("injected-fs-io-error")
                        }
                        Thread.sleep(20)
                        return JvmBundleFileSystem.lstat(file)
                    } finally {
                        activeWorkersC.decrementAndGet()
                    }
                }
                return JvmBundleFileSystem.lstat(file)
            }
        }
        try {
            BundleDiffReconstruction.reconstruct(
                stagingDir = File(tempRoot, "dual-exc-fs").apply { mkdirs() },
                manifest = dualManifest,
                candidateBundleDirs = listOf(multiHistory),
                sha256OfFile = ::sha256OfFile,
                fileSystem = throwingFs,
                builtinCopy = { _, _, _, _ -> false },
                reuseConcurrency = 2,
            )
        } catch (e: BundleDiffReconstructionException.FallbackRequired) {
            fsExceptionPropagated = e.message?.contains("injected-fs-io-error") == true
        }
        expect(fsExceptionPropagated, "dual-worker fileSystem IOException surfaces as recoverable FallbackRequired")
        expect(activeWorkersC.get() == 0, "all dual workers joined before fileSystem exception returns")

        // =========================================================================
        // 12. Regression: Tentative built-in reservation must not cause false
        //     SecurityRejected on concurrent history/built-in worker
        // =========================================================================
        run {
            val tentHistory = File(tempRoot, "tent-history").apply { mkdirs() }
            val p1 = ByteArray(100) { 0x11 }
            val p2 = ByteArray(200) { 0x22 }
            val p3 = ByteArray(200) { 0x33 }
            val p4 = ByteArray(200) { 0x44 }
            val h1 = sha256Hex(p1)
            val h2 = sha256Hex(p2)
            val h3 = sha256Hex(p3)
            val h4 = sha256Hex(p4)
            File(tentHistory, "h2.bin").writeBytes(p2)
            File(tentHistory, "h3.bin").writeBytes(p3)
            File(tentHistory, "h4.bin").writeBytes(p4)

            val tentManifest = BundleDiffManifest(
                schemaVersion = 1,
                patchAlgorithm = BundleBsPatch.PATCH_ALGORITHM,
                appType = "android",
                appVersion = "6.9.0",
                baseAppVersion = "6.9.0",
                baseMetadataSha256 = h1,
                targetBundleVersion = "20260401",
                targetMetadataSha256 = h1,
                hashAlgorithm = "sha256",
                changedFiles = emptyMap(),
                reusedFiles = linkedMapOf(
                    "hint.bin" to h1,
                    "h2.bin" to h2,
                    "h3.bin" to h3,
                    "h4.bin" to h4,
                ),
                reuseSources = mapOf("hint.bin" to listOf("res/hint.bin")),
                patchedFiles = emptyMap(),
                deletedFiles = emptyList(),
            )

            // 12a. Worker A holds 900 tentative bytes (unmatched candidate) out of 1000 maxTotalBytes
            //      while Worker B tries to reserve 200 bytes for a verified history file -> Worker B
            //      waits until Worker A releases its tentative 900 bytes, and all 4 items succeed (700 <= 1000).
            val tentativeHeldLatch = CountDownLatch(1)
            val workerBReachedHistoryLatch = CountDownLatch(1)
            val tentStagingA = File(tempRoot, "tent-staging-a").apply { mkdirs() }
            BundleDiffReconstruction.reconstruct(
                stagingDir = tentStagingA,
                manifest = tentManifest,
                candidateBundleDirs = listOf(tentHistory),
                sha256OfFile = { path ->
                    if (path.startsWith(tentHistory.absolutePath)) {
                        tentativeHeldLatch.await(3, TimeUnit.SECONDS)
                        workerBReachedHistoryLatch.countDown()
                    }
                    sha256OfFile(path)
                },
                fileSystem = JvmBundleFileSystem,
                builtinCopy = { _, _, _, _ -> false },
                maxTotalBytes = 1000L,
                reuseConcurrency = 2,
                builtinCopyWithBudget = { relPath, _, destFile, _, reserveBytes, releaseBytes ->
                    if (relPath != "hint.bin") return@reconstruct false
                    // First simulate an unverified 900-byte APK candidate holding tentative budget.
                    check(reserveBytes(900L)) { "expected initial 900-byte tentative reservation to succeed" }
                    tentativeHeldLatch.countDown()
                    workerBReachedHistoryLatch.await(3, TimeUnit.SECONDS)
                    // Give Worker B time to enter reserveTentative(200) and block on budgetLock.
                    Thread.sleep(40)
                    // Candidate hash mismatches -> release tentative 900 bytes.
                    releaseBytes(900L)
                    // Next candidate is the real 100-byte match.
                    check(reserveBytes(100L)) { "expected 100-byte reservation to succeed" }
                    destFile.writeBytes(p1)
                    true
                },
            )
            expect(
                sha256OfFile(File(tentStagingA, "hint.bin").absolutePath) == h1 &&
                    sha256OfFile(File(tentStagingA, "h2.bin").absolutePath) == h2 &&
                    sha256OfFile(File(tentStagingA, "h3.bin").absolutePath) == h3 &&
                    sha256OfFile(File(tentStagingA, "h4.bin").absolutePath) == h4,
                "tentative unmatched reservation released cleanly without false SecurityRejected on peer worker",
            )

            // 12b. When Worker A's 900-byte candidate DOES match & commit, Worker B wakes up and
            //      rejects with SecurityRejected because committed 900 + 200 > 1000.
            val pBig = ByteArray(900) { 0x55 }
            val hBig = sha256Hex(pBig)
            val overflowManifest = tentManifest.copy(
                reusedFiles = linkedMapOf(
                    "hint.bin" to hBig,
                    "h2.bin" to h2,
                    "h3.bin" to h3,
                    "h4.bin" to h4,
                ),
            )
            val heldCommitLatch = CountDownLatch(1)
            val peerWaitingLatch = CountDownLatch(1)
            val tentStagingB = File(tempRoot, "tent-staging-b").apply { mkdirs() }
            val commitOverflowErr = runCatching {
                BundleDiffReconstruction.reconstruct(
                    stagingDir = tentStagingB,
                    manifest = overflowManifest,
                    candidateBundleDirs = listOf(tentHistory),
                    sha256OfFile = { path ->
                        if (path.startsWith(tentHistory.absolutePath)) {
                            heldCommitLatch.await(3, TimeUnit.SECONDS)
                            peerWaitingLatch.countDown()
                        }
                        sha256OfFile(path)
                    },
                    fileSystem = JvmBundleFileSystem,
                    builtinCopy = { _, _, _, _ -> false },
                    maxTotalBytes = 1000L,
                    reuseConcurrency = 2,
                    builtinCopyWithBudget = { relPath, _, destFile, _, reserveBytes, _ ->
                        if (relPath != "hint.bin") return@reconstruct false
                        check(reserveBytes(900L)) { "expected 900-byte tentative reservation" }
                        heldCommitLatch.countDown()
                        peerWaitingLatch.await(3, TimeUnit.SECONDS)
                        Thread.sleep(40)
                        destFile.writeBytes(pBig)
                        true
                    },
                )
            }.exceptionOrNull()
            expect(
                commitOverflowErr is BundleDiffReconstructionException.SecurityRejected,
                "committed 900-byte file + 200-byte peer still rejects with SecurityRejected",
            )

            // 12c. External cancellation while Worker B waits for tentative budget returns FallbackRequired,
            //      never spurious SecurityRejected.
            val cancelFlag = java.util.concurrent.atomic.AtomicBoolean(false)
            val heldCancelLatch = CountDownLatch(1)
            val peerCancelLatch = CountDownLatch(1)
            val tentStagingC = File(tempRoot, "tent-staging-c").apply { mkdirs() }
            val cancelErr = runCatching {
                BundleDiffReconstruction.reconstruct(
                    stagingDir = tentStagingC,
                    manifest = tentManifest,
                    candidateBundleDirs = listOf(tentHistory),
                    sha256OfFile = { path ->
                        if (path.startsWith(tentHistory.absolutePath)) {
                            heldCancelLatch.await(3, TimeUnit.SECONDS)
                            peerCancelLatch.countDown()
                        }
                        sha256OfFile(path)
                    },
                    fileSystem = JvmBundleFileSystem,
                    builtinCopy = { _, _, _, _ -> false },
                    maxTotalBytes = 1000L,
                    reuseConcurrency = 2,
                    isCancelled = { cancelFlag.get() },
                    builtinCopyWithBudget = { relPath, _, _, _, reserveBytes, releaseBytes ->
                        if (relPath != "hint.bin") return@reconstruct false
                        check(reserveBytes(900L))
                        heldCancelLatch.countDown()
                        peerCancelLatch.await(3, TimeUnit.SECONDS)
                        Thread.sleep(40)
                        cancelFlag.set(true)
                        Thread.sleep(80)
                        releaseBytes(900L)
                        false
                    },
                )
            }.exceptionOrNull()
            expect(
                cancelErr is BundleDiffReconstructionException.FallbackRequired,
                "cancellation while waiting for tentative budget surfaces FallbackRequired (not SecurityRejected)",
            )
        }

        // =========================================================================
        // 13. Regression: O(N) validateDestinationPathsDisjoint handles '-' < '/'
        //     component order and deep paths without quadratic prefix sets
        // =========================================================================
        run {
            val dummyHash = "d".repeat(64)
            val hyphenTrapManifest = BundleDiffManifest(
                schemaVersion = 1,
                patchAlgorithm = BundleBsPatch.PATCH_ALGORITHM,
                appType = "android",
                appVersion = "6.9.0",
                baseAppVersion = "6.9.0",
                baseMetadataSha256 = dummyHash,
                targetBundleVersion = "20260402",
                targetMetadataSha256 = dummyHash,
                hashAlgorithm = "sha256",
                changedFiles = mapOf(
                    "a" to dummyHash,
                    "a-b" to dummyHash,
                    "a/c" to dummyHash,
                ),
                reusedFiles = emptyMap(),
                reuseSources = emptyMap(),
                patchedFiles = emptyMap(),
                deletedFiles = emptyList(),
            )
            val hyphenConflict = runCatching {
                BundleDiffReconstruction.validateDestinationPathsDisjoint(hyphenTrapManifest)
            }.exceptionOrNull()
            expect(
                hyphenConflict is BundleDiffReconstructionException.SecurityRejected,
                "validateDestinationPathsDisjoint catches a vs a/c even when a-b sits between them in ASCII",
            )

            val deepPrefix = (1..2000).joinToString("/") { "d" }
            val deepOkManifest = hyphenTrapManifest.copy(
                changedFiles = mapOf(
                    "$deepPrefix/leaf1.bin" to dummyHash,
                    "$deepPrefix/leaf2.bin" to dummyHash,
                ),
            )
            BundleDiffReconstruction.validateDestinationPathsDisjoint(deepOkManifest)
            assertions += 1

            val deepConflictManifest = hyphenTrapManifest.copy(
                changedFiles = mapOf(
                    deepPrefix to dummyHash,
                    "$deepPrefix/leaf1.bin" to dummyHash,
                ),
            )
            val deepConflict = runCatching {
                BundleDiffReconstruction.validateDestinationPathsDisjoint(deepConflictManifest)
            }.exceptionOrNull()
            expect(
                deepConflict is BundleDiffReconstructionException.SecurityRejected,
                "validateDestinationPathsDisjoint catches 2000-level deep prefix collision in O(N) memory",
            )

            // Unicode canonical equivalence (NFC vs NFD) must be rejected even when caseInsensitive=false.
            val nfcNfdDirConflict = runCatching {
                BundleDiffReconstruction.validateDestinationPathsDisjoint(
                    hyphenTrapManifest.copy(
                        changedFiles = mapOf(
                            "assets/caf\u00E9" to dummyHash,
                            "assets/cafe\u0301/icon.png" to dummyHash,
                        ),
                    ),
                    caseInsensitive = false,
                )
            }.exceptionOrNull()
            expect(
                nfcNfdDirConflict is BundleDiffReconstructionException.SecurityRejected,
                "validateDestinationPathsDisjoint catches NFC vs NFD file/directory conflict",
            )

            val nfcNfdSameConflict = runCatching {
                BundleDiffReconstruction.validateDestinationPathsDisjoint(
                    hyphenTrapManifest.copy(
                        changedFiles = mapOf(
                            "assets/caf\u00E9" to dummyHash,
                            "assets/cafe\u0301" to dummyHash,
                        ),
                    ),
                    caseInsensitive = false,
                )
            }.exceptionOrNull()
            expect(
                nfcNfdSameConflict is BundleDiffReconstructionException.SecurityRejected,
                "validateDestinationPathsDisjoint catches NFC vs NFD duplicate filename conflict",
            )
        }

        // =========================================================================
        // 14. Security regressions: control JSON parser depth cap, case-insensitive
        //     reserved control files, version "..", resolveTrustedMetadataSha256
        //     fallback order, unzipFile hardening, symlink-safe delete
        // =========================================================================
        run {
            // 14a. Malformed and deeply nested control JSON must take the full fallback path.
            val deepObjectJson = buildString {
                repeat(128) { append("{\"a\":") }
                append("1")
                repeat(128) { append('}') }
            }
            val deepObjErr = runCatching {
                BundleDiffReconstruction.parseAndValidateManifest(
                    jsonContent = deepObjectJson,
                    expectedAppType = "android",
                    expectedAppVersion = "6.9.0",
                    expectedBundleVersion = "20260402",
                )
            }.exceptionOrNull()
            expect(
                deepObjErr is BundleDiffReconstructionException.FallbackRequired,
                "control JSON parser rejects deeply nested JSON objects cleanly without StackOverflowError",
            )

            fun nested(depth: Int) = """{"x":""" + "[".repeat(depth - 1) + "0" + "]".repeat(depth - 1) + "}"
            for (depth in listOf(31, 32, 33)) {
                expect(runCatching { BundleDiffReconstruction.parseControlObject(nested(depth)) }.isSuccess ==
                    (depth <= 32), "control JSON nesting limit at $depth")
            }
            val types = BundleDiffReconstruction.parseControlObject("""{"int":1,"decimal":1.0,"exp":1e0,"str":"a\nb"}""")
            expect(types["int"] == 1L && types["decimal"] is Double && types["exp"] is Double &&
                types["str"] == "a\nb", "strict integer tokens and escapes")
            for (invalid in listOf("[]", "null", "{x:1}", "{}{}", "{} trailing", """{"n":01}""", "/*x*/{}")) {
                expect(runCatching { BundleDiffReconstruction.parseControlObject(invalid) }.isFailure,
                    "control JSON rejects non-object or non-standard syntax: $invalid")
            }

            val deepArrayJson = buildString {
                append("{\"x\":")
                repeat(128) { append('[') }
                append("1")
                repeat(128) { append(']') }
                append('}')
            }
            val deepArrErr = runCatching {
                BundleDiffReconstruction.parseAndValidateManifest(
                    jsonContent = deepArrayJson,
                    expectedAppType = "android",
                    expectedAppVersion = "6.9.0",
                    expectedBundleVersion = "20260402",
                )
            }.exceptionOrNull()
            expect(
                deepArrErr is BundleDiffReconstructionException.FallbackRequired,
                "control JSON parser rejects deeply nested JSON arrays cleanly without StackOverflowError",
            )

            val deepDescFile = File(tempRoot, "deep-descriptor.json").apply { writeText(deepObjectJson) }
            expect(
                BundleDiffReconstruction.readDescriptor(deepDescFile, "6.9.0", "20260402") == null,
                "readDescriptor returns null on deeply nested JSON without StackOverflowError",
            )

            // 14b. Case-insensitive reserved control files & isSafeVersionComponent ".."
            for (badPath in listOf(
                "metadata.json",
                "Metadata.json",
                "METADATA.JSON",
                "metadata.json/evil",
                "Metadata.json/evil",
                "diff-manifest.json",
                "Diff-Manifest.json",
                "DIFF-MANIFEST.JSON/sub",
                ".patches",
                ".Patches",
                ".PATCHES/1.bsdiff",
            )) {
                expect(
                    !BundleDiffReconstruction.isSafeRelativeBundlePath(badPath),
                    "isSafeRelativeBundlePath rejects reserved control path $badPath",
                )
            }
            expect(
                BundleDiffReconstruction.isSafeRelativeBundlePath("assets/metadata.json"),
                "isSafeRelativeBundlePath still allows nested assets/metadata.json",
            )

            val dummyHash = "b".repeat(64)
            for (badPath in listOf("Metadata.json", "Diff-Manifest.json", ".Patches/p.bsdiff")) {
                val manifest = BundleDiffManifest(
                    schemaVersion = 1,
                    patchAlgorithm = BundleBsPatch.PATCH_ALGORITHM,
                    appType = "android",
                    appVersion = "6.9.0",
                    baseAppVersion = "6.9.0",
                    baseMetadataSha256 = dummyHash,
                    targetBundleVersion = "20260402",
                    targetMetadataSha256 = dummyHash,
                    hashAlgorithm = "sha256",
                    changedFiles = mapOf(badPath to dummyHash),
                    reusedFiles = emptyMap(),
                    reuseSources = emptyMap(),
                    patchedFiles = emptyMap(),
                    deletedFiles = emptyList(),
                )
                val err = runCatching {
                    BundleDiffReconstruction.validateDestinationPathsDisjoint(manifest, caseInsensitive = true)
                }.exceptionOrNull()
                expect(
                    err is BundleDiffReconstructionException.SecurityRejected,
                    "validateDestinationPathsDisjoint rejects $badPath",
                )
            }

            expect(BundleDiffReconstruction.isSafeVersionComponent("1..2"), "legacy version with internal dots")
            for (badVer in listOf("..", ".1", "1.", "")) {
                expect(
                    !BundleDiffReconstruction.isSafeVersionComponent(badVer),
                    "isSafeVersionComponent rejects $badVer",
                )
            }
            expect(
                BundleDiffReconstruction.isSafeVersionComponent("6.9.0-rc_1"),
                "isSafeVersionComponent accepts valid version",
            )

            // 14c. resolveTrustedMetadataSha256ForPackageVerify checks descriptor.fallbackRequired BEFORE inMemoryVerified
            val fullSha = "1".repeat(64)
            val diffSha = "2".repeat(64)
            val metaSha = "3".repeat(64)
            val inMem = BundleDiffReconstruction.VerifiedDiffMetadata(
                fullSha256 = fullSha,
                diffSha256 = diffSha,
                metadataSha256 = metaSha,
            )
            val fallbackDesc = BundleDiffReconstruction.DiffArchiveDescriptor(
                appVersion = "6.9.0",
                bundleVersion = "20260402",
                downloadUrl = "https://cdn.onekey.so/bundle.zip",
                fileSize = 100.0,
                sha256 = fullSha,
                diffSha256 = diffSha,
                signature = "SIG",
                fallbackRequired = true,
            )
            expect(
                BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                    suppliedFullSha256 = fullSha,
                    suppliedSignature = "SIG",
                    inMemoryVerified = inMem,
                    descriptor = fallbackDesc,
                    persistedAscSignature = "SIG",
                    suppliedDiffSha256 = diffSha,
                    verifySignatureAndExtractMetadataSha256 = { metaSha },
                ) == null,
                "resolveTrustedMetadataSha256ForPackageVerify rejects fallbackRequired descriptor even when inMemoryVerified matches",
            )
            expect(
                BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                    suppliedFullSha256 = fullSha,
                    suppliedSignature = null,
                    inMemoryVerified = inMem,
                    descriptor = fallbackDesc.copy(fallbackRequired = false),
                    persistedAscSignature = null,
                    suppliedDiffSha256 = diffSha,
                    verifySignatureAndExtractMetadataSha256 = { null },
                ) == metaSha,
                "resolveTrustedMetadataSha256ForPackageVerify returns inMemoryVerified when descriptor is valid and not fallbackRequired",
            )

            // 14d. unzipFile rejects backslashes, NUL bytes, duplicate entries, empty/non-ZIP streams, and intermediate symlink parents
            val backslashZip = File(tempRoot, "backslash.zip")
            java.util.zip.ZipOutputStream(backslashZip.outputStream()).use { zos ->
                zos.putNextEntry(java.util.zip.ZipEntry("assets\\evil.js"))
                zos.write("x".toByteArray())
                zos.closeEntry()
            }
            val backslashErr = runCatching {
                BundleDiffReconstruction.unzipFile(backslashZip.path, File(tempRoot, "out-backslash").path, JvmBundleFileSystem)
            }.exceptionOrNull()
            expect(backslashErr is SecurityException, "unzipFile rejects backslash path entries")

            val nulZip = File(tempRoot, "nul.zip")
            java.util.zip.ZipOutputStream(nulZip.outputStream()).use { zos ->
                zos.putNextEntry(java.util.zip.ZipEntry("assets/bad\u0000name.js"))
                zos.write("x".toByteArray())
                zos.closeEntry()
            }
            val nulErr = runCatching {
                BundleDiffReconstruction.unzipFile(nulZip.path, File(tempRoot, "out-nul").path, JvmBundleFileSystem)
            }.exceptionOrNull()
            expect(nulErr is SecurityException, "unzipFile rejects NUL byte in entry names")

            // Build a raw ZIP with two duplicate "dup.txt" entries (ZipOutputStream forbids duplicate names natively).
            val dupZip = File(tempRoot, "dup.zip")
            val singleZip = File(tempRoot, "single.zip")
            java.util.zip.ZipOutputStream(singleZip.outputStream()).use { zos ->
                zos.putNextEntry(java.util.zip.ZipEntry("dup.txt"))
                zos.write("first".toByteArray())
                zos.closeEntry()
                zos.putNextEntry(java.util.zip.ZipEntry("alt.txt"))
                zos.write("second".toByteArray())
                zos.closeEntry()
            }
            val patchedBytes = singleZip.readBytes()
            val needle = "alt.txt".toByteArray(Charsets.US_ASCII)
            val repl = "dup.txt".toByteArray(Charsets.US_ASCII)
            for (i in 0..(patchedBytes.size - needle.size)) {
                if (needle.indices.all { j -> patchedBytes[i + j] == needle[j] }) {
                    System.arraycopy(repl, 0, patchedBytes, i, repl.size)
                }
            }
            dupZip.writeBytes(patchedBytes)
            val dupErr = runCatching {
                BundleDiffReconstruction.unzipFile(dupZip.path, File(tempRoot, "out-dup").path, JvmBundleFileSystem)
            }.exceptionOrNull()
            expect(dupErr is SecurityException, "unzipFile rejects duplicate zip entries")

            val notAZip = File(tempRoot, "not-a-zip.bin").apply { writeText("definitely not a zip stream") }
            val nonZipErr = runCatching {
                BundleDiffReconstruction.unzipFile(notAZip.path, File(tempRoot, "out-nonzip").path, JvmBundleFileSystem)
            }.exceptionOrNull()
            expect(nonZipErr is java.io.IOException, "unzipFile rejects empty or non-ZIP streams")

            val parentSymlinkZip = File(tempRoot, "parent-symlink.zip")
            java.util.zip.ZipOutputStream(parentSymlinkZip.outputStream()).use { zos ->
                zos.putNextEntry(java.util.zip.ZipEntry("sub/escape.js"))
                zos.write("pwn".toByteArray())
                zos.closeEntry()
            }
            val outsideEscapeDir = File(tempRoot, "outside-escape-dir").apply { mkdirs() }
            val symlinkParentDest = File(tempRoot, "out-parent-symlink").apply { mkdirs() }
            Files.createSymbolicLink(File(symlinkParentDest, "sub").toPath(), outsideEscapeDir.toPath())
            val parentSymlinkErr = runCatching {
                BundleDiffReconstruction.unzipFile(parentSymlinkZip.path, symlinkParentDest.path, JvmBundleFileSystem)
            }.exceptionOrNull()
            expect(
                parentSymlinkErr is SecurityException && !File(outsideEscapeDir, "escape.js").exists(),
                "unzipFile rejects intermediate parent directory symlinks before creating files",
            )

            // 14e. deleteEntryWithoutFollowingLinks does not follow symlinks
            val protectedOutside = File(tempRoot, "protected-outside").apply { mkdirs() }
            val protectedFile = File(protectedOutside, "keep.txt").apply { writeText("intact") }
            val victimDir = File(tempRoot, "victim-dir").apply { mkdirs() }
            Files.createSymbolicLink(File(victimDir, "link-to-outside").toPath(), protectedOutside.toPath())
            Files.createSymbolicLink(File(victimDir, "dangling-link").toPath(), File(tempRoot, "never-existed").toPath())
            expect(
                BundleDiffReconstruction.deleteEntryWithoutFollowingLinks(victimDir, JvmBundleFileSystem),
                "deleteEntryWithoutFollowingLinks succeeds cleanly on directories with symlinks",
            )
            expect(!victimDir.exists() && protectedFile.exists() && protectedFile.readText() == "intact",
                "deleteEntryWithoutFollowingLinks never deletes through symlinks",
            )
        }
    } finally {
        tempRoot.deleteRecursively()
    }

    println("BundleDiffReconstruction: $assertions assertions passed")
}
