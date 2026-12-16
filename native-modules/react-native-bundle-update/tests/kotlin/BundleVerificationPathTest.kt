package com.margelo.nitro.reactnativebundleupdate

import com.margelo.nitro.reactnativebundlecrypto.JvmBundleFileSystem
import com.margelo.nitro.reactnativebundlecrypto.verifyBundleDirectory
import java.io.File
import java.nio.file.Files

// Dependency-free JVM tests compile the same path helpers shipped on Android.
fun main() {
    var assertions = 0
    fun expect(actual: Boolean, expected: Boolean, scenario: String) {
        check(actual == expected) { "$scenario: expected $expected, got $actual" }
        assertions += 1
    }

    val tempRoot = Files.createTempDirectory("bundle-verification-path").toFile()
    try {
        val longVersion = "1".repeat(220)
        val stagingName = verificationStagingName("6.8.0", longVersion)
        val otherRun = verificationStagingName("6.8.0", longVersion)
        val expectedHash = "f19ac1cb9947061ab429ef5649b3433da483da8c0a86d00cac8cb10c56d7b419"
        expect(stagingName.matches(Regex("$expectedHash-[0-9a-f]{32}")), true, "bounded staging name uses the shared identity digest")
        expect(stagingName != otherRun, true, "runs for the same release have distinct names")
        expect(matchesVerificationStagingIdentity(stagingName, "6.8.0", longVersion), true, "accept the matching staging identity")
        expect(matchesVerificationStagingIdentity(stagingName, "6.8.0", "42"), false, "reject a different bundle version")
        expect(matchesVerificationStagingIdentity(stagingName, "6.9.0", longVersion), false, "reject a different app version")
        expect(matchesVerificationStagingIdentity("$expectedHash-not-a-run", "6.8.0", longVersion), false, "reject a malformed run ID")
        val hyphenatedStaging = verificationStagingName("6.8.0-beta", "42")
        expect(matchesVerificationStagingIdentity(hyphenatedStaging, "6.8.0", "beta-42"), false, "reject the same joined stem with a different identity")
        val stagingRoot = File(tempRoot, ".diff-staging").apply { mkdir() }
        val staged = File(stagingRoot, stagingName).apply { mkdir() }
        expect(staged.isDirectory, true, "create bounded staging for an otherwise valid long release")
        expect(resolveManagedBundlePath(tempRoot, staged, JvmBundleFileSystem) == staged.canonicalPath, true, "resolve the actual managed staging directory")

        val folderName = "6.7.0-27053504"
        val bundleDir = File(tempRoot, folderName)
        val segmentDir = File(bundleDir, "segments-background")
        segmentDir.mkdirs()
        val segment = File(segmentDir, "core.chains.all.CoreChainImported.seg.hbc")
        segment.writeText("segment")
        val entryBundle = File(bundleDir, "main.jsbundle.hbc")
        entryBundle.writeText("main")

        val siblingDir = File(tempRoot, "$folderName-old").apply { mkdirs() }
        val siblingFile = File(siblingDir, "main.jsbundle.hbc").apply { writeText("sibling") }
        File(tempRoot, "outside.hbc").writeText("outside")

        // Same-directory identity is form agnostic: a different path form for the
        // same tree compares equal, a different directory does not.
        expect(
            isSameDirectory(File(bundleDir.path + File.separator), bundleDir),
            true,
            "same dir with trailing separator",
        )
        expect(isSameDirectory(bundleDir, siblingDir) == false, true, "different dirs are not the same")
        expect(isSameDirectory(bundleDir, File(tempRoot, "missing")) == false, true, "missing dir is not the same")

        val nestedMetadata = File(segmentDir, "metadata.json").apply { writeText("payload metadata") }
        File(bundleDir, "metadata.json").writeText("root control metadata")
        val finderFile = File(segmentDir, ".DS_Store").apply { writeText("finder") }
        val baseEntries = mapOf(
            "main.jsbundle.hbc" to "main",
            "segments-background/core.chains.all.CoreChainImported.seg.hbc" to "segment",
        )
        val nestedKey = "segments-background/metadata.json"
        val finderKey = "segments-background/.DS_Store"
        fun verify(metadata: Map<String, String>, subtree: File = bundleDir, prefix: String = ""): Boolean =
            verifyBundleDirectory(subtree, metadata, JvmBundleFileSystem, { file, expected -> file.readText() == expected }, {}, prefix)
        expect(verify(baseEntries), false, "nested metadata cannot be omitted from the manifest")
        val allEntries = baseEntries + (nestedKey to "payload metadata")
        expect(verify(allEntries), true, "root metadata and unlisted Finder files may be skipped")
        expect(verify(allEntries + (finderKey to "finder")), true, "listed Finder file is hashed")
        expect(verify(allEntries + (finderKey to "wrong")), false, "listed Finder file cannot bypass verification")
        expect(verify(allEntries + ("segments-background" to "wrong")), false, "a directory does not satisfy a manifest entry")
        expect(verify(allEntries + ("/${finderFile.absolutePath}" to "finder")), false, "non-relative manifest entry remains unconsumed")
        expect(verify(allEntries - "main.jsbundle.hbc", segmentDir, "segments-background/"), true, "subtree verifies bundle-relative manifest entries")
        nestedMetadata.writeText("changed")
        expect(verify(allEntries), false, "nested metadata content must match its hash")
        nestedMetadata.delete()
        nestedMetadata.mkdir()
        expect(verify(allEntries), false, "manifest-listed metadata must be a regular file")

        fun managed(root: File, file: File) = resolveManagedBundlePath(root, file, JvmBundleFileSystem)
        val absentDiff = File(bundleDir, "diff/next.diff.zip")
        expect(managed(bundleDir, absentDiff) == absentDiff.canonicalPath, true, "admit download before the diff directory exists")
        expect(managed(bundleDir, segment) == segment.canonicalPath, true, "admit an existing managed entry")
        val metadataBelowRegularFile = File(entryBundle, "metadata.json")
        expect(
            managed(bundleDir, metadataBelowRegularFile) == metadataBelowRegularFile.canonicalPath,
            true,
            "admission leaves target type validation to the package verifier",
        )
        expect(managed(bundleDir, bundleDir) == null, true, "managed output must be below its root")
        expect(managed(bundleDir, siblingFile) == null, true, "reject prefix-sharing sibling at admission")
        expect(managed(bundleDir, File(bundleDir, "../outside.hbc")) == null, true, "reject path traversal at admission")

        val link = File(tempRoot, "bundle-link")
        val linked = runCatching { Files.createSymbolicLink(link.toPath(), bundleDir.toPath()) }.isSuccess
        if (linked) {
            expect(isSameDirectory(link, bundleDir), true, "symlinked root resolves to the same dir")
            expect(managed(link, File(link, "next.zip")) == null, true, "reject symlink at managed root")
            val filesDir = File(tempRoot, "filesDir").apply { mkdir() }
            val filesDirLink = File(tempRoot, "filesDir-link")
            Files.createSymbolicLink(filesDirLink.toPath(), filesDir.toPath())
            val managedAlias = File(filesDirLink, folderName)
            expect(
                managed(managedAlias, File(managedAlias, "next.zip")) == File(filesDir, "$folderName/next.zip").canonicalPath,
                true,
                "allow symlink above the managed root",
            )
            val fileLink = File(bundleDir, "next.zip")
            Files.createSymbolicLink(fileLink.toPath(), File(bundleDir, "missing-target.zip").toPath())
            expect(managed(bundleDir, fileLink) == null, true, "reject a dangling output symlink")
            expect(verify(allEntries - nestedKey), false, "extracted-file verifier rejects dangling symlinks")
            Files.delete(fileLink.toPath())
            Files.createSymbolicLink(fileLink.toPath(), entryBundle.toPath())
            expect(managed(bundleDir, fileLink) == null, true, "reject a symlink pointing inside the managed root")
            val diffLink = File(bundleDir, "diff")
            Files.createSymbolicLink(diffLink.toPath(), File(bundleDir, "missing-diff-directory").toPath())
            expect(managed(bundleDir, absentDiff) == null, true, "reject a dangling intermediate symlink")
            Files.delete(diffLink.toPath())
            Files.createSymbolicLink(diffLink.toPath(), segmentDir.toPath())
            expect(managed(bundleDir, absentDiff) == null, true, "reject an intermediate symlink pointing inside the root")
            val bundleBehindAlias = File(filesDir, folderName).apply { mkdir() }
            File(bundleBehindAlias, "main.jsbundle.hbc").writeText("main")
            expect(verify(mapOf("main.jsbundle.hbc" to "main"), managedAlias), true, "parent alias preserves bundle-relative keys")
            expect(verify(allEntries, link), false, "reject symlink at the walked directory")
            Files.delete(filesDirLink.toPath())
        } else {
            println("BundleVerificationPath: symlink scenarios skipped (symlinks unavailable)")
        }
    } finally {
        tempRoot.deleteRecursively()
    }

    println("BundleVerificationPath: $assertions assertions passed")
}
