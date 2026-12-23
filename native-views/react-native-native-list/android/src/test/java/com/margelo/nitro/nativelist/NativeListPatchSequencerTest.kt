package com.margelo.nitro.nativelist

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeListPatchSequencerTest {
  @Test fun appliesABatchOnArrivalWhenItNamesNoSnapshot() {
    val sequencer = NativeListPatchSequencer()
    assertTrue(sequencer.appliesNow("legacy", null))
    assertEquals(emptyList<String>(), sequencer.release(null))
  }

  @Test fun appliesABatchOnArrivalWhenItsSnapshotIsInPlace() {
    val sequencer = NativeListPatchSequencer()
    assertEquals(emptyList<String>(), sequencer.release(4))
    assertTrue(sequencer.appliesNow("current", 4))
    assertTrue(sequencer.appliesNow("earlier", 3))
  }

  @Test fun holdsABatchUntilItsSnapshotHasBeenApplied() {
    val sequencer = NativeListPatchSequencer()
    assertEquals(emptyList<String>(), sequencer.release(1))
    assertFalse(sequencer.appliesNow("first", 2))
    assertFalse(sequencer.appliesNow("second", 2))
    assertEquals(listOf("first", "second"), sequencer.release(2))
    assertEquals(emptyList<String>(), sequencer.release(2))
    assertTrue(sequencer.appliesNow("third", 2))
  }

  @Test fun holdsABatchThatArrivesBeforeTheFirstSnapshot() {
    val sequencer = NativeListPatchSequencer()
    assertFalse(sequencer.appliesNow("early", 1))
    assertEquals(listOf("early"), sequencer.release(1))
  }

  @Test fun dropsAHeldBatchWhenALaterSnapshotReplacesItsOwn() {
    val sequencer = NativeListPatchSequencer()
    assertEquals(emptyList<String>(), sequencer.release(1))
    assertFalse(sequencer.appliesNow("superseded", 2))
    assertEquals(emptyList<String>(), sequencer.release(3))
    assertEquals(emptyList<String>(), sequencer.release(2))
  }

  @Test fun keepsAHeldBatchWhileAnEarlierSnapshotArrives() {
    val sequencer = NativeListPatchSequencer()
    assertFalse(sequencer.appliesNow("waiting", 3))
    assertEquals(emptyList<String>(), sequencer.release(2))
    assertEquals(listOf("waiting"), sequencer.release(3))
  }

  @Test fun aSnapshotWithoutASequenceReleasesNothing() {
    val sequencer = NativeListPatchSequencer()
    assertFalse(sequencer.appliesNow("waiting", 1))
    assertEquals(emptyList<String>(), sequencer.release(null))
    assertEquals(listOf("waiting"), sequencer.release(1))
  }

  @Test fun resetForgetsHeldBatchesAndAppliedSnapshots() {
    val sequencer = NativeListPatchSequencer()
    assertEquals(emptyList<String>(), sequencer.release(5))
    assertFalse(sequencer.appliesNow("held", 6))
    sequencer.reset()
    assertEquals(emptyList<String>(), sequencer.release(6))
    sequencer.reset()
    assertFalse(sequencer.appliesNow("again", 5))
  }

  @Test fun holdsOnlyTheMostRecentBatches() {
    val sequencer = NativeListPatchSequencer()
    val limit = NativeListPatchSequencer.HELD_BATCH_LIMIT
    for (index in 0..limit) assertFalse(sequencer.appliesNow("batch-$index", 1))
    assertEquals((1..limit).map { "batch-$it" }, sequencer.release(1))
  }
}
