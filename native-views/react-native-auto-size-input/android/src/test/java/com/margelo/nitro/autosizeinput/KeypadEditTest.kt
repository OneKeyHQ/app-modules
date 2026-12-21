package com.margelo.nitro.autosizeinput

import android.app.Activity
import android.content.ClipboardManager
import android.graphics.Color
import android.os.Bundle
import android.os.Looper
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.textclassifier.TextClassifier
import android.widget.EditText
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsForTests
import com.facebook.react.uimanager.ThemedReactContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class KeypadEditTest {
  private val controller = Robolectric.buildActivity(Activity::class.java)
  private lateinit var input: HybridAutoSizeInput
  private lateinit var field: EditText

  @Before
  fun setUp() {
    ReactNativeFeatureFlagsForTests.setUp()
    val activity = controller.setup().visible().get()
    val context = ThemedReactContext(BridgeReactContext(activity.application), activity, "test", 1)
    input = HybridAutoSizeInput(context)
    activity.setContentView(input.view)
    field = (input.view as ViewGroup).getChildAt(1) as EditText
    field.setTextColor(Color.BLACK)
  }

  @After
  fun tearDown() {
    controller.pause().stop().destroy()
    ReactNativeFeatureFlags.dangerouslyReset()
  }

  private fun assertClipboardText(expected: String) {
    val clipboard = requireNotNull(field.context.getSystemService(ClipboardManager::class.java))
    val clip = requireNotNull(clipboard.primaryClip)
    assertEquals(expected, clip.getItemAt(0).text.toString())
  }

  private fun update(value: String, animated: Boolean = true) {
    input.keypadState = KeypadState(value, value.length.toDouble(), 0.0, animated)
    input.afterUpdate()
  }

  @Test
  fun selectsOnlyOnKeypadEntryAndPreservesTheNextUserCaret() {
    input.keypadSelectAllOnEntry = true
    update("87,5", false)
    assertTrue(field.isFocused)
    assertEquals(0 to 4, field.selectionStart to field.selectionEnd)
    field.setSelection(2)
    update("87,5", false)
    assertEquals(2 to 2, field.selectionStart to field.selectionEnd)
    field.clearFocus()
    field.requestFocus()
    assertTrue(!field.hasSelection())
    update("9", false)
    assertEquals(1 to 1, field.selectionStart to field.selectionEnd)
  }

  @Test
  fun selectsOnFirstAttachmentButNotOnReattachment() {
    val parent = input.view.parent as ViewGroup
    parent.removeView(input.view)
    input.keypadSelectAllOnEntry = true
    val reported = mutableListOf<Pair<Int, Int>>()
    input.onKeypadSelection = { _, start, end -> reported.add(start.toInt() to end.toInt()) }
    update("87", false)
    parent.addView(input.view)
    assertTrue(field.isFocused)
    assertEquals(0 to 2, field.selectionStart to field.selectionEnd)
    assertTrue(reported.all { it == (0 to 2) })
    field.setSelection(1)
    parent.removeView(input.view)
    parent.addView(input.view)
    assertTrue(!field.hasSelection())
  }

  @Test
  fun newValueCancelsPendingSelectionBeforeFocus() {
    input.keypadAutoFocus = false
    input.keypadSelectAllOnEntry = true
    update("87", false)
    update("91", false)
    assertTrue(field.requestFocus())
    assertTrue(!field.hasSelection())
  }

  @Test
  fun emptyKeypadEntryDoesNotSelectALaterAmount() {
    input.keypadSelectAllOnEntry = true
    update("", false)
    update("87", false)
    assertEquals(2 to 2, field.selectionStart to field.selectionEnd)
  }

  @Test
  fun displayOnlyKeypadKeepsRenderingWithoutFocusOrExternalEdits() {
    input.editable = false
    var requests = 0
    input.onKeypadInput = { _, _ -> requests++ }
    update("12")
    input.view.performClick()
    assertTrue(!field.requestFocus())
    assertTrue(!field.isCursorVisible)
    field.onKeyDown(KeyEvent.KEYCODE_3, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_3))
    assertEquals(0, requests)
    update("123")
    assertEquals("123", field.text.toString())
    assertTrue(!field.isFocused)
  }

  @Test
  fun cutRequestsDeletionOfTheOriginalRangeWithoutEditingTheField() {
    update("1234")
    input.view.layout(0, 0, 600, 120)
    assertTrue(field.requestFocus())
    var selection = 0 to 0
    val deletions = mutableListOf<Pair<Int, Int>>()
    input.onKeypadSelection = { _, start, end -> selection = start.toInt() to end.toInt() }
    input.onKeypadInput = { text, paste -> if (text.isEmpty() && !paste) deletions.add(selection) }
    // Start the selection toolbar as well as selecting text. Copy closes it.
    field.setTextClassifier(TextClassifier.NO_OP)
    val range = Bundle().apply {
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 1)
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, 3)
    }
    assertTrue(field.performAccessibilityAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, range))
    assertEquals(1 to 3, selection)
    assertTrue(field.onTextContextMenuItem(android.R.id.cut))
    assertClipboardText("23")
    assertEquals(listOf(1 to 3), deletions)
    assertEquals("1234", field.text.toString())
    assertEquals(1 to 3, field.selectionStart to field.selectionEnd)
    val (start, end) = deletions.single()
    update(field.text.toString().removeRange(start, end), animated = false)
    assertEquals("14", field.text.toString())
  }

  @Test
  fun cutIgnoresACaretAndCopiesReversedSelectionsInTextOrder() {
    update("1234")
    var deletions = 0
    var range = 0 to 0
    input.onKeypadSelection = { _, start, end -> range = start.toInt() to end.toInt() }
    input.onKeypadInput = { _, _ -> deletions++ }
    field.onTextContextMenuItem(android.R.id.cut)
    assertEquals(0, deletions)
    field.setSelection(3, 1)
    field.onTextContextMenuItem(android.R.id.cut)
    assertClipboardText("23")
    assertEquals(1, deletions)
    assertEquals(1 to 3, range)
  }

  @Test
  fun defaultWidthStartsAnOverlayAfterReplacingText() = checkOverlay()

  @Test
  fun autoWidthStillStartsAnOverlayAfterReplacingText() {
    input.contentAutoWidth = true
    checkOverlay()
  }

  private fun setAccessibleText(value: String) {
    val args = Bundle().apply {
      putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value)
    }
    assertTrue(field.performAccessibilityAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
  }

  @Test
  fun accessibilityReplacementWaitsForAcceptance() {
    update("1234")
    field.setSelection(2)
    val edits = mutableListOf<Pair<String, Boolean>>()
    val ordinary = mutableListOf<String>()
    input.onKeypadInput = { text, paste -> edits.add(text to paste) }
    input.onChangeText = { ordinary.add(it) }
    setAccessibleText("invalid")
    assertEquals("1234", field.text.toString())
    assertEquals(2, field.selectionStart)
    setAccessibleText("7")
    assertEquals(listOf("invalid" to true, "7" to true), edits)
    update("7")
    assertEquals("7", field.text.toString())
    assertTrue(ordinary.isEmpty())
  }

  @Test
  fun accessibilityPasteTargetsTheWholeFieldWithoutChangingTheLiveSelection() {
    update("1234")
    assertTrue(field.requestFocus())
    var range = 0 to 0
    val replacements = mutableListOf<String>()
    input.onKeypadSelection = { _, start, end -> range = start.toInt() to end.toInt() }
    input.onKeypadInput = { text, paste ->
      assertTrue(paste)
      replacements.add(field.text.toString().replaceRange(range.first, range.second, text))
    }
    field.setSelection(1, 3)
    setAccessibleText("7")
    assertEquals(listOf("7"), replacements)
    // A rejected replacement must leave the next key targeting the original range.
    assertEquals(1 to 3, range)
    assertEquals("1234", field.text.toString())
    assertEquals(1, field.selectionStart)
    assertEquals(3, field.selectionEnd)
  }

  @Test
  fun acceptingTheSameAmountPublishesTheCommittedCaret() {
    update("1234")
    assertTrue(field.requestFocus())
    val ranges = mutableListOf<Pair<Int, Int>>()
    input.onKeypadSelection = { _, start, end -> ranges.add(start.toInt() to end.toInt()) }
    input.onKeypadInput = { _, _ -> }
    field.setSelection(1, 3)
    setAccessibleText("1234")
    assertEquals(1 to 3, ranges.last())
    input.keypadState = KeypadState("1234", 4.0, 1.0, false)
    input.afterUpdate()
    assertEquals(4 to 4, ranges.last())
    assertEquals(4, field.selectionStart)
    ranges.clear()
    input.afterUpdate()
    assertTrue(ranges.isEmpty())
  }

  @Test
  fun ordinaryAccessibilityEditStillSetsText() {
    setAccessibleText("123")
    assertEquals("123", field.text.toString())
  }

  @Test
  fun forwardDeleteAndAccessibilityClearTargetTheRightRanges() {
    update("1234")
    assertTrue(field.requestFocus())
    var range = 0 to 0
    val deletions = mutableListOf<Pair<Int, Int>>()
    input.onKeypadSelection = { _, start, end -> range = start.toInt() to end.toInt() }
    input.onKeypadInput = { text, paste -> if (text.isEmpty() && !paste) deletions.add(range) }
    val key = KeyEvent.KEYCODE_FORWARD_DEL
    fun delete() = field.onKeyDown(key, KeyEvent(KeyEvent.ACTION_DOWN, key))
    field.setSelection(2)
    delete()
    assertEquals(2 to 2, range)
    field.setSelection(1, 3)
    delete()
    field.setSelection(4)
    delete()
    field.setSelection(2)
    setAccessibleText("")
    assertEquals(2 to 2, range)
    assertEquals("12734", field.text.toString().replaceRange(range.first, range.second, "7"))
    assertEquals(listOf(2 to 3, 1 to 3, 0 to 4), deletions)
    assertEquals("1234", field.text.toString())
  }

  @Test
  fun missingSelectionListenerCannotTurnAClearIntoBackspace() {
    update("1234")
    val requests = mutableListOf<String>()
    input.onKeypadInput = { text, _ -> requests.add(text) }
    setAccessibleText("")
    assertTrue(requests.isEmpty())
    assertEquals("1234", field.text.toString())
  }

  @Test
  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun shortAmountFitsTheHeightEvenWithWidthToSpare() {
    input.contentAutoWidth = true
    input.fontSize = 64.0
    input.minFontSize = 10.0
    input.view.layout(0, 0, 600, 32)
    update("1.2")
    assertTrue("Line height ${field.lineHeight}", field.lineHeight <= 32)
    val density = field.resources.displayMetrics.density
    assertTrue(field.textSize >= 10 * density)
    input.view.layout(0, 0, 600, 180)
    update("1.3")
    assertEquals(64 * density, field.textSize, 0.01f)
  }

  @Test
  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun fixedSizeFollowsTheAcceptedCaretAcrossOverflow() {
    input.fontSize = 28.0
    input.minFontSize = 28.0
    input.view.layout(0, 0, 140, 80)
    val value = "123456789012345699"
    update(value, animated = false)
    assertTrue(field.isFocused)
    assertTrue("Reveal end", field.scrollX > 0)
    assertTrue(field.layout.getPrimaryHorizontal(value.length) - field.scrollX <= field.width)
    assertEquals(value, field.text.toString())
    input.keypadState = KeypadState(value, 0.0, 1.0, false)
    input.afterUpdate()
    assertEquals(0, field.scrollX)
    update(value, animated = false)
    update("12", animated = false)
    assertEquals(0, field.scrollX)
  }

  @Test
  fun manualFocusDoesNotOpenTheKeypadOnEntryOrReattachment() {
    field.clearFocus()
    input.keypadAutoFocus = false
    update("12")
    assertTrue(!field.isFocused)
    val parent = input.view.parent as ViewGroup
    parent.removeView(input.view)
    parent.addView(input.view)
    assertTrue(!field.isFocused)
    input.view.performClick()
    assertTrue(field.isFocused)
    assertTrue(!field.showSoftInputOnFocus)
    input.keypadAutoFocus = true
    assertTrue(field.isFocused)
  }

  @Test
  fun windowResumePreservesSelectionWithoutDismissingTheForm() {
    update("12345")
    field.setSelection(1, 3)
    var changes = 0
    input.onFocus = { changes++ }
    input.onBlur = { changes++ }
    field.onWindowFocusChanged(false)
    field.onWindowFocusChanged(true)
    // InputMethodManager must see no IME editor, even on explicit focus.
    assertTrue(field.isFocused)
    assertTrue(!field.onCheckIsTextEditor())
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(field.isFocused)
    assertTrue(field.onCheckIsTextEditor())
    assertEquals(1, field.selectionStart)
    assertEquals(3, field.selectionEnd)
    assertEquals(0, changes)
  }

  @Test
  fun ordinaryEditorKeepsItsImeAndKeypadDetachCancelsTheSuppression() {
    field.onWindowFocusChanged(true)
    assertTrue(field.onCheckIsTextEditor())
    update("12345")
    field.onWindowFocusChanged(true)
    assertTrue(!field.onCheckIsTextEditor())
    (input.view.parent as ViewGroup).removeView(input.view)
    assertTrue(field.onCheckIsTextEditor())
  }

  @Test
  fun newFocusTargetDuringWindowFocusDispatchWins() {
    update("12345")
    val other = EditText(field.context)
    controller.get().addContentView(other, ViewGroup.LayoutParams(200, 100))
    var blurs = 0
    input.onBlur = { blurs++ }
    field.onWindowFocusChanged(false)
    field.onWindowFocusChanged(true)
    assertTrue(other.requestFocus())
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(other.isFocused)
    assertEquals(1, blurs)
  }

  @Test
  fun refocusThenBlurDuringWindowFocusDispatchReportsOneBlur() {
    update("12345")
    val events = mutableListOf<String>()
    input.onFocus = { events.add("focus") }
    input.onBlur = { events.add("blur") }
    field.onWindowFocusChanged(false)
    field.onWindowFocusChanged(true)
    input.focus()
    assertTrue(field.isFocused)
    input.blur()
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(!field.isFocused)
    assertEquals(listOf("blur"), events)
  }

  @Test
  fun refocusDuringWindowFocusDispatchKeepsTheNewSelection() {
    update("12345")
    field.setSelection(1, 3)
    field.onWindowFocusChanged(false)
    field.onWindowFocusChanged(true)
    input.focus()
    assertTrue(!field.onCheckIsTextEditor())
    field.setSelection(4)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(4, field.selectionStart)
    assertEquals(4, field.selectionEnd)
  }

  @Test
  fun explicitBlurDuringWindowFocusDispatchWins() {
    update("12345")
    field.onWindowFocusChanged(false)
    field.onWindowFocusChanged(true)
    input.blur()
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(!field.isFocused)
  }

  @Test
  fun explicitBlurWhileAwayStaysBlurred() {
    update("12345")
    var blurs = 0
    input.onBlur = { blurs++ }
    field.onWindowFocusChanged(false)
    input.blur()
    field.onWindowFocusChanged(true)
    assertTrue(!field.isFocused)
    assertEquals(1, blurs)
  }

  private fun checkOverlay() {
    update("12")
    input.view.layout(0, 0, 600, 120)
    assertEquals(Color.BLACK, field.currentTextColor)
    update("123")
    assertEquals(Color.TRANSPARENT, field.currentTextColor)
    update("123", animated = false)
    assertEquals(Color.BLACK, field.currentTextColor)
  }
}
