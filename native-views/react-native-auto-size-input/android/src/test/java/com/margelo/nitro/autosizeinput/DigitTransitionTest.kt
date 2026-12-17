package com.margelo.nitro.autosizeinput

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DigitTransitionTest {
  @Test fun preservesBothSidesOfAnEdit() {
    assertEquals(DigitTransition(4, 2), DigitTransition.between("0.5029", "0.50829"))
    assertEquals(DigitTransition(3, 2), DigitTransition.between("0.5029", "0.529"))
    assertEquals(DigitTransition(1, 1), DigitTransition.between("1203", "143"))
    assertEquals(DigitTransition(2, 0), DigitTransition.between("111", "11"))
    assertEquals(DigitTransition(1, 0), DigitTransition.between("1", "12"))
  }

  @Test fun skipsNoOpsAndUnboundedOrNonNumericWork() {
    assertNull(DigitTransition.between("", "7"))
    assertNull(DigitTransition.between("1", ""))
    assertNull(DigitTransition.between("1", "1"))
    assertNull(DigitTransition.between("1", "1M"))
    assertNull(DigitTransition.between("1".repeat(65), "2"))
    assertEquals(DigitTransition(0, 0), DigitTransition.between("1".repeat(64), "2"))
  }

  @Test fun tracksTheVisibleDigitAcrossConsecutiveEdits() {
    val add = requireNotNull(DigitTransition.between("0.5029", "0.50829"))
    assertEquals(listOf(0, 1, 2, 3, null, 4, 5), (0..6).map { add.previousIndex(it, 6, 7) })
    val remove = requireNotNull(DigitTransition.between("0.50829", "0.5029"))
    assertEquals(listOf(0, 1, 2, 3, 5, 6), (0..5).map { remove.previousIndex(it, 7, 6) })
    val replace = requireNotNull(DigitTransition.between("0.5029", "0.79"))
    assertEquals(listOf(0, 1, null, 5), (0..3).map { replace.previousIndex(it, 6, 4) })
  }

  @Test fun usesOnlyANumericPlaceholderForTheVisualTransition() {
    assertEquals("0", DigitTransition.displayText("", "0"))
    assertEquals("12", DigitTransition.displayText("12", "0"))
    assertEquals("", DigitTransition.displayText("", "Amount"))
    assertEquals("", DigitTransition.displayText("", null))
    assertEquals("", DigitTransition.displayText("", "."))
  }

  @Test fun clampsCaretToAcceptedText() {
    assertEquals(4, keypadOffset(4.0, 6))
    assertEquals(0, keypadOffset(-1.0, 6))
    assertEquals(6, keypadOffset(Double.NaN, 6))
    assertEquals(6, keypadOffset(8.0, 6))
  }

  @Test fun matchesReanimatedTimingEvenWhenTheTargetChanges() {
    assertEquals(0.0, DigitMotion.ease(0.0), 0.0)
    assertEquals(0.6003000532022035, DigitMotion.ease(50.0), 1e-12)
    assertEquals(0.8750941162570913, DigitMotion.ease(100.0), 1e-12)
    assertEquals(1.0, DigitMotion.ease(200.0), 0.0)
    val digit = DigitMotion(80.0).enter(46.0, 0.0).move(60.0, 80.0)
    val moved = digit.move(40.0, 100.0)
    assertEquals(digit.x(100.0), moved.x(100.0), 0.0)
    assertEquals(moved, moved.move(40.0, 160.0))
    assertEquals(0.8750941162570913, moved.opacity(100.0), 1e-12)
    assertEquals(46 * (1 - moved.opacity(100.0)), moved.translationY(moved.opacity(100.0)), 1e-12)
    assertEquals(1.0, moved.opacity(200.0), 0.0)
    assertEquals(40.0, moved.x(300.0), 1e-12)
  }

  @Test fun removalFreezesLeftAndHasItsOwnLifetime() {
    val digit = DigitMotion(90.0).enter(46.0, 0.0).move(65.0, 60.0)
    val exit = digit.exit(36.0, 100.0)
    assertEquals(digit.x(100.0), exit.x(220.0), 0.0)
    assertEquals(1.0, exit.opacity(100.0), 0.0)
    assertEquals(0.1249058837429087, exit.opacity(200.0), 1e-12)
    assertEquals(true, exit.visible(299.0))
    assertEquals(false, exit.visible(300.0))
    assertEquals(36.0, exit.translationY(exit.opacity(300.0)), 0.0)
  }
}
