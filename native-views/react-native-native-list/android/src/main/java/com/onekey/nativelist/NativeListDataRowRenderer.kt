package com.margelo.nitro.nativelist

import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.widget.TextViewCompat
import com.facebook.react.uimanager.ThemedReactContext
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal class NativeListDataRowView(context: ThemedReactContext, fonts: NativeListFonts) :
  NativeListRendererRowView(context, fonts) {
  private val visual = NativeListLeadingVisual(context, fonts)
  private val favorite = OneKeyIconView(context)
  private val accessories = NativeListAccessoryStack(context, fonts)
  private val columns =
    LinearLayout(context).apply {
      orientation = HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
  private val cells = List(4) { NativeListTableColumnView(context, fonts) }
  private val trailingAccessories = NativeListAccessoryStack(context, fonts)

  override fun unselectedBackground(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    itemIndex: Int?,
  ): Int {
    val index = if (item.json.has("index")) item.json.optInt("index") else itemIndex
    return if (layout == "table" && index?.rem(2) == 0)
      parseNativeListColor(theme?.optString("subduedBackground", "#F9F9F9") ?: "#F9F9F9")
    else super.unselectedBackground(item, theme, layout, itemIndex)
  }

  override fun backgroundGroupPosition(
    item: NativeListItem,
    layout: String,
    itemIndex: Int?,
    selected: Boolean,
  ): String {
    val index = if (item.json.has("index")) item.json.optInt("index") else itemIndex
    return if (layout == "table" && index?.rem(2) == 0 && !selected) ""
    else super.backgroundGroupPosition(item, layout, itemIndex, selected)
  }

  override val assetFields = listOf("leading")

  init {
    cells.forEach(columns::addView)
    addView(favorite)
    addView(visual)
    addView(accessories)
    addView(columns, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    addView(trailingAccessories)
    accessories.onAction = { key, view, slot, target ->
      emitAction(key, view, "trailingAccessory", slot, target)
    }
    trailingAccessories.onAction = { key, view, slot, target ->
      emitAction(key, view, "trailingAccessory", slot, target)
    }
  }

  override fun defaultHeight(item: NativeListItem, layout: String): Int {
    val values = item.json.optJSONArray("columns") ?: JSONArray()
    val secondary =
      (0 until values.length()).any {
        nativeListDataColumnText(values.getJSONObject(it), "secondaryText").isNotEmpty()
      }
    return if (layout == "table") if (secondary) 60 else 52 else if (secondary) 64 else 56
  }

  override fun bindContent(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    val data = item.json
    val style = data.optJSONObject("style") ?: JSONObject()
    val image = style.optJSONObject("image") ?: JSONObject()
    orientation = HORIZONTAL
    gravity =
      when (style.optJSONObject("container")?.optString("contentVerticalAlignment")) {
        "top" -> Gravity.TOP
        "bottom" -> Gravity.BOTTOM
        else -> Gravity.CENTER_VERTICAL
      }
    val hp =
      if (style.has("horizontalPadding")) stylePx(style.optDouble("horizontalPadding"))
      else dp(if (layout == "table") 20 else 12)
    val vp =
      if (style.has("verticalPadding")) stylePx(style.optDouble("verticalPadding"))
      else dp(if (layout == "table") 10 else 8)
    setPadding(hp, vp, hp, vp)
    val active = data.optBoolean("favoriteActive")
    favorite.visibility = if (active || data.optBoolean("favorite")) VISIBLE else GONE
    favorite.iconName = if (active) "StarSolid" else "StarOutline"
    favorite.useSourceScale = sourceScale
    favorite.tintColor =
      parseNativeListColor(
        theme?.optString(
          if (active) "icon" else "iconSubdued",
          if (active) "#0000009B" else "#00000072",
        ) ?: if (active) "#0000009B" else "#00000072"
      )
    favorite.layoutParams =
      LayoutParams(dp(20), dp(20)).apply { marginEnd = dp(if (layout == "table") 8 else 12) }
    val leading = data.optJSONObject("leading")
    visual.visibility = if (leading == null) GONE else VISIBLE
    visual.layoutParams =
      LayoutParams(
          if (image.has("width")) stylePx(image.optDouble("width")) else dp(40),
          if (image.has("height")) stylePx(image.optDouble("height")) else dp(40),
        )
        .apply {
          marginEnd =
            if (style.has("leadingGap")) stylePx(style.optDouble("leadingGap"))
            else dp(if (layout == "table") 10 else 12)
        }
    if (leading != null) visual.bind(leading, image, item.key, theme, false, sourceScale)
    else visual.recycle()
    val descriptors = JSONArray()
    if (data.has("index"))
      descriptors.put(
        JSONObject().put("kind", "value").put("text", data.optInt("index").toString())
      )
    data.optJSONObject("checkbox")?.let(descriptors::put)
    val accessoryStyle = JSONObject().put("value", style.optJSONObject("index"))
    accessories.bind(item, descriptors, theme, accessoryStyle, sourceScale, checkboxState)
    accessories.visibility = if (descriptors.length() == 0) GONE else VISIBLE
    val trailing = data.optJSONArray("trailing") ?: JSONArray()
    trailingAccessories.bind(item, trailing, theme, style, sourceScale, checkboxState)
    trailingAccessories.visibility = if (trailing.length() == 0) GONE else VISIBLE
    accessories.layoutParams =
      LayoutParams(dp(32), LayoutParams.WRAP_CONTENT).apply { marginEnd = dp(10) }
    val values = data.getJSONArray("columns")
    // Only the keys NativeListTableColumnView consumes switch a row off the legacy
    // single-label / fixed-geometry text layout; container, padding, image and
    // index styles keep legacy text rendering.
    val unstyled = TEXT_STYLE_KEYS.none(style::has)
    cells.forEachIndexed { index, cell ->
      cell.visibility = if (index < values.length()) VISIBLE else GONE
      if (index < values.length()) {
        val value = values.getJSONObject(index)
        val infoColor = parseNativeListColor(theme?.optString("info", "#006DCBF2") ?: "#006DCBF2")
        if (unstyled && layout != "table")
          // Legacy linear default: one label per column with appended spans.
          cell.bindLegacyLinear(
            value,
            if (index == 0) data.optJSONArray("badges") else null,
            dataColor(value.optString("tone"), theme),
            dataColor(value.optString("secondaryTone", "secondary"), theme),
            infoColor,
          )
        else
          cell.bind(
            value,
            if (index == 0) data.optJSONArray("badges") else null,
            dataColor(value.optString("tone"), theme),
            dataColor(value.optString("secondaryTone", "secondary"), theme),
            infoColor,
            if (layout == "table") 14f else 16f,
            style,
            fixedTableGeometry = unstyled,
          )
        cell.bindTitleIcons(value, theme, sourceScale)
        // Legacy table default: every column is a fixed 40dp, top-aligned block.
        cell.layoutParams =
          LayoutParams(
            0,
            if (unstyled && layout == "table") dp(40) else LayoutParams.WRAP_CONTENT,
            value.optInt("weight", 1).toFloat(),
          )
      } else cell.reset()
    }
  }

  private fun dataColor(tone: String, theme: JSONObject?): Int {
    // Legacy tone mapping: any other tone renders as primaryText.
    val token =
      when (tone) {
        "positive" -> "positive"
        "negative" -> "negative"
        "secondary" -> "secondaryText"
        else -> "primaryText"
      }
    val fallback =
      when (token) {
        "positive" -> "#00713FDE"
        "negative" -> "#C40006D3"
        "secondaryText" -> "#0000009B"
        else -> "#000000DF"
      }
    return parseNativeListColor(theme?.optString(token, fallback) ?: fallback)
  }

  override fun bindSelectionContent(
    item: NativeListItem,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    accessories.updateSelection(item, checkboxState)
    trailingAccessories.updateSelection(item, checkboxState)
  }

  override fun recycleContent() {
    visual.recycle()
    accessories.reset()
    trailingAccessories.reset()
    cells.forEach { it.reset() }
  }

  override fun disposeContent() {
    visual.dispose()
    accessories.reset()
    trailingAccessories.reset()
  }

  private companion object {
    val TEXT_STYLE_KEYS = listOf("columns", "columnSecondary", "lineGap", "titleBadgeGap")
  }
}

internal class NativeListTableColumnView(
  context: android.content.Context, private val fonts: NativeListFonts, private val wrapSecondary: Boolean = false,
) : LinearLayout(context) {
  var maxTableWidth: Int? = null
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val max = maxTableWidth
    val width = if (max == null) widthMeasureSpec else
      MeasureSpec.makeMeasureSpec(minOf(max, MeasureSpec.getSize(widthMeasureSpec)), MeasureSpec.AT_MOST)
    super.onMeasure(width, heightMeasureSpec)
  }
  private val primaryLine = LinearLayout(context)
  private val primary = NativeListTextView(context)
  private val titleIcon = OneKeyIconView(context)
  private val secondaryTitleIcon = OneKeyIconView(context)
  private val badges = LinearLayout(context)
  private val secondaryLine = LinearLayout(context)
  private val secondaryLeading = NativeListTextView(context)
  private val secondary = NativeListTextView(context)

  fun timeLabel(field: String) = if (field == "text") primary else secondary

  init {
    orientation = VERTICAL
    primaryLine.orientation = HORIZONTAL
    primaryLine.gravity = Gravity.CENTER_VERTICAL
    badges.orientation = HORIZONTAL
    badges.gravity = Gravity.CENTER_VERTICAL
    primary.includeFontPadding = false
    primary.fontFeatureSettings = "tnum"
    primary.maxLines = 1
    primary.ellipsize = TextUtils.TruncateAt.END
    primary.textSize = sp(14f)
    primary.typeface = fonts.medium(context)
    TextViewCompat.setLineHeight(primary, dp(20))
    secondaryLine.orientation = HORIZONTAL
    secondaryLine.gravity = Gravity.CENTER_VERTICAL
    listOf(secondaryLeading, secondary).forEach { label ->
      label.includeFontPadding = false
      label.fontFeatureSettings = "tnum"
      label.maxLines = 1
      label.ellipsize = TextUtils.TruncateAt.END
      label.textSize = sp(12f)
      label.typeface = fonts.regular(context)
      TextViewCompat.setLineHeight(label, dp(16))
    }
    secondaryLeading.maxWidth = dp(120)
    secondaryLine.addView(
      secondaryLeading,
      LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT),
    )
    secondaryLine.addView(
      secondary,
      LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        marginStart = dp(4)
      },
    )
    primaryLine.addView(primary, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    for (icon in listOf(titleIcon, secondaryTitleIcon)) {
      icon.visibility = GONE
      primaryLine.addView(
        icon,
        LayoutParams(dp(20), dp(20)).apply { marginStart = dp(4) },
      )
    }
    primaryLine.addView(
      badges,
      LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        marginStart = dp(6)
      },
    )
    addView(primaryLine, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    addView(
      secondaryLine,
      LayoutParams(if (wrapSecondary) LayoutParams.WRAP_CONTENT else LayoutParams.MATCH_PARENT,
        LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) },
    )
  }

  fun reset() {
    primaryLine.gravity = Gravity.CENTER_VERTICAL
    secondaryLine.gravity = Gravity.CENTER_VERTICAL
    for (icon in listOf(titleIcon, secondaryTitleIcon)) {
      icon.visibility = GONE
      icon.iconName = ""
      icon.contentDescription = null
      icon.setOnClickListener(null)
    }
    (primaryLine.layoutParams as LayoutParams).gravity = -1
    primaryLine.layoutParams.width = LayoutParams.WRAP_CONTENT
    primaryLine.layoutParams.height = LayoutParams.WRAP_CONTENT
    secondaryLine.layoutParams.height = LayoutParams.WRAP_CONTENT
    badges.layoutParams.height = LayoutParams.WRAP_CONTENT
    secondaryLeading.layoutParams.height = LayoutParams.WRAP_CONTENT
    primary.layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    secondary.layoutParams =
      LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
        marginStart = dp(4)
      }
    (secondaryLine.layoutParams as MarginLayoutParams).topMargin = dp(4)
    (badges.layoutParams as MarginLayoutParams).marginStart = dp(6)
    primary.text = ""
    secondaryLeading.text = ""
    secondary.text = ""
    secondaryLeading.visibility = GONE
    secondary.visibility = GONE
    secondaryLine.visibility = GONE
    badges.removeAllViews()
    badges.visibility = GONE
  }

  fun bindTitleIcons(column: JSONObject, theme: JSONObject?, sourceScale: Boolean) {
    for ((field, icon) in listOf(
      "titleIcon" to titleIcon,
      "secondaryTitleIcon" to secondaryTitleIcon,
    )) {
      val descriptor = column.optJSONObject(field) ?: continue
      icon.iconName = descriptor.optString("name")
      icon.glyphSizeDp = 20
      icon.useSourceScale = sourceScale
      icon.tintColor = parseNativeListColor(
        descriptor.optString("tintColor").takeIf(String::isNotEmpty)
          ?: theme?.optString("iconSubdued", "#00000072") ?: "#00000072"
      )
      icon.contentDescription = descriptor.optString("accessibilityLabel").takeIf(String::isNotEmpty)
      icon.visibility = VISIBLE
    }
    if (primary.maxLines > 1 && (titleIcon.visibility == VISIBLE || secondaryTitleIcon.visibility == VISIBLE))
      primaryLine.gravity = Gravity.TOP
  }

  fun bind(
    column: JSONObject,
    rowBadges: JSONArray?,
    primaryColor: Int,
    secondaryColor: Int,
    infoColor: Int,
    primarySize: Float,
    style: JSONObject,
    fixedTableGeometry: Boolean = false,
  ) {
    reset()
    gravity =
      when (column.optString("alignment", "start")) {
        "center" -> Gravity.CENTER_HORIZONTAL
        "end" -> Gravity.END
        else -> Gravity.START
      }
    fun horizontalGravity(alignment: String) = when (alignment) {
      "center" -> Gravity.CENTER_HORIZONTAL
      "end" -> Gravity.END
      else -> Gravity.START
    }
    val primaryAlignment = style.optJSONObject("columns")?.optString("alignment")
      ?.takeIf(String::isNotEmpty) ?: column.optString("alignment", "start")
    (primaryLine.layoutParams as LayoutParams).gravity = horizontalGravity(primaryAlignment)
    val secondaryAlignment = style.optJSONObject("columnSecondary")?.optString("alignment")
      ?.takeIf(String::isNotEmpty) ?: column.optString("alignment", "start")
    secondaryLine.gravity = Gravity.CENTER_VERTICAL or horizontalGravity(secondaryAlignment)
    fun bindText(
      view: NativeListTextView,
      value: String,
      slot: String,
      size: Float,
      weight: String,
      color: Int,
      line: Int,
    ) {
      val resolved =
        JSONObject(style.optJSONObject(slot)?.toString() ?: "{}").apply {
          if (wrapSecondary) {
            val overrides = column.optJSONObject(if (slot == "columns") "textStyle" else "secondaryTextStyle")
            if (overrides != null) {
              for (key in listOf("fontSize", "lineHeight")) {
                val number = overrides.opt(key) as? Number ?: continue
                if (number.toDouble().isFinite() && number.toDouble() > 0) put(key, number)
              }
              when (val weight = overrides.optString("fontWeight")) {
                "regular", "medium", "semibold", "bold" -> put("fontWeight", weight)
              }
              if (overrides.opt("monospace") == true) put("fontWeight", "monospace")
            }
          }
          if (!has("alignment")) put("alignment", column.optString("alignment", "start"))
        }
      NativeListResolvedText.resolve(context, fonts, value, resolved, size, weight, color, line, 1, false)
        .bind(view)
      if (resolved.optString("truncate") != "clip") view.ellipsize = TextUtils.TruncateAt.END
    }
    bindText(primary, nativeListDataColumnText(column, "text"), "columns", primarySize, "medium", primaryColor, 20)
    bindText(
      secondaryLeading,
      column.optString("secondaryLeadingText"),
      "columnSecondary",
      12f,
      "regular",
      secondaryColor,
      16,
    )
    bindText(
      secondary,
      nativeListDataColumnText(column, "secondaryText"),
      "columnSecondary",
      12f,
      "regular",
      secondaryColor,
      16,
    )
    primary.text = dataSegments(primary.text, column.optJSONArray("textSegments"), primary.textSize)
    secondary.text = dataSegments(secondary.text, column.optJSONArray("secondaryTextSegments"), secondary.textSize)
    if (rowBadges != null && rowBadges.length() > 0) {
      badges.visibility = VISIBLE
      for (index in 0 until minOf(2, rowBadges.length())) {
        val badge =
          TextView(context).apply {
            includeFontPadding = false
            fontFeatureSettings = "tnum"
            gravity = Gravity.CENTER
            text = rowBadges.getJSONObject(index).optString("text")
            textSize = sp(10f)
            typeface = fonts.regular(context)
            setTextColor(infoColor)
            setPadding(dp(6), 0, dp(6), 0)
            background =
              GradientDrawable().apply {
                setColor(parseNativeListColor("#008FF519"))
                cornerRadius = dp(4).toFloat()
              }
          }
        badges.addView(
          badge,
          LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            if (index > 0) marginStart = dp(4)
          },
        )
      }
    }
    val secondaryLeadingText = column.optString("secondaryLeadingText")
    if (secondaryLeadingText.isNotEmpty()) {
      secondaryLeading.visibility = VISIBLE
      secondaryLine.visibility = VISIBLE
    }
    val secondaryText = nativeListDataColumnText(column, "secondaryText")
    if (secondaryText.isNotEmpty()) {
      secondary.visibility = VISIBLE
      secondaryLine.visibility = VISIBLE
    }
    if (!fixedTableGeometry) applyStyle(style)
    (secondary.layoutParams as LayoutParams).marginStart =
      if (secondaryLeading.visibility == VISIBLE) dp(4) else 0
    if (fixedTableGeometry) {
      // Legacy table lines: fixed 20dp primary and 16dp secondary/badge boxes.
      primaryLine.layoutParams.height = dp(20)
      primary.layoutParams.height = dp(20)
      badges.layoutParams.height = dp(16)
      for (index in 0 until badges.childCount) badges.getChildAt(index).layoutParams.height = dp(16)
      secondaryLine.layoutParams.height = dp(16)
      secondaryLeading.layoutParams.height = dp(16)
      secondary.layoutParams.height = dp(16)
    }
  }

  fun bindLegacyLinear(
    column: JSONObject,
    rowBadges: JSONArray?,
    primaryColor: Int,
    secondaryColor: Int,
    infoColor: Int,
  ) {
    reset()
    gravity = Gravity.START
    val value = android.text.SpannableStringBuilder(dataSegments(
      nativeListDataColumnText(column, "text"), column.optJSONArray("textSegments"),
      sp(16f) * resources.displayMetrics.scaledDensity))
    value.setSpan(
      android.text.style.ForegroundColorSpan(primaryColor),
      0,
      value.length,
      android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    if (rowBadges != null)
      for (index in 0 until minOf(2, rowBadges.length())) {
        val start = value.length
        value.append("  ${rowBadges.getJSONObject(index).optString("text")} ")
        value.setSpan(
          android.text.style.ForegroundColorSpan(infoColor),
          start,
          value.length,
          android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
        )
        value.setSpan(
          android.text.style.BackgroundColorSpan(parseNativeListColor("#008FF519")),
          start,
          value.length,
          android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
        )
      }
    val secondaryText = nativeListDataColumnText(column, "secondaryText")
    if (secondaryText.isNotEmpty()) {
      val start = value.length
      value.append("\n")
      value.append(dataSegments(secondaryText, column.optJSONArray("secondaryTextSegments"),
        sp(16f) * resources.displayMetrics.scaledDensity))
      value.setSpan(
        android.text.style.ForegroundColorSpan(secondaryColor),
        start,
        value.length,
        android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
      )
    }
    primaryLine.layoutParams.width = LayoutParams.MATCH_PARENT
    primary.layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    primary.includeFontPadding = true
    primary.fontFeatureSettings = "tnum"
    primary.textSize = sp(16f)
    primary.typeface = fonts.medium(context)
    primary.setLineSpacing(0f, 1f)
    primary.letterSpacing = 0f
    primary.opticalOffsetY = 0f
    primary.setHorizontallyScrolling(false)
    primary.ellipsize = null
    primary.maxLines = if (secondaryText.isEmpty()) 1 else 2
    primary.gravity =
      when (column.optString("alignment", "start")) {
        "center" -> Gravity.CENTER
        "end" -> Gravity.END
        else -> Gravity.START
      }
    primary.text = value
    primary.visibility = VISIBLE
  }

  private fun dataSegments(fallback: CharSequence, segments: JSONArray?, fontSizePx: Float): CharSequence {
    if (segments == null || segments.length() == 0) return fallback
    val value = android.text.SpannableStringBuilder(fallback)
    var offset = 0
    for (index in 0 until segments.length()) {
      val segment = segments.getJSONObject(index)
      val end = offset + segment.optString("text").length
      if (segment.optString("style") == "subscript" && end > offset) {
        val density = resources.displayMetrics.density
        val size = (kotlin.math.ceil(fontSizePx / density * 0.6f) * density).roundToInt()
        value.setSpan(android.text.style.AbsoluteSizeSpan(size), offset, end,
          android.text.Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      offset = end
    }
    return value
  }

  private fun applyStyle(style: JSONObject) {
    style.optJSONObject("columns")?.let {
      if (!wrapSecondary && it.has("alignment")) {
        primaryLine.layoutParams.width = LayoutParams.MATCH_PARENT
        primary.layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
      }
    }
    style.optJSONObject("columnSecondary")?.let {
      if (!wrapSecondary && it.has("alignment"))
        secondary.layoutParams =
          LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(4) }
    }
    (secondaryLine.layoutParams as MarginLayoutParams).topMargin =
      style.optDouble("lineGap", 4.0).let { (it * resources.displayMetrics.density).roundToInt() }
    (badges.layoutParams as MarginLayoutParams).marginStart =
      style.optDouble("titleBadgeGap", 6.0).let {
        (it * resources.displayMetrics.density).roundToInt()
      }
  }

  private fun dp(value: Int): Int = NativeListScale.dp(resources, value)

  private fun sp(value: Float): Float = NativeListScale.font(resources, value)
}

internal fun nativeListDataColumnText(column: JSONObject, field: String): String {
  val segments = column.optJSONArray("${field}Segments")
  if (segments == null || segments.length() == 0) return column.optString(field)
  return buildString {
    for (index in 0 until segments.length()) append(segments.getJSONObject(index).optString("text"))
  }
}
