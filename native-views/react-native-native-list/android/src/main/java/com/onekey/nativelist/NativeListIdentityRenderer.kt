package com.margelo.nitro.nativelist

import android.graphics.PointF
import android.graphics.drawable.GradientDrawable
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.style.AbsoluteSizeSpan
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.widget.TextViewCompat
import com.facebook.react.uimanager.ThemedReactContext
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

internal class NativeListIdentityRowView(context: ThemedReactContext, fonts: NativeListFonts) :
  NativeListRendererRowView(context, fonts) {
  private val leadingFrame = NativeListLeadingVisual(context, fonts)
  private val leadingFallback
    get() = leadingFrame.fallbackTextView

  private val leadingActionIcon = OneKeyIconView(context)
  private val mainColumn = LinearLayout(context)
  private val titleLine = PackedTitleLineLayout(context)
  private val title = NativeListTextView(context)
  private val titleIcon = OneKeyIconView(context)
  private val titleLeadingIcon = OneKeyIconView(context)
  private val titleSegments = NativeListTitleSegmentsView(context)
  private var titleImage: NativeListImageSlot? = null
  private val subtitle = NativeListTextView(context)
  private val tertiary = NativeListTextView(context)
  private val badgeLine = NativeListTextView(context)
  private val titleSuffixLabels = mutableListOf<NativeListTextView>()
  private val titleSuffixMaxWidths = mutableListOf<Int>()
  private val trailingColumn = NativeListAccessoryStack(context, fonts)
  private val semanticBadgeLabels = mutableListOf<TextView>()
  private val semanticSubtitleLabels = mutableListOf<TextView>()
  private var walletBadgeLine: View? = null
  private var currentItem: NativeListItem? = null
  private var currentTheme: JSONObject? = null
  private var longPressPoint: PointF? = null
  private var longPressPointEpoch = -1L
  private var contentEpoch = -1L
  private val paintDefaults = mutableMapOf<TextView, Int>()

  override fun onRowTouch(event: MotionEvent) {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        longPressPoint = if (currentItem?.isRowPressEnabled == true) PointF(event.x, event.y) else null
        longPressPointEpoch = bindingEpoch
      }
      MotionEvent.ACTION_MOVE -> {
        if (longPressPointEpoch == bindingEpoch && longPressPoint != null &&
          event.x >= 0 && event.y >= 0 && event.x < width && event.y < height
        ) longPressPoint?.set(event.x, event.y)
        else longPressPoint = null
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        longPressPoint = null
        longPressPointEpoch = -1L
      }
    }
  }

  override fun backgroundGroupPosition(
    item: NativeListItem,
    layout: String,
    itemIndex: Int?,
    selected: Boolean,
  ) =
    if (
      item.json.optString("presentation") == "walletSidebar" ||
        item.hasExplicitHeight &&
          item.json.optString("presentation") in setOf("accountSelector", "networkSelector")
    )
      "single"
    else item.json.optString("groupPosition")

  override val assetFields = listOf("leading", "titleImage")

  override fun usesSourceScale(item: NativeListItem, provided: Boolean) =
    item.usesSelectorSourceScale || provided

  override fun defaultHeight(item: NativeListItem, layout: String) =
    when {
      item.json.optString("presentation") == "walletSidebar" ->
        if ((item.json.optJSONArray("badges")?.length() ?: 0) > 0) 92 else 68
      item.json.optString("presentation") == "networkSelector" -> 47
      item.json.optString("tertiary").isNotEmpty() -> 72
      item.json.optString("subtitle").isNotEmpty() -> 60
      else -> 56
    }

  override fun minimumContentHeight(item: NativeListItem, layout: String, sizeDelta: Int) =
    dp(
      (defaultHeight(item, layout) +
          if (item.json.optString("presentation") == "networkSelector") 0 else sizeDelta)
        .coerceAtLeast(0)
    )

  override val defaultSeparatorInset = 60

  init {
    mainColumn.orientation = VERTICAL
    mainColumn.gravity = Gravity.CENTER_VERTICAL
    titleLine.orientation = HORIZONTAL
    titleLine.gravity = Gravity.CENTER_VERTICAL
    titleLine.addView(titleLeadingIcon, LayoutParams(dp(16), dp(16)).apply { marginEnd = dp(6) })
    titleLine.addView(title, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    titleLine.addView(titleSegments, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    titleLine.addView(titleIcon, LayoutParams(dp(20), dp(20)).apply { marginStart = dp(4) })
    titleLine.titleChild = title
    titleLeadingIcon.visibility = GONE
    titleSegments.visibility = GONE
    titleLine.addView(badgeLine)
    trailingColumn.onAction = { key, view, slot, target ->
      emitAction(key, view, "trailingAccessory", slot, target, trailingColumn.anchorInset(view))
    }
  }

  private fun color(theme: JSONObject?, key: String, fallback: String) =
    parseNativeListColor(theme?.optString(key, fallback) ?: fallback)

  private fun safeColor(value: String?, fallback: Int) =
    runCatching { parseNativeListColor(value ?: "") }.getOrDefault(fallback)

  private fun roundedFill(color: Int, radius: Float) =
    GradientDrawable().apply {
      setColor(color)
      cornerRadius =
        if (sourceScale) radius * resources.displayMetrics.density
        else NativeListScale.dp(resources, radius)
    }

  private fun sp(value: Float) = if (sourceScale) value else NativeListScale.font(resources, value)

  private fun wrap() = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)

  private fun weighted() = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)

  private fun showText(view: TextView, text: String, lines: Int) {
    view.text = text
    view.maxLines = if (lines == 0) Int.MAX_VALUE else lines
    view.visibility = if (text.isEmpty()) GONE else VISIBLE
  }

  private fun emitAction(
    item: NativeListItem,
    key: String,
    target: NativeSelectionTarget?,
    view: View,
    source: String,
    slot: Int? = null,
  ) {
    emitAction(key, view, source, slot, target)
  }

  private fun JSONArray?.hasAccessory(kind: String) =
    this != null && (0 until length()).any { optJSONObject(it)?.optString("kind") == kind }

  override fun bindContentUpdate(
    previous: NativeListItem,
    item: NativeListItem,
    theme: JSONObject?,
  ): Boolean {
    val segments = item.json.optJSONArray("subtitleSegments") ?: return false
    if (semanticSubtitleLabels.isEmpty() || semanticSubtitleLabels.size != segments.length() ||
      !canUpdateIdentitySubtitle(previous, item)
    ) return false

    val style = item.json.optJSONObject("style")?.optJSONObject("subtitle")
    semanticSubtitleLabels.forEachIndexed { index, label ->
      bindIdentitySubtitleLabel(label, segments.getJSONObject(index), theme)
      style?.let { applyStyledText(label, it) }
      applySelectorTextTypography(label, style)
      label.requestLayout()
    }
    return true
  }

  override fun handlesLongClick(item: NativeListItem) =
    item.json.optString("longPressActionKey").isNotEmpty()

  override fun onLongClickAction(): Boolean {
    val item = currentItem ?: return false
    val actionKey = item.json.optString("longPressActionKey")
    val point = longPressPoint
    if (actionKey.isEmpty() || !isEnabled || !item.isRowPressEnabled ||
      bindingEpoch != contentEpoch || (longPressPointEpoch == contentEpoch && point == null)
    ) return false
    val windowPoint = point?.takeIf { longPressPointEpoch == contentEpoch }?.let {
      val location = IntArray(2)
      getLocationInWindow(location)
      PointF(location[0] + it.x, location[1] + it.y)
    }
    onAction?.invoke(item, actionKey, null,
      NativeListActionOrigin(this, this, bindingEpoch, "row", windowPointPixels = windowPoint))
    longPressPoint = null
    longPressPointEpoch = -1L
    return true
  }

  override fun bindContent(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    cancelLongPress()
    longPressPoint = null
    longPressPointEpoch = -1L
    currentItem = item
    contentEpoch = bindingEpoch
    currentTheme = theme
    removeAllViews()
    mainColumn.removeAllViews()
    titleSuffixLabels.forEach(titleLine::removeView)
    titleSuffixLabels.clear()
    titleSuffixMaxWidths.clear()
    semanticBadgeLabels.clear()
    semanticSubtitleLabels.clear()
    walletBadgeLine = null
    paintDefaults.forEach { (view, flags) -> view.paintFlags = flags }
    paintDefaults.clear()
    orientation = HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    setPadding(
      dp(if (layout == "table") 16 else 12),
      dp(8),
      dp(if (layout == "table") 16 else 12),
      dp(8),
    )
    clipChildren = true
    clipToPadding = true
    mainColumn.gravity = Gravity.CENTER_VERTICAL
    titleLine.gravity = Gravity.CENTER_VERTICAL
    titleLine.packsChildrenAtStart = false
    titleLine.leadingTextMaxWidth = Int.MAX_VALUE
    titleLine.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
    title.layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    titleIcon.visibility = GONE
    titleIcon.contentDescription = null
    titleIcon.setOnClickListener(null)
    titleLeadingIcon.visibility = GONE
    titleLeadingIcon.contentDescription = null
    titleSegments.visibility = GONE
    titleSegments.clearRuns()
    titleSegments.layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    titleLine.titleChild = title
    for (view in listOf(title, subtitle, tertiary, badgeLine)) {
      view.text = ""
      view.visibility = GONE
      view.setLineSpacing(0f, 1f)
      view.maxLines = 1
      view.ellipsize = null
      view.setHorizontallyScrolling(false)
      view.opticalOffsetY = 0f
      view.gravity = Gravity.START
      view.letterSpacing = 0f
      view.fontFeatureSettings = "tnum"
      view.includeFontPadding = false
      view.background = null
      view.setPadding(0, 0, 0, 0)
    }
    title.typeface =
      if (item.json.optString("presentation") in setOf("accountSelector", "walletSidebar"))
        fonts.regular(context)
      else fonts.medium(context)
    title.textSize = sp(if (item.json.optString("presentation") == "walletSidebar") 12f else 16f)
    title.setTextColor(color(theme, "primaryText", "#000000DF"))
    subtitle.typeface = fonts.regular(context)
    subtitle.textSize = sp(14f)
    subtitle.setTextColor(color(theme, "secondaryText", "#0000009B"))
    subtitle.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
    tertiary.typeface = fonts.regular(context)
    tertiary.textSize = sp(14f)
    tertiary.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
    badgeLine.typeface = fonts.medium(context)
    badgeLine.textSize = sp(12f)
    // Legacy: tertiary always ellipsizes at the end.
    tertiary.ellipsize = TextUtils.TruncateAt.END
    mainColumn.addView(titleLine)
    mainColumn.addView(subtitle)
    mainColumn.addView(tertiary)
    trailingColumn.orientation = VERTICAL
    trailingColumn.gravity = Gravity.END or Gravity.CENTER_VERTICAL
    leadingActionIcon.useSourceScale = sourceScale
    leadingActionIcon.setOnClickListener(null)
    bindIdentity(item, theme, item.json.optBoolean("selected"), checkboxState)
    val titleImageDescriptor = item.json.optJSONObject("titleImage")
    val titleImageSource = titleImageDescriptor?.optJSONObject("image")
    if (titleImageSource != null && titleImageSource.optString("uri").isNotEmpty()) {
      if (item.json.optString("presentation") == "walletSidebar") {
        titleLine.packsChildrenAtStart = true
        title.layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
      }
      val slot = titleImage ?: NativeListImageSlot(reactContext).also { titleImage = it }
      // Reinsert after icons so newly added suffixes cannot precede the image.
      titleLine.removeView(slot.view)
      titleLine.addView(slot.view, titleLine.indexOfChild(titleIcon) + 1)
      val size = stylePx(titleImageSource.optDouble("width"))
      slot.view.layoutParams = LayoutParams(size, size).apply { marginStart = dp(4) }
      slot.view.visibility = VISIBLE
      slot.view.contentDescription = titleImageDescriptor.optString("accessibilityLabel").takeIf(String::isNotEmpty)
      slot.view.importantForAccessibility = if (slot.view.contentDescription == null)
        View.IMPORTANT_FOR_ACCESSIBILITY_NO else View.IMPORTANT_FOR_ACCESSIBILITY_YES
      slot.bind(titleImageSource, "${item.key}:titleImage", placeholder = "#00000000", round = true)
    } else {
      titleImage?.recycle()
      titleImage?.view?.visibility = GONE
      titleImage?.view?.contentDescription = null
    }
    TextViewCompat.setLineHeight(
      title,
      dp(if (item.json.optString("presentation") == "walletSidebar") 16 else 24),
    )
    TextViewCompat.setLineHeight(subtitle, dp(20))
    TextViewCompat.setLineHeight(tertiary, dp(20))
    val style = item.json.optJSONObject("style") ?: JSONObject()
    if (style.has("horizontalPadding")) {
      val hp = stylePx(style.optDouble("horizontalPadding"))
      setPadding(hp, paddingTop, hp, paddingBottom)
    }
    if (style.has("verticalPadding")) {
      val vp = stylePx(style.optDouble("verticalPadding"))
      setPadding(paddingLeft, vp, paddingRight, vp)
    }
    if (style.has("lineGap")) styleGap(mainColumn, stylePx(style.optDouble("lineGap")))
    if (style.has("leadingGap") && leadingFrame.parent === this) {
      if (orientation == VERTICAL)
        (mainColumn.layoutParams as LayoutParams).topMargin = stylePx(style.optDouble("leadingGap"))
      else
        (leadingFrame.layoutParams as LayoutParams).marginEnd =
          stylePx(style.optDouble("leadingGap"))
    }
    if (style.has("titleBadgeGap")) {
      val gap = stylePx(style.optDouble("titleBadgeGap"))
      if (walletBadgeLine != null) (walletBadgeLine!!.layoutParams as LayoutParams).topMargin = gap
      else (badgeLine.layoutParams as LayoutParams).marginStart = gap
    }
    val explicitTextStyles = mutableMapOf<View, JSONObject>()
    for ((slot, targets) in
      listOf(
        "title" to listOf(title),
        "subtitle" to semanticSubtitleLabels.ifEmpty { listOf(subtitle) },
        "tertiary" to listOf(tertiary),
        "badge" to semanticBadgeLabels.ifEmpty { listOf(badgeLine) },
      )) {
      style.optJSONObject(slot)?.let { text ->
        targets.forEach {
          applyStyledText(it, text)
          explicitTextStyles[it] = text
        }
      }
    }
    val alignment = style.optJSONObject("container")?.optString("contentVerticalAlignment")
    if (!alignment.isNullOrEmpty())
      gravity =
        (gravity and Gravity.VERTICAL_GRAVITY_MASK.inv()) or
          when (alignment) {
            "top" -> Gravity.TOP
            "bottom" -> Gravity.BOTTOM
            else -> Gravity.CENTER_VERTICAL
          }
    applySelectorTypography(item) { view ->
      explicitTextStyles[view] ?: trailingColumn.explicitTextStyle(view, style)
    }
    // Legacy: overhanging selector icons/checkboxes must not be clipped by row padding.
    if (trailingColumn.parent === this && trailingColumn.requestsUnclippedHost) clipToPadding = false
    if (titleSegments.visibility == VISIBLE)
      bindTitleRuns(item, theme, style.optJSONObject("title"))
  }

  // Runs take the title's final text appearance and color unless they set
  // their own tone or weight.
  private fun bindTitleRuns(item: NativeListItem, theme: JSONObject?, titleStyle: JSONObject?) {
    titleSegments.typeface = title.typeface
    titleSegments.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, title.textSize)
    titleSegments.includeFontPadding = title.includeFontPadding
    titleSegments.letterSpacing = title.letterSpacing
    titleSegments.opticalOffsetY = title.opticalOffsetY
    titleSegments.maxLines = 1
    titleSegments.ellipsize = TextUtils.TruncateAt.END
    TextViewCompat.setLineHeight(titleSegments, title.lineHeight)
    // An explicit line height is a span on the title's text, which
    // `title.lineHeight` does not report.
    titleSegments.explicitLineHeight =
      titleStyle?.takeIf { it.has("lineHeight") }?.let { stylePx(it.optDouble("lineHeight")) }
    if (titleSegments.explicitLineHeight != null) titleSegments.setLineSpacing(0f, 1f)
    val baseColor = title.currentTextColor
    titleSegments.setTextColor(baseColor)
    val segments = item.json.optJSONArray("titleSegments") ?: return
    val runs =
      (0 until segments.length()).mapNotNull { index ->
        val segment = segments.optJSONObject(index) ?: return@mapNotNull null
        NativeListTitleSegmentsView.Run(
          text = nativeListTitleRunText(segment.optString("text")),
          typeface =
            when (segment.optString("fontWeight")) {
              "medium" -> fonts.medium(context)
              "regular" -> fonts.regular(context)
              else -> null
            },
          color =
            when (segment.optString("tone")) {
              "secondary" -> color(theme, "secondaryText", "#0000009B")
              "primary" -> color(theme, "primaryText", "#000000DF")
              else -> baseColor
            },
          shrink = segment.optBoolean("shrink", false),
          maxWidthRatio =
            if (segment.has("maxWidthRatio")) segment.optDouble("maxWidthRatio").toFloat() else null,
        )
      }
    titleSegments.setRuns(runs, item.json.optString("title"))
  }

  private fun styleGap(column: LinearLayout, gap: Int) {
    var previous = false
    for (i in 0 until column.childCount) {
      val child = column.getChildAt(i)
      if (child.visibility == GONE) continue
      (child.layoutParams as LayoutParams).topMargin = if (previous) gap else 0
      previous = true
    }
  }

  private fun applySelectorTypography(
    item: NativeListItem,
    explicitStyle: (TextView) -> JSONObject?,
  ) {
    if (
      item.json.optString("presentation") !in
        setOf("accountSelector", "networkSelector", "walletSidebar")
    )
      return
    fun visit(view: View) {
      if (view is TextView) applySelectorTextTypography(view, explicitStyle(view))
      if (view is ViewGroup) for (i in 0 until view.childCount) visit(view.getChildAt(i))
    }
    visit(this)
  }

  private fun applySelectorTextTypography(view: TextView, style: JSONObject?) {
    if (sourceScale) {
      paintDefaults.putIfAbsent(view, view.paintFlags)
      applyNativeListSourceTypography(view, style)
    } else {
      applyNativeListTextSpacing(view, style)
    }
  }

  private fun addLeading(visual: JSONObject?, sizeDp: Int, spacingDp: Int = 12) {
    // Legacy: a missing visual still reserves an empty, transparent leading slot.
    val descriptor = visual ?: JSONObject().put("backgroundColor", "#00000000")
    val overlays = descriptor.optJSONArray("overlays")
    if (overlays != null && (0 until minOf(2, overlays.length())).any { index ->
        val overlay = overlays.optJSONObject(index) ?: return@any false
        overlay.optInt("offsetX", overlay.optInt("offset", 2)) > 0 ||
          overlay.optInt("offsetY", overlay.optInt("offset", 2)) > 0
      }) {
      // The badge extends beyond the avatar and the row's padded content box.
      clipChildren = false
      clipToPadding = false
    }
    leadingFrame.bitmapBorderWidth =
      if (descriptor.optString("borderColor").isNotEmpty() &&
        descriptor.optString("borderStyle") != "dashed") {
        // Optional borderWidth (logical units); a hairline still draws one physical pixel.
        descriptor.optDouble("borderWidth", Double.NaN)
          .takeIf { it.isFinite() && it > 0 && it <= 4 }
          ?.let { (it * resources.displayMetrics.density).roundToInt().coerceAtLeast(1) }
          ?: dp(1)
      } else 0
    if (visual == null) leadingFrame.recycle()
    val item = currentItem!!
    val style = item.json.optJSONObject("style")?.optJSONObject("image") ?: JSONObject()
    // Legacy wallet-sidebar glyph/overlay sizing applies with source scaling.
    val walletSource = item.json.optString("presentation") == "walletSidebar" && sourceScale
    val fallbackIconName =
      descriptor.optJSONObject("fallbackIcon")?.takeIf { descriptor.optJSONObject("image") == null }?.optString("name")
    leadingFrame.glyphSize =
      if (walletSource && fallbackIconName == "LockSolid") 40
      else if (walletSource && fallbackIconName == "PlusSmallOutline") 24
      else 18
    leadingFrame.walletTextOverlays = walletSource
    leadingFrame.roundedImageRadius =
      if (item.json.optString("presentation") == "accountSelector" && item.hasExplicitHeight) 8
      else 10
    leadingFrame.bind(descriptor, style, item.key, currentTheme, false, sourceScale)
    // The leading badges (overlay, cornerIcon, token network image) hang past the
    // leading frame, and Android clips a child to its own bounds while its parent
    // clips children: with the row's default clipping the account selector's
    // bottom-right network badge was cut flat on Android only (OK-65694); iOS and
    // Web let it overflow. Stop clipping the row, as the Market and Message
    // renderers do for their network badges.
    if (leadingFrame.requestsUnclippedHost) {
      clipChildren = false
      clipToPadding = false
    }
    leadingFallback.typeface = fonts.bold(context)
    leadingFallback.textSize = sp(13f)
    leadingFallback.setLineSpacing(0f, 1f)
    addView(
      leadingFrame,
      LayoutParams(
          if (style.has("width")) stylePx(style.optDouble("width")) else dp(sizeDp),
          if (style.has("height")) stylePx(style.optDouble("height")) else dp(sizeDp),
        )
        .apply {
          // Legacy: Yoga rounds cumulative selector edges, not each gap separately.
          marginEnd =
            if (
              item.hasExplicitHeight &&
                item.json.optString("presentation") in setOf("accountSelector", "networkSelector")
            )
              dp(12 + sizeDp + spacingDp) - dp(12) - dp(sizeDp)
            else dp(spacingDp)
        },
    )
  }

  override fun bindSelectionContent(
    item: NativeListItem,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    currentItem = item
    trailingColumn.updateSelection(item, checkboxState)
    if (item.json.optString("presentation") == "walletSidebar") {
      title.setTextColor(
        color(
          currentTheme,
          if (rowSelected) "primaryText" else "secondaryText",
          if (rowSelected) "#FFFFFFED" else "#FFFFFFAF",
        )
      )
      item.json
        .optJSONObject("style")
        ?.optJSONObject("title")
        ?.optString("color")
        ?.takeIf(String::isNotEmpty)
        ?.let { title.setTextColor(safeColor(it, title.currentTextColor)) }
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val style = currentItem?.json?.optJSONObject("style")
    val ratio = style?.optDouble("leadingContentMaxWidthRatio", Double.NaN) ?: Double.NaN
    titleLine.leadingTextMaxWidth =
      if (ratio.isFinite() && ratio > 0.0 && ratio <= 1.0 && leadingFrame.parent === this) {
        val inner = (MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight)
          .coerceAtLeast(0)
        val leading = leadingFrame.layoutParams as LayoutParams
        val imageWidth = titleImage?.view?.takeIf { it.visibility == VISIBLE }?.let {
          it.layoutParams.width + dp(4)
        } ?: 0
        val icon = (if (titleIcon.visibility == VISIBLE) dp(24) else 0) + imageWidth +
          (if (titleLeadingIcon.visibility == VISIBLE) dp(22) else 0)
        (inner * ratio).roundToInt()
          .minus(leading.width + leading.marginEnd + icon)
          .coerceAtLeast(0)
      } else Int.MAX_VALUE
    titleSuffixLabels.forEachIndexed { index, label ->
      label.maxWidth = titleSuffixMaxWidths[index]
    }
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    if (titleSuffixLabels.isNotEmpty()) {
      val fixedWidth =
        (0 until titleLine.childCount).sumOf { index ->
          val view = titleLine.getChildAt(index)
          if (view.visibility == GONE || view === titleLine.titleChild ||
            titleSuffixLabels.any { it === view }) 0
          else {
            val margins = view.layoutParams as MarginLayoutParams
            view.measuredWidth + margins.leftMargin + margins.rightMargin
          }
        }
      val suffixMargins = titleSuffixLabels.sumOf {
        val margins = it.layoutParams as MarginLayoutParams
        margins.leftMargin + margins.rightMargin
      }
      val available =
        (titleLine.measuredWidth - fixedWidth - suffixMargins - dp(80)).coerceAtLeast(0)
      val desired = titleSuffixLabels.mapIndexed { index, label ->
        label.paint.measureText(label.text.toString()).roundToInt()
          .coerceAtMost(titleSuffixMaxWidths[index])
      }
      val total = desired.sum()
      var remaining = available
      var changed = false
      titleSuffixLabels.forEachIndexed { index, label ->
        val share =
          if (total <= available) desired[index]
          else if (index == titleSuffixLabels.lastIndex) remaining
          else (desired[index].toLong() * available / total).toInt()
        remaining -= share
        if (label.maxWidth != share) {
          label.maxWidth = share
          changed = true
        }
      }
      if (changed) super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }
    val item = currentItem ?: return
    if (
      item.hasExplicitHeight &&
        item.json.optString("presentation") == "networkSelector" &&
        nativeListExplicitTrailingDirection(style) == null &&
        trailingColumn.hasCheckbox &&
        trailingColumn.parent === this
    ) {
      val density = resources.displayMetrics.density
      val values = trailingColumn.visibleValues
      val width = values.sumOf { it.measuredWidth } + (20 + 12 * values.size) * density
      val sourceLeft = (measuredWidth - 12 * density - width).roundToInt()
      val measuredLeft = measuredWidth - paddingRight - trailingColumn.measuredWidth
      mainColumn.measure(
        MeasureSpec.makeMeasureSpec(
          (mainColumn.measuredWidth + sourceLeft - measuredLeft).coerceAtLeast(0),
          MeasureSpec.EXACTLY,
        ),
        MeasureSpec.makeMeasureSpec(mainColumn.measuredHeight, MeasureSpec.EXACTLY),
      )
    }
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    val item = currentItem ?: return
    if (
      item.json
        .optJSONObject("style")
        ?.optJSONObject("container")
        ?.has("contentVerticalAlignment") == true
    )
      return
    if (!item.hasExplicitHeight) return
    val accessory = item.json.optJSONArray("trailing")?.optJSONObject(0)
    if (
      item.json.optString("presentation") == "accountSelector" &&
        accessory?.optString("kind") == "icon" &&
        accessory.optString("name") == "PlusSmallOutline"
    ) {
      trailingColumn.firstVisibleIcon?.let {
        trailingColumn.offsetTopAndBottom(dp(18) - dp(7) - trailingColumn.top - it.top)
      }
    }
    if (item.json.optString("presentation") == "networkSelector") {
      for (column in listOf(mainColumn, trailingColumn)) {
        if (column.parent !== this || column.visibility == GONE) continue
        val margins = column.layoutParams as MarginLayoutParams
        val available =
          height - paddingTop - paddingBottom - margins.topMargin - margins.bottomMargin
        column.offsetTopAndBottom(
          paddingTop + margins.topMargin + (available - column.height + 1) / 2 - column.top
        )
      }
    }
  }

  override fun recycleContent() {
    cancelLongPress()
    longPressPoint = null
    longPressPointEpoch = -1L
    leadingFrame.recycle()
    titleImage?.recycle()
    titleImage?.view?.visibility = GONE
    titleImage?.view?.contentDescription = null
    trailingColumn.reset()
    currentItem = null
  }

  override fun disposeContent() {
    recycleContent()
    leadingFrame.dispose()
    titleImage?.dispose()
  }

  private fun bindIdentity(
    item: NativeListItem,
    theme: JSONObject?,
    selected: Boolean,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    if (item.json.optString("presentation") == "walletSidebar") {
      orientation = VERTICAL
      gravity = Gravity.CENTER
      setPadding(dp(4), dp(4), dp(4), dp(4))
      addLeading(item.json.optJSONObject("leading"), 40, spacingDp = 0)
      leadingFallback.textSize = sp(28f)
      leadingFallback.typeface = fonts.regular(context)
      mainColumn.gravity = Gravity.CENTER
      titleLine.gravity = Gravity.CENTER
      titleLine.packsChildrenAtStart = false
      titleLine.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
      // OneKey patch: the original wallet title ellipsizes within the full inner row width.
      title.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
      title.gravity = Gravity.CENTER
      // OneKey patch: this branch returns before the common identity ellipsis setup.
      if (item.hasExplicitHeight) title.ellipsize = TextUtils.TruncateAt.END
      showText(title, item.json.optString("title"), 1)
      title.setTextColor(
        color(
          theme,
          if (selected) "primaryText" else "secondaryText",
          if (selected) "#FFFFFFED" else "#FFFFFFAF",
        )
      )
      addView(
        mainColumn,
        LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
          // OneKey patch: snap the source 4 + 40 + 4 sequence once instead of rounding each gap.
          topMargin = if (item.hasExplicitHeight) dp(48) - dp(44) else dp(4)
        },
      )
      // OneKey patch: wallet tags are a centered line below the wallet name.
      item.json
        .optJSONArray("badges")
        ?.takeIf { it.length() > 0 }
        ?.let { badges ->
          val isSelector = item.hasExplicitHeight
          val badgeLineHeight = if (isSelector) 14 else 16
          val badgeHeight = badgeLineHeight + 4
          val line =
            LinearLayout(context).apply {
              orientation = HORIZONTAL
              gravity = Gravity.CENTER
            }
          for (index in 0 until badges.length()) {
            val badge =
              NativeListTextView(context).apply {
                text = badges.getJSONObject(index).optString("text")
                textSize = sp(if (isSelector) 11f else 12f)
                typeface = fonts.regular(context)
                includeFontPadding = false
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                val warning =
                  isSelector && badges.getJSONObject(index).optString("tone") == "warning"
                setTextColor(
                  color(
                    theme,
                    if (warning) "caution" else "secondaryText",
                    if (warning) "#AB6400" else "#0000009B",
                  )
                )
                background =
                  roundedFill(
                    color(
                      theme,
                      if (warning) "cautionBackground"
                      else if (isSelector) "subduedBackground" else "strongBackground",
                      if (warning) "#FFF4D5" else "#00000006",
                    ),
                    4f,
                  )
                setPadding(dp(if (isSelector) 6 else 4), dp(2), dp(if (isSelector) 6 else 4), dp(2))
              }
            TextViewCompat.setLineHeight(badge, dp(badgeLineHeight))
            semanticBadgeLabels.add(badge)
            line.addView(
              badge,
              LayoutParams(LayoutParams.WRAP_CONTENT, dp(badgeHeight)).apply {
                if (index > 0) marginStart = dp(4)
              },
            )
          }
          walletBadgeLine = line
          mainColumn.addView(
            line,
            LayoutParams(LayoutParams.WRAP_CONTENT, dp(badgeHeight)).apply { topMargin = dp(4) },
          )
        }
      val accessories = item.json.optJSONArray("trailing") ?: JSONArray()
      if (accessories.length() > 0) {
        val trailingStyle = item.json.optJSONObject("style") ?: JSONObject()
        addView(trailingColumn, wrap().apply { topMargin = dp(4) })
        trailingColumn.bind(
          item,
          accessories,
          theme,
          trailingStyle,
          sourceScale,
          checkboxState,
          horizontal = nativeListExplicitTrailingDirection(trailingStyle) != "vertical",
        )
      }
      return
    }
    if (item.json.optString("presentation") == "networkSelector") {
      // OneKey patch: the explicit 48-point row centers its 32-point network icon.
      // setPadding(dp(12), dp(7), dp(12), dp(8))
      setPadding(dp(12), dp(if (item.hasExplicitHeight) 8 else 7), dp(12), dp(8))
    }
    val leading = item.json.optJSONObject("leading")
    item.json.optJSONObject("leadingAction")?.let { action ->
      leadingActionIcon.visibility = VISIBLE
      leadingActionIcon.iconName = action.optString("name")
      leadingActionIcon.glyphSizeDp = 24
      leadingActionIcon.tintColor =
        safeColor(action.optString("tintColor"), color(theme, "icon", "#0000009B"))
      leadingActionIcon.isEnabled = !action.optBoolean("disabled", false)
      leadingActionIcon.alpha = if (leadingActionIcon.isEnabled) 1f else 0.4f
      leadingActionIcon.setOnClickListener {
        emitAction(item, action.optString("actionKey"), null, leadingActionIcon, "leadingAction")
      }
      // ListItem.IconButton is 38dp (6dp padding plus a 1dp border) with m=-7,
      // so its glyph sits on a 24dp slot at the 12dp padding. This 36dp frame
      // centers the same glyph with a 6dp inset and a 6dp following gap.
      setPadding(dp(6), paddingTop, paddingRight, paddingBottom)
      addView(leadingActionIcon, LayoutParams(dp(36), dp(36)).apply { marginEnd = dp(6) })
    }
    addLeading(
      leading,
      if (
        leading?.optString("kind") == "network" ||
          item.json.optString("presentation") == "accountSelector"
      )
        32
      else 40,
    )
    // OneKey patch: custom network initials retain LetterAvatar typography.
    if (
      item.json.optString("presentation") == "networkSelector" &&
        leading?.optJSONObject("image") == null &&
        leading?.optJSONObject("fallbackIcon") == null &&
        !leading?.optString("fallbackText").isNullOrEmpty()
    ) {
      leadingFallback.textSize = sp(19f)
      leadingFallback.typeface = fonts.semibold(context)
      leadingFallback.setTextColor(color(theme, "inverseText", "#FCFCFC"))
      TextViewCompat.setLineHeight(leadingFallback, dp(27))
    }
    addView(mainColumn, weighted())
    titleLine.packsChildrenAtStart = true
    title.ellipsize = TextUtils.TruncateAt.END
    showText(title, item.json.optString("title"), item.json.optInt("titleLines", 1))
    // Runs replace the drawn title except where `title` itself is highlighted;
    // their content is bound once the title style is final.
    if (nativeListShowsTitleRuns(
        item.json.optString("presentation"),
        item.json.optJSONArray("titleSegments")?.length() ?: 0,
        item.json.optJSONArray("titleMatch")?.length() ?: 0,
      )
    ) {
      title.visibility = GONE
      titleSegments.visibility = VISIBLE
      titleLine.titleChild = titleSegments
    }
    val leadingIcon = item.json.optJSONObject("titleLeadingIcon")
      ?.takeIf { nativeListAllowsTitleDecorations(item.json.optString("presentation")) }
    leadingIcon?.let { icon ->
      titleLeadingIcon.iconName = icon.optString("name")
      titleLeadingIcon.glyphSizeDp = 16
      titleLeadingIcon.useSourceScale = sourceScale
      // The slot was created before this row's scale was known; it follows the
      // scale the glyph is drawn with.
      titleLeadingIcon.layoutParams = LayoutParams(dp(16), dp(16)).apply { marginEnd = dp(6) }
      titleLeadingIcon.tintColor = safeColor(
        icon.optString("tintColor").takeIf(String::isNotEmpty),
        color(theme, "iconSubdued", "#00000072"),
      )
      titleLeadingIcon.contentDescription =
        icon.optString("accessibilityLabel").takeIf(String::isNotEmpty)
      titleLeadingIcon.importantForAccessibility =
        if (titleLeadingIcon.contentDescription == null) View.IMPORTANT_FOR_ACCESSIBILITY_NO
        else View.IMPORTANT_FOR_ACCESSIBILITY_YES
      titleLeadingIcon.visibility = VISIBLE
    }
    item.json.optJSONArray("titleSuffixes")?.let { suffixes ->
      for (index in 0 until suffixes.length()) {
        val suffix = suffixes.optJSONObject(index) ?: continue
        val label = NativeListTextView(context).apply {
          text = suffix.optString("text")
          typeface = fonts.regular(context)
          textSize = sp(12f)
          includeFontPadding = false
          maxLines = 1
          ellipsize = TextUtils.TruncateAt.END
          setTextColor(
            color(
              theme,
              if (suffix.optString("tone") == "disabled") "disabledText" else "secondaryText",
              "#0000009B",
            )
          )
        }
        TextViewCompat.setLineHeight(label, dp(16))
        val maxWidth =
          if (suffix.has("maxWidth")) stylePx(suffix.optDouble("maxWidth")) else Int.MAX_VALUE
        label.maxWidth = maxWidth
        titleSuffixMaxWidths.add(maxWidth)
        titleSuffixLabels.add(label)
        titleLine.addView(
          label,
          titleLine.childCount - 1,
          LayoutParams(LayoutParams.WRAP_CONTENT, dp(16)).apply { marginStart = dp(8) },
        )
      }
    }
    item.json.optJSONObject("titleIcon")?.let { icon ->
      titleIcon.iconName = icon.optString("name")
      titleIcon.glyphSizeDp = 20
      titleIcon.useSourceScale = sourceScale
      titleIcon.tintColor = safeColor(
        icon.optString("tintColor").takeIf(String::isNotEmpty),
        color(theme, "iconSubdued", "#00000072"),
      )
      titleIcon.contentDescription = icon.optString("accessibilityLabel").takeIf(String::isNotEmpty)
      titleIcon.visibility = VISIBLE
    }
    if (item.json.optString("presentation") == "accountSelector") {
      title.typeface = fonts.regular(context)
    }
    showText(subtitle, item.json.optString("subtitle"), item.json.optInt("subtitleLines", 2))
    // OneKey patch: use separate labels for independently truncated balance/address.
    item.json
      .optJSONArray("subtitleSegments")
      ?.takeIf { it.length() > 0 }
      ?.let { segments ->
        subtitle.visibility = GONE
        val line =
          SelectorSubtitleLayout(context).apply {
            orientation = HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
          }
        for (index in 0 until segments.length()) {
          val segment = segments.getJSONObject(index)
          if (segment.optBoolean("separatorBefore", false)) {
            val dot =
              View(context).apply {
                background = roundedFill(color(theme, "disabledText", "#00000072"), 2f)
              }
            line.addView(
              dot,
              LayoutParams(dp(4), dp(4)).apply {
                marginStart = dp(6)
                marginEnd = dp(6)
              },
            )
          }
          val label =
            NativeListTextView(context).apply {
              includeFontPadding = false
              maxLines = 1
              ellipsize = TextUtils.TruncateAt.END
            }
          bindIdentitySubtitleLabel(label, segment, theme)
          semanticSubtitleLabels.add(label)
          line.addView(label, LayoutParams(LayoutParams.WRAP_CONTENT, dp(20)))
        }
        mainColumn.addView(line, 2, LayoutParams(LayoutParams.MATCH_PARENT, dp(20)))
      }
    item.json
      .optJSONArray("titleMatch")
      ?.takeIf { it.length() > 0 }
      ?.let { matches ->
        val highlighted = SpannableStringBuilder(title.text)
        for (index in 0 until matches.length()) {
          val match = matches.getJSONObject(index)
          val start = match.optInt("start")
          val end = match.optInt("end")
          if (start >= 0 && end > start && end <= highlighted.length)
            highlighted.setSpan(
              ForegroundColorSpan(color(theme, "info", "#0D74CE")),
              start,
              end,
              Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
            )
        }
        title.text = highlighted
      }
    showText(tertiary, item.json.optString("tertiary"), 1)
    tertiary.setTextColor(
      color(
        theme,
        if (item.json.optString("tertiaryTone") == "info") "info" else "secondaryText",
        if (item.json.optString("tertiaryTone") == "info") "#006DCBF2" else "#0000009B",
      )
    )
    val badges = item.json.optJSONArray("badges")
    if (badges != null && badges.length() > 0) {
      val texts =
        (0 until minOf(2, badges.length())).map { badges.getJSONObject(it).optString("text") }
      showText(badgeLine, texts.joinToString("  "), 1)
      badgeLine.layoutParams = wrap().apply { marginStart = dp(8) }
      badgeLine.setTextColor(color(theme, "secondaryText", "#0000009B"))
      badgeLine.background = roundedFill(color(theme, "strongBackground", "#0000000F"), 4f)
      badgeLine.setPadding(dp(8), dp(2), dp(8), dp(2))
      TextViewCompat.setLineHeight(badgeLine, dp(16))
    }
    addView(trailingColumn, wrap())
    val accessories = item.json.optJSONArray("trailing") ?: JSONArray()
    val trailingStyle = item.json.optJSONObject("style") ?: JSONObject()
    if (
      item.hasExplicitHeight &&
        item.json.optString("presentation") == "networkSelector" &&
        accessories.hasAccessory("checkbox")
    ) {
      // OneKey patch: retain ListItem's title-to-accessory gap when measuring truncation.
      (mainColumn.layoutParams as LayoutParams).marginEnd = dp(12)
    }
    trailingColumn.bind(
      item,
      accessories,
      theme,
      trailingStyle,
      sourceScale,
      checkboxState,
      horizontal =
        nativeListIdentityTrailingIsHorizontal(
          (0 until accessories.length()).map { index ->
            val accessory = accessories.getJSONObject(index)
            NativeListTrailingDescriptor(
              kind = accessory.optString("kind"),
              name = accessory.optString("name"),
              actionKey = accessory.optString("actionKey"),
            )
          },
          trailingDirection = nativeListExplicitTrailingDirection(trailingStyle).orEmpty(),
        ),
    )
    trailingColumn.endInset?.let { setPadding(paddingLeft, paddingTop, it, paddingBottom) }
    // ListItem keeps 12dp between the text and a tertiary button's 24dp slot; the
    // button's m=-7 would otherwise pull its slot over the text column.
    val first = accessories.optJSONObject(0)
    if (first?.optString("kind") == "drag" || first?.optString("buttonStyle") == "tertiary") {
      (mainColumn.layoutParams as LayoutParams).marginEnd = dp(12)
    }
  }

  private fun bindIdentitySubtitleLabel(label: TextView, segment: JSONObject, theme: JSONObject?) {
    label.text = segment.optString("text")
    label.typeface = fonts.regular(context)
    label.textSize = sp(14f)
    TextViewCompat.setLineHeight(label, dp(20))
    val toneKey = when (segment.optString("tone")) {
      "primary" -> "primaryText"
      "disabled" -> "disabledText"
      "caution" -> "caution"
      "positive" -> "positive"
      "negative" -> "negative"
      else -> "secondaryText"
    }
    label.setTextColor(color(theme, toneKey, if (toneKey == "caution") "#AB6400" else "#0000009B"))
    applyValueSegments(label, segment.optJSONArray("textSegments"), 14, 20, false)
  }

  private fun applyValueSegments(
    view: TextView,
    segments: JSONArray?,
    fontSize: Int = 16,
    lineHeight: Int = 24,
    medium: Boolean = true,
  ) {
    if (segments == null || segments.length() == 0) return
    val value = SpannableStringBuilder()
    for (index in 0 until segments.length()) {
      val segment = segments.getJSONObject(index)
      val start = value.length
      value.append(segment.optString("text"))
      if (segment.optString("style") == "subscript") {
        val size = kotlin.math.ceil(fontSize * 0.6).toFloat()
        val span =
          if (sourceScale)
            AbsoluteSizeSpan(
              kotlin.math.ceil((size * resources.displayMetrics.density).toDouble()).toInt(),
              false,
            )
          else AbsoluteSizeSpan(sp(size).roundToInt(), true)
        value.setSpan(span, start, value.length, Spannable.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
    }
    view.textSize = sp(fontSize.toFloat())
    view.typeface =
      if (medium) fonts.medium(context) else fonts.regular(context)
    TextViewCompat.setLineHeight(view, dp(lineHeight))
    view.text = value
  }

  private fun applyStyledText(view: TextView, style: JSONObject) {
    if (style.has("fontSize")) {
      view.setTextSize(
        TypedValue.COMPLEX_UNIT_PX,
        (style.optDouble("fontSize") * resources.displayMetrics.density).toFloat(),
      )
      val text = SpannableStringBuilder(view.text)
      text.getSpans(0, text.length, AbsoluteSizeSpan::class.java).forEach(text::removeSpan)
      view.text = text
    }
    style.optString("fontWeight").takeIf(String::isNotEmpty)?.let {
      view.typeface =
        when (it) {
          "medium" -> fonts.medium(context)
          "semibold" -> fonts.semibold(context)
          "bold" -> fonts.bold(context)
          else -> fonts.regular(context)
        }
    }
    style.optString("color").takeIf(String::isNotEmpty)?.let {
      val color = safeColor(it, view.currentTextColor)
      view.setTextColor(color)
      val text = SpannableStringBuilder(view.text)
      text.getSpans(0, text.length, ForegroundColorSpan::class.java).forEach(text::removeSpan)
      view.text = text
    }
    if (style.has("lineHeight")) {
      val text = SpannableStringBuilder(view.text)
      text.getSpans(0, text.length, NativeListLineHeightSpan::class.java).forEach(text::removeSpan)
      text.setSpan(
        NativeListLineHeightSpan(stylePx(style.optDouble("lineHeight"))),
        0,
        text.length,
        Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
      )
      view.setLineSpacing(0f, 1f)
      view.text = text
    }
    if (style.has("lines")) {
      view.maxLines = style.optInt("lines").coerceIn(1, 3)
      view.ellipsize = TextUtils.TruncateAt.END
    }
    if (style.has("truncate") || style.has("lines")) {
      view.setHorizontallyScrolling(view.maxLines == 1)
      view.ellipsize =
        if (style.optString("truncate", "tail") == "clip") null else TextUtils.TruncateAt.END
      if (view.maxLines == 1) {
        val text = SpannableStringBuilder(view.text)
        Regex("\\r\\n|[\\r\\n]").findAll(text).toList().asReversed().forEach { match ->
          text.replace(match.range.first, match.range.last + 1, " ")
        }
        view.text = text
      }
    }
    if (style.has("verticalAlignment")) {
      view.gravity =
        (view.gravity and Gravity.VERTICAL_GRAVITY_MASK.inv()) or
          when (style.optString("verticalAlignment")) {
            "top" -> Gravity.TOP
            "bottom" -> Gravity.BOTTOM
            else -> Gravity.CENTER_VERTICAL
          }
    }
    if (style.has("offsetY"))
      (view as? NativeListTextView)?.opticalOffsetY =
        (style.optDouble("offsetY") * resources.displayMetrics.density).toFloat()
    applyNativeListTextSpacing(view, style)
    style.optString("alignment").takeIf(String::isNotEmpty)?.let {
      view.gravity =
        (view.gravity and Gravity.VERTICAL_GRAVITY_MASK) or
          when (it) {
            "center" -> Gravity.CENTER_HORIZONTAL
            "end" -> Gravity.END
            else -> Gravity.START
          }
    }
  }
}
