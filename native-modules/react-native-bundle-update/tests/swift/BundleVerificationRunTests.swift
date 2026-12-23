@testable import BundleDiffReconstruction
import XCTest

final class BundleVerificationRunTests: XCTestCase {
    func testStagingNameBindsTheVersionPairAndFitsOnDisk() throws {
        let longVersion = String(repeating: "1", count: 220)
        let name = BundleVerificationRun.stagingName(appVersion: "6.8.0", bundleVersion: longVersion)
        let secondRun = BundleVerificationRun.stagingName(appVersion: "6.8.0", bundleVersion: longVersion)
        let digest = "f19ac1cb9947061ab429ef5649b3433da483da8c0a86d00cac8cb10c56d7b419"
        XCTAssertNotNil(name.range(of: "^\(digest)-[0-9a-f]{32}$", options: .regularExpression))
        XCTAssertNotNil(secondRun.range(of: "^\(digest)-[0-9a-f]{32}$", options: .regularExpression))
        XCTAssertNotEqual(name, secondRun)
        let prerelease = BundleVerificationRun.stagingName(appVersion: "6.8.0-beta", bundleVersion: "42")
        let hyphenatedBundle = BundleVerificationRun.stagingName(appVersion: "6.8.0", bundleVersion: "beta-42")
        XCTAssertNotEqual(prerelease.prefix(64), hyphenatedBundle.prefix(64))

        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let firstPath = root.appendingPathComponent(name).path
        let secondPath = root.appendingPathComponent(secondRun).path
        defer { try? fm.removeItem(at: root) }
        try fm.createDirectory(atPath: firstPath, withIntermediateDirectories: true)
        try fm.createDirectory(atPath: secondPath, withIntermediateDirectories: false)
        try fm.createDirectory(at: root.appendingPathComponent("6.7.0-42-legacy"), withIntermediateDirectories: false)
        BundleDiffReconstruction.retainStagingDirectory(firstPath)
        BundleDiffReconstruction.retainStagingDirectory(secondPath)
        defer {
            BundleDiffReconstruction.releaseStagingDirectory(firstPath)
            BundleDiffReconstruction.releaseStagingDirectory(secondPath)
        }
        BundleDiffReconstruction.sweepStagingDirectory(root.path)
        XCTAssertEqual(Set(try fm.contentsOfDirectory(atPath: root.path)), [name, secondRun])
        BundleDiffReconstruction.releaseStagingDirectory(firstPath)
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: root.path), [secondRun])
    }

    func testTimedOutCleanupCanRejoinOutstandingWork() async {
        let download = BundleRunCompletion()
        let verification = BundleRunCompletion()
        verification.finish()
        let runs = [verification, download]
        let timedOut = await BundleRunCompletion.waitForAll(runs, timeout: 0)
        XCTAssertFalse(timedOut)
        download.finish()
        let retried = await BundleRunCompletion.waitForAll(runs, timeout: 0)
        XCTAssertTrue(retried)
    }

    func testCancelledVerificationCannotPublish() async {
        let run = BundleVerificationRun()
        run.cancel()
        XCTAssertTrue(run.wasCancelledByClear)
        XCTAssertThrowsError(try run.publish { XCTFail("Cancelled verification attempted to publish") }) {
            XCTAssertTrue($0 is CancellationError)
        }

        let prematureCompletion = await run.completion.waitForCompletion(timeout: 0)
        XCTAssertFalse(prematureCompletion)
        run.completion.finish()
        let finished = await run.completion.waitForCompletion(timeout: 0)
        XCTAssertTrue(finished)
    }

    func testPublishedVerificationRemainsSuccessfulThroughCleanup() throws {
        let run = BundleVerificationRun()
        var published = false
        try run.publish { published = true }
        run.cancel()
        XCTAssertTrue(published)
        XCTAssertFalse(run.wasCancelledByClear)
        run.completion.finish()
    }

    func testFallbackActivationRemovesTargetBeforeEviction() {
        func record(_ version: String) -> [String: String] {
            ["appVersion": "6.8.0", "bundleVersion": version, "signature": version]
        }
        let existing = ["B", "C", "D"].map(record)
        let afterB = planFallbackBundles(existing, activeAppVersion: "6.8.0", activeBundleVersion: "B", previous: record("A"))
        XCTAssertEqual(afterB.retained, ["C", "D", "A"].map(record))
        XCTAssertTrue(afterB.evicted.isEmpty)

        let afterE = planFallbackBundles(afterB.retained, activeAppVersion: "6.8.0", activeBundleVersion: "E", previous: record("B"))
        XCTAssertEqual(afterE.retained, ["D", "A", "B"].map(record))
        XCTAssertEqual(afterE.evicted, [record("C")])
    }
}
