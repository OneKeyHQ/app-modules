package com.margelo.nitro.nativelist

import android.app.Activity
import android.graphics.Rect
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.uimanager.ThemedReactContext
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeListContextMenuPresentationTest {
  private val controller = Robolectric.buildActivity(Activity::class.java)
  private lateinit var root: FrameLayout
  private lateinit var row: NativeListIdentityRowView
  private val actions = mutableListOf<String>()
  private val menus = mutableListOf<String>()
  private var menuOpens = true

  @Before
  fun setUp() {
    val activity = controller.setup().visible().get()
    val context = ThemedReactContext(BridgeReactContext(activity.application), activity, "test", 1)
    row = NativeListIdentityRowView(context, NativeListFonts())
    row.onAction = { _, actionKey, _, _ -> actions += actionKey }
    root = FrameLayout(activity).apply { addView(row) }
    activity.setContentView(root)
  }

  @After
  fun tearDown() {
    row.dispose()
    controller.pause().stop().destroy()
  }

  @Test
  fun aWiredRowOpensItsMenuInsteadOfItsLongPressAction() {
    wire()
    bind(menu = true, longPressActionKey = "legacy")
    assertTrue(row.isLongClickable)
    assertTrue(row.performLongClick())
    assertEquals(listOf("account"), menus)
    assertEquals(emptyList<String>(), actions)
  }

  @Test
  fun aRowWithoutTheListHookPresentsNoMenu() {
    bind(menu = true)
    assertFalse(row.isLongClickable)
    assertFalse(row.performLongClick())

    // A wallet group member keeps its own long press, whatever menu its data carries.
    bind(menu = true, longPressActionKey = "legacy")
    assertTrue(row.isLongClickable)
    assertTrue(row.performLongClick())
    assertEquals(listOf("legacy"), actions)
    assertEquals(emptyList<String>(), menus)
  }

  @Test
  fun theLongPressActionStaysForRowsWithoutAMenuOrWhenTheListDeclinesIt() {
    wire()
    bind(menu = false)
    assertFalse(row.isLongClickable)
    bind(menu = false, longPressActionKey = "legacy")
    assertTrue(row.performLongClick())
    assertEquals(listOf("legacy"), actions)

    menuOpens = false
    bind(menu = true, longPressActionKey = "legacy")
    assertTrue(row.performLongClick())
    assertEquals(listOf("legacy", "legacy"), actions)
  }

  @Test
  fun aDisabledRowPresentsNoMenu() {
    wire()
    bind(menu = true) { put("disabled", true) }
    assertFalse(row.isLongClickable)
    assertFalse(row.performLongClick())
    assertEquals(emptyList<String>(), menus)
  }

  @Test
  @Config(sdk = [34], qualifiers = "w640dp-h320dp-land-mdpi")
  fun aLongMenuStaysInsideAShortWindow() {
    val entries = (0 until NATIVE_LIST_MAX_CONTEXT_MENU_ACTIONS).map { entry("action$it") }
    val card = showPopup(entries)
    val visible = Rect().also(root::getWindowVisibleDisplayFrame)
    assertEquals(visible.height() - 24, card.layoutParams.height)
    val content = card.getChildAt(0)
    assertTrue(content.measuredHeight > card.layoutParams.height)
  }

  @Test
  @Config(sdk = [34], qualifiers = "w360dp-h640dp-mdpi")
  fun aShortMenuKeepsItsOwnHeight() {
    val card = showPopup(listOf(entry("a"), entry("b")))
    assertEquals(card.getChildAt(0).measuredHeight, card.layoutParams.height)
    assertEquals(2 * 48 + 16, card.layoutParams.height)
  }

  @Test
  fun aChoiceRunsOnceTheMenuLeaves() {
    val chosen = mutableListOf<String>()
    val popup = popup(listOf(entry("remove")), chosen)
    choose(popup, 0)
    popup.dismiss(animated = false)
    assertEquals(listOf("remove"), chosen)
    popup.dismiss(animated = false)
    assertEquals(listOf("remove"), chosen)
  }

  @Test
  fun anInvalidatedMenuDropsTheChoiceThatWaitsForItToLeave() {
    val chosen = mutableListOf<String>()
    val popup = popup(listOf(entry("remove")), chosen)
    choose(popup, 0)
    popup.cancel()
    assertFalse(popup.isShowing)
    assertEquals(emptyList<String>(), chosen)
  }

  private fun entry(key: String) = JSONObject().put("actionKey", key).put("title", "Title $key")

  private fun popup(entries: List<JSONObject>, chosen: MutableList<String> = mutableListOf()) =
    NativeListContextMenuPopup(root, null, NativeListFonts(), entries, { chosen += it }, {})
      .also {
        it.show(Rect(0, 100, root.width, 172), 100f)
        assertTrue(it.isShowing)
      }

  private fun card(): ViewGroup {
    val window = shadowOf(RuntimeEnvironment.getApplication()).latestPopupWindow
    return (window.contentView as ViewGroup).getChildAt(0) as ViewGroup
  }

  private fun choose(popup: NativeListContextMenuPopup, index: Int) {
    assertTrue(popup.isShowing)
    (card().getChildAt(0) as ViewGroup).getChildAt(index).performClick()
  }

  private fun showPopup(entries: List<JSONObject>): ViewGroup {
    popup(entries)
    return card()
  }

  private fun wire() {
    row.onContextMenu = { item, _, _ -> if (menuOpens) menus.add(item.key) else false }
  }

  private fun bind(
    menu: Boolean,
    longPressActionKey: String? = null,
    extra: JSONObject.() -> Unit = {},
  ) {
    val data = JSONObject()
      .put("key", "account")
      .put("type", "identity")
      .put("title", "Account")
      .put("leading", JSONObject().put("kind", "icon").put("name", "Circle"))
      .apply {
        if (menu) {
          put("contextMenu", JSONObject().put("actions", JSONArray().put(entry("remove"))))
        }
        longPressActionKey?.let { put("longPressActionKey", it) }
      }
      .apply(extra)
    row.bind(
      NativeListItem.parse(data), null, "linear", "vertical", 0, false,
      { _, _, fallback -> fallback }, false,
    )
    val exactly = View.MeasureSpec.makeMeasureSpec(360, View.MeasureSpec.EXACTLY)
    row.measure(exactly, View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
    row.layout(0, 0, row.measuredWidth, row.measuredHeight)
  }
}
