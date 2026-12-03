package com.margelo.nitro.nativelist

import android.app.Activity
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup.MarginLayoutParams
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.uimanager.DisplayMetricsHolder
import com.facebook.react.uimanager.ThemedReactContext
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeListIdentityTrailingLayoutTest {
  private val controller = Robolectric.buildActivity(Activity::class.java)
  private lateinit var row: NativeListIdentityRowView
  private val value = JSONObject().put("kind", "value").put("text", "1234.56 USD")
  private val icon = JSONObject("""{"kind":"icon","name":"PencilOutline","actionKey":"rename"}""")
  private val checkbox = JSONObject("""{"kind":"checkbox","state":"unchecked"}""")

  @Before
  fun setUp() {
    val activity = controller.setup().visible().get()
    DisplayMetricsHolder.initDisplayMetricsIfNotInitialized(activity)
    val context = ThemedReactContext(BridgeReactContext(activity.application), activity, "test", 1)
    row = NativeListIdentityRowView(context, NativeListFonts())
    activity.setContentView(FrameLayout(activity).apply { addView(row) })
  }

  @After
  fun tearDown() {
    row.dispose()
    controller.pause().stop().destroy()
  }

  @Test
  fun networkSelectorMeasuresTitleAgainstTheResolvedStackWidth() {
    val accessories = listOf(value, checkbox)
    fun measure(direction: String, gap: Int? = null): Pair<Int, Int> {
      val stack = bind(accessories, direction, gap, presentation = "networkSelector")
      val leading = row.getChildAt(0)
      val main = row.getChildAt(1)
      val expectedWidth = row.width - row.paddingLeft - row.paddingRight -
        leading.measuredWidth - (leading.layoutParams as MarginLayoutParams).marginEnd -
        stack.measuredWidth - (main.layoutParams as MarginLayoutParams).marginEnd
      assertEquals(expectedWidth, main.measuredWidth)
      return main.measuredWidth to stack.measuredWidth
    }

    val (horizontalTitle, horizontalStack) = measure("horizontal")
    val (verticalTitle, verticalStack) = measure("vertical")
    assertTrue(verticalStack < horizontalStack)
    assertEquals(horizontalStack - verticalStack, verticalTitle - horizontalTitle)
    val (widerGapTitle, widerGapStack) = measure("horizontal", gap = 28)
    assertTrue(widerGapStack > horizontalStack)
    assertEquals(widerGapStack - horizontalStack, horizontalTitle - widerGapTitle)
    assertEquals(LinearLayout.HORIZONTAL, bind(accessories, presentation = "networkSelector").orientation)
  }

  @Test
  fun mixedControlsFollowDescriptorOrderAndRestoreLegacyOrderOnRebind() {
    val accessories = listOf(icon, value)
    val horizontal = visibleControls(bind(accessories, "horizontal"))
    assertTrue(horizontal[0] is OneKeyIconView)
    assertTrue(horizontal[0].right <= horizontal[1].left)

    val vertical = visibleControls(bind(accessories, "vertical", gap = 6))
    assertEquals(horizontal, vertical)
    assertEquals(6, vertical[1].top - vertical[0].bottom)

    val legacy = visibleControls(bind(accessories))
    assertEquals(horizontal.reversed(), legacy)
    assertTrue(legacy[0].bottom <= legacy[1].top)
  }

  @Test
  fun checkboxAndItsLoadingIndicatorKeepTheirSlotBeforeAnActionIcon() {
    val stack = bind(listOf(checkbox, icon), "horizontal")
    val controls = visibleControls(stack)
    assertTrue(controls[0] is OneKeyCheckboxView)
    assertTrue(controls[0].right <= controls[1].left)
    var action: Pair<String, Int?>? = null
    stack.onAction = { key, _, slot, _ -> action = key to slot }
    controls[1].performClick()
    assertEquals("rename" to 1, action)

    val loading = visibleControls(
      bind(listOf(JSONObject(checkbox.toString()).put("loading", true), icon), "horizontal")
    )
    assertTrue(loading[0] is ProgressBar)
    assertSame(controls[1], loading[1])
    assertTrue(loading[0].right <= loading[1].left)
  }

  @Test
  fun tapsNearAdjacentGlyphEdgesTriggerOnlyTheIntendedAction() {
    val rename = JSONObject(icon.toString()).put("buttonStyle", "tertiary")
    val remove = JSONObject("""
      {"kind":"icon","name":"DeleteOutline","actionKey":"remove","buttonStyle":"tertiary"}
    """)
    val accessories = listOf(rename, remove)

    for (gap in listOf(null, 0, 24)) {
      val stack = bind(accessories, "horizontal", gap)
      val (first, second) = visibleControls(stack)
      val actions = mutableListOf<Pair<String, Int?>>()
      val anchorInsets = mutableListOf<Int>()
      row.onAction = { _, key, _, origin ->
        actions.add(key to origin?.slot)
        anchorInsets.add(requireNotNull(origin).anchorInsetPixels)
      }
      val inset = (first.width - NativeListScale.dp(row.resources, 24)) / 2f

      tap(row, stack.left + first.right - inset - 1, stack.top + (first.top + first.bottom) / 2f)
      assertEquals("Gap $gap, first glyph", listOf("rename" to 0), actions)
      tap(row, stack.left + second.left + inset + 1, stack.top + (second.top + second.bottom) / 2f)
      assertEquals("Gap $gap, second glyph", listOf("rename" to 0, "remove" to 1), actions)
      assertEquals("Gap $gap, glyph anchor insets", listOf(inset.toInt(), inset.toInt()), anchorInsets)
      assertTrue(first.right <= second.left)
    }

    val legacy = bind(accessories)
    val (first, second) = visibleControls(legacy)
    assertEquals(LinearLayout.VERTICAL, legacy.orientation)
    assertTrue(first.bottom <= second.top)
    val legacyPair = bind(listOf(rename, JSONObject().put("kind", "drag")))
    val (edit, drag) = visibleControls(legacyPair)
    assertEquals(LinearLayout.HORIZONTAL, legacyPair.orientation)
    assertEquals(NativeListScale.dp(row.resources, 24) - 2 * NativeListScale.dp(row.resources, 7),
      drag.left - edit.right)
  }

  private fun tap(target: View, x: Float, y: Float) {
    val down = SystemClock.uptimeMillis()
    for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
      val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
      try {
        assertTrue(target.dispatchTouchEvent(event))
      } finally {
        event.recycle()
      }
    }
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun bind(
    trailing: List<JSONObject>,
    direction: String? = null,
    gap: Int? = null,
    presentation: String? = null,
  ): NativeListAccessoryStack {
    val item = JSONObject("""
      {"key":"network","type":"identity","height":100,
       "title":"A network with a long title near the truncation boundary",
       "leading":{"kind":"network","fallbackText":"ET"}}
    """).put("trailing", JSONArray(trailing)).put("presentation", presentation)
    if (direction != null) {
      item.put("style", JSONObject().put("trailingDirection", direction).put("trailingGap", gap))
    }
    row.bind(NativeListItem.parse(item), null, "linear", "vertical", 0, false,
      { _, _, fallback -> fallback }, useSourceScale = false)
    row.measure(
      View.MeasureSpec.makeMeasureSpec(386, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
    )
    row.layout(0, 0, row.measuredWidth, row.measuredHeight)
    return (0 until row.childCount).map(row::getChildAt).filterIsInstance<NativeListAccessoryStack>().single()
  }

  private fun visibleControls(stack: NativeListAccessoryStack): List<View> =
    (0 until stack.childCount).map(stack::getChildAt).filter { it.visibility == View.VISIBLE }
}
