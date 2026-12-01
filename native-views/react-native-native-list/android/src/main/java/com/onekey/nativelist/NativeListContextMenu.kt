package com.margelo.nitro.nativelist

import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import kotlin.math.roundToInt
import org.json.JSONObject

internal const val NATIVE_LIST_MAX_CONTEXT_MENU_ACTIONS = 8

/** The presentable entries in declaration order; empty when the row shows no menu. */
internal fun nativeListContextMenuActions(item: NativeListItem): List<JSONObject> {
  if (!item.supportsContextMenu) return emptyList()
  val actions = item.json.optJSONObject("contextMenu")?.optJSONArray("actions")
    ?: return emptyList()
  val actionKeys = HashSet<String>()
  val result = ArrayList<JSONObject>()
  for (index in 0 until actions.length()) {
    if (result.size == NATIVE_LIST_MAX_CONTEXT_MENU_ACTIONS) break
    val action = actions.optJSONObject(index) ?: continue
    val actionKey = action.opt("actionKey") as? String ?: continue
    val title = action.opt("title") as? String ?: continue
    if (actionKey.isEmpty() || title.isBlank() || !actionKeys.add(actionKey)) continue
    result.add(action)
  }
  return result
}

/**
 * A row's long-press menu drawn as a Material surface in its own focusable window. It takes
 * its colors from the list theme, so it follows the app's light and dark appearance.
 */
internal class NativeListContextMenuPopup(
  private val host: View,
  theme: JSONObject?,
  fonts: NativeListFonts,
  actions: List<JSONObject>,
  private val onSelect: (String) -> Unit,
  private val onDismissed: (NativeListContextMenuPopup) -> Unit,
) {
  private val context = host.context
  private val density = context.resources.displayMetrics.density
  private val card = ScrollView(context)
  private val entries = LinearLayout(context)
  // Transparent room around the card so its elevation shadow is not clipped by the window.
  private val frame = FrameLayout(context)
  private val window = PopupWindow(frame, ViewGroup.LayoutParams.WRAP_CONTENT,
    ViewGroup.LayoutParams.WRAP_CONTENT, true)
  private var closing = false
  private var selectedActionKey: String? = null

  val isShowing: Boolean
    get() = window.isShowing

  private fun dp(value: Float) = (value * density).roundToInt()

  private fun themeColor(theme: JSONObject?, key: String, fallback: Int): Int =
    (theme?.opt(key) as? String)
      ?.let { runCatching { parseNativeListColor(it) }.getOrNull() }
      ?: fallback

  init {
    val pageColor = themeColor(theme, "background", Color.WHITE)
    val dark = ColorUtils.calculateLuminance(pageColor) < 0.5
    // Dark surfaces cannot rely on shadow, so the menu is lifted by a lighter tone instead.
    val surfaceColor = if (dark) ColorUtils.blendARGB(pageColor, Color.WHITE, 0.12f) else pageColor
    val textColor = themeColor(theme, "primaryText", if (dark) Color.WHITE else Color.BLACK)
    val iconColor = themeColor(theme, "icon", textColor)
    val negativeColor = themeColor(theme, "negative", Color.rgb(0xD9, 0x2D, 0x20))
    val stateLayerColor = ColorUtils.setAlphaComponent(textColor, 0x1F)

    entries.orientation = LinearLayout.VERTICAL
    entries.setPadding(0, dp(8f), 0, dp(8f))
    entries.minimumWidth = dp(MIN_WIDTH_DP)
    card.overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    card.addView(entries, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT))
    card.background = GradientDrawable().apply {
      setColor(surfaceColor)
      cornerRadius = dp(CORNER_RADIUS_DP).toFloat()
    }
    card.clipToOutline = true
    card.elevation = dp(6f).toFloat()
    // Padding and disabled entries are inside the menu; only the shadow room dismisses it.
    entries.setOnTouchListener { _, _ -> true }

    actions.forEach { action ->
      val actionKey = action.opt("actionKey") as String
      val destructive = action.optBoolean("destructive", false)
      val enabled = !action.optBoolean("disabled", false)
      val tint = if (destructive) negativeColor else textColor
      val row = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(48f)
        setPaddingRelative(dp(16f), 0, dp(24f), 0)
        isEnabled = enabled
        alpha = if (enabled) 1f else 0.38f
        contentDescription = action.optString("title")
        if (enabled) {
          isClickable = true
          isFocusable = true
          background = RippleDrawable(ColorStateList.valueOf(stateLayerColor), null,
            ColorDrawable(Color.WHITE))
          setOnClickListener { select(actionKey) }
        }
      }
      (action.opt("icon") as? String)?.takeIf(String::isNotEmpty)?.let { name ->
        row.addView(
          OneKeyIconView(context).apply {
            iconName = name
            tintColor = if (destructive) negativeColor else iconColor
            useSourceScale = true
            glyphSizeDp = 20
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
          },
          LinearLayout.LayoutParams(dp(20f), dp(20f)).apply { marginEnd = dp(12f) },
        )
      }
      row.addView(
        TextView(context).apply {
          setText(action.optString("title"))
          setTextColor(tint)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
          typeface = fonts.regular(context)
          includeFontPadding = false
          maxLines = 2
          ellipsize = TextUtils.TruncateAt.END
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        },
        LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
      )
      entries.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT))
    }

    val shadow = dp(SHADOW_ROOM_DP)
    frame.setPadding(shadow, shadow, shadow, shadow)
    frame.clipToPadding = false
    frame.addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT))
    // The shadow room belongs to the window; a touch there still means "outside the menu".
    frame.setOnTouchListener { _, event ->
      if (event.actionMasked == MotionEvent.ACTION_DOWN) dismiss(animated = true)
      true
    }
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    window.isOutsideTouchable = true
    window.isClippingEnabled = false
    window.animationStyle = 0
    window.inputMethodMode = PopupWindow.INPUT_METHOD_NOT_NEEDED
    window.setOnDismissListener {
      closing = true
      onDismissed(this)
      selectedActionKey?.let(onSelect)
    }
  }

  /**
   * Shows the card next to the pressed row (below it when it fits, otherwise above),
   * horizontally centered on the touch and kept inside the visible window.
   */
  fun show(rowOnScreen: Rect, touchXOnScreen: Float) {
    val visible = Rect().also(host::getWindowVisibleDisplayFrame)
    val margin = dp(12f)
    val maxWidth = minOf(dp(MAX_WIDTH_DP), visible.width() - margin * 2).coerceAtLeast(1)
    entries.measure(
      View.MeasureSpec.makeMeasureSpec(maxWidth, View.MeasureSpec.AT_MOST),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
    )
    val width = entries.measuredWidth.coerceIn(minOf(dp(MIN_WIDTH_DP), maxWidth), maxWidth)
    entries.measure(
      View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
    )
    // A short window (landscape, split screen) keeps the whole card on screen; entries scroll.
    val height = minOf(entries.measuredHeight, visible.height() - margin * 2).coerceAtLeast(1)
    card.layoutParams = (card.layoutParams as FrameLayout.LayoutParams).apply {
      this.width = width
      this.height = height
    }
    val gap = dp(4f)
    val left = (touchXOnScreen - width / 2f).roundToInt()
      .coerceIn(visible.left + margin, maxOf(visible.left + margin, visible.right - margin - width))
    val below = rowOnScreen.bottom + gap
    val above = rowOnScreen.top - gap - height
    val opensDown = below + height <= visible.bottom - margin || above < visible.top + margin
    val top = if (opensDown)
      below.coerceAtMost(maxOf(visible.top + margin, visible.bottom - margin - height))
    else above
    val shadow = dp(SHADOW_ROOM_DP)
    card.pivotX = (touchXOnScreen - left).coerceIn(0f, width.toFloat())
    card.pivotY = if (opensDown) 0f else height.toFloat()
    card.alpha = 0f
    card.scaleX = 0.85f
    card.scaleY = 0.85f
    window.showAtLocation(host, Gravity.NO_GRAVITY, left - shadow, top - shadow)
    card.animate()
      .alpha(1f)
      .scaleX(1f)
      .scaleY(1f)
      .setDuration(ENTER_DURATION_MS)
      .setInterpolator(DecelerateInterpolator(2f))
      .start()
  }

  /** Closes without running a choice that is still waiting for the menu to leave. */
  fun cancel() {
    selectedActionKey = null
    dismiss(animated = false)
  }

  fun dismiss(animated: Boolean) {
    if (!window.isShowing) return
    if (!animated) {
      card.animate().cancel()
      window.dismiss()
      return
    }
    if (closing) return
    closing = true
    card.animate().cancel()
    card.animate()
      .alpha(0f)
      .scaleX(0.95f)
      .scaleY(0.95f)
      .setDuration(EXIT_DURATION_MS)
      .withEndAction { if (window.isShowing) window.dismiss() }
      .start()
  }

  private fun select(actionKey: String) {
    if (closing) return
    // The choice runs after the menu leaves, like the iOS menu.
    selectedActionKey = actionKey
    dismiss(animated = true)
  }

  private companion object {
    const val MIN_WIDTH_DP = 180f
    const val MAX_WIDTH_DP = 280f
    const val CORNER_RADIUS_DP = 16f
    const val SHADOW_ROOM_DP = 12f
    const val ENTER_DURATION_MS = 160L
    const val EXIT_DURATION_MS = 110L
  }
}
