package com.margelo.nitro.nativelist

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.style.LineHeightSpan
import android.util.TypedValue
import android.view.Gravity
import android.widget.TextView
import kotlin.math.roundToInt
import org.json.JSONObject

internal class NativeListLineHeightSpan(private val height: Int) : LineHeightSpan {
  override fun chooseHeight(
    text: CharSequence,
    start: Int,
    end: Int,
    spanstartv: Int,
    v: Int,
    fm: Paint.FontMetricsInt,
  ) {
    val leading = height - (fm.descent - fm.ascent)
    fm.ascent -= kotlin.math.ceil(leading / 2.0).toInt()
    fm.descent += kotlin.math.floor(leading / 2.0).toInt()
    if (start == 0) fm.top = fm.ascent
    if (end == text.length) fm.bottom = fm.descent
  }
}

internal data class NativeListResolvedText(
  val text: String,
  val fontSize: Float,
  val typeface: Typeface,
  val color: Int,
  val lineHeight: Int,
  val explicitLineHeight: Boolean,
  val lines: Int,
  val explicitTruncation: Boolean,
  val clip: Boolean,
  val gravity: Int,
  val offset: Float,
  private val style: JSONObject?,
) {
  /** Offset into [text] for a UTF-16 offset into the [source] it was resolved from. */
  fun displayOffset(sourceOffset: Long, source: String): Int =
    nativeListDisplayOffset(source, sourceOffset, foldsLineBreaks = lines == 1 && explicitTruncation)

  fun bind(view: NativeListTextView) {
    view.includeFontPadding = false
    view.setTextSize(TypedValue.COMPLEX_UNIT_PX, fontSize)
    view.typeface = typeface
    view.setTextColor(color)
    applyNativeListTextSpacing(view, style)
    view.gravity = gravity
    view.opticalOffsetY = offset
    view.maxLines = if (lines == 0) Int.MAX_VALUE else lines
    view.setHorizontallyScrolling(lines == 1 && explicitTruncation)
    view.ellipsize = if (explicitTruncation && !clip) TextUtils.TruncateAt.END else null
    view.setLineSpacing(0f, 1f)
    if (explicitLineHeight) {
      view.text =
        SpannableStringBuilder(text).apply {
          setSpan(
            NativeListLineHeightSpan(lineHeight),
            0,
            length,
            Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
          )
        }
    } else {
      view.text = text
      if (lineHeight > 0) androidx.core.widget.TextViewCompat.setLineHeight(view, lineHeight)
    }
    view.visibility = if (text.isEmpty()) android.view.View.GONE else android.view.View.VISIBLE
  }

  companion object {
    fun resolve(
      context: Context,
      fonts: NativeListFonts,
      text: String,
      style: JSONObject?,
      size: Float,
      weight: String,
      color: Int,
      lineHeight: Int,
      lines: Int,
      sourceScale: Boolean,
    ): NativeListResolvedText {
      val density = context.resources.displayMetrics.density
      val requestedLines = style?.optInt("lines", lines) ?: lines
      val maxLines = if (requestedLines == 0) 0 else requestedLines.coerceIn(1, 3)
      val truncation = style?.let { it.has("lines") || it.has("truncate") } == true
      val fontSize =
        if (style?.has("fontSize") == true) (style.optDouble("fontSize") * density).toFloat()
        else
          (if (sourceScale) size else NativeListScale.font(context.resources, size)) *
            context.resources.displayMetrics.scaledDensity
      val face =
        when (style?.optString("fontWeight", weight) ?: weight) {
          "medium" -> fonts.medium(context)
          "semibold" -> fonts.semibold(context)
          "bold" -> fonts.bold(context)
          "monospace" -> fonts.monospace(context)
          else -> fonts.regular(context)
        }
      val line =
        if (style?.has("lineHeight") == true) (style.optDouble("lineHeight") * density).roundToInt()
        else if (sourceScale) (lineHeight * density).roundToInt()
        else NativeListScale.dp(context.resources, lineHeight)
      val horizontal =
        when (style?.optString("alignment")) {
          "center" -> Gravity.CENTER_HORIZONTAL
          "end" -> Gravity.END
          else -> Gravity.START
        }
      val vertical =
        when (style?.optString("verticalAlignment")) {
          "center" -> Gravity.CENTER_VERTICAL
          "bottom" -> Gravity.BOTTOM
          else -> Gravity.TOP
        }
      return NativeListResolvedText(
        if (maxLines == 1 && truncation) nativeListFoldLineBreaks(text) else text,
        fontSize,
        face,
        style
          ?.optString("color")
          ?.takeIf { it.isNotEmpty() }
          ?.let { runCatching { parseNativeListColor(it) }.getOrDefault(color) } ?: color,
        line,
        style?.has("lineHeight") == true,
        maxLines,
        truncation,
        style?.optString("truncate") == "clip",
        horizontal or vertical,
        ((style?.optDouble("offsetY", 0.0) ?: 0.0) * density).toFloat(),
        style,
      )
    }
  }
}

/** Apply tracking after the final font size, then rebuild font features for this binding. */
internal fun applyNativeListTextSpacing(
  view: TextView,
  style: JSONObject?,
  defaultFeatures: String? = "tnum",
  defaultLetterSpacing: Float = 0f,
) {
  val tracking = style?.optDouble("letterSpacing")?.takeIf { it.isFinite() }
  val digitFeatures = when {
    style?.has("tabularNumbers") != true -> defaultFeatures
    style.optBoolean("tabularNumbers") -> "tnum"
    else -> "'tnum' 0, 'pnum' 1"
  }
  view.fontFeatureSettings = if (tracking == null) digitFeatures else
    listOfNotNull(digitFeatures, "'kern' 0").joinToString(", ")
  view.letterSpacing = if (tracking != null && view.textSize > 0f)
    (tracking * view.resources.displayMetrics.density / view.textSize).toFloat()
  else defaultLetterSpacing
}

/**
 * Legacy selector source-scale typography (accountSelector / networkSelector /
 * walletSidebar with source scaling): whole-pixel unscaled font size, unhinted
 * fractional advances and the original line box. A property explicitly set by the
 * caller's text style (`fontSize`, `lineHeight`) is already resolved in source
 * units and is left untouched so user style still takes effect.
 */
internal fun applyNativeListSourceTypography(view: TextView, style: JSONObject?) {
  val metrics = view.resources.displayMetrics
  val line = view.lineHeight
  view.paintFlags = view.paintFlags or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG
  if (style?.has("fontSize") != true)
    view.setTextSize(
      TypedValue.COMPLEX_UNIT_PX,
      kotlin.math.ceil((view.textSize * metrics.density / metrics.scaledDensity).toDouble()).toFloat(),
    )
  applyNativeListTextSpacing(view, style)
  if (style?.has("lineHeight") != true && view.text.isNotEmpty()) {
    val text = SpannableStringBuilder(view.text)
    text.getSpans(0, text.length, NativeListLineHeightSpan::class.java).forEach(text::removeSpan)
    text.setSpan(NativeListLineHeightSpan(line), 0, text.length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
    view.setLineSpacing(0f, 1f)
    view.text = text
  }
}
