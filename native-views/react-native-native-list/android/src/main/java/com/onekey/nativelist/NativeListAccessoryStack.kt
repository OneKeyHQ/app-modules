package com.margelo.nitro.nativelist

// OneKey patch: selector checkboxes share the source React Native border/background renderer.
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.TextUtils
import android.text.TextPaint
import android.text.style.AbsoluteSizeSpan
import android.text.style.ForegroundColorSpan
import android.text.style.MetricAffectingSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.MotionEvent
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.widget.TextViewCompat
import com.facebook.react.uimanager.BackgroundStyleApplicator
import com.facebook.react.uimanager.LengthPercentage
import com.facebook.react.uimanager.LengthPercentageType
import com.facebook.react.uimanager.style.BorderRadiusProp
import com.facebook.react.uimanager.style.LogicalEdge
import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

// Bounded controls only. Event ownership and epochs stay with the row host.
internal class NativeListAccessoryStack(context: android.content.Context, val fonts: NativeListFonts) : LinearLayout(context) {
  private val trailingViews = List(2) { NativeListTextView(context) }
  private val buttonDownEpochs = IntArray(2) { -1 }
  private var bindingEpoch = 0
  private val trailingIcons = List(2) { OneKeyIconView(context) }
  private val checkbox = OneKeyCheckboxView(context)
  private val spinner = ProgressBar(context)
  private val legacyOrder: List<View> = trailingViews + trailingIcons + listOf(checkbox, spinner)
  private var boundCheckboxData: JSONObject? = null
  private val semanticValueViews = mutableListOf<TextView>()
  private val segmentedValuePairs = mutableMapOf<TextView, JSONObject>()
  private var selectorUsesSourceScale = false
  private var checkboxUsesSelectorStyle = false
  private var checkboxCheckedColor = Color.BLACK
  private var checkboxUncheckedColor = Color.WHITE
  private var checkboxIconColor = Color.WHITE
  private var checkboxBorderColor = Color.LTGRAY
  private var iconSubduedColor = Color.GRAY
  val firstVisibleIcon: View?
    get() = trailingIcons.firstOrNull { it.visibility == VISIBLE }

  val hasCheckbox: Boolean
    get() = checkbox.visibility == VISIBLE

  val visibleValues: List<TextView>
    get() = trailingViews.filter { it.visibility == VISIBLE }

  var endInset: Int? = null

  /** Legacy: overhanging selector controls require the host row not to clip its padding. */
  var requestsUnclippedHost = false
    private set
  var onAction: ((String, View, Int?, NativeSelectionTarget?) -> Unit)? = null
  private val selectorAccessibilityDelegate =
    object : View.AccessibilityDelegate() {
      override fun onInitializeAccessibilityNodeInfo(
        host: View,
        info: android.view.accessibility.AccessibilityNodeInfo,
      ) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.viewIdResourceName = host.getTag(com.facebook.react.R.id.react_test_id) as? String
      }
    }
  private val buttonAccessibilityDelegate =
    object : View.AccessibilityDelegate() {
      override fun onInitializeAccessibilityNodeInfo(
        host: View,
        info: android.view.accessibility.AccessibilityNodeInfo,
      ) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.className = android.widget.Button::class.java.name
        info.isEnabled = host.isEnabled
        info.isClickable = host.isEnabled && host.isClickable
        info.viewIdResourceName = host.getTag(com.facebook.react.R.id.react_test_id) as? String
      }
    }

  private val trailingPaintFlags = trailingViews.map { it.paintFlags }

  /** The caller's `value` / `valueSecondary` text style bound to [view], if any. */
  fun explicitTextStyle(view: TextView, style: JSONObject?): JSONObject? =
    when (semanticValueViews.indexOf(view)) {
      0 -> style?.optJSONObject("value")
      1 -> style?.optJSONObject("valueSecondary")
      else -> null
    }

  /** Legacy selector source-scale typography for every visible trailing text. */
  fun applySourceTypography(style: JSONObject?) {
    trailingViews.forEach { view ->
      if (view.visibility == VISIBLE)
        applyNativeListSourceTypography(view, explicitTextStyle(view, style))
    }
  }

  init {
    orientation = VERTICAL
    gravity = Gravity.END or Gravity.CENTER_VERTICAL
    legacyOrder.forEach { addView(it) }
  }

  fun bind(
    item: NativeListItem,
    descriptors: JSONArray,
    theme: JSONObject?,
    style: JSONObject,
    sourceScale: Boolean,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
    horizontal: Boolean = false,
    standaloneCheckbox: JSONObject? = null,
  ) {
    val iconUpdate = NativeListIconUpdate(this)
    try {

    selectorUsesSourceScale = sourceScale
    reset()
    tag = item
    val primaryText = color(theme, "primaryText", "#000000DF")
    checkboxCheckedColor = primaryText
    checkboxUncheckedColor = color(theme, "inverseText", "#FCFCFC")
    checkboxIconColor = checkboxUncheckedColor
    checkboxBorderColor = Color.argb(0x31, 0, 0, 0)
    iconSubduedColor = color(theme, "iconSubdued", "#00000072")
    checkboxUsesSelectorStyle = item.json.optString("presentation") == "networkSelector"
    if (checkboxUsesSelectorStyle) {
      checkboxCheckedColor = color(theme, "checkboxBackground", "#202020")
      checkboxBorderColor = color(theme, "checkboxBorder", "#00000031")
      checkboxIconColor = color(theme, "checkboxIcon", "#FFFFFF")
      checkboxUncheckedColor = checkboxIconColor
    }
    val kinds =
      (0 until descriptors.length()).map { descriptors.getJSONObject(it).optString("kind") }
    val explicitDirection = nativeListExplicitTrailingDirection(style) != null
    val descriptorOrder = if (explicitDirection) mutableListOf<View>() else null
    val gap = if (style.has("trailingGap")) styleDp(style.optDouble("trailingGap")) else null
    orientation = if (horizontal) HORIZONTAL else VERTICAL
    gravity = Gravity.END or Gravity.CENTER_VERTICAL
    // Legacy: trailing text uses primaryText, never the selector checkbox fill.
    trailingViews.forEach { it.setTextColor(primaryText) }
    bindAccessories(item, descriptors, theme, checkboxState, descriptorOrder)
    standaloneCheckbox?.let { bindCheckbox(item, it, checkboxState) }
    setControlOrder(descriptorOrder)
    if (horizontal && (standaloneCheckbox != null || "checkbox" in kinds)) {
      val params = checkbox.layoutParams as LayoutParams
      val visible = descriptorOrder?.filter { it.visibility != GONE }
      if (gap == null && visible != null && visible.firstOrNull() === checkbox) {
        if (visible.size > 1) params.marginEnd = dp(12)
      } else {
        params.marginStart = dp(12)
      }
    }
    for ((index, key) in listOf("value", "valueSecondary").withIndex()) {
      style.optJSONObject(key)?.let { value ->
        semanticValueViews.getOrNull(index)?.let { view ->
          applyStyledText(view, value)
          if (value.has("fontSize")) segmentedValuePairs[view]?.let { accessory ->
            restorePairSubscriptSizes(view, accessory, value.optDouble("fontSize").toFloat())
          }
        }
      }
    }
    if (explicitDirection || gap != null) {
      var previous: LayoutParams? = null
      for (i in 0 until childCount) {
        val v = getChildAt(i)
        if (v.visibility != GONE) {
          val params = v.layoutParams as LayoutParams
          if (explicitDirection)
            params.gravity = if (horizontal) Gravity.CENTER_VERTICAL else Gravity.END
          if (gap != null) {
            val margin = if (previous != null) gap else 0
            if (horizontal) params.marginStart = margin else params.topMargin = margin
          }
          if (explicitDirection && horizontal && previous != null) {
            // Keep source icon outsets from crossing into the adjacent control's hit area.
            params.marginStart = maxOf(params.marginStart, -previous.marginEnd)
          }
          previous = params
        }
      }
    }
    val pairedChevron = horizontal && (kinds == listOf("valuePair", "chevron") ||
      (kinds == listOf("icon", "chevron") &&
        descriptors.getJSONObject(0).optString("name") == "RefreshCcwOutline" &&
        descriptors.getJSONObject(0).optString("actionKey").isEmpty()))
    if (pairedChevron) {
      (trailingIcons[1].layoutParams as LayoutParams).marginEnd = 0
    }
    visibility =
      if ((0 until childCount).any { getChildAt(it).visibility != GONE }) VISIBLE else GONE

    } finally { iconUpdate.finish() }
  }

  private fun setControlOrder(descriptorOrder: List<View>?) {
    val ordered = descriptorOrder?.distinct()
    val order = if (ordered == null) legacyOrder else ordered + legacyOrder.filterNot { it in ordered }
    if (order.indices.any { getChildAt(it) !== order[it] }) {
      order.forEach(::bringChildToFront)
    }
  }

  fun updateSelection(
    item: NativeListItem,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
    standaloneCheckbox: JSONObject? = null,
  ) {
    tag = item
    if (boundCheckboxData != null) {
      val descriptors = item.json.optJSONArray("trailing")
      val latest =
        standaloneCheckbox ?: (0 until (descriptors?.length() ?: 0))
          .mapNotNull { descriptors?.optJSONObject(it) }
          .lastOrNull { it.optString("kind") == "checkbox" } ?: item.json.optJSONObject("checkbox")
      latest?.let { bindCheckbox(item, it, checkboxState) }
    }
  }

  fun anchorInset(view: View): Int {
    val icon = trailingIcons.firstOrNull { it === view } ?: return 0
    val item = tag as? NativeListItem ?: return 0
    val params = icon.layoutParams as LayoutParams
    val accountSelector = item.json.optString("presentation") == "accountSelector"
    if (
      nativeListExplicitTrailingDirection(item.json.optJSONObject("style")) == "horizontal" &&
        (accountSelector || params.width == dp(38))
    ) {
      // Spacing can change the margins without moving the glyph within its button.
      val glyphSize = icon.glyphSizeDp ?: return 0
      return ((params.width - dp(glyphSize)) / 2).coerceAtLeast(0)
    }
    if (params.marginStart >= 0) return 0
    val hasTertiaryIcon = item.json.optJSONArray("trailing")?.let { trailing ->
      (0 until trailing.length()).any { index ->
        trailing.optJSONObject(index)?.optString("buttonStyle") == "tertiary"
      }
    } == true
    return if (accountSelector || hasTertiaryIcon) dp(7) else 0
  }

  fun reset() {
    bindingEpoch += 1
    tag = null
    endInset = null
    requestsUnclippedHost = false
    clipChildren = true
    clipToPadding = true
    semanticValueViews.clear()
    segmentedValuePairs.clear()
    boundCheckboxData = null
    trailingViews.forEachIndexed { index, v ->
      buttonDownEpochs[index] = -1
      v.paintFlags = trailingPaintFlags[index]
      v.visibility = GONE
      v.text = ""
      v.layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
      v.setOnClickListener(null)
      // A clickable value consumes the row press; reset it until an action binds.
      v.setOnTouchListener(null)
      v.isPressed = false
      v.isClickable = false
      v.isEnabled = true
      v.alpha = 1f
      v.contentDescription = null
      v.setTag(com.facebook.react.R.id.react_test_id, null)
      v.accessibilityDelegate = null
      v.background = null
      v.setPadding(0, 0, 0, 0)
      // Legacy trailing text: END gravity, one line, no ellipsis.
      v.gravity = Gravity.END
      v.opticalOffsetY = 0f
      v.helpBindingGeneration += 1
      v.guardsHelpTouches = false
      v.primaryHelpOnly = false
      v.showsHelpUnderline = false
      v.maxLines = 1
      v.setHorizontallyScrolling(false)
      v.ellipsize = null
      v.setLineSpacing(0f, 1f)
      v.letterSpacing = 0f
      v.fontFeatureSettings = null
    }
    trailingIcons.forEach {
      it.visibility = GONE
      it.setOnClickListener(null)
      it.setTag(R.id.onekey_native_list_reorder_handle, null)
      it.background = null
      it.useSourceScale = selectorUsesSourceScale
      it.glyphSizeDp = null
      it.alpha = 1f
    }
    checkbox.visibility = GONE
    checkbox.setOnClickListener(null)
    checkbox.alpha = 1f
    checkbox.layoutParams = LayoutParams(dp(20), dp(20))
    spinner.visibility = GONE
    spinner.alpha = 1f
    spinner.layoutParams = LayoutParams(dp(20), dp(20))
  }

  private fun emitAction(
    item: NativeListItem,
    key: String,
    target: NativeSelectionTarget?,
    view: View,
    source: String,
    slot: Int? = null,
  ) {
    // Row-level disabled gating is per control (see showTrailing/bindCheckbox), as in legacy.
    onAction?.invoke(key, view, slot, target)
  }

  private fun dp(value: Int) =
    if (selectorUsesSourceScale) (value * resources.displayMetrics.density).roundToInt()
    else NativeListScale.dp(resources, value)

  private fun scaledDp(value: Float) =
    if (selectorUsesSourceScale) value * resources.displayMetrics.density
    else NativeListScale.dp(resources, value)

  private fun sp(value: Float) =
    if (selectorUsesSourceScale) value else NativeListScale.font(resources, value)

  private fun styleDp(value: Double) = (value * resources.displayMetrics.density).roundToInt()

  private fun bindAccessories(
    item: NativeListItem,
    accessories: JSONArray,
    theme: JSONObject?,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
    descriptorOrder: MutableList<View>?,
  ) {
    var textIndex = 0
    for (index in 0 until minOf(2, accessories.length())) {
      val accessory = accessories.getJSONObject(index)
      val actionSlot = if (descriptorOrder == null) textIndex else index
      val control = when (accessory.optString("kind")) {
        "button" -> {
          if (textIndex !in trailingViews.indices) continue
          val view = trailingViews[textIndex]
          val buttonIndex = textIndex
          val epoch = bindingEpoch
          val disabled =
            item.json.optBoolean("disabled", false) || accessory.optBoolean("disabled", false)
          showTrailing(textIndex, accessory.optString("label"), false)
          view.typeface = fonts.medium(context)
          view.gravity = Gravity.CENTER
          view.setTextColor(
            safeColor(
              accessory.optString("textColor").takeIf(String::isNotEmpty),
              color(theme, "primaryText", "#000000DF"),
            )
          )
          view.layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, dp(30))
          view.setPadding(dp(11), dp(4), dp(11), dp(4))
          view.background =
            StateListDrawable().apply {
              fun fill(value: Int) =
                GradientDrawable().apply {
                  setColor(value)
                  cornerRadius = dp(15).toFloat()
                  setStroke(dp(1), Color.TRANSPARENT)
                }
              addState(
                intArrayOf(android.R.attr.state_pressed),
                fill(safeColor(accessory.optString("pressedBackgroundColor").takeIf(String::isNotEmpty),
                  color(theme, "rowPressedBackground", "#00000017"))),
              )
              addState(
                intArrayOf(),
                fill(safeColor(accessory.optString("backgroundColor").takeIf(String::isNotEmpty),
                  color(theme, "strongBackground", "#0000000F"))),
              )
            }
          view.setTag(
            com.facebook.react.R.id.react_test_id,
            accessory.optString("testID").takeIf(String::isNotEmpty),
          )
          view.accessibilityDelegate = buttonAccessibilityDelegate
          view.contentDescription =
            accessory.optString("accessibilityLabel").ifEmpty { accessory.optString("label") }
          view.isEnabled = !disabled
          view.alpha = if (disabled) 0.4f else 1f
          view.isClickable = true
          view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
              MotionEvent.ACTION_DOWN -> {
                buttonDownEpochs[buttonIndex] = epoch
                false
              }
              MotionEvent.ACTION_UP -> {
                if (buttonDownEpochs[buttonIndex] != bindingEpoch) {
                  view.isPressed = false
                  true
                } else false
              }
              MotionEvent.ACTION_CANCEL -> {
                buttonDownEpochs[buttonIndex] = -1
                false
              }
              else -> false
            }
          }
          view.setOnClickListener {
            if (epoch != bindingEpoch) return@setOnClickListener
            (tag as? NativeListItem)?.takeUnless { it.json.optBoolean("disabled", false) }
              ?.takeUnless { accessory.optBoolean("disabled", false) }
              ?.let {
                emitAction(it, accessory.optString("actionKey"), null, view,
                  "trailingAccessory", index)
              }
          }
          textIndex++
          view
        }
        "badge" -> {
          val view =
            showTrailing(
              textIndex,
              accessory.optString("text"),
              false,
              textColor =
                safeColor(
                  accessory.optString("textColor").takeIf(String::isNotEmpty),
                  color(theme, "secondaryText", "#0000009B"),
                ),
            ) ?: continue
          // The App's small Badge: 12/16 medium text, 2/8 padding, radius 4.
          view.textSize = sp(12f)
          view.typeface = fonts.medium(context)
          view.fontFeatureSettings = null
          TextViewCompat.setLineHeight(view, dp(16))
          view.gravity = Gravity.CENTER
          view.setPadding(dp(8), dp(2), dp(8), dp(2))
          view.background =
            GradientDrawable().apply {
              setColor(
                safeColor(
                  accessory.optString("backgroundColor").takeIf(String::isNotEmpty),
                  color(theme, "strongBackground", "#0000000F"),
                )
              )
              cornerRadius = dp(4).toFloat()
            }
          textIndex++
          view
        }
        "value" -> {
          showTrailing(
            textIndex,
            accessory.optString("text"),
            !accessory.optBoolean("secondary", false),
          )
          semanticValueViews.add(trailingViews[textIndex])
          applyValueSegments(trailingViews[textIndex], accessory.optJSONArray("textSegments"))
          trailingViews[textIndex++]
        }
        "valuePair" -> {
          showTrailingValuePair(textIndex, accessory, theme)
          accessory.optJSONObject("primaryHelp")?.let { help ->
            val view = trailingViews[textIndex]
            val epoch = bindingEpoch
            view.primaryHelpOnly = true
            view.guardsHelpTouches = true
            view.showsHelpUnderline = help.optString("underline") == "dashed"
            if (help.optString("presentation") == "popover") {
              view.setOnClickListener {
                if (epoch == bindingEpoch && !item.json.optBoolean("disabled")) {
                  emitAction(item, help.optString("actionKey"), null, view, "trailingAccessory", index)
                }
              }
            }
          }
          segmentedValuePairs[trailingViews[textIndex]] = accessory
          val view = trailingViews[textIndex++]
          semanticValueViews.add(view)
          view
        }
        "checkbox" -> {
          bindCheckbox(item, accessory, checkboxState)
          if (accessory.optBoolean("loading")) spinner else checkbox
        }
        "radio" ->
          showTrailing(
            textIndex++,
            if (accessory.optBoolean("checked")) "●" else "○",
            true,
            accessory.optString("actionKey").takeUnless { accessory.optBoolean("disabled", false) },
            actionSlot = actionSlot,
          )
        "switch" ->
          showTrailing(
            textIndex++,
            if (accessory.optBoolean("value")) "ON" else "OFF",
            true,
            accessory.optString("actionKey").takeUnless { accessory.optBoolean("disabled", false) },
            actionSlot = actionSlot,
          )
        "chevron" ->
          showTrailingIcon(
            textIndex++,
            item,
            JSONObject(accessory.toString()).apply {
              put("name", "ChevronRightSmallOutline")
              if (optString("actionKey").isEmpty()) put("actionKey", "press")
            },
            theme,
            actionSlot,
          )
        "menu" -> showTrailingMenu(textIndex++, accessory.optString("actionKey"), actionSlot)
        "drag" -> {
          showTrailingIcon(
            textIndex++,
            item,
            // ListItem draws the handle as a medium tertiary IconButton.
            JSONObject(accessory.toString()).apply {
              put("name", "DragOutline")
              put("buttonStyle", "tertiary")
            },
            theme,
            actionSlot,
          )?.apply { setTag(R.id.onekey_native_list_reorder_handle, true) }
        }
        "icon" -> showTrailingIcon(textIndex++, item, accessory, theme, actionSlot)
        "spinner" -> spinner.apply { visibility = VISIBLE }
        "progress" ->
          showTrailing(textIndex++, "${(accessory.optDouble("value") * 100).toInt()}%", false)
        else -> null
      }
      if (control != null) descriptorOrder?.add(control)
    }
  }

  private fun bindCheckbox(
    item: NativeListItem,
    json: JSONObject,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    boundCheckboxData = json
    val targetJson = json.optJSONObject("target")
    val scope = targetJson?.optString("scope", "row") ?: "row"
    val target =
      NativeSelectionTarget(
        scope,
        when (scope) {
          "section" -> targetJson?.optString("sectionKey")
          "row" -> item.key
          else -> null
        },
      )
    val state = checkboxState(item, target, json.optString("state", "unchecked"))
    val accessoryDisabled = json.optBoolean("disabled", false)
    if (json.optBoolean("loading", false)) {
      checkbox.visibility = GONE
      checkbox.setOnClickListener(null)
      spinner.visibility = VISIBLE
      spinner.alpha =
        if (!item.json.optBoolean("disabled", false) && accessoryDisabled) 0.5f else 1f
      return
    }
    checkbox.visibility = VISIBLE
    checkbox.setState(state, checkboxIconColor)
    val usesSourceCheckboxGeometry = checkboxUsesSelectorStyle && item.hasExplicitHeight
    checkbox.usesSelectorGeometry = usesSourceCheckboxGeometry
    if (usesSourceCheckboxGeometry) {
      // OneKey patch: source Yoga children may round into padding; retain their complete border.
      clipToPadding = false
      requestsUnclippedHost = true
      // OneKey patch: even a transparent source border changes RN's background clipping path.
      checkbox.background = null
      BackgroundStyleApplicator.setBackgroundColor(
        checkbox,
        if (state == "unchecked") checkboxUncheckedColor else checkboxCheckedColor,
      )
      BackgroundStyleApplicator.setBorderWidth(checkbox, LogicalEdge.ALL, 2f)
      BackgroundStyleApplicator.setBorderColor(
        checkbox,
        LogicalEdge.ALL,
        if (state == "unchecked") checkboxBorderColor else Color.TRANSPARENT,
      )
      BackgroundStyleApplicator.setBorderRadius(
        checkbox,
        BorderRadiusProp.BORDER_RADIUS,
        LengthPercentage(4f, LengthPercentageType.POINT),
      )
    } else {
      checkbox.background =
        if (state == "unchecked") {
          if (checkboxUsesSelectorStyle)
            GradientDrawable().apply {
              setColor(checkboxUncheckedColor)
              setStroke(dp(2), checkboxBorderColor)
              cornerRadius = scaledDp(4f)
            }
          else roundedStroke(checkboxBorderColor, checkboxUncheckedColor, 4f)
        } else {
          roundedFill(checkboxCheckedColor, 4f)
        }
    }
    // Row-level disabled opacity already applies to this child. Only apply a
    // local 0.5 when the accessory alone is disabled, never 0.5 * 0.5.
    checkbox.alpha = if (!item.json.optBoolean("disabled", false) && accessoryDisabled) 0.5f else 1f
    checkbox.isEnabled =
      !item.json.optBoolean("disabled", false) &&
        !accessoryDisabled &&
        !json.optBoolean("loading", false)
    checkbox.setOnClickListener {
      emitAction(
        item,
        json.optString("actionKey", "selection"),
        target,
        checkbox,
        "trailingAccessory",
      )
    }
  }

  private fun showTrailing(
    index: Int,
    value: String,
    primary: Boolean,
    actionKey: String? = null,
    textColor: Int? = null,
    actionSlot: Int = index,
  ): NativeListTextView? {
    if (index !in trailingViews.indices || value.isEmpty()) return null
    val view = trailingViews[index]
    view.maxLines = 1
    view.text = value
    view.textSize = sp(if (primary) 16f else 14f)
    view.typeface =
      if (primary) fonts.medium(context) else fonts.regular(context)
    view.includeFontPadding = false
    view.fontFeatureSettings = "tnum"
    TextViewCompat.setLineHeight(view, dp(if (primary) 24 else 20))
    textColor?.let(view::setTextColor)
    view.visibility = VISIBLE
    val clickActionKey = actionKey?.takeIf(::isNativeListTrailingTextClickable)
    view.isClickable = clickActionKey != null
    if (clickActionKey != null) {
      view.setOnClickListener {
        (tag as? NativeListItem)
          ?.takeUnless { item -> item.json.optBoolean("disabled", false) }
          ?.let { item -> emitAction(item, clickActionKey, null, view, "trailingAccessory", actionSlot) }
      }
    }
    return view
  }

  private fun showTrailingValuePair(index: Int, accessory: JSONObject, theme: JSONObject?) {
    if (index !in trailingViews.indices) return
    val primarySegments = accessory.optJSONArray("primaryTextSegments")
    val secondarySegments = accessory.optJSONArray("secondaryTextSegments")
    val primary = segmentTextOrFallback(primarySegments, accessory.optString("primary"))
    val secondary = segmentTextOrFallback(secondarySegments, accessory.optString("secondary"))
    if (primary.isEmpty() && secondary.isEmpty()) return
    val value = SpannableStringBuilder()
    val primaryStart = value.length
    value.append(primary)
    value.setSpan(
      ForegroundColorSpan(accessoryTextColor(accessory.optString("primaryTone"), "primary", theme)),
      primaryStart,
      value.length,
      Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    value.setSpan(
      AbsoluteSizeSpan(
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp(16f), resources.displayMetrics)
          .roundToInt()
      ),
      primaryStart,
      value.length,
      Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    if (primary.isNotEmpty() && accessory.optString("primaryFontWeight") == "medium") {
      value.setSpan(
        ValuePairTypefaceSpan(fonts.medium(context)),
        primaryStart,
        value.length,
        Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
      )
    }
    applyPairSubscriptSizes(value, primarySegments, primaryStart, 16f)
    if (primary.isNotEmpty() && secondary.isNotEmpty()) value.append('\n')
    val secondaryStart = value.length
    value.append(secondary)
    value.setSpan(
      ForegroundColorSpan(
        accessoryTextColor(accessory.optString("secondaryTone"), "secondary", theme)
      ),
      secondaryStart,
      value.length,
      Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    value.setSpan(
      AbsoluteSizeSpan(
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp(14f), resources.displayMetrics)
          .roundToInt()
      ),
      secondaryStart,
      value.length,
      Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
    )
    applyPairSubscriptSizes(value, secondarySegments, secondaryStart, 14f)
    val view = trailingViews[index]
    view.text = value
    view.maxLines = 2
    view.gravity = Gravity.END
    view.includeFontPadding = false
    view.typeface = fonts.regular(context)
    view.fontFeatureSettings = "tnum"
    TextViewCompat.setLineHeight(view, dp(20))
    view.visibility = VISIBLE
  }

  private fun segmentTextOrFallback(segments: JSONArray?, fallback: String): String {
    if (segments == null || segments.length() == 0) return fallback
    return buildString {
      for (index in 0 until segments.length()) append(segments.getJSONObject(index).optString("text"))
    }
  }

  private fun applyPairSubscriptSizes(
    value: SpannableStringBuilder,
    segments: JSONArray?,
    start: Int,
    baseSize: Float,
  ) {
    if (segments == null) return
    var offset = start
    for (index in 0 until segments.length()) {
      val segment = segments.getJSONObject(index)
      val end = offset + segment.optString("text").length
      if (end > offset && segment.optString("style") == "subscript")
        value.setSpan(
          AbsoluteSizeSpan(sp(kotlin.math.ceil(baseSize * 0.6).toFloat()).roundToInt(), true),
          offset,
          end,
          Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
        )
      offset = end
    }
  }

  private fun restorePairSubscriptSizes(view: TextView, accessory: JSONObject, baseSize: Float) {
    val primary = accessory.optJSONArray("primaryTextSegments")
    val secondary = accessory.optJSONArray("secondaryTextSegments")
    if ((primary?.length() ?: 0) == 0 && (secondary?.length() ?: 0) == 0) return
    val value = SpannableStringBuilder(view.text)
    applyPairSubscriptSizes(value, primary, 0, baseSize)
    val primaryText = segmentTextOrFallback(primary, accessory.optString("primary"))
    val secondaryStart = primaryText.length + if (primaryText.isNotEmpty() &&
      segmentTextOrFallback(secondary, accessory.optString("secondary")).isNotEmpty()) 1 else 0
    applyPairSubscriptSizes(value, secondary, secondaryStart, baseSize)
    view.text = value
  }

  private fun showTrailingMenu(index: Int, actionKey: String, actionSlot: Int): View? =
    showTrailing(index, "⋮", true, actionKey, actionSlot = actionSlot)?.apply {
      gravity = Gravity.CENTER
      textSize = sp(20f)
      layoutParams =
        LayoutParams(dp(24), dp(24)).apply {
          if (this@NativeListAccessoryStack.orientation == HORIZONTAL && index > 0)
            marginStart = dp(8)
        }
    }

  private fun accessoryTextColor(tone: String, defaultTone: String, theme: JSONObject?): Int =
    when (tone.ifEmpty { defaultTone }) {
      "positive" -> color(theme, "positive", "#00713FDE")
      "negative" -> color(theme, "negative", "#C40006D3")
      "secondary" -> color(theme, "secondaryText", "#0000009B")
      else -> color(theme, "primaryText", "#000000DF")
    }

  private fun showTrailingIcon(
    index: Int,
    item: NativeListItem,
    data: JSONObject,
    theme: JSONObject?,
    actionSlot: Int,
  ): OneKeyIconView? {
    if (index !in trailingIcons.indices) return null
    val icon = trailingIcons[index]
    icon.iconName = data.optString("name")
    icon.tintColor = safeColor(data.optString("tintColor"), iconSubduedColor)
    // OneKey patch: preserve the original 38dp press target around its 24dp layout slot.
    icon.setTag(
      com.facebook.react.R.id.react_test_id,
      data.optString("testID").takeIf { it.isNotEmpty() },
    )
    icon.accessibilityDelegate = selectorAccessibilityDelegate
    icon.contentDescription = data.optString("accessibilityLabel").takeIf { it.isNotEmpty() }
    if (data.optString("buttonStyle") == "tertiary") {
      icon.glyphSizeDp = 24
      // A rename + drag pair sits in ListItem's <XStack gap="$6">: 24dp between
      // the buttons' 24dp layout slots, after the second frame's m=-7.
      val pairGap =
        orientation == HORIZONTAL && index > 0 && data.optString("name") == "DragOutline"
      icon.layoutParams = LayoutParams(dp(38), dp(38)).apply {
        gravity = Gravity.CENTER_VERTICAL
        marginStart = if (pairGap) dp(24) - dp(7) else -dp(7)
        marginEnd = -dp(7)
      }
      icon.background = StateListDrawable().apply {
        addState(intArrayOf(android.R.attr.state_pressed),
          roundedFill(color(theme, "rowPressedBackground", "#00000017"), 19f).apply {
            setStroke(dp(1), Color.TRANSPARENT)
          })
        addState(intArrayOf(), roundedFill(Color.TRANSPARENT, 19f).apply {
          setStroke(dp(1), Color.TRANSPARENT)
        })
      }
      clipChildren = false
      clipToPadding = false
      requestsUnclippedHost = true
    } else if (item.json.optString("presentation") == "accountSelector") {
      icon.glyphSizeDp = 24
      val isSourceMenu = item.hasExplicitHeight && icon.iconName == "DotHorOutline"
      val size = if (item.hasExplicitHeight && icon.iconName == "PlusSmallOutline") 36 else 38
      icon.layoutParams =
        LayoutParams(dp(size), dp(size)).apply {
          gravity = Gravity.CENTER_VERTICAL
          marginStart = -dp(7)
          marginEnd = -dp(7)
        }
      // The frame overhangs its 24dp layout slot by 7dp on each side. The column
      // clips children and the row clips to padding by default, which would cut
      // the pressed circle down to a 24dp-wide pill.
      this@NativeListAccessoryStack.clipChildren = false
      clipToPadding = false
      requestsUnclippedHost = true
      if (isSourceMenu && data.optString("actionKey").isNotEmpty()) {
        icon.background =
          StateListDrawable().apply {
            addState(
              intArrayOf(android.R.attr.state_pressed),
              roundedFill(color(theme, "rowPressedBackground", "#00000017"), 19f),
            )
            addState(intArrayOf(), roundedFill(Color.TRANSPARENT, 19f))
          }
      }
    } else if (icon.iconName == "RefreshCcwOutline" && data.optString("actionKey").isEmpty()) {
      icon.glyphSizeDp = 16
      icon.isClickable = false
      icon.isFocusable = false
      icon.layoutParams = LayoutParams(dp(16), dp(16)).apply {
        gravity = Gravity.CENTER_VERTICAL
      }
    } else if (icon.iconName == "ChevronRightSmallOutline") {
      icon.glyphSizeDp = null
      // ListItem.DrillIn is a 24dp icon with mx=-6, for a 12dp layout footprint.
      icon.layoutParams =
        LayoutParams(dp(24), dp(24)).apply {
          marginStart = -dp(6)
          marginEnd = -dp(6)
        }
    } else {
      // ListItem.IconButton medium keeps a 24dp glyph in a 36dp frame. Its
      // m=-7 moves the last frame 7dp through the row's trailing padding. For
      // the Bookmark XStack, gap=$6 plus both negative margins leaves 10dp
      // between the physical frames (46dp between glyph centers).
      icon.glyphSizeDp = 24
      endInset = dp(5)
      icon.layoutParams =
        LayoutParams(dp(36), dp(36)).apply {
          gravity = Gravity.END
          if (this@NativeListAccessoryStack.orientation == HORIZONTAL && index > 0) {
            marginStart = dp(10)
          }
        }
    }
    icon.visibility = VISIBLE
    icon.isEnabled = !data.optBoolean("disabled", false)
    icon.alpha = if (icon.isEnabled) 1f else 0.4f
    val actionKey = data.optString("actionKey")
    if (icon.isEnabled && actionKey.isNotEmpty()) {
      icon.setOnClickListener {
        emitAction(item, actionKey, null, icon, "trailingAccessory", actionSlot)
      }
    }
    return icon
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
          if (selectorUsesSourceScale)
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
      view.typeface = marketTypeface(it, "regular")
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
        NativeListLineHeightSpan(styleDp(style.optDouble("lineHeight"))),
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
    applyNativeListTextSpacing(view, style, view.fontFeatureSettings)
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

  // OneKey patch: keep a small idle member pool after reuse or a direct rebind.
  // The compact proxy/expansion keeps every member until it leaves that state.

  private fun marketTypeface(weight: String, fallback: String): Typeface =
    when (weight.ifEmpty { fallback }) {
      "regular" -> fonts.regular(context)
      "semibold" -> fonts.semibold(context)
      "bold" -> fonts.bold(context)
      else -> fonts.medium(context)
    }

  private fun safeColor(value: String?, fallback: Int): Int =
    try {
      if (value.isNullOrEmpty()) fallback else parseNativeListColor(value)
    } catch (_: IllegalArgumentException) {
      fallback
    }

  private fun color(theme: JSONObject?, key: String, fallback: String): Int =
    safeColor(theme?.optString(key, fallback), parseNativeListColor(fallback))

  private fun roundedFill(color: Int, radiusDp: Float) =
    GradientDrawable().apply {
      setColor(color)
      cornerRadius = scaledDp(radiusDp)
    }

  private fun roundedStroke(stroke: Int, fill: Int, radiusDp: Float) =
    GradientDrawable().apply {
      setColor(fill)
      setStroke(dp(2), stroke)
      cornerRadius = scaledDp(radiusDp)
    }
}

private class ValuePairTypefaceSpan(private val face: Typeface) : MetricAffectingSpan() {
  override fun updateDrawState(paint: TextPaint) {
    paint.typeface = face
  }

  override fun updateMeasureState(paint: TextPaint) {
    paint.typeface = face
  }
}
