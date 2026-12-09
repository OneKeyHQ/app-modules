package com.margelo.nitro.nativelist

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PointF
import android.graphics.drawable.GradientDrawable
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import com.facebook.react.uimanager.ThemedReactContext
import kotlin.math.roundToInt
import org.json.JSONObject

internal enum class NativeListRendererUpdate {
  UNCHANGED,
  CONTENT,
  ASSETS,
  REPLACE,
}

// Shared chrome and binding lifetime; each renderer owns its content views.
internal abstract class NativeListRendererRowView(protected val reactContext: ThemedReactContext, fonts: NativeListFonts) :
  NativeListRowHost(reactContext, fonts) {
  protected abstract fun bindContent(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  )

  protected open fun bindContentUpdate(
    previous: NativeListItem,
    item: NativeListItem,
    theme: JSONObject?,
  ): Boolean = false

  protected open fun bindSelectionContent(
    item: NativeListItem,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {}

  protected abstract fun recycleContent()

  protected abstract fun disposeContent()

  // Evaluated on every bind (including unchanged rebinds), before bindContent.
  protected open fun usesSourceScale(item: NativeListItem, provided: Boolean) =
    item.usesSelectorSourceScale || provided

  protected open fun onRowTouch(event: MotionEvent) {}

  protected open fun consumesRowClick() = false

  /** Whether the renderer has its own long press, for a row that presents no context menu. */
  protected open fun handlesLongClick(item: NativeListItem) = false

  protected open fun onLongClickAction(): Boolean = false

  /** The long press opened this row's context menu and no longer belongs to the row. */
  protected open fun onContextMenuShown() {}

  /** Keeps the pressed fill while this row's native context menu is open. */
  internal fun setContextMenuOpen(open: Boolean) {
    if (contextMenuOpen == open) return
    contextMenuOpen = open
    appearance()
  }

  protected fun setTouchPressed(value: Boolean) {
    touchPressed = value
  }

  protected fun retainBoundItem(item: NativeListItem): Boolean {
    if (renderedItem?.key != item.key) return false
    renderedItem = item
    current = item
    tag = item
    return true
  }

  protected open fun accessibilityText(item: NativeListItem) =
    item.json.optString("accessibilityLabel", item.json.optString("title"))

  protected open val assetFields: List<String> = emptyList()

  private fun update(old: NativeListItem?, next: NativeListItem): NativeListRendererUpdate {
    if (old == null || old.key != next.key || old.rendererKey != next.rendererKey)
      return NativeListRendererUpdate.REPLACE
    if (old.content == next.content) return NativeListRendererUpdate.UNCHANGED
    if (
      assetFields.any {
        nativeListCanonical(old.json.opt(it)) != nativeListCanonical(next.json.opt(it))
      }
    )
      return NativeListRendererUpdate.ASSETS
    return NativeListRendererUpdate.CONTENT
  }

  protected open fun defaultHeight(item: NativeListItem, layout: String) = 0

  protected open fun minimumContentHeight(item: NativeListItem, layout: String, sizeDelta: Int) =
    dp((defaultHeight(item, layout) + sizeDelta).coerceAtLeast(0))

  protected open fun modelHeight(item: NativeListItem, layout: String): Int? =
    if (item.json.has("height"))
      when (item.json.optString("heightRounding")) {
        "floor" -> (item.json.optDouble("height") * resources.displayMetrics.density).toInt()
        "nearest" -> stylePx(item.json.optDouble("height"))
        else -> dp(item.json.optInt("height"))
      }
    else null

  protected open fun horizontalWidth(item: NativeListItem) = dp(280)

  protected open val defaultBorderWidth = 0

  protected open fun defaultBorderColor(theme: JSONObject?) = Color.TRANSPARENT

  protected open fun resolvedMeasureHeight(explicit: Int?): Int? = explicit

  protected open val defaultCornerRadius = 0
  protected open val defaultSeparatorInset = 12
  protected open val pressChangesBackground = true

  protected open fun pressContent(pressed: Boolean) {}

  protected open val showsSelection = true
  protected open val pressedColorName = "rowPressedBackground"
  protected open val pressedColorFallback = "#00000017"
  private var current: NativeListItem? = null
  // Selection can advance current before RecyclerView binds the new content.
  private var renderedItem: NativeListItem? = null
  protected val boundItem: NativeListItem?
    get() = current
  private var theme: JSONObject? = null
  private var listLayout = "linear"
  private var itemIndex: Int? = null

  protected open fun unselectedBackground(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    itemIndex: Int?,
  ) = color(theme?.optString("rowBackground", "#FFFFFF") ?: "#FFFFFF")

  protected open fun backgroundGroupPosition(
    item: NativeListItem,
    layout: String,
    itemIndex: Int?,
    selected: Boolean,
  ) = item.json.optString("groupPosition")

  private var selected = false
  protected val rowSelected
    get() = selected

  protected var sourceScale = false
  private var inputSignature = ""
  private var explicitHeight: Int? = null
  private var touchPressed = false
  // The touch a long press would start from; keyboard and accessibility long presses have none.
  private var touchActive = false
  private var touchX = 0f
  private var touchY = 0f
  private var contextMenuOpen = false
  private var reorderActive = false
  private val separator = Paint(Paint.ANTI_ALIAS_FLAG)

  protected fun dp(value: Int) =
    if (sourceScale) (value * resources.displayMetrics.density).roundToInt()
    else NativeListScale.dp(resources, value)

  protected fun scaledDp(value: Float) =
    if (sourceScale) value * resources.displayMetrics.density
    else NativeListScale.dp(resources, value)

  protected fun stylePx(value: Double) = (value * resources.displayMetrics.density).roundToInt()

  /** `listStyle.groupBorderWidth` outline segment for a `groupId` card member, or null. */
  private fun groupBorderDrawable(position: String, radius: Float, theme: JSONObject?) =
    listStyle
      ?.optDouble("groupBorderWidth", 0.0)
      ?.takeIf { it > 0 && position in setOf("first", "middle", "last", "single") }
      ?.let { width ->
        val separator = theme?.optString("separator", "#0000001F") ?: "#0000001F"
        NativeListGroupBorderDrawable(
          position = position,
          // Keep a hairline (one physical pixel) visible instead of rounding it to 0.
          strokeWidth = maxOf(1f, (width * resources.displayMetrics.density).toFloat()),
          radius = radius,
          strokeColor =
            color(listStyle?.optString("groupBorderColor").orEmpty().ifEmpty { separator }),
        )
      }

  protected fun color(value: String, fallback: Int = Color.TRANSPARENT) =
    runCatching { parseNativeListColor(value) }.getOrDefault(fallback)

  init {
    orientation = HORIZONTAL
    setOnClickListener {
      if (consumesRowClick()) return@setOnClickListener
      current
        ?.takeIf { it.isRowPressEnabled }
        ?.let { onRowPress?.invoke(it, NativeListActionOrigin(this, this, bindingEpoch, "row")) }
    }
    // The platform long click owns the native menu: system timeout, touch slop, haptic
    // feedback and the accessibility long-press action.
    setOnLongClickListener { showNativeContextMenu() || onLongClickAction() }
    isLongClickable = false
    setOnTouchListener { _, event ->
      val wasPressed = touchPressed
      touchActive = event.actionMasked == MotionEvent.ACTION_DOWN ||
        event.actionMasked == MotionEvent.ACTION_MOVE
      touchX = event.x
      touchY = event.y
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> touchPressed = current?.isRowPressEnabled == true
        // Legacy: leaving the row clears the pressed highlight before release.
        MotionEvent.ACTION_MOVE ->
          if (event.x < 0 || event.y < 0 || event.x >= width || event.y >= height)
            touchPressed = false
        MotionEvent.ACTION_UP,
        MotionEvent.ACTION_CANCEL -> touchPressed = false
      }
      onRowTouch(event)
      // Rebuild drawables only when the pressed state actually changes.
      if (touchPressed != wasPressed) appearance()
      false
    }
  }

  private fun showNativeContextMenu(): Boolean {
    val item = current ?: return false
    if (!isEnabled || reorderActive || nativeListContextMenuActions(item).isEmpty()) return false
    val showMenu = onContextMenu ?: return false
    // Without a touch point the menu centers on the row.
    val pointX = if (touchActive) touchX else width / 2f
    val pointY = if (touchActive) touchY else height / 2f
    val window = IntArray(2).also(::getLocationInWindow)
    val screen = IntArray(2).also(::getLocationOnScreen)
    val origin = NativeListActionOrigin(
      this,
      this,
      bindingEpoch,
      "row",
      windowPointPixels = PointF(window[0] + pointX, window[1] + pointY),
    )
    if (!showMenu(item, origin, screen[0] + pointX)) return false
    onContextMenuShown()
    // The rest of this gesture must not scroll the list out from under the menu.
    parent?.requestDisallowInterceptTouchEvent(true)
    return true
  }

  override fun bind(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    listOrientation: String,
    itemIndex: Int?,
    selected: Boolean,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
    useSourceScale: Boolean,
  ) {
    val iconUpdate = NativeListIconUpdate(this)
    try {

    val previous = renderedItem
    val update = update(previous, item)
    val signature =
      nativeListCanonical(
        JSONObject()
          .put("fonts", fonts.generation)
          .put("theme", theme)
          .put("layout", layout)
          .put("orientation", listOrientation)
          .put("sourceScale", useSourceScale)
          .put("listStyle", listStyle)
      )
    sourceScale = usesSourceScale(item, useSourceScale)
    val signatureChanged = signature != inputSignature
    val updatedContentInPlace = update == NativeListRendererUpdate.CONTENT &&
      !signatureChanged && previous != null && bindContentUpdate(previous, item, theme)
    if (!updatedContentInPlace &&
      (update != NativeListRendererUpdate.UNCHANGED || signatureChanged)
    ) {
      if (previous != null) onBindingInvalidated?.invoke(this, bindingEpoch)
      bindingEpoch++
      if (update == NativeListRendererUpdate.REPLACE) {
        recycleContent()
        touchPressed = false
        contextMenuOpen = false
      }
      bindContent(item, theme, layout, checkboxState)
      inputSignature = signature
    }
    renderedItem = item
    current = item
    tag = item
    this.theme = theme
    listLayout = layout
    this.itemIndex = itemIndex
    this.selected = selected
    explicitHeight = item.styledHeight?.let(::stylePx) ?: modelHeight(item, layout)
    val sizeDelta =
      when (item.json.optString("size")) {
        "small" -> -8
        "large" -> 12
        else -> 0
      }
    minimumHeight = if (explicitHeight == null) minimumContentHeight(item, layout, sizeDelta) else 0
    layoutParams =
      (layoutParams
          ?: android.view.ViewGroup.LayoutParams(
            LayoutParams.MATCH_PARENT,
            LayoutParams.WRAP_CONTENT,
          ))
        .apply {
          width =
            if (listOrientation == "horizontal") horizontalWidth(item)
            else LayoutParams.MATCH_PARENT
          height = LayoutParams.WRAP_CONTENT
        }
    contentDescription = accessibilityText(item)
    setTag(
      com.facebook.react.R.id.react_test_id,
      item.json.optString("testID").takeIf { it.isNotEmpty() },
    )
    isEnabled = !item.json.optBoolean("disabled")
    isClickable = item.isWholeRowInteractive
    isFocusable = isClickable
    isLongClickable = handlesLongClick(item) ||
      (onContextMenu != null && nativeListContextMenuActions(item).isNotEmpty())
    if (!isEnabled) touchPressed = false
    bindSelectionContent(item, checkboxState)
    appearance()
    requestLayout()

    } finally { iconUpdate.finish() }
  }

  override fun bindSelection(
    item: NativeListItem,
    theme: JSONObject?,
    layout: String,
    itemIndex: Int?,
    selected: Boolean,
    checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String,
  ) {
    if (current?.key != item.key) return
    current = item
    tag = item
    this.theme = theme
    this.selected = selected
    listLayout = layout
    this.itemIndex = itemIndex
    bindSelectionContent(item, checkboxState)
    appearance()
  }

  protected fun emitAction(
    key: String,
    view: View,
    source: String,
    slot: Int? = null,
    target: NativeSelectionTarget? = null,
    anchorInset: Int = 0,
  ) {
    val item = current ?: return
    // Legacy: row disabled/deprecated state only gates the controls that opted
    // into it (text accessories, checkboxes, footer actions, retry); icon menus,
    // leading actions, badges and close controls keep working.
    if (key.isNotEmpty())
      onAction?.invoke(
        item,
        key,
        target,
        NativeListActionOrigin(view, this, bindingEpoch, source, slot, anchorInset),
      )
  }

  protected open fun appearance() {
    val item = current ?: return
    val pressed = touchPressed || reorderActive || contextMenuOpen
    pressContent(pressed)
    val container = item.json.optJSONObject("style")?.optJSONObject("container") ?: JSONObject()
    val showSelected =
      showsSelection && selected && (listLayout != "sectioned" || item.json.optBoolean("selected"))
    val backgroundName =
      if (pressed && pressChangesBackground) pressedColorName
      else if (showSelected) "rowSelectedBackground" else "rowBackground"
    val backgroundFallback =
      if (pressed && pressChangesBackground) pressedColorFallback
      else if (showSelected) "#0000000F" else "#FFFFFF"
    var fill =
      if (!pressed && !showSelected) unselectedBackground(item, theme, listLayout, itemIndex)
      else color(theme?.optString(backgroundName, backgroundFallback) ?: backgroundFallback)
    if (!pressed || !pressChangesBackground) {
      if (item.json.has("backgroundColor"))
        fill = color(item.json.optString("backgroundColor"), fill)
      if (container.has("backgroundColor"))
        fill = color(container.optString("backgroundColor"), fill)
    }
    val position = backgroundGroupPosition(item, listLayout, itemIndex, showSelected)
    val radius =
      if (container.has("cornerRadius")) stylePx(container.optDouble("cornerRadius")).toFloat()
      else if (defaultCornerRadius > 0) dp(defaultCornerRadius).toFloat()
      else if (listStyle?.has("groupCornerRadius") == true)
        stylePx(listStyle!!.optDouble("groupCornerRadius")).toFloat()
      else dp(12).toFloat()
    val top =
      container.has("cornerRadius") ||
        defaultCornerRadius > 0 ||
        position in setOf("first", "single")
    val bottom =
      container.has("cornerRadius") ||
        defaultCornerRadius > 0 ||
        position in setOf("last", "single")
    // Legacy: the pressed fill is always a fully rounded 12dp "single" shape,
    // independent of the resting group position.
    val pressedShape =
      pressed && pressChangesBackground && !container.has("cornerRadius") && defaultCornerRadius <= 0
    val radii =
      if (pressedShape) FloatArray(8) { scaledDp(12f) }
      else FloatArray(8) { if (it < 4 && top || it >= 4 && bottom) radius else 0f }
    outlineProvider = ViewOutlineProvider.BACKGROUND
    clipToOutline = container.has("cornerRadius")
    background =
      GradientDrawable().apply {
        setColor(fill)
        cornerRadii = radii
      }
    foreground =
      if (container.has("borderWidth") || defaultBorderWidth > 0)
        GradientDrawable().apply {
          setColor(Color.TRANSPARENT)
          cornerRadii = radii
          setStroke(
            if (container.has("borderWidth")) stylePx(container.optDouble("borderWidth"))
            else dp(defaultBorderWidth),
            color(container.optString("borderColor"), defaultBorderColor(theme)),
          )
        }
      else groupBorderDrawable(item.json.optString("groupPosition"), radius, theme)
    alpha =
      container.optDouble("opacity", item.json.optDouble("opacity", 1.0)).toFloat() *
        if (isEnabled) 1f else 0.5f
    separator.color =
      color(
        listStyle
          ?.optJSONObject("separator")
          ?.optString("color", theme?.optString("separator", "#0000001F") ?: "#0000001F")
          ?: theme?.optString("separator", "#0000001F")
          ?: "#0000001F"
      )
    separator.strokeWidth = 1f
    invalidate()
  }

  override fun setReorderActive(active: Boolean) {
    reorderActive = active
    appearance()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    // Android's native measurement consumes the exact resolved text/image views.
    super.onMeasure(
      widthMeasureSpec,
      resolvedMeasureHeight(explicitHeight)?.let {
        MeasureSpec.makeMeasureSpec(it, MeasureSpec.EXACTLY)
      } ?: heightMeasureSpec,
    )
  }

  override fun dispatchDraw(canvas: Canvas) {
    super.dispatchDraw(canvas)
    current?.takeIf { it.json.optBoolean("separator") }?.let {
      val start =
        listStyle
          ?.optJSONObject("separator")
          ?.takeIf { it.has("inset") }
          ?.let { stylePx(it.optDouble("inset")) } ?: dp(defaultSeparatorInset)
      canvas.drawLine(start.toFloat(), height - 1f, width.toFloat(), height - 1f, separator)
    }
  }

  override fun onInitializeAccessibilityNodeInfo(
    info: android.view.accessibility.AccessibilityNodeInfo
  ) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.viewIdResourceName = getTag(com.facebook.react.R.id.react_test_id) as? String
  }

  override fun recycle() {
    if (current != null) onBindingInvalidated?.invoke(this, bindingEpoch)
    bindingEpoch++
    current = null
    renderedItem = null
    tag = null
    inputSignature = ""
    touchPressed = false
    contextMenuOpen = false
    reorderActive = false
    recycleContent()
  }

  override fun dispose() {
    recycle()
    disposeContent()
  }
}

/**
 * One card member's outline: both sides, plus the top on `first`/`single` and the bottom
 * on `last`/`single`. The stroke is inset by half its width so the row's outline clip
 * never cuts it.
 */
internal class NativeListGroupBorderDrawable(
  private val position: String,
  private val strokeWidth: Float,
  private val radius: Float,
  strokeColor: Int,
) : android.graphics.drawable.Drawable() {
  private val paint =
    Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      color = strokeColor
      this.strokeWidth = this@NativeListGroupBorderDrawable.strokeWidth
    }
  private val path = android.graphics.Path()

  override fun draw(canvas: Canvas) {
    val b = bounds
    val h = strokeWidth / 2
    val left = b.left + h
    val right = b.right - h
    val top = b.top + h
    val bottom = b.bottom - h
    val r = maxOf(0f, minOf(radius - h, (right - left) / 2, (bottom - top) / 2))
    path.reset()
    when (position) {
      "single" ->
        path.addRoundRect(
          android.graphics.RectF(left, top, right, bottom), r, r,
          android.graphics.Path.Direction.CW,
        )
      "first" -> {
        path.moveTo(left, b.bottom.toFloat())
        path.lineTo(left, top + r)
        path.arcTo(android.graphics.RectF(left, top, left + 2 * r, top + 2 * r), 180f, 90f)
        path.lineTo(right - r, top)
        path.arcTo(android.graphics.RectF(right - 2 * r, top, right, top + 2 * r), 270f, 90f)
        path.lineTo(right, b.bottom.toFloat())
      }
      "last" -> {
        path.moveTo(left, b.top.toFloat())
        path.lineTo(left, bottom - r)
        path.arcTo(android.graphics.RectF(left, bottom - 2 * r, left + 2 * r, bottom), 180f, -90f)
        path.lineTo(right - r, bottom)
        path.arcTo(android.graphics.RectF(right - 2 * r, bottom - 2 * r, right, bottom), 90f, -90f)
        path.lineTo(right, b.top.toFloat())
      }
      else -> {
        path.moveTo(left, b.top.toFloat())
        path.lineTo(left, b.bottom.toFloat())
        path.moveTo(right, b.top.toFloat())
        path.lineTo(right, b.bottom.toFloat())
      }
    }
    canvas.drawPath(path, paint)
  }

  override fun setAlpha(alpha: Int) {
    paint.alpha = alpha
  }

  override fun setColorFilter(colorFilter: android.graphics.ColorFilter?) {
    paint.colorFilter = colorFilter
  }

  @Deprecated("Deprecated in Java")
  override fun getOpacity() = android.graphics.PixelFormat.TRANSLUCENT
}
