package com.margelo.nitro.autosizeinput

import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.AnimationUtils
import android.widget.EditText

internal data class LeavingDigit(
  val char: String, val motion: DigitMotion, val baseline: Float, val paint: Paint
)

// Keep motion tracks, including earlier exits, across consecutive edits.
internal data class DigitLayout(
  val text: String, val digits: List<DigitMotion>,
  val baseline: Float, val paint: Paint, val prefix: DigitMotion, val suffix: DigitMotion,
  val leaving: List<LeavingDigit> = emptyList()
) {
  fun transitionTo(next: DigitLayout, change: DigitTransition, now: Double): DigitLayout {
    val active = next.digits.mapIndexed { j, destination ->
      val i = change.previousIndex(j, text.length, next.text.length)
      if (i == null) destination.enter(next.paint.textSize.toDouble(), now)
      else digits[i].move(destination.target, now)
    }
    val removed = leaving.filterTo(mutableListOf()) { it.motion.visible(now) }
    for (i in change.prefix until text.length - change.suffix) {
      removed.add(LeavingDigit(text[i].toString(), digits[i].exit(paint.textSize.toDouble(), now), baseline, paint))
    }
    return next.copy(
      digits = active, leaving = removed.takeLast(128),
      prefix = prefix.move(next.prefix.target, now), suffix = suffix.move(next.suffix.target, now)
    )
  }

  companion object {
    fun capture(field: EditText, prefix: View, suffix: View): DigitLayout? {
      val layout = field.layout ?: return null
      if (!field.isShown || field.width <= 0 || layout.lineCount != 1 ||
        (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled())) return null
      // Reanimated checks the transition scale. Android exposes a separate
      // duration scale for ValueAnimator, so either can disable motion.
      val resolver = field.context.contentResolver
      if (Settings.Global.getFloat(resolver, Settings.Global.TRANSITION_ANIMATION_SCALE, 1f) == 0f) return null
      val empty = field.length() == 0
      val text = if (empty) field.hint?.toString() ?: return null else field.text.toString()
      val paint = Paint(field.paint).apply {
        color = if (empty) field.currentHintTextColor else field.currentTextColor
      }
      if (empty && text.length != 1) return null
      if (!empty && layout.text.length != text.length) return null
      val width = if (empty) paint.measureText(text) else layout.getLineWidth(0)
      val space = field.width - field.totalPaddingLeft - field.totalPaddingRight - width
      if (space < 0) return null

      // A horizontally scrolling EditText centers within a very wide Layout.
      // Its scrollX still belongs to the previous text until pre-draw. Use
      // relative caret advances anchored in the newly measured input slot.
      val gravity = Gravity.getAbsoluteGravity(field.gravity, field.layoutDirection)
      val inset = when (gravity and Gravity.HORIZONTAL_GRAVITY_MASK) {
        Gravity.RIGHT -> space
        Gravity.CENTER_HORIZONTAL -> space / 2
        else -> 0f
      }
      val origin = field.left + field.totalPaddingLeft + inset
      val first = if (empty) 0f else layout.getPrimaryHorizontal(0)
      val digits = List(text.length) { i ->
        val left = if (i == 0) origin else origin + (layout.getPrimaryHorizontal(i) - first)
        DigitMotion(left.toDouble())
      }
      return DigitLayout(text, digits, (field.top + field.baseline - field.scrollY).toFloat(),
        paint, DigitMotion(prefix.x.toDouble()), DigitMotion(suffix.x.toDouble()))
    }
  }
}

internal class DigitOverlay(
  private val host: ViewGroup, private val field: EditText,
  private val prefix: View, private val suffix: View,
  old: DigitLayout, next: DigitLayout, change: DigitTransition
) : View(host.context), Runnable {
  private val colors = field.textColors
  private val hints = field.hintTextColors
  private val brush = Paint()
  private var startTime = 0.0
  private var now = 0.0
  private val frame by lazy(LazyThreadSafetyMode.NONE) {
    // Include the starting pose even when measuring the edit took a frame.
    startTime = AnimationUtils.currentAnimationTimeMillis().toDouble()
    now = startTime
    old.transitionTo(next, change, startTime)
  }
  private val initialPrefix = (old.prefix.x(AnimationUtils.currentAnimationTimeMillis().toDouble()) - next.prefix.target).toFloat()
  private val initialSuffix = (old.suffix.x(AnimationUtils.currentAnimationTimeMillis().toDouble()) - next.suffix.target).toFloat()
  private var running = false

  fun start() {
    layout(0, 0, host.width, host.height)
    host.overlay.add(this)
    field.setTextColor(Color.TRANSPARENT)
    field.setHintTextColor(Color.TRANSPARENT)
    running = true
    prefix.translationX = initialPrefix
    suffix.translationX = initialSuffix
    host.postOnAnimation(this)
  }

  override fun run() {
    if (!running) return
    val current = frame
    now = AnimationUtils.currentAnimationTimeMillis().toDouble()
    if (now - startTime >= DigitMotion.DURATION) {
      cancel()
      return
    }
    prefix.translationX = (current.prefix.x(now) - current.prefix.target).toFloat()
    suffix.translationX = (current.suffix.x(now) - current.suffix.target).toFloat()
    invalidate()
    host.postOnAnimation(this)
  }

  fun cancel() {
    if (!running) return
    running = false
    host.removeCallbacks(this)
    host.overlay.remove(this)
    prefix.translationX = 0f
    suffix.translationX = 0f
    field.setTextColor(colors)
    field.setHintTextColor(hints)
  }

  fun currentLayout(): DigitLayout? = if (running) frame else null

  private fun drawGlyph(canvas: Canvas, text: String, index: Int, motion: DigitMotion, baseline: Float, paint: Paint) {
    val opacity = motion.opacity(now)
    if (opacity <= 0) return
    brush.set(paint)
    brush.alpha = (paint.alpha * opacity + 0.5).toInt()
    canvas.drawText(text, index, index + 1, motion.x(now).toFloat(),
      baseline + motion.translationY(opacity).toFloat(), brush)
  }

  override fun onDraw(canvas: Canvas) {
    for (digit in frame.leaving) {
      drawGlyph(canvas, digit.char, 0, digit.motion, digit.baseline, digit.paint)
    }
    frame.digits.forEachIndexed { i, digit ->
      drawGlyph(canvas, frame.text, i, digit, frame.baseline, frame.paint)
    }
  }
}
