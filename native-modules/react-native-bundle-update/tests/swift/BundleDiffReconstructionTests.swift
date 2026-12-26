#if canImport(CommonCrypto)
import CommonCrypto
#endif
import Foundation
import XCTest
import zlib
@testable import BundleDiffReconstruction

final class BundleDiffReconstructionTests: XCTestCase {
    private func sha256Hex(data: Data) -> String {
#if canImport(CommonCrypto)
        var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { bytes in
            _ = CC_SHA256(bytes.baseAddress, CC_LONG(data.count), &digest)
        }
        return digest.map { String(format: "%02x", $0) }.joined()
#else
        // Linux CI provides GNU coreutils for hashing these test fixtures.
        let process = Process()
        let input = Pipe()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/sha256sum")
        process.standardInput = input
        process.standardOutput = output
        do {
            try process.run()
            try input.fileHandleForWriting.write(contentsOf: data)
            try input.fileHandleForWriting.close()
            let result = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            if process.terminationStatus == 0,
               let digest = String(decoding: result, as: UTF8.self).split(separator: " ").first,
               digest.count == 64 {
                return String(digest)
            }
            XCTFail("sha256sum did not return a SHA-256 digest")
        } catch {
            XCTFail("Fixture hashing failed: \(error)")
        }
        return ""
#endif
    }

    private func sha256OfFile(_ path: String) -> String? {
        guard let data = FileManager.default.contents(atPath: path) else { return nil }
        return sha256Hex(data: data)
    }

    private func withTempDir(_ body: (URL) throws -> Void) throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try body(dir)
    }

    func testPackageVerificationDistinguishesAbsentAndIncompleteTargets() throws {
        try withTempDir { root in
            let fm = FileManager.default
            let target = root.appendingPathComponent("target")
            let metadata = target.appendingPathComponent("metadata.json")
            XCTAssertNil(try BundleDiffReconstruction.targetMetadataSizeIfPresent(target.path))

            try Data().write(to: target)
            XCTAssertThrowsError(try BundleDiffReconstruction.targetMetadataSizeIfPresent(target.path))
            try fm.removeItem(at: target)

            try fm.createDirectory(at: target, withIntermediateDirectories: false)
            XCTAssertThrowsError(try BundleDiffReconstruction.targetMetadataSizeIfPresent(target.path))
            try Data("{}".utf8).write(to: metadata)
            XCTAssertEqual(try BundleDiffReconstruction.targetMetadataSizeIfPresent(target.path), 2)

            let alias = root.appendingPathComponent("alias")
            try fm.createSymbolicLink(at: alias, withDestinationURL: target)
            XCTAssertThrowsError(try BundleDiffReconstruction.targetMetadataSizeIfPresent(alias.path))
            let metadataSource = root.appendingPathComponent("metadata.json")
            try fm.moveItem(at: metadata, to: metadataSource)
            try fm.createSymbolicLink(at: metadata, withDestinationURL: metadataSource)
            XCTAssertThrowsError(try BundleDiffReconstruction.targetMetadataSizeIfPresent(target.path))
        }
    }

    func testVerifiedReleaseIdentityUsesBothVersionFields() {
        let first = BundleDiffReconstruction.ReleaseIdentity(appVersion: "host-a", bundleVersion: "123")
        let second = BundleDiffReconstruction.ReleaseIdentity(appVersion: "host", bundleVersion: "a-123")
        let records = [first: "verified"]
        XCTAssertNil(records[second])
    }

    func testStagingSweepRemovesAbandonedEntriesAndPreservesLiveRuns() throws {
        try withTempDir { root in
            let fm = FileManager.default
            let abandoned = root.appendingPathComponent("6.8.0-42-abandoned")
            let live = root.appendingPathComponent("6.8.0-43-live")
            try fm.createDirectory(at: abandoned, withIntermediateDirectories: false)
            try fm.createDirectory(at: live, withIntermediateDirectories: false)
            let liveFile = live.appendingPathComponent("partial")
            try Data("data".utf8).write(to: liveFile)

            BundleDiffReconstruction.retainStagingDirectory(live.path)
            BundleDiffReconstruction.sweepStagingDirectory(root.path)
            XCTAssertFalse(fm.fileExists(atPath: abandoned.path))
            XCTAssertTrue(fm.fileExists(atPath: liveFile.path))
            BundleDiffReconstruction.releaseStagingDirectory(live.path)
            XCTAssertFalse(fm.fileExists(atPath: live.path))
        }
    }

    func testDownloadPruningDoesNotTraverseSymlinkedDirectories() throws {
        try withTempDir { root in
            let fm = FileManager.default
            let external = root.appendingPathComponent("external")
            let download = root.appendingPathComponent("downloads")
            let diff = download.appendingPathComponent(".diff")
            let contents = Data("keep external data".utf8)
            try fm.createDirectory(at: external, withIntermediateDirectories: false)
            let fullFile = external.appendingPathComponent("6.7.0-42.zip")
            let diffFile = external.appendingPathComponent("6.7.0-42.diff.zip.meta.json")
            try contents.write(to: fullFile)
            try contents.write(to: diffFile)
            try fm.createSymbolicLink(at: download, withDestinationURL: external)
            BundleDiffReconstruction.pruneStaleDownloads(in: download.path, currentAppVersion: "6.8.0", protectedStems: [])
            XCTAssertEqual(try Data(contentsOf: fullFile), contents)

            try fm.removeItem(at: download)
            try fm.createDirectory(at: download, withIntermediateDirectories: false)
            try fm.createSymbolicLink(at: diff, withDestinationURL: external)
            BundleDiffReconstruction.pruneStaleDownloads(in: download.path, currentAppVersion: "6.8.0", protectedStems: [])
            XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: diff.path), external.path)
            XCTAssertEqual(try Data(contentsOf: fullFile), contents)
            XCTAssertEqual(try Data(contentsOf: diffFile), contents)
        }
    }

    func testDownloadPruningOnlyUnlinksRecognizedStaleRegularFiles() throws {
        try withTempDir { root in
            let fm = FileManager.default
            let diff = root.appendingPathComponent(".diff")
            try fm.createDirectory(at: diff, withIntermediateDirectories: false)
            let contents = Data("fixture".utf8)
            let stale = [
                "6.7.0-41-previous.zip", "6.7.0-41.zip.resume", "6.7.0-41.zip.progress",
                "6.7.0-41.zip.partial", "6.7.0-41.zip.seg3", ".diff/6.7.0-beta-42.diff.zip",
                ".diff/6.7.0-beta-42.diff.zip.meta.json", ".diff/6.7.0-beta-42.diff.zip.resume",
                ".diff/6.7.0-beta-42.diff.zip.partial", ".diff/6.7.0-beta-42.diff.zip.seg2",
            ]
            let kept = [
                "user-backup", "user-backup.zip", ".diff/user-backup.diff.zip.meta.json",
                "6.7.0-41.zip.meta.json", ".diff/6.7.0-41.zip", ".diff/6.7.0-41.meta.json",
                "6.7.0-41.zip.partial.resume", "6.7.0-41.zip.segX", "6.7.0-41.zip.seg2\n",
                ".diff/6.7.0-41.diff.zip.meta.json.resume", "6.7.0-.zip", "6.7.0-.hidden.zip",
                "6.8.0-beta-42-with-dash.zip", ".diff/6.8.0-beta-42-with-dash.diff.zip.meta.json",
                "6.7.0-active-bundle.zip.resume", ".diff/6.7.0-active-bundle.diff.zip",
                ".diff/6.7.0-live-verification.diff.zip.meta.json", "6.7.0-live-download.zip.seg2",
            ]
            for name in stale + kept {
                try contents.write(to: root.appendingPathComponent(name))
            }
            for name in ["user-backup-dir", "6.7.0-directory.zip", ".diff/6.7.0-directory.diff.zip"] {
                let dir = root.appendingPathComponent(name)
                try fm.createDirectory(at: dir, withIntermediateDirectories: false)
                try contents.write(to: dir.appendingPathComponent("keep"))
            }
            let external = root.appendingPathComponent("user-backup")
            let linked = root.appendingPathComponent("6.7.0-link.zip")
            let dangling = diff.appendingPathComponent("6.7.0-dangling.diff.zip")
            let missing = root.appendingPathComponent("absent")
            try fm.createSymbolicLink(at: linked, withDestinationURL: external)
            try fm.createSymbolicLink(at: dangling, withDestinationURL: missing)

            BundleDiffReconstruction.pruneStaleDownloads(
                in: root.path,
                currentAppVersion: "6.8.0-beta",
                protectedStems: ["6.7.0-active-bundle", "6.7.0-live-verification", "6.7.0-live-download"]
            )
            for name in stale {
                XCTAssertFalse(fm.fileExists(atPath: root.appendingPathComponent(name).path), name)
            }
            for name in kept + ["user-backup-dir/keep", "6.7.0-directory.zip/keep", ".diff/6.7.0-directory.diff.zip/keep"] {
                XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(name)), contents, name)
            }
            XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: linked.path), external.path)
            XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: dangling.path), missing.path)
        }
    }

    func testIsUsableDiffParamsValidation() {
        let validHash = String(repeating: "a", count: 64)
        XCTAssertTrue(BundleDiffReconstruction.isUsableDiffParams(
            diffDownloadUrl: "https://cdn.example.com/diff.zip",
            diffSha256: validHash,
            diffSignature: "-----BEGIN PGP SIGNED MESSAGE-----",
            isFallbackMarked: false
        ))
        XCTAssertFalse(BundleDiffReconstruction.isUsableDiffParams(
            diffDownloadUrl: "https://cdn.example.com/diff.zip",
            diffSha256: validHash,
            diffSignature: "sig",
            isFallbackMarked: true
        ))
        XCTAssertFalse(BundleDiffReconstruction.isUsableDiffParams(
            diffDownloadUrl: "http://cdn.example.com/diff.zip",
            diffSha256: validHash,
            diffSignature: "sig",
            isFallbackMarked: false
        ))
        XCTAssertFalse(BundleDiffReconstruction.isUsableDiffParams(
            diffDownloadUrl: "https://cdn.example.com/diff.zip",
            diffSha256: "short",
            diffSignature: "sig",
            isFallbackMarked: false
        ))
        XCTAssertFalse(BundleDiffReconstruction.isUsableDiffParams(
            diffDownloadUrl: "https://cdn.example.com/diff.zip",
            diffSha256: validHash,
            diffSignature: "",
            isFallbackMarked: false
        ))
    }

    func testParseAndValidateManifestRejectsInvalidAndUnsafeInputs() throws {
        let hashA = String(repeating: "a", count: 64)
        let hashB = String(repeating: "b", count: 64)
        let hashMeta = String(repeating: "c", count: 64)

        let validJson = """
        {
          "schemaVersion": 1,
          "patchAlgorithm": "bsdiff-zlib-1",
          "appType": "ios",
          "appVersion": "6.8.0",
          "baseAppVersion": "6.8.0",
          "baseMetadataSha256": "\(hashA)",
          "targetBundleVersion": "20260102",
          "targetMetadataSha256": "\(hashMeta.uppercased())",
          "hashAlgorithm": "sha256",
          "changedFiles": {
            "main.jsbundle.hbc": "\(hashA)"
          },
          "reusedFiles": {
            "segments/chunk.seg.hbc": "\(hashB)"
          },
          "patchedFiles": {},
          "deletedFiles": ["segments/old.seg.hbc"]
        }
        """.data(using: .utf8)!

        let manifest = try BundleDiffReconstruction.parseAndValidateManifest(
            jsonData: validJson,
            expectedAppType: "ios",
            expectedAppVersion: "6.8.0",
            expectedBundleVersion: "20260102"
        )
        XCTAssertEqual(manifest.targetMetadataSha256, hashMeta)
        XCTAssertEqual(manifest.changedFiles["main.jsbundle.hbc"], hashA)
        XCTAssertEqual(manifest.reusedFiles["segments/chunk.seg.hbc"], hashB)
        XCTAssertEqual(manifest.deletedFiles, ["segments/old.seg.hbc"])

        let badAppType = String(data: validJson, encoding: .utf8)!
            .replacingOccurrences(of: "\"ios\"", with: "\"android\"")
            .data(using: .utf8)!
        XCTAssertThrowsError(try BundleDiffReconstruction.parseAndValidateManifest(
            jsonData: badAppType,
            expectedAppType: "ios",
            expectedAppVersion: "6.8.0",
            expectedBundleVersion: "20260102"
        )) { error in
            XCTAssertEqual(error as? BundleDiffReconstructionError, .integrityFailed("diff-manifest appType mismatch"))
        }

        let badSchema = String(data: validJson, encoding: .utf8)!
            .replacingOccurrences(of: "\"schemaVersion\": 1", with: "\"schemaVersion\": 2")
            .data(using: .utf8)!
        XCTAssertThrowsError(try BundleDiffReconstruction.parseAndValidateManifest(
            jsonData: badSchema,
            expectedAppType: "ios",
            expectedAppVersion: "6.8.0",
            expectedBundleVersion: "20260102"
        )) { error in
            XCTAssertEqual(error as? BundleDiffReconstructionError, .fallbackRequired("unsupported diff-manifest schemaVersion"))
        }

        let boolSchema = String(data: validJson, encoding: .utf8)!
            .replacingOccurrences(of: "\"schemaVersion\": 1", with: "\"schemaVersion\": true")
            .data(using: .utf8)!
        XCTAssertThrowsError(try BundleDiffReconstruction.parseAndValidateManifest(
            jsonData: boolSchema,
            expectedAppType: "ios",
            expectedAppVersion: "6.8.0",
            expectedBundleVersion: "20260102"
        )) { error in
            XCTAssertEqual(error as? BundleDiffReconstructionError, .fallbackRequired("unsupported diff-manifest schemaVersion"))
        }

        let traversal = String(data: validJson, encoding: .utf8)!
            .replacingOccurrences(of: "segments/chunk.seg.hbc", with: "../evil.js")
            .data(using: .utf8)!
        XCTAssertThrowsError(try BundleDiffReconstruction.parseAndValidateManifest(
            jsonData: traversal,
            expectedAppType: "ios",
            expectedAppVersion: "6.8.0",
            expectedBundleVersion: "20260102"
        )) { error in
            XCTAssertEqual(error as? BundleDiffReconstructionError, .securityRejected("unsafe relative path in reusedFiles: ../evil.js"))
        }
    }

    func testListedRootFinderFileUsesNormalDiffValidationAndReconstruction() throws {
        try withTempDir { root in
            let staging = root.appendingPathComponent("staging")
            let base = root.appendingPathComponent("base")
            for directory in [staging, base] {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            }
            let finderFile = ".DS_Store"
            let stagedFile = staging.appendingPathComponent(finderFile)
            let contents = Data("finder fixture".utf8)
            let digest = sha256Hex(data: contents)
            let target = [finderFile: digest]
            func parse(
                changed: [String: String] = [:], reused: [String: String] = [:], deleted: [String] = []
            ) throws -> BundleDiffManifest {
                let input: [String: Any] = [
                    "schemaVersion": 1, "patchAlgorithm": "bsdiff-zlib-1", "appType": "ios", "appVersion": "6.8.0",
                    "targetBundleVersion": "42", "targetMetadataSha256": digest, "hashAlgorithm": "sha256",
                    "changedFiles": changed, "reusedFiles": reused, "patchedFiles": [:], "deletedFiles": deleted,
                ]
                return try BundleDiffReconstruction.parseAndValidateManifest(
                    jsonData: JSONSerialization.data(withJSONObject: input),
                    expectedAppType: "ios", expectedAppVersion: "6.8.0", expectedBundleVersion: "42"
                )
            }
            func reconstruct(_ manifest: BundleDiffManifest) throws {
                try BundleDiffReconstruction.reconstruct(
                    stagingDir: staging.path, manifest: manifest, candidateBundleDirs: [base.path],
                    sha256OfFile: sha256OfFile, builtinCopy: { _, _, _, _ in false }
                )
            }

            let changed = try parse(changed: target)
            try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: changed, targetFileEntries: target
            )
            XCTAssertThrowsError(try reconstruct(changed)) { error in
                XCTAssertEqual(error as? BundleDiffReconstructionError, .fallbackRequired("changed file missing or unsafe: .DS_Store"))
            }
            try Data("wrong hash".utf8).write(to: stagedFile)
            XCTAssertThrowsError(try reconstruct(changed)) { error in
                XCTAssertEqual(error as? BundleDiffReconstructionError, .fallbackRequired("changed file sha256 mismatch: .DS_Store"))
            }
            try contents.write(to: stagedFile)
            try reconstruct(changed)
            XCTAssertEqual(try Data(contentsOf: stagedFile), contents)
            try FileManager.default.removeItem(at: stagedFile)

            let reused = try parse(reused: target)
            try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: reused, targetFileEntries: target
            )
            try contents.write(to: base.appendingPathComponent(finderFile))
            try reconstruct(reused)
            XCTAssertEqual(try Data(contentsOf: stagedFile), contents)
            try FileManager.default.removeItem(at: stagedFile)

            let deleted = try parse(deleted: [finderFile])
            try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(manifest: deleted, targetFileEntries: [:])
            try reconstruct(deleted)
            XCTAssertFalse(FileManager.default.fileExists(atPath: stagedFile.path))
            let conflict = try parse(reused: target, deleted: [finderFile])
            XCTAssertThrowsError(try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: conflict, targetFileEntries: target
            )) { error in
                XCTAssertEqual(error as? BundleDiffReconstructionError, .fallbackRequired("deletedFiles entry present in target bundle: .DS_Store"))
            }
            for control in ["metadata.json", "diff-manifest.json"] {
                XCTAssertThrowsError(try parse(deleted: [control])) { error in
                    XCTAssertEqual(error as? BundleDiffReconstructionError, .securityRejected("unsafe path in deletedFiles: \(control)"))
                }
            }
        }
    }

    func testReconstructUsesCandidateOrderAndBuiltinFallback() throws {
        try withTempDir { root in
            let fm = FileManager.default
            let staging = root.appendingPathComponent("staging", isDirectory: true)
            let activeOta = root.appendingPathComponent("activeOta", isDirectory: true)
            let olderOta = root.appendingPathComponent("olderOta", isDirectory: true)
            let builtin = root.appendingPathComponent("builtin", isDirectory: true)

            try fm.createDirectory(at: staging, withIntermediateDirectories: true)
            try fm.createDirectory(at: activeOta.appendingPathComponent("segments"), withIntermediateDirectories: true)
            try fm.createDirectory(at: olderOta.appendingPathComponent("segments"), withIntermediateDirectories: true)
            try fm.createDirectory(at: builtin, withIntermediateDirectories: true)

            let changedData = Data("new-main".utf8)
            let changedHash = sha256Hex(data: changedData)
            try changedData.write(to: staging.appendingPathComponent("main.jsbundle.hbc"))

            let segData = Data("reused-segment".utf8)
            let segHash = sha256Hex(data: segData)
            // Active OTA has wrong content for seg, older OTA has right content
            try Data("corrupt".utf8).write(to: activeOta.appendingPathComponent("segments/a.seg.hbc"))
            try segData.write(to: olderOta.appendingPathComponent("segments/a.seg.hbc"))

            let commonData = Data("builtin-common".utf8)
            let commonHash = sha256Hex(data: commonData)
            try commonData.write(to: builtin.appendingPathComponent("common.bundle"))

            let manifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.8.0",
                baseAppVersion: "6.8.0",
                baseMetadataSha256: changedHash,
                targetBundleVersion: "20260102",
                targetMetadataSha256: changedHash,
                hashAlgorithm: "sha256",
                changedFiles: ["main.jsbundle.hbc": changedHash],
                reusedFiles: [
                    "segments/a.seg.hbc": segHash,
                    "common.bundle": commonHash,
                ],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )

            try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: manifest,
                candidateBundleDirs: [activeOta.path, olderOta.path],
                sha256OfFile: { self.sha256OfFile($0) },
                builtinCopy: { relPath, _, destPath, expectedHash in
                    let src = builtin.appendingPathComponent(relPath)
                    guard let h = self.sha256OfFile(src.path), h == expectedHash else { return false }
                    try? fm.copyItem(at: src, to: URL(fileURLWithPath: destPath))
                    return true
                }
            )

            XCTAssertEqual(sha256OfFile(staging.appendingPathComponent("segments/a.seg.hbc").path), segHash)
            XCTAssertEqual(sha256OfFile(staging.appendingPathComponent("common.bundle").path), commonHash)

            // Missing reused file triggers fallbackRequired
            let missingManifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.8.0",
                baseAppVersion: "6.8.0",
                baseMetadataSha256: changedHash,
                targetBundleVersion: "20260102",
                targetMetadataSha256: changedHash,
                hashAlgorithm: "sha256",
                changedFiles: ["main.jsbundle.hbc": changedHash],
                reusedFiles: ["missing.bundle": String(repeating: "f", count: 64)],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: missingManifest,
                candidateBundleDirs: [activeOta.path, olderOta.path],
                sha256OfFile: { self.sha256OfFile($0) },
                builtinCopy: { _, _, _, _ in false }
            )) { error in
                XCTAssertEqual(
                    error as? BundleDiffReconstructionError,
                    .fallbackRequired("reused file unavailable or hash mismatch: missing.bundle")
                )
            }
        }
    }

    func testValidateManifestAgainstTargetMetadataAndFull8CategoryReconstruction() throws {
        try withTempDir { root in
            let fm = FileManager.default
            let staging = root.appendingPathComponent("staging", isDirectory: true)
            let builtin = root.appendingPathComponent("builtin", isDirectory: true)
            try fm.createDirectory(at: staging, withIntermediateDirectories: true)
            try fm.createDirectory(at: builtin, withIntermediateDirectories: true)

            let baseFiles: [String: Data] = [
                "common.bundle": Data("common-v680".utf8),
                "main.jsbundle.hbc": Data("main-v680".utf8),
                "background.bundle": Data("bg-v680".utf8),
                "module-id-map.json": Data("{}".utf8),
                "segments/seg_1.seg.hbc": Data("seg-1".utf8),
                "segments-background/seg_bg_1.seg.hbc": Data("seg-bg-1".utf8),
                "assets/node_modules/icon.png": Data("icon".utf8),
                "web-embed/index.html": Data("<html></html>".utf8),
            ]
            for (rel, data) in baseFiles {
                let builtinRel = rel == "main.jsbundle.hbc" ? "main.jsbundle" : rel
                let url = builtin.appendingPathComponent(builtinRel)
                try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: url)
            }

            let changedSegmentData = Data("seg-1-hotfix".utf8)
            let changedSegmentUrl = staging.appendingPathComponent("segments/seg_1.seg.hbc")
            try fm.createDirectory(at: changedSegmentUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
            try changedSegmentData.write(to: changedSegmentUrl)

            var targetFileEntries: [String: String] = [:]
            var reusedFiles: [String: String] = [:]
            for (rel, data) in baseFiles {
                if rel == "segments/seg_1.seg.hbc" {
                    targetFileEntries[rel] = sha256Hex(data: changedSegmentData)
                } else {
                    let h = sha256Hex(data: data)
                    targetFileEntries[rel] = h
                    reusedFiles[rel] = h
                }
            }
            let changedFiles = ["segments/seg_1.seg.hbc": sha256Hex(data: changedSegmentData)]

            let manifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.8.0",
                baseAppVersion: "6.8.0",
                baseMetadataSha256: String(repeating: "a", count: 64),
                targetBundleVersion: "7701200",
                targetMetadataSha256: String(repeating: "b", count: 64),
                hashAlgorithm: "sha256",
                changedFiles: changedFiles,
                reusedFiles: reusedFiles,
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: ["segments/removed.seg.hbc"]
            )

            // 1. Valid bijective partition passes
            try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: manifest,
                targetFileEntries: targetFileEntries
            )

            // 2. Omitting a file from targetFileEntries or mismatching hash throws fallbackRequired
            var incompleteTarget = targetFileEntries
            incompleteTarget.removeValue(forKey: "web-embed/index.html")
            XCTAssertThrowsError(try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: manifest,
                targetFileEntries: incompleteTarget
            ))

            var tamperedTarget = targetFileEntries
            tamperedTarget["web-embed/index.html"] = String(repeating: "f", count: 64)
            XCTAssertThrowsError(try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: manifest,
                targetFileEntries: tamperedTarget
            ))

            // 3. Reconstruct all 8 categories (including main.jsbundle.hbc -> main.jsbundle builtin fallback)
            try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: manifest,
                candidateBundleDirs: [],
                sha256OfFile: { self.sha256OfFile($0) },
                builtinCopy: { relPath, _, destPath, expectedHash in
                    let candidates = relPath == "main.jsbundle.hbc" ? [relPath, "main.jsbundle"] : [relPath]
                    for candidate in candidates {
                        let src = builtin.appendingPathComponent(candidate)
                        if let h = self.sha256OfFile(src.path), h == expectedHash {
                            try? fm.copyItem(at: src, to: URL(fileURLWithPath: destPath))
                            return true
                        }
                    }
                    return false
                }
            )

            for (rel, expectedHash) in targetFileEntries {
                let reconstructedPath = staging.appendingPathComponent(rel).path
                XCTAssertEqual(sha256OfFile(reconstructedPath), expectedHash, "Mismatch for \(rel)")
            }

            // 4. Verify builtinCandidateRelativePaths for special iOS locations
            XCTAssertEqual(
                BundleDiffReconstruction.builtinCandidateRelativePaths(for: "main.jsbundle.hbc"),
                ["main.jsbundle.hbc", "main.jsbundle"]
            )
            XCTAssertEqual(
                BundleDiffReconstruction.builtinCandidateRelativePaths(for: "assets/assets/packages/icon.png"),
                ["assets/assets/packages/icon.png", "assets/packages/icon.png", "packages/icon.png"]
            )
            XCTAssertEqual(
                BundleDiffReconstruction.builtinCandidateRelativePaths(for: "assets/node_modules/icon.png"),
                ["assets/node_modules/icon.png", "assets/assets/node_modules/icon.png", "node_modules/icon.png"]
            )
            XCTAssertEqual(
                BundleDiffReconstruction.builtinCandidateRelativePaths(for: "web-embed/index.html"),
                ["web-embed/index.html"]
            )
        }
    }

    func testSharedTransportContract() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("fixtures/diff-transport.tsv")
        let rows = try String(contentsOf: file, encoding: .utf8).split(separator: "\n").dropFirst()
        XCTAssertEqual(rows.count, 13)
        for row in rows {
            let fields = row.split(separator: "\t")
            let retry = BundleDiffReconstruction.isRetryableDiffDownloadError(
                code: String(fields[0]), httpStatus: Int(fields[1])
            )
            XCTAssertEqual(retry ? "Transient" : "TransportUnavailable", String(fields[3]), String(row))
        }
    }

    func testRetryableHTTPDiffFailuresPreserveDiffAfterRangeBudgetExhaustion() {
        for status in [408, 416, 429, 500, 503, 599] {
            XCTAssertTrue(BundleDiffReconstruction.shouldContinueAfterRangeError(
                code: "HTTP_ERROR", httpStatus: status, rangeIsTransient: true, hasRetryBudget: true
            ), "HTTP \(status) should retry the segmented transfer")
            XCTAssertFalse(BundleDiffReconstruction.shouldContinueAfterRangeError(
                code: "HTTP_ERROR", httpStatus: status, rangeIsTransient: true, hasRetryBudget: false
            ), "HTTP \(status) should be returned to the caller after the Range budget is exhausted")
            XCTAssertFalse(BundleDiffReconstruction.shouldContinueAfterRangeError(
                code: "HTTP_ERROR", httpStatus: status, rangeIsTransient: false, hasRetryBudget: true
            ), "A permanent Range outcome should be returned without a segmented retry")
            XCTAssertTrue(BundleDiffReconstruction.isRetryableDiffDownloadError(
                code: "HTTP_ERROR", httpStatus: status
            ), "HTTP \(status) should preserve the diff for the next caller retry")
        }
    }

    func testSingleStreamRangeRejectionOnlyRemovesTheRejectedResumeSnapshot() throws {
        try withTempDir { root in
            let archive = root.appendingPathComponent("6.8.0-42.diff.zip")
            let resume = URL(fileURLWithPath: "\(archive.path).resume")
            let rangeSegment = URL(fileURLWithPath: "\(archive.path).seg0")
            let rangePartial = URL(fileURLWithPath: "\(archive.path).partial")
            let diffDescriptor = URL(fileURLWithPath: "\(archive.path).meta.json")
            let fullResume = root.appendingPathComponent("6.8.0-42.zip.resume")
            let fixture = Data("download state".utf8)
            for path in [resume, rangeSegment, rangePartial, diffDescriptor, fullResume] {
                try fixture.write(to: path)
            }
            var snapshot = BundleDiffReconstruction.SingleStreamResumeSnapshot()
            for status in [408, 429, 500, 503, 599] {
                XCTAssertFalse(try snapshot.invalidateIfRejected(httpStatus: status, archivePath: archive.path))
                XCTAssertFalse(snapshot.rejected)
                XCTAssertEqual(try Data(contentsOf: resume), fixture)
            }

            XCTAssertTrue(try snapshot.invalidateIfRejected(httpStatus: 416, archivePath: archive.path))
            XCTAssertTrue(snapshot.rejected, "Pending background callbacks must skip this snapshot")
            XCTAssertFalse(FileManager.default.fileExists(atPath: resume.path))
            XCTAssertTrue(try snapshot.invalidateIfRejected(httpStatus: 416, archivePath: archive.path))
            for path in [rangeSegment, rangePartial, diffDescriptor, fullResume] {
                XCTAssertEqual(try Data(contentsOf: path), fixture)
            }
        }
    }

    func testPermanentHTTPAndStorageErrorsDoNotEnterSegmentedRetry() {
        for status: Int? in [nil, 401, 403, 404, 410, 501, 505, 600] {
            XCTAssertFalse(BundleDiffReconstruction.shouldContinueAfterRangeError(
                code: "HTTP_ERROR", httpStatus: status, rangeIsTransient: true, hasRetryBudget: true
            ))
            XCTAssertFalse(BundleDiffReconstruction.isRetryableDiffDownloadError(code: "HTTP_ERROR", httpStatus: status))
        }
        XCTAssertFalse(BundleDiffReconstruction.shouldContinueAfterRangeError(
            code: "STORAGE_ERROR", httpStatus: nil, rangeIsTransient: true, hasRetryBudget: true
        ))
        XCTAssertTrue(BundleDiffReconstruction.shouldContinueAfterRangeError(
            code: "NETWORK_ERROR", httpStatus: nil, rangeIsTransient: true, hasRetryBudget: false
        ), "Network exhaustion should retain the existing single-stream fallback")
        // Protected-data deferral timeout exits downloadVerifiedFile immediately
        // (no redundant concurrent loop or single-stream fallback), while TIMEOUT
        // remains retryable in diff downloads so diff artifacts and metadata are preserved.
        XCTAssertFalse(BundleDiffReconstruction.shouldContinueAfterRangeError(
            code: "TIMEOUT",
            httpStatus: nil,
            rangeIsTransient: true,
            hasRetryBudget: true,
            isProtectedDataDeferred: true
        ), "Protected-data deferral timeout must not enter single-stream or extra concurrent retries")
        XCTAssertTrue(BundleDiffReconstruction.isRetryableDiffDownloadError(
            code: "TIMEOUT", httpStatus: nil
        ), "TIMEOUT from protected-data deferral must keep diff eligibility and resume artifacts")
    }

    func testVersionIsolationPayloadLimitsAndLifecycleTrustResolvers() throws {
        // 1. Version sanitization rejects leading/trailing dots (isolating .diff and .diff-staging)
        // while preserving compatibility with legacy installed version names such as "42-diff"
        XCTAssertTrue(BundleDiffReconstruction.isSafeVersionComponent("6.8.0"))
        XCTAssertTrue(BundleDiffReconstruction.isSafeVersionComponent("2026041801"))
        XCTAssertTrue(BundleDiffReconstruction.isSafeVersionComponent("42-diff"))
        XCTAssertTrue(BundleDiffReconstruction.isSafeVersionComponent("123.diff-staging"))
        XCTAssertFalse(BundleDiffReconstruction.isSafeVersionComponent(".diff-staging"))
        XCTAssertFalse(BundleDiffReconstruction.isSafeVersionComponent(".diff"))
        XCTAssertFalse(BundleDiffReconstruction.isSafeVersionComponent("123."))

        // 2. Uppercase sha256 normalization and retryable diff error classification
        let upper = String(repeating: "A1B2C3D4", count: 8)
        XCTAssertEqual(BundleDiffReconstruction.normalizeSha256(upper), upper.lowercased())
        XCTAssertNil(BundleDiffReconstruction.normalizeSha256("not-a-hash"))
        XCTAssertTrue(BundleDiffReconstruction.isRetryableDiffDownloadError(code: "NETWORK_ERROR"))
        XCTAssertTrue(BundleDiffReconstruction.isRetryableDiffDownloadError(code: "TIMEOUT"))
        XCTAssertFalse(BundleDiffReconstruction.isRetryableDiffDownloadError(code: "HTTP_ERROR"))
        XCTAssertFalse(BundleDiffReconstruction.isRetryableDiffDownloadError(code: "INTEGRITY_FAILED"))

        // 3. Cumulative entry count and byte limits across changedFiles + reusedFiles
        try withTempDir { root in
            let fm = FileManager.default
            let staging = root.appendingPathComponent("staging", isDirectory: true)
            let candidate = root.appendingPathComponent("candidate", isDirectory: true)
            let secondCandidate = root.appendingPathComponent("secondCandidate", isDirectory: true)
            try fm.createDirectory(at: staging, withIntermediateDirectories: true)
            try fm.createDirectory(at: candidate, withIntermediateDirectories: true)
            try fm.createDirectory(at: secondCandidate, withIntermediateDirectories: true)

            let dataA = Data("hello-world".utf8)
            let hashA = sha256Hex(data: dataA)
            try dataA.write(to: staging.appendingPathComponent("main.jsbundle.hbc"))
            try dataA.write(to: candidate.appendingPathComponent("common.bundle"))
            try dataA.write(to: candidate.appendingPathComponent("background.bundle"))

            let manifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.8.0",
                baseAppVersion: "6.8.0",
                baseMetadataSha256: hashA,
                targetBundleVersion: "20260103",
                targetMetadataSha256: hashA,
                hashAlgorithm: "sha256",
                changedFiles: ["main.jsbundle.hbc": hashA],
                reusedFiles: [
                    "common.bundle": hashA,
                    "background.bundle": hashA,
                ],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )

            // Entry count limit exceeded -> securityRejected
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: manifest,
                candidateBundleDirs: [candidate.path],
                sha256OfFile: { self.sha256OfFile($0) },
                builtinCopy: { _, _, _, _ in false },
                maxEntries: 2,
                maxTotalBytes: 1024 * 1024
            )) { error in
                XCTAssertEqual(
                    error as? BundleDiffReconstructionError,
                    .securityRejected("reconstructed entry count exceeds maximum allowed (2)")
                )
            }

            // Cumulative byte budget exceeded while copying matching reusedFiles -> securityRejected
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: manifest,
                candidateBundleDirs: [candidate.path],
                sha256OfFile: { self.sha256OfFile($0) },
                builtinCopy: { _, _, _, _ in false },
                maxEntries: 10,
                maxTotalBytes: 20
            )) { error in
                XCTAssertEqual(
                    error as? BundleDiffReconstructionError,
                    .securityRejected("reconstructed bundle size exceeds maximum allowed (20)")
                )
            }

            // Unmatched oversized reuse candidate in first dir does not block smaller matching candidate in second dir
            try Data(repeating: 0x41, count: 128).write(to: candidate.appendingPathComponent("common.bundle"))
            try dataA.write(to: secondCandidate.appendingPathComponent("common.bundle"))
            try dataA.write(to: secondCandidate.appendingPathComponent("background.bundle"))
            try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: manifest,
                candidateBundleDirs: [candidate.path, secondCandidate.path],
                sha256OfFile: { self.sha256OfFile($0) },
                builtinCopy: { _, _, _, _ in false },
                maxEntries: 10,
                maxTotalBytes: 40
            )
            XCTAssertEqual(sha256OfFile(staging.appendingPathComponent("common.bundle").path), hashA)

            // 4. Descriptor persistence, signature preservation on cache hit, pre-ASC verifyBundle, post-restart fail-closed verifyBundle, and fallback resolution
            let fullSha = String(repeating: "1", count: 64)
            let diffSha = String(repeating: "2", count: 64)
            let metaSha = String(repeating: "3", count: 64)
            let wrongSha = String(repeating: "9", count: 64)
            let metaPath = root.appendingPathComponent("6.8.0-20260103.diff.zip.meta.json").path

            let desc = BundleDiffReconstruction.DiffArchiveDescriptor(
                appVersion: "6.8.0",
                bundleVersion: "20260103",
                downloadUrl: "https://cdn.onekey.so/full.zip",
                fileSize: 4096,
                sha256: fullSha,
                diffSha256: diffSha.uppercased(),
                signature: nil
            )
            BundleDiffReconstruction.writeDescriptor(desc, toPath: metaPath)
            let loadedDesc = BundleDiffReconstruction.readDescriptor(
                fromPath: metaPath,
                expectedAppVersion: "6.8.0",
                expectedBundleVersion: "20260103"
            )
            XCTAssertNotNil(loadedDesc)
            XCTAssertEqual(loadedDesc?.diffSha256, diffSha)
            XCTAssertEqual(loadedDesc?.fallbackRequired, false)

            // Pre-ASC verifyBundle requires the persisted descriptor even with an explicit diff digest
            XCTAssertEqual(
                BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(
                    suppliedFullSha256: fullSha.uppercased(),
                    suppliedDiffSha256: nil,
                    descriptor: loadedDesc
                ),
                diffSha
            )
            XCTAssertNil(
                BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(
                    suppliedFullSha256: wrongSha,
                    suppliedDiffSha256: nil,
                    descriptor: loadedDesc
                )
            )

            XCTAssertNil(BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(
                suppliedFullSha256: fullSha, suppliedDiffSha256: diffSha, descriptor: nil
            ))
            XCTAssertNil(BundleDiffReconstruction.resolveExpectedDiffSha256ForPackageVerify(
                suppliedFullSha256: fullSha, suppliedDiffSha256: wrongSha, descriptor: loadedDesc
            ))
            XCTAssertNil(BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                suppliedFullSha256: fullSha,
                suppliedSignature: "VALID_PGP_SIGNATURE",
                inMemoryVerified: nil,
                descriptor: nil,
                persistedAscSignature: nil,
                verifySignatureAndExtractMetadataSha256: { _ in metaSha }
            ))
            XCTAssertEqual(BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                suppliedFullSha256: fullSha,
                suppliedSignature: nil,
                inMemoryVerified: .init(fullSha256: fullSha, diffSha256: diffSha, metadataSha256: metaSha),
                descriptor: nil,
                persistedAscSignature: nil,
                verifySignatureAndExtractMetadataSha256: { _ in nil }
            ), metaSha)

            // Post-restart verifyBundle fails closed when neither in-memory digest nor verified signature exists
            XCTAssertNil(
                BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                    suppliedFullSha256: fullSha,
                    suppliedSignature: nil,
                    inMemoryVerified: nil,
                    descriptor: loadedDesc,
                    persistedAscSignature: nil,
                    verifySignatureAndExtractMetadataSha256: { _ in metaSha }
                )
            )

            // Post-restart verifyBundle succeeds when descriptor carries verified signature and fullSha256 matches
            let signedDesc = BundleDiffReconstruction.DiffArchiveDescriptor(
                appVersion: "6.8.0",
                bundleVersion: "20260103",
                downloadUrl: "https://cdn.onekey.so/full.zip",
                fileSize: 4096,
                sha256: fullSha,
                diffSha256: diffSha,
                signature: "VALID_PGP_SIGNATURE"
            )
            BundleDiffReconstruction.writeDescriptor(signedDesc, toPath: metaPath)
            let reloadedSigned = BundleDiffReconstruction.readDescriptor(
                fromPath: metaPath,
                expectedAppVersion: "6.8.0",
                expectedBundleVersion: "20260103"
            )
            XCTAssertEqual(reloadedSigned?.signature, "VALID_PGP_SIGNATURE")
            XCTAssertEqual(reloadedSigned?.fallbackRequired, false)

            // Reusing cached diff archive in downloadBundle preserves existing verified signature
            let mergedDesc = BundleDiffReconstruction.descriptorPreservingVerifiedSignature(
                newDescriptor: desc,
                existingDescriptor: reloadedSigned
            )
            XCTAssertEqual(mergedDesc.signature, "VALID_PGP_SIGNATURE")
            XCTAssertEqual(mergedDesc.fallbackRequired, false)

            XCTAssertEqual(
                BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                    suppliedFullSha256: fullSha,
                    suppliedSignature: nil,
                    inMemoryVerified: nil,
                    descriptor: mergedDesc,
                    persistedAscSignature: nil,
                    verifySignatureAndExtractMetadataSha256: { sig in sig == "VALID_PGP_SIGNATURE" ? metaSha : nil }
                ),
                metaSha
            )
            // Mismatched suppliedFullSha256 is rejected even if signature is valid
            XCTAssertNil(
                BundleDiffReconstruction.resolveTrustedMetadataSha256ForPackageVerify(
                    suppliedFullSha256: wrongSha,
                    suppliedSignature: nil,
                    inMemoryVerified: .init(fullSha256: fullSha, diffSha256: diffSha, metadataSha256: metaSha),
                    descriptor: signedDesc,
                    persistedAscSignature: nil,
                    verifySignatureAndExtractMetadataSha256: { _ in metaSha }
                )
            )

            // Fallback download params survive restart via descriptor (including when expectedDiffSha256 is nil on retry)
            let resolvedFallback = BundleDiffReconstruction.resolveFallbackDownloadParams(
                expectedFullSha256: fullSha,
                expectedDiffSha256: nil,
                explicitDownloadUrl: nil,
                explicitFileSize: nil,
                inMemoryFullParams: nil,
                descriptor: reloadedSigned
            )
            XCTAssertEqual(resolvedFallback?.downloadUrl, "https://cdn.onekey.so/full.zip")
            XCTAssertEqual(resolvedFallback?.fileSize, 4096)

            // Once fallbackRequired is true, a changed diffSha256 does not block resuming full fallback for the same fullSha
            let fallbackRequiredDesc = BundleDiffReconstruction.DiffArchiveDescriptor(
                appVersion: "6.8.0",
                bundleVersion: "20260103",
                downloadUrl: "https://cdn.onekey.so/full.zip",
                fileSize: 4096,
                sha256: fullSha,
                diffSha256: diffSha,
                signature: "VALID_PGP_SIGNATURE",
                fallbackRequired: true
            )
            let resolvedWithChangedDiff = BundleDiffReconstruction.resolveFallbackDownloadParams(
                expectedFullSha256: fullSha,
                expectedDiffSha256: wrongSha,
                explicitDownloadUrl: nil,
                explicitFileSize: nil,
                inMemoryFullParams: nil,
                descriptor: fallbackRequiredDesc
            )
            XCTAssertEqual(resolvedWithChangedDiff?.downloadUrl, "https://cdn.onekey.so/full.zip")
            XCTAssertEqual(resolvedWithChangedDiff?.fileSize, 4096)

            // 5. Disjoint RangeDownloader task IDs for diff vs full (even when bundleVersion ends in ".diff")
            let diffTask42 = BundleDiffReconstruction.rangeTaskId(bundleKey: "6.8.0-42", isDiff: true)
            let fullTask42Diff = BundleDiffReconstruction.rangeTaskId(bundleKey: "6.8.0-42.diff", isDiff: false)
            XCTAssertEqual(diffTask42, "diff:6.8.0-42")
            XCTAssertEqual(fullTask42Diff, "full:6.8.0-42.diff")
            XCTAssertNotEqual(diffTask42, fullTask42Diff)
            XCTAssertEqual(
                BundleDiffReconstruction.rangeTaskId(forFilePath: "/tmp/onekey-bundle-download/.diff/6.8.0-42.diff.zip"),
                diffTask42
            )
            XCTAssertEqual(
                BundleDiffReconstruction.rangeTaskId(forFilePath: "/tmp/onekey-bundle-download/6.8.0-42.diff.zip"),
                fullTask42Diff
            )
        }
    }

    private func zlibCompress(_ data: [UInt8]) -> [UInt8] {
        let bound = compressBound(uLong(data.count))
        var out = [UInt8](repeating: 0, count: Int(bound) + 16)
        var destLen = uLongf(out.count)
        let rc: Int32 = data.withUnsafeBufferPointer { srcPtr in
            out.withUnsafeMutableBufferPointer { dstPtr in
                compress2(dstPtr.baseAddress, &destLen, srcPtr.baseAddress, uLong(data.count), Z_BEST_COMPRESSION)
            }
        }
        XCTAssertEqual(rc, Z_OK)
        return Array(out.prefix(Int(destLen)))
    }

    private func encodeUInt64LE(_ value: UInt64) -> [UInt8] {
        (0..<8).map { UInt8((value >> UInt64($0 * 8)) & 0xFF) }
    }

    private func encodeSignMag64LE(_ value: Int64) -> [UInt8] {
        var mag = value < 0 ? UInt64(-value) : UInt64(value)
        if value < 0 {
            mag |= (UInt64(1) << 63)
        }
        return encodeUInt64LE(mag)
    }

    private func buildPatch(
        ctrlTriples: [(Int64, Int64, Int64)],
        diffBytes: [UInt8],
        extraBytes: [UInt8],
        newSize: UInt64,
        ctrlSuffix: [UInt8] = [],
        diffSuffix: [UInt8] = [],
        extraSuffix: [UInt8] = []
    ) -> Data {
        var ctrlRaw: [UInt8] = []
        for (a, c, s) in ctrlTriples {
            ctrlRaw.append(contentsOf: encodeSignMag64LE(a))
            ctrlRaw.append(contentsOf: encodeSignMag64LE(c))
            ctrlRaw.append(contentsOf: encodeSignMag64LE(s))
        }
        let ctrlComp = zlibCompress(ctrlRaw) + ctrlSuffix
        let diffComp = zlibCompress(diffBytes) + diffSuffix
        let extraComp = zlibCompress(extraBytes) + extraSuffix
        var patch = [UInt8]("BSDIFFZ1".utf8)
        patch.append(contentsOf: encodeUInt64LE(UInt64(ctrlComp.count)))
        patch.append(contentsOf: encodeUInt64LE(UInt64(diffComp.count)))
        patch.append(contentsOf: encodeUInt64LE(newSize))
        patch.append(contentsOf: ctrlComp)
        patch.append(contentsOf: diffComp)
        patch.append(contentsOf: extraComp)
        return Data(patch)
    }

    func testSharedBsDiffVectors() throws {
        let fixture = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("fixtures/bsdiffz1.tsv")
        let rows = try String(contentsOf: fixture, encoding: .utf8).split(whereSeparator: \.isNewline).dropFirst()
        XCTAssertEqual(rows.count, 76)

        func expand(_ size: Int, _ pattern: String) throws -> Data {
            if size == 0 { return Data() }
            let bytes = try XCTUnwrap(Data(base64Encoded: pattern))
            return Data((0..<size).map { bytes[$0 % bytes.count] })
        }

        try withTempDir { dir in
            let old = dir.appendingPathComponent("old")
            let delta = dir.appendingPathComponent("patch")
            for (index, row) in rows.enumerated() {
                let fields = row.components(separatedBy: "\t")
                guard fields.count == 7 else { return XCTFail("Malformed vector at row \(index + 2)") }
                let name = fields[0], result = fields[1]
                let base = try expand(XCTUnwrap(Int(fields[2])), fields[3])
                let size = try XCTUnwrap(Int(fields[4]))
                let patch = try XCTUnwrap(Data(base64Encoded: fields[6]))
                let output = dir.appendingPathComponent("out-\(index)")
                try base.write(to: old)
                try patch.write(to: delta)

                func memory() throws -> Data {
                    try BundleBsPatch.apply(oldData: base, patchData: patch, expectedNewSize: size)
                }
                func file() throws -> Int {
                    try BundleBsPatch.applyToFile(
                        oldFilePath: old.path, patchFilePath: delta.path,
                        destinationPath: output.path, expectedNewSize: size
                    )
                }
                if result == "ok" {
                    let expected = try expand(size, fields[5])
                    XCTAssertEqual(try memory(), expected, name)
                    XCTAssertEqual(try file(), size, name)
                    XCTAssertEqual(try Data(contentsOf: output), expected, name)
                } else {
                    func checkError(_ error: Error) {
                        switch error {
                        case BundleDiffReconstructionError.fallbackRequired: XCTAssertEqual(result, "corrupt", name)
                        case BundleDiffReconstructionError.securityRejected: XCTAssertEqual(result, "security", name)
                        default: XCTFail("\(name) unexpected error: \(error)")
                        }
                    }
                    XCTAssertThrowsError(try memory(), name, checkError)
                    XCTAssertThrowsError(try file(), name, checkError)
                    XCTAssertFalse(FileManager.default.fileExists(atPath: output.path), name)
                }
            }
        }
    }

    func testBsPatchStreamingFileAndSecurityBounds() throws {
        try withTempDir { root in
            // Multi-chunk (> 128 KiB) payload to exercise streaming chunk boundaries and negative seeks.
            let chunkLen = 140_000
            let oldBytes = (0..<chunkLen).map { UInt8(($0 * 31 + 7) & 0xFF) }
            let prefixDiff = (0..<70_000).map { UInt8(($0 % 5 == 0) ? 3 : 0) }
            let insertedExtra = [UInt8]("--MIDDLE-INSERT--".utf8)
            let suffixStart = 20_000
            let suffixLen = 65_000
            let suffixDiff = (0..<suffixLen).map { UInt8(($0 % 7 == 0) ? 1 : 0) }

            var expectedNew: [UInt8] = []
            for i in 0..<prefixDiff.count {
                expectedNew.append(oldBytes[i] &+ prefixDiff[i])
            }
            expectedNew.append(contentsOf: insertedExtra)
            for i in 0..<suffixLen {
                expectedNew.append(oldBytes[suffixStart + i] &+ suffixDiff[i])
            }

            let seekDelta = Int64(suffixStart) - Int64(prefixDiff.count) // negative seek!
            let patchData = buildPatch(
                ctrlTriples: [
                    (Int64(prefixDiff.count), Int64(insertedExtra.count), seekDelta),
                    (Int64(suffixLen), 0, 0),
                ],
                diffBytes: prefixDiff + suffixDiff,
                extraBytes: insertedExtra,
                newSize: UInt64(expectedNew.count)
            )

            // 1. In-memory apply
            let memResult = try BundleBsPatch.apply(
                oldData: Data(oldBytes),
                patchData: patchData,
                expectedNewSize: expectedNew.count
            )
            XCTAssertEqual(memResult, Data(expectedNew))

            // 2. Real file-to-file streaming applyToFile
            let oldFile = root.appendingPathComponent("old.bin")
            let patchFile = root.appendingPathComponent("patch.bsdiff")
            let outFile = root.appendingPathComponent("out.bin")
            try Data(oldBytes).write(to: oldFile)
            try patchData.write(to: patchFile)
            let written = try BundleBsPatch.applyToFile(
                oldFilePath: oldFile.path,
                patchFilePath: patchFile.path,
                destinationPath: outFile.path,
                expectedNewSize: expectedNew.count
            )
            XCTAssertEqual(written, expectedNew.count)
            XCTAssertEqual(try Data(contentsOf: outFile), Data(expectedNew))

            // 3. Upfront header newSize != expectedNewSize fails before creating destination file
            let mismatchOut = root.appendingPathComponent("mismatch.bin")
            XCTAssertThrowsError(try BundleBsPatch.applyToFile(
                oldFilePath: oldFile.path,
                patchFilePath: patchFile.path,
                destinationPath: mismatchOut.path,
                expectedNewSize: expectedNew.count + 1
            )) { error in
                guard case .fallbackRequired = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected fallbackRequired, got \(error)")
                    return
                }
            }
            XCTAssertFalse(FileManager.default.fileExists(atPath: mismatchOut.path))

            // 4. Reject trailing garbage and concatenated second zlib frame on ctrl, diff, and extra
            let secondFrame = zlibCompress([UInt8]("second-frame".utf8))
            let garbage = [UInt8]("junk".utf8)
            let tamperedPatches: [Data] = [
                buildPatch(ctrlTriples: [(1, 0, 0)], diffBytes: [0], extraBytes: [], newSize: 1, ctrlSuffix: garbage),
                buildPatch(ctrlTriples: [(1, 0, 0)], diffBytes: [0], extraBytes: [], newSize: 1, ctrlSuffix: secondFrame),
                buildPatch(ctrlTriples: [(1, 0, 0)], diffBytes: [0], extraBytes: [], newSize: 1, diffSuffix: garbage),
                buildPatch(ctrlTriples: [(1, 0, 0)], diffBytes: [0], extraBytes: [], newSize: 1, diffSuffix: secondFrame),
                buildPatch(ctrlTriples: [(1, 0, 0)], diffBytes: [0], extraBytes: [], newSize: 1, extraSuffix: garbage),
                buildPatch(ctrlTriples: [(1, 0, 0)], diffBytes: [0], extraBytes: [], newSize: 1, extraSuffix: secondFrame),
            ]
            for (idx, badPatch) in tamperedPatches.enumerated() {
                XCTAssertThrowsError(try BundleBsPatch.apply(oldData: Data([42]), patchData: badPatch), "in-memory case \(idx)")
                let badPatchFile = root.appendingPathComponent("bad-\(idx).bsdiff")
                let badOutFile = root.appendingPathComponent("bad-out-\(idx).bin")
                try badPatch.write(to: badPatchFile)
                XCTAssertThrowsError(try BundleBsPatch.applyToFile(
                    oldFilePath: oldFile.path,
                    patchFilePath: badPatchFile.path,
                    destinationPath: badOutFile.path
                ), "file case \(idx)")
                XCTAssertFalse(FileManager.default.fileExists(atPath: badOutFile.path))
            }

            // 5. Zlib bomb (inflated output exceeds newSize) -> securityRejected
            let bombPatch = buildPatch(
                ctrlTriples: [(1, 0, 0)],
                diffBytes: [UInt8](repeating: 0, count: 1024),
                extraBytes: [],
                newSize: 1
            )
            XCTAssertThrowsError(try BundleBsPatch.apply(oldData: Data([42]), patchData: bombPatch)) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for zlib bomb, got \(error)")
                    return
                }
            }

            // 5b. Empty target (newSize == 0) roundtrip and bomb rejection
            let emptyTargetPatch = buildPatch(ctrlTriples: [], diffBytes: [], extraBytes: [], newSize: 0)
            XCTAssertEqual(
                try BundleBsPatch.apply(oldData: Data(oldBytes), patchData: emptyTargetPatch, expectedNewSize: 0),
                Data()
            )
            let emptyPatchFile = root.appendingPathComponent("empty-target.bsdiff")
            let emptyOutFile = root.appendingPathComponent("empty-target.bin")
            try emptyTargetPatch.write(to: emptyPatchFile)
            XCTAssertEqual(
                try BundleBsPatch.applyToFile(
                    oldFilePath: oldFile.path,
                    patchFilePath: emptyPatchFile.path,
                    destinationPath: emptyOutFile.path,
                    expectedNewSize: 0
                ),
                0
            )
            XCTAssertEqual(try Data(contentsOf: emptyOutFile), Data())
            let emptyTargetBomb = buildPatch(ctrlTriples: [], diffBytes: [1], extraBytes: [], newSize: 0)
            XCTAssertThrowsError(try BundleBsPatch.apply(oldData: Data(oldBytes), patchData: emptyTargetBomb, expectedNewSize: 0)) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for empty-target bomb, got \(error)")
                    return
                }
            }

            // 6. Full manifest + patchedFiles + reuseSources + .patches cleanup end-to-end
            let staging = root.appendingPathComponent("staging-patch", isDirectory: true)
            let builtin = root.appendingPathComponent("builtin-patch", isDirectory: true)
            try FileManager.default.createDirectory(at: staging.appendingPathComponent(".patches"), withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: builtin, withIntermediateDirectories: true)

            try Data(oldBytes).write(to: builtin.appendingPathComponent("main.jsbundle"))
            try patchData.write(to: staging.appendingPathComponent(".patches/p0000.bsdiff"))
            let targetHash = sha256Hex(data: Data(expectedNew))
            let baseHash = sha256Hex(data: Data(oldBytes))
            let patchHash = sha256Hex(data: patchData)
            let manifestJson: [String: Any] = [
                "schemaVersion": 1,
                "patchAlgorithm": BundleBsPatch.patchAlgorithm,
                "appType": "ios",
                "appVersion": "6.9.0",
                "targetBundleVersion": "30382002",
                "targetMetadataSha256": targetHash,
                "hashAlgorithm": "sha256",
                "changedFiles": [:],
                "reusedFiles": [:],
                "patchedFiles": [
                    "main.jsbundle.hbc": [
                        "hash": targetHash,
                        "basePath": "main.jsbundle.hbc",
                        "baseSha256": baseHash,
                        "baseSize": oldBytes.count,
                        "baseSourcePaths": ["main.jsbundle"],
                        "patchPath": ".patches/p0000.bsdiff",
                        "patchSha256": patchHash,
                        "patchSize": patchData.count,
                        "targetSize": expectedNew.count,
                    ],
                ],
                "deletedFiles": [],
            ]
            let parsedManifest = try BundleDiffReconstruction.parseAndValidateManifest(
                jsonData: JSONSerialization.data(withJSONObject: manifestJson),
                expectedAppType: "ios",
                expectedAppVersion: "6.9.0",
                expectedBundleVersion: "30382002"
            )
            try BundleDiffReconstruction.validateManifestAgainstTargetMetadata(
                manifest: parsedManifest,
                targetFileEntries: ["main.jsbundle.hbc": targetHash]
            )
            try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: parsedManifest,
                candidateBundleDirs: [],
                sha256OfFile: sha256OfFile,
                builtinCopy: { _, _, _, _ in false },
                builtinLocateBase: { _, _, hints, expectedSha, expectedSize in
                    for hint in hints {
                        let p = builtin.appendingPathComponent(hint).path
                        if let attrs = try? FileManager.default.attributesOfItem(atPath: p),
                           let sz = attrs[.size] as? UInt64,
                           sz == UInt64(expectedSize),
                           self.sha256OfFile(p) == expectedSha {
                            return p
                        }
                    }
                    return nil
                }
            )
            try BundleDiffReconstruction.removePatchesDirectory(in: staging.path)
            XCTAssertFalse(FileManager.default.fileExists(atPath: staging.appendingPathComponent(".patches").path))
            XCTAssertEqual(sha256OfFile(staging.appendingPathComponent("main.jsbundle.hbc").path), targetHash)

            // 7. Regression: Int.max (9223372036854775807) in baseSize/patchSize/targetSize must not trap
            for sizeField in ["baseSize", "patchSize", "targetSize"] {
                let rawJson = """
                {
                  "schemaVersion": 1,
                  "patchAlgorithm": "\(BundleBsPatch.patchAlgorithm)",
                  "appType": "ios",
                  "appVersion": "6.9.0",
                  "targetBundleVersion": "30382002",
                  "targetMetadataSha256": "\(targetHash)",
                  "hashAlgorithm": "sha256",
                  "changedFiles": {},
                  "reusedFiles": {},
                  "patchedFiles": {
                    "main.jsbundle.hbc": {
                      "hash": "\(targetHash)",
                      "basePath": "main.jsbundle.hbc",
                      "baseSha256": "\(baseHash)",
                      "baseSize": \(sizeField == "baseSize" ? "9223372036854775807" : "100"),
                      "patchPath": ".patches/p0000.bsdiff",
                      "patchSha256": "\(patchHash)",
                      "patchSize": \(sizeField == "patchSize" ? "9223372036854775807" : "64"),
                      "targetSize": \(sizeField == "targetSize" ? "9223372036854775807" : "100")
                    }
                  },
                  "deletedFiles": []
                }
                """
                XCTAssertThrowsError(try BundleDiffReconstruction.parseAndValidateManifest(
                    jsonData: Data(rawJson.utf8),
                    expectedAppType: "ios",
                    expectedAppVersion: "6.9.0",
                    expectedBundleVersion: "30382002"
                ), "Expected controlled error for Int.max in \(sizeField)") { error in
                    guard case .securityRejected = error as? BundleDiffReconstructionError else {
                        XCTFail("Expected securityRejected for \(sizeField)=Int.max, got \(error)")
                        return
                    }
                }
            }
        }
    }

    func testDestinationPathCollisionRejection() throws {
        try withTempDir { tempDir in
            let dummyHash = sha256Hex(data: Data("collision".utf8))
            let caseManifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: "",
                targetBundleVersion: "30382003",
                targetMetadataSha256: dummyHash,
                hashAlgorithm: "sha256",
                changedFiles: [:],
                reusedFiles: ["assets/Icon.png": dummyHash, "assets/icon.png": dummyHash],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )
            // Case-sensitive mode allows distinct-case paths without false collision
            XCTAssertNoThrow(try BundleDiffReconstruction.validateDestinationPathsDisjoint(
                manifest: caseManifest,
                caseInsensitive: false
            ))
            // Case-insensitive mode rejects distinct-case collisions
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: tempDir.appendingPathComponent("case-collision").path,
                manifest: caseManifest,
                candidateBundleDirs: [],
                sha256OfFile: sha256OfFile,
                builtinCopy: { _, _, _, _ in false },
                caseInsensitivePaths: true
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for case collision, got \(error)")
                    return
                }
            }

            let prefixManifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: "",
                targetBundleVersion: "30382003",
                targetMetadataSha256: dummyHash,
                hashAlgorithm: "sha256",
                changedFiles: [:],
                reusedFiles: ["assets/sub": dummyHash, "assets/sub/file.png": dummyHash],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: tempDir.appendingPathComponent("prefix-collision").path,
                manifest: prefixManifest,
                candidateBundleDirs: [],
                sha256OfFile: sha256OfFile,
                builtinCopy: { _, _, _, _ in false }
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for prefix conflict, got \(error)")
                    return
                }
            }
        }
    }

    func testDualWorkerReuseAtomicBudgetBarrierAndTelemetry() throws {
        try withTempDir { tempDir in
            let fm = FileManager.default
            let historyDir = tempDir.appendingPathComponent("history", isDirectory: true)
            try fm.createDirectory(at: historyDir.appendingPathComponent("assets"), withIntermediateDirectories: true)

            var reused: [String: String] = [:]
            var payloads: [String: Data] = [:]
            for i in 0..<8 {
                let rel = "assets/item-\(i).bin"
                let data = Data((0..<256).map { UInt8((i * 31 + $0) & 0xFF) })
                payloads[rel] = data
                reused[rel] = sha256Hex(data: data)
                try data.write(to: historyDir.appendingPathComponent(rel))
            }

            let manifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleBsPatch.patchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: "",
                targetBundleVersion: "30382003",
                targetMetadataSha256: reused["assets/item-0.bin"]!,
                hashAlgorithm: "sha256",
                changedFiles: [:],
                reusedFiles: reused,
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )

            // 1. Happy path dual-worker reuse + telemetry contract check
            let staging = tempDir.appendingPathComponent("staging-ok", isDirectory: true)
            try fm.createDirectory(at: staging, withIntermediateDirectories: true)
            let telemetry = BundleDiffPerfTelemetry()
            try BundleDiffReconstruction.reconstruct(
                stagingDir: staging.path,
                manifest: manifest,
                candidateBundleDirs: [historyDir.path],
                sha256OfFile: sha256OfFile,
                builtinCopy: { _, _, _, _ in false },
                reuseConcurrency: 2,
                telemetry: telemetry
            )
            for (rel, expectedHash) in reused {
                XCTAssertEqual(sha256OfFile(staging.appendingPathComponent(rel).path), expectedHash)
            }
            let logLine = telemetry.formatLogLine(
                platform: "ios",
                appVersion: "6.9.0",
                bundleVersion: "30382003",
                outcome: "success",
                fallback: false
            )
            XCTAssertTrue(logLine.hasPrefix("[ota-diff-perf] {"))
            XCTAssertFalse(logLine.contains(tempDir.path), "telemetry must not leak filesystem paths")
            for hashVal in reused.values {
                XCTAssertFalse(logLine.contains(hashVal), "telemetry must not leak file hashes")
            }
            let jsonPart = String(logLine.dropFirst("[ota-diff-perf] ".count))
            let obj = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(jsonPart.utf8)) as? [String: Any])
            XCTAssertEqual(obj["platform"] as? String, "ios")
            XCTAssertEqual(obj["outcome"] as? String, "success")
            XCTAssertEqual(obj["fallback"] as? Bool, false)
            XCTAssertEqual(obj["workers"] as? Int, 2)
            let counts = try XCTUnwrap(obj["counts"] as? [String: Any])
            XCTAssertEqual(counts["reused"] as? Int, 8)
            XCTAssertEqual(counts["reuseHitHistory"] as? Int, 8)
            XCTAssertEqual(counts["reusedBytes"] as? Int, 2048)

            // 2. Atomic byte budget rejected under dual-worker concurrency (history & builtin)
            let budgetStaging = tempDir.appendingPathComponent("staging-budget-history", isDirectory: true)
            try fm.createDirectory(at: budgetStaging, withIntermediateDirectories: true)
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: budgetStaging.path,
                manifest: manifest,
                candidateBundleDirs: [historyDir.path],
                sha256OfFile: sha256OfFile,
                builtinCopy: { _, _, _, _ in false },
                maxTotalBytes: 1000,
                reuseConcurrency: 2
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for history budget overflow, got \(error)")
                    return
                }
            }

            let builtinBudgetStaging = tempDir.appendingPathComponent("staging-budget-builtin", isDirectory: true)
            try fm.createDirectory(at: builtinBudgetStaging, withIntermediateDirectories: true)
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: builtinBudgetStaging.path,
                manifest: manifest,
                candidateBundleDirs: [],
                sha256OfFile: sha256OfFile,
                builtinCopy: { rel, _, dest, _ in
                    guard let data = payloads[rel] else { return false }
                    return (try? data.write(to: URL(fileURLWithPath: dest))) != nil
                },
                maxTotalBytes: 1000,
                reuseConcurrency: 2
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for builtin budget overflow, got \(error)")
                    return
                }
            }

            // 2b. Pre-write built-in budget reservation prevents writing > maxTotalBytes to disk
            let preWriteStaging = tempDir.appendingPathComponent("staging-prewrite-builtin", isDirectory: true)
            try fm.createDirectory(at: preWriteStaging, withIntermediateDirectories: true)
            let bytesLock = NSLock()
            var totalBytesWritten: UInt64 = 0
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: preWriteStaging.path,
                manifest: manifest,
                candidateBundleDirs: [],
                sha256OfFile: sha256OfFile,
                builtinCopy: { _, _, _, _ in false },
                maxTotalBytes: 600,
                reuseConcurrency: 2,
                builtinCopyWithBudget: { rel, _, dest, _, reserveBytes, _ in
                    guard let data = payloads[rel] else { return nil }
                    let sz = UInt64(data.count)
                    guard reserveBytes(sz) else {
                        throw BundleDiffReconstructionError.securityRejected("pre-write budget exceeded")
                    }
                    try data.write(to: URL(fileURLWithPath: dest))
                    bytesLock.lock()
                    totalBytesWritten += sz
                    bytesLock.unlock()
                    return sz
                }
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for pre-write builtin budget overflow, got \(error)")
                    return
                }
            }
            bytesLock.lock()
            let writtenSnapshot = totalBytesWritten
            bytesLock.unlock()
            XCTAssertLessThanOrEqual(writtenSnapshot, 600, "pre-write reservation must prevent writing more than maxTotalBytes")

            // 3. Fail-fast cancellation waits for ALL active workers to finish before returning
            let cancelLock = NSLock()
            var activeWorkers = 0
            var calls = 0
            var cancelled = false
            let cancelStaging = tempDir.appendingPathComponent("staging-cancel", isDirectory: true)
            try fm.createDirectory(at: cancelStaging, withIntermediateDirectories: true)
            XCTAssertThrowsError(try BundleDiffReconstruction.reconstruct(
                stagingDir: cancelStaging.path,
                manifest: manifest,
                candidateBundleDirs: [historyDir.path],
                sha256OfFile: { path in
                    cancelLock.lock()
                    activeWorkers += 1
                    calls += 1
                    if calls == 1 { cancelled = true }
                    cancelLock.unlock()
                    Thread.sleep(forTimeInterval: 0.03)
                    let res = self.sha256OfFile(path)
                    cancelLock.lock()
                    activeWorkers -= 1
                    cancelLock.unlock()
                    return res
                },
                builtinCopy: { _, _, _, _ in false },
                reuseConcurrency: 2,
                isCancelled: {
                    cancelLock.lock()
                    let c = cancelled
                    cancelLock.unlock()
                    return c
                }
            )) { error in
                guard case .fallbackRequired = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected fallbackRequired on cancel, got \(error)")
                    return
                }
            }
            cancelLock.lock()
            let remainingActive = activeWorkers
            cancelLock.unlock()
            XCTAssertEqual(remainingActive, 0, "all dual workers must finish before reconstruct() returns")
        }
    }

    func testValidateDestinationPathsDisjointComponentOrderAndDeepPath() throws {
        let dummyHash = String(repeating: "d", count: 64)
        let makeManifest: ([String: String]) -> BundleDiffManifest = { changed in
            BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleDiffReconstruction.expectedPatchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: dummyHash,
                targetBundleVersion: "20260402",
                targetMetadataSha256: dummyHash,
                hashAlgorithm: "sha256",
                changedFiles: changed,
                reusedFiles: [:],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )
        }

        // Plain ASCII sort puts "a-b" between "a" and "a/c" because '-' (45) < '/' (47);
        // component-wise sort must still detect the "a" vs "a/c" conflict.
        XCTAssertThrowsError(try BundleDiffReconstruction.validateDestinationPathsDisjoint(
            manifest: makeManifest([
                "a": dummyHash,
                "a-b": dummyHash,
                "a/c": dummyHash,
            ]),
            caseInsensitive: false
        )) { error in
            guard case .securityRejected = error as? BundleDiffReconstructionError else {
                XCTFail("Expected securityRejected for a vs a/c with a-b present, got \(error)")
                return
            }
        }

        // Deep 2000-segment path must validate in O(N) memory without quadratic prefix sets.
        let deepPrefix = Array(repeating: "d", count: 2000).joined(separator: "/")
        XCTAssertNoThrow(try BundleDiffReconstruction.validateDestinationPathsDisjoint(
            manifest: makeManifest([
                "\(deepPrefix)/leaf1.bin": dummyHash,
                "\(deepPrefix)/leaf2.bin": dummyHash,
            ]),
            caseInsensitive: false
        ))

        XCTAssertThrowsError(try BundleDiffReconstruction.validateDestinationPathsDisjoint(
            manifest: makeManifest([
                deepPrefix: dummyHash,
                "\(deepPrefix)/leaf1.bin": dummyHash,
            ]),
            caseInsensitive: false
        )) { error in
            guard case .securityRejected = error as? BundleDiffReconstructionError else {
                XCTFail("Expected securityRejected for deep prefix conflict, got \(error)")
                return
            }
        }

        // Unicode canonical equivalence (NFC vs NFD) must be rejected on Darwin even when caseInsensitive is false.
        XCTAssertThrowsError(try BundleDiffReconstruction.validateDestinationPathsDisjoint(
            manifest: BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleDiffReconstruction.expectedPatchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: dummyHash,
                targetBundleVersion: "20260402",
                targetMetadataSha256: dummyHash,
                hashAlgorithm: "sha256",
                changedFiles: [:],
                reusedFiles: [
                    "assets/caf\u{00E9}": dummyHash,
                    "assets/cafe\u{0301}/icon.png": dummyHash,
                ],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            ),
            caseInsensitive: false
        )) { error in
            guard case .securityRejected = error as? BundleDiffReconstructionError else {
                XCTFail("Expected securityRejected for NFC vs NFD file/directory conflict, got \(error)")
                return
            }
        }

        XCTAssertThrowsError(try BundleDiffReconstruction.validateDestinationPathsDisjoint(
            manifest: BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleDiffReconstruction.expectedPatchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: dummyHash,
                targetBundleVersion: "20260402",
                targetMetadataSha256: dummyHash,
                hashAlgorithm: "sha256",
                changedFiles: [
                    "assets/caf\u{00E9}": dummyHash,
                ],
                reusedFiles: [
                    "assets/cafe\u{0301}": dummyHash,
                ],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            ),
            caseInsensitive: false
        )) { error in
            guard case .securityRejected = error as? BundleDiffReconstructionError else {
                XCTFail("Expected securityRejected for NFC vs NFD duplicate filename conflict, got \(error)")
                return
            }
        }
    }

    func testDanglingSymlinkRejectedInConfinedDestinationAndRemovePatches() throws {
        try withTempDir { tempDir in
            let fm = FileManager.default
            let staging = tempDir.appendingPathComponent("staging", isDirectory: true)
            let assets = staging.appendingPathComponent("assets", isDirectory: true)
            try fm.createDirectory(at: assets, withIntermediateDirectories: true)

            let nonexistentTarget = tempDir.appendingPathComponent("does-not-exist-outside.txt")
            let danglingLeaf = assets.appendingPathComponent("dangling.js")
            try fm.createSymbolicLink(atPath: danglingLeaf.path, withDestinationPath: nonexistentTarget.path)
            XCTAssertFalse(fm.fileExists(atPath: danglingLeaf.path), "precondition: fileExists returns false for dangling symlinks")
            XCTAssertNil(
                BundleDiffReconstruction.confinedDestinationFilePath(baseDir: staging.path, relativePath: "assets/dangling.js"),
                "confinedDestinationFilePath must reject dangling leaf symlinks"
            )

            let danglingDir = staging.appendingPathComponent("dangling-dir")
            try fm.createSymbolicLink(atPath: danglingDir.path, withDestinationPath: tempDir.appendingPathComponent("missing-dir").path)
            XCTAssertNil(
                BundleDiffReconstruction.confinedDestinationFilePath(baseDir: staging.path, relativePath: "dangling-dir/leaf.js"),
                "confinedDestinationFilePath must reject dangling intermediate directory symlinks"
            )

            let danglingPatches = staging.appendingPathComponent(BundleDiffReconstruction.patchesDirName)
            try fm.createSymbolicLink(atPath: danglingPatches.path, withDestinationPath: tempDir.appendingPathComponent("missing-patches").path)
            XCTAssertThrowsError(try BundleDiffReconstruction.removePatchesDirectory(in: staging.path)) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for dangling .patches symlink, got \(error)")
                    return
                }
            }
        }
    }

    func testBsPatchApplyToFileRejectsSymlinksWithONoFollow() throws {
        try withTempDir { tempDir in
            let fm = FileManager.default
            let oldData = Data("base-bundle-bytes-0123456789".utf8)
            let targetData = Data("patched-bundle-bytes-abcdef!".utf8)
            let diffBytes = zip(oldData, targetData).map { $1 &- $0 }
            let patchData = buildPatch(
                ctrlTriples: [(Int64(targetData.count), 0, 0)],
                diffBytes: diffBytes,
                extraBytes: [],
                newSize: UInt64(targetData.count)
            )

            let oldFile = tempDir.appendingPathComponent("old.bin")
            let patchFile = tempDir.appendingPathComponent("file.bsdiff")
            let destFile = tempDir.appendingPathComponent("out.bin")
            try oldData.write(to: oldFile)
            try patchData.write(to: patchFile)

            let written = try BundleBsPatch.applyToFile(
                oldFilePath: oldFile.path,
                patchFilePath: patchFile.path,
                destinationPath: destFile.path,
                expectedNewSize: targetData.count
            )
            XCTAssertEqual(written, targetData.count)
            XCTAssertEqual(try Data(contentsOf: destFile), targetData)

            // 1. Symlinked oldFilePath
            let oldLink = tempDir.appendingPathComponent("old-link.bin")
            try fm.createSymbolicLink(atPath: oldLink.path, withDestinationPath: oldFile.path)
            XCTAssertThrowsError(try BundleBsPatch.applyToFile(
                oldFilePath: oldLink.path,
                patchFilePath: patchFile.path,
                destinationPath: tempDir.appendingPathComponent("out1.bin").path,
                expectedNewSize: targetData.count
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for symlinked oldFilePath, got \(error)")
                    return
                }
            }

            // 2. Symlinked patchFilePath
            let patchLink = tempDir.appendingPathComponent("patch-link.bsdiff")
            try fm.createSymbolicLink(atPath: patchLink.path, withDestinationPath: patchFile.path)
            XCTAssertThrowsError(try BundleBsPatch.applyToFile(
                oldFilePath: oldFile.path,
                patchFilePath: patchLink.path,
                destinationPath: tempDir.appendingPathComponent("out2.bin").path,
                expectedNewSize: targetData.count
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for symlinked patchFilePath, got \(error)")
                    return
                }
            }

            // 3. Symlinked destinationPath (existing target)
            let outsideSecret = tempDir.appendingPathComponent("outside-secret.bin")
            try Data("untouched".utf8).write(to: outsideSecret)
            let destLink = tempDir.appendingPathComponent("dest-link.bin")
            try fm.createSymbolicLink(atPath: destLink.path, withDestinationPath: outsideSecret.path)
            XCTAssertThrowsError(try BundleBsPatch.applyToFile(
                oldFilePath: oldFile.path,
                patchFilePath: patchFile.path,
                destinationPath: destLink.path,
                expectedNewSize: targetData.count
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for symlinked destinationPath, got \(error)")
                    return
                }
            }
            XCTAssertEqual(try Data(contentsOf: outsideSecret), Data("untouched".utf8))

            // 4. Dangling symlink at destinationPath
            let missingOutside = tempDir.appendingPathComponent("missing-outside.bin")
            let danglingDestLink = tempDir.appendingPathComponent("dangling-dest-link.bin")
            try fm.createSymbolicLink(atPath: danglingDestLink.path, withDestinationPath: missingOutside.path)
            XCTAssertThrowsError(try BundleBsPatch.applyToFile(
                oldFilePath: oldFile.path,
                patchFilePath: patchFile.path,
                destinationPath: danglingDestLink.path,
                expectedNewSize: targetData.count
            )) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for dangling symlink destinationPath, got \(error)")
                    return
                }
            }
            XCTAssertFalse(fm.fileExists(atPath: missingOutside.path))
        }
    }

    func testDerivedAssetsDoNotExpandHintPermissions() {
        for (logical, physical) in [("assets/node_modules/icon.png", "node_modules/icon.png"),
                                    ("assets/assets/packages/icon.png", "packages/icon.png")] {
            let paths = BundleDiffReconstruction.builtinLookupPaths(
                for: logical, hints: ["packages/other.png", "node_modules/other.png"])
            XCTAssertTrue(paths.contains(physical))
            XCTAssertFalse(paths.contains(where: { $0.hasSuffix("other.png") }))
        }
    }

    func testCaseInsensitiveControlNamesVersionDotsAndBuiltinSourceAllowlist() throws {
        // Case-insensitive reserved control files must be rejected, while nested assets/metadata.json stays allowed.
        for rejected in [
            "metadata.json",
            "Metadata.json",
            "METADATA.JSON",
            "metadata.json/sub",
            "Metadata.json/sub",
            "diff-manifest.json",
            "Diff-Manifest.json",
            "DIFF-MANIFEST.JSON/nested",
            ".patches",
            ".Patches",
            ".PATCHES/1.bsdiff",
        ] {
            XCTAssertFalse(
                BundleDiffReconstruction.isSafeRelativeBundlePath(rejected),
                "isSafeRelativeBundlePath must reject \(rejected)"
            )
        }
        XCTAssertTrue(BundleDiffReconstruction.isSafeRelativeBundlePath("assets/metadata.json"))
        XCTAssertTrue(BundleDiffReconstruction.isSafeRelativeBundlePath("main.jsbundle.hbc"))

        let dummyHash = String(repeating: "a", count: 64)
        for badPath in ["Metadata.json", "Diff-Manifest.json", ".Patches/p.bsdiff", "metadata.json/evil"] {
            let manifest = BundleDiffManifest(
                schemaVersion: 1,
                patchAlgorithm: BundleDiffReconstruction.expectedPatchAlgorithm,
                appType: "ios",
                appVersion: "6.9.0",
                baseAppVersion: "6.9.0",
                baseMetadataSha256: dummyHash,
                targetBundleVersion: "20260402",
                targetMetadataSha256: dummyHash,
                hashAlgorithm: "sha256",
                changedFiles: [badPath: dummyHash],
                reusedFiles: [:],
                reuseSources: [:],
                patchedFiles: [:],
                deletedFiles: []
            )
            XCTAssertThrowsError(
                try BundleDiffReconstruction.validateDestinationPathsDisjoint(manifest: manifest, caseInsensitive: true)
            ) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected for \(badPath), got \(error)")
                    return
                }
            }
            XCTAssertThrowsError(
                try BundleDiffReconstruction.validateDestinationPathsDisjoint(manifest: manifest, caseInsensitive: false)
            ) { error in
                guard case .securityRejected = error as? BundleDiffReconstructionError else {
                    XCTFail("Expected securityRejected (case-sensitive) for \(badPath), got \(error)")
                    return
                }
            }
        }

        XCTAssertTrue(BundleDiffReconstruction.isSafeVersionComponent("1..2"))
        for badVersion in ["..", ".1", "1.", ""] {
            XCTAssertFalse(BundleDiffReconstruction.isSafeVersionComponent(badVersion), "must reject \(badVersion)")
        }
        for goodVersion in ["6.9.0", "20260402", "6.9.0-rc_1"] {
            XCTAssertTrue(BundleDiffReconstruction.isSafeVersionComponent(goodVersion), "must accept \(goodVersion)")
        }

        // Built-in source allowlist restricts Bundle.main resource lookups
        for allowed in [
            "assets/icon.png",
            "web-embed/index.html",
            "segments/1.hbc",
            "segments-background/2.hbc",
            "main.jsbundle",
            "main.jsbundle.hbc",
            "common.bundle",
            "background.bundle",
            "module-id-map.json",
        ] {
            XCTAssertTrue(BundleDiffReconstruction.isAllowedBuiltinSourcePath(allowed), "must allow \(allowed)")
        }
        for disallowed in [
            "Info.plist",
            "OneKeyWallet",
            "embedded.mobileprovision",
            "Frameworks/React.framework/React",
            "../assets/icon.png",
            "assets/../Info.plist",
        ] {
            XCTAssertFalse(BundleDiffReconstruction.isAllowedBuiltinSourcePath(disallowed), "must reject \(disallowed)")
        }
    }
}
