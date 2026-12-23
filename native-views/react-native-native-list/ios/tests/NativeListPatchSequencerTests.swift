import XCTest
#if SWIFT_PACKAGE
@testable import NativeListScrollAlignment
#else
@testable import NativeListModule
#endif

final class NativeListPatchSequencerTests: XCTestCase {
  func testAppliesABatchOnArrivalWhenItNamesNoSnapshot() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertTrue(sequencer.appliesNow(patchesJson: "legacy", plannedAgainst: nil))
    XCTAssertEqual(sequencer.release(afterApplying: nil), [])
  }

  func testAppliesABatchOnArrivalWhenItsSnapshotIsInPlace() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertEqual(sequencer.release(afterApplying: 4), [])
    XCTAssertTrue(sequencer.appliesNow(patchesJson: "current", plannedAgainst: 4))
    XCTAssertTrue(sequencer.appliesNow(patchesJson: "earlier", plannedAgainst: 3))
  }

  func testHoldsABatchUntilItsSnapshotHasBeenApplied() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertEqual(sequencer.release(afterApplying: 1), [])
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "first", plannedAgainst: 2))
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "second", plannedAgainst: 2))
    XCTAssertEqual(sequencer.release(afterApplying: 2), ["first", "second"])
    XCTAssertEqual(sequencer.release(afterApplying: 2), [])
    XCTAssertTrue(sequencer.appliesNow(patchesJson: "third", plannedAgainst: 2))
  }

  func testHoldsABatchThatArrivesBeforeTheFirstSnapshot() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "early", plannedAgainst: 1))
    XCTAssertEqual(sequencer.release(afterApplying: 1), ["early"])
  }

  func testDropsAHeldBatchWhenALaterSnapshotReplacesItsOwn() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertEqual(sequencer.release(afterApplying: 1), [])
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "superseded", plannedAgainst: 2))
    XCTAssertEqual(sequencer.release(afterApplying: 3), [])
    XCTAssertEqual(sequencer.release(afterApplying: 2), [])
  }

  func testKeepsAHeldBatchWhileAnEarlierSnapshotArrives() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "waiting", plannedAgainst: 3))
    XCTAssertEqual(sequencer.release(afterApplying: 2), [])
    XCTAssertEqual(sequencer.release(afterApplying: 3), ["waiting"])
  }

  func testASnapshotWithoutASequenceReleasesNothing() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "waiting", plannedAgainst: 1))
    XCTAssertEqual(sequencer.release(afterApplying: nil), [])
    XCTAssertEqual(sequencer.release(afterApplying: 1), ["waiting"])
  }

  func testResetForgetsHeldBatchesAndAppliedSnapshots() {
    var sequencer = NativeListPatchSequencer()
    XCTAssertEqual(sequencer.release(afterApplying: 5), [])
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "held", plannedAgainst: 6))
    sequencer.reset()
    XCTAssertEqual(sequencer.release(afterApplying: 6), [])
    sequencer.reset()
    XCTAssertFalse(sequencer.appliesNow(patchesJson: "again", plannedAgainst: 5))
  }

  func testHoldsOnlyTheMostRecentBatches() {
    var sequencer = NativeListPatchSequencer()
    let limit = NativeListPatchSequencer.heldBatchLimit
    for index in 0...limit {
      XCTAssertFalse(sequencer.appliesNow(patchesJson: "batch-\(index)", plannedAgainst: 1))
    }
    XCTAssertEqual(
      sequencer.release(afterApplying: 1),
      (1...limit).map { "batch-\($0)" }
    )
  }
}
