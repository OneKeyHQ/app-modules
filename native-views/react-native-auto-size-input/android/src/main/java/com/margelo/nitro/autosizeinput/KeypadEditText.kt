package com.margelo.nitro.autosizeinput

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Bundle
import android.text.InputFilter
import android.text.Spanned
import android.text.style.ReplacementSpan
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import kotlin.math.roundToInt

internal class KeypadEditText(context: Context) : EditText(context) {
  var selectionChanged: ((Int, Int) -> Unit)? = null
  var externalInput: ((String, Boolean, Pair<Int, Int>?) -> Unit)? = null
  var cancelTransition: (() -> Unit)? = null
  private var refocus = false

  // Only accepted JS values can mutate the backing text. Block unhandled
  // edits (e.g. autofill) without interfering with selection or copy.
  private val rejectEdit = InputFilter { _, _, _, dest, start, end ->
    dest.subSequence(start, end)
  }

  fun applyAcceptedText(value: String) {
    filters = emptyArray()
    try {
      setText(value)
    } finally {
      filters = arrayOf(rejectEdit)
    }
  }

  // One span per character preserves every caret boundary and prevents
  // shaping a pair of digits as a single run with different advances.
  private class DigitSpan(val width: Int) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
      if (fm != null) paint.getFontMetricsInt(fm)
      return width
    }

    override fun draw(canvas: Canvas, text: CharSequence, start: Int, end: Int,
                      x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
      canvas.drawText(text, start, end, x, y.toFloat(), paint)
    }
  }

  var digitWidth: Int? = null
    private set

  fun setDigitWidths(scale: Double, advance: (Int) -> Double) {
    val value = text ?: return
    digitWidth = null
    if (value.length !in 1..64 || !scale.isFinite() ||
      value.any { it !in '0'..'9' && it != '.' }) return
    var total = 0.0
    var left = 0
    for (i in value.indices) {
      total += advance(i) * scale
      val right = total.roundToInt()
      val span = value.getSpans(i, i + 1, DigitSpan::class.java).firstOrNull()
      if (span?.width != right - left) {
        if (span != null) value.removeSpan(span)
        value.setSpan(DigitSpan(right - left), i, i + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      left = right
    }
    digitWidth = left
  }

  fun setKeypadMode(enabled: Boolean) {
    if (!enabled) {
      digitWidth = null
      text?.let { value ->
        value.getSpans(0, value.length, DigitSpan::class.java).forEach(value::removeSpan)
      }
    }
    showSoftInputOnFocus = !enabled
    filters = if (enabled) arrayOf(rejectEdit) else emptyArray()
    refocus = false
    if (enabled && isAttachedToWindow) requestFocus()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (externalInput != null) requestFocus()
  }

  override fun onDetachedFromWindow() {
    cancelTransition?.invoke()
    refocus = false
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    // Android may reopen the IME for an already focused editor on resume.
    if (!hasWindowFocus && externalInput != null && isFocused) {
      refocus = true
      clearFocus()
    }
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus && refocus) {
      refocus = false
      requestFocus()
    }
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) cancelTransition?.invoke()
    return super.onTouchEvent(event)
  }

  override fun onSelectionChanged(start: Int, end: Int) {
    super.onSelectionChanged(start, end)
    if (isFocused && start >= 0 && end >= 0) selectionChanged?.invoke(minOf(start, end), maxOf(start, end))
  }

  // A delete request normally means backspace. Give the caller the exact
  // target range first without mutating the accepted text or moving the caret.
  private fun deleteRange(start: Int, end: Int) {
    if (start < 0 || start >= end || end > length()) return
    externalInput?.invoke("", false, start to end)
  }

  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
    val input = externalInput
    if (input == null || action != AccessibilityNodeInfo.ACTION_SET_TEXT) {
      return super.performAccessibilityAction(action, arguments)
    }
    if (!isEnabled) return false
    // TextView.setText filters against an empty destination, so rejectEdit
    // cannot preserve the current value for a whole-field replacement.
    val value = arguments?.getCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE)
    if (value.isNullOrEmpty()) {
      deleteRange(0, length())
    } else {
      // ACTION_SET_TEXT replaces the entire field, even with a partial selection.
      input(value.toString(), true, 0 to length())
      // Until JS accepts the request, the next key still targets the live selection.
      val start = selectionStart
      val end = selectionEnd
      if (start >= 0 && end >= 0) selectionChanged?.invoke(minOf(start, end), maxOf(start, end))
    }
    return true
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    val input = externalInput
    if (input != null && !event.isCtrlPressed && !event.isMetaPressed) {
      when {
        keyCode == KeyEvent.KEYCODE_DEL -> input("", false, null)
        keyCode == KeyEvent.KEYCODE_FORWARD_DEL -> {
          val start = minOf(selectionStart, selectionEnd)
          val end = maxOf(selectionStart, selectionEnd)
          deleteRange(start, if (start == end) start + 1 else end)
        }
        event.isPrintingKey -> input(event.unicodeChar.toChar().toString(), false, null)
        else -> return super.onKeyDown(keyCode, event)
      }
      return true
    }
    return super.onKeyDown(keyCode, event)
  }

  override fun onTextContextMenuItem(id: Int): Boolean {
    val input = externalInput ?: return super.onTextContextMenuItem(id)
    when (id) {
      android.R.id.paste, android.R.id.pasteAsPlainText -> {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        val clip = clipboard?.primaryClip ?: return true
        if (clip.itemCount > 0) clip.getItemAt(0).text?.let { input(it.toString(), true, null) }
      }
      android.R.id.cut -> {
        // Android's Copy closes the selection toolbar and collapses the range
        // before the caller can apply the deletion.
        if (!hasSelection()) return true
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return true
        val start = minOf(selectionStart, selectionEnd)
        val end = maxOf(selectionStart, selectionEnd)
        val selected = text.substring(start, end)
        try {
          clipboard.setPrimaryClip(ClipData.newPlainText(null, selected))
        } catch (_: RuntimeException) {
          // A failed copy must never delete the selection.
          return true
        }
        deleteRange(start, end)
      }
      else -> return super.onTextContextMenuItem(id)
    }
    return true
  }
}
