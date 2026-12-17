package com.margelo.nitro.autosizeinput

// Offsets in the old and new single-line layouts. Only the edited span
// enters/exits. Repeated digits keep the longest unchanged prefix.
internal data class DigitTransition(val prefix: Int, val suffix: Int) {
  fun previousIndex(index: Int, oldLength: Int, newLength: Int): Int? = when {
    index < prefix -> index
    index >= newLength - suffix -> index + oldLength - newLength
    else -> null
  }

  companion object {
    fun displayText(value: String, placeholder: String?): String =
      value.ifEmpty { placeholder?.takeIf { it.length == 1 && it[0] in '0'..'9' }.orEmpty() }


    fun between(old: String, next: String): DigitTransition? {
      if (old == next || !canAnimate(old) || !canAnimate(next)) return null
      val limit = minOf(old.length, next.length)
      var prefix = 0
      while (prefix < limit && old[prefix] == next[prefix]) prefix++
      var suffix = 0
      while (suffix < limit - prefix &&
        old[old.lastIndex - suffix] == next[next.lastIndex - suffix]) suffix++
      return DigitTransition(prefix, suffix)
    }

    private fun canAnimate(text: String) =
      text.length in 1..64 && text.all { it in '0'..'9' || it == '.' }
  }
}

internal fun keypadOffset(caret: Double, length: Int): Int =
  if (caret.isFinite()) caret.toInt().coerceIn(0, length) else length

// A character's left position and its enter/exit keyframes have independent
// clocks. Retargeting left must never extend the lifetime of a keyframe.
internal data class DigitMotion(
  val target: Double,
  private val from: Double = target,
  private val moved: Double = 0.0,
  private val started: Double? = null,
  private val distance: Double = 0.0,
  private val exiting: Boolean = false
) {
  fun x(now: Double) = if (from == target) target else from + (target - from) * ease(now - moved)

  fun move(left: Double, now: Double) =
    if (left == target) this else copy(target = left, from = x(now), moved = now)

  fun enter(height: Double, now: Double) = copy(started = now, distance = height)

  fun exit(height: Double, now: Double) =
    DigitMotion(x(now), started = now, distance = height, exiting = true)

  fun visible(now: Double) = !exiting || now - requireNotNull(started) < DURATION

  fun opacity(now: Double): Double {
    val progress = ease(now - (started ?: return 1.0))
    return if (exiting) 1 - progress else progress
  }

  fun translationY(opacity: Double) = distance * (1 - opacity)

  companion object {
    const val DURATION = 200.0

    // Easing.bezier(0.215, 0.61, 0.355, 1). Solve x(t) for time, then
    // evaluate y(t). This fixed curve has a strictly positive derivative.
    fun ease(elapsed: Double): Double {
      if (elapsed <= 0) return 0.0
      if (elapsed >= DURATION) return 1.0
      val time = elapsed / DURATION
      var t = time
      repeat(6) {
        val x = ((0.58 * t - 0.225) * t + 0.645) * t
        t -= (x - time) / ((1.74 * t - 0.45) * t + 0.645)
      }
      return ((-0.17 * t - 0.66) * t + 1.83) * t
    }
  }
}
