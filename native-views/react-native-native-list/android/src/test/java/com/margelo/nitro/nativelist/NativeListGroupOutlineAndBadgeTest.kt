package com.margelo.nitro.nativelist

import android.app.Activity
import android.view.View
import android.widget.TextView
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.uimanager.ThemedReactContext
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeListGroupOutlineAndBadgeTest {
  private val activity = Robolectric.buildActivity(Activity::class.java).get()
  private val context = ThemedReactContext(BridgeReactContext(activity.application), activity, "test", 1)
  private val fonts = NativeListFonts()
  private val checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String =
    { _, _, fallback -> fallback }

  @Test
  fun outlineUsesGroupMembershipEvenWhenTheBackgroundOverridesItsShape() {
    val style = JSONObject().put("groupBorderWidth", 4)
    val dataRow = NativeListDataRowView(context, fonts).apply { listStyle = style }
    val grouped = item(
      """{"key":"asset","type":"dataRow","groupId":"card","groupPosition":"first",
         "columns":[{"key":"asset","text":"BTC"}]}"""
    )
    dataRow.bind(grouped, null, "table", "vertical", 0, false, checkboxState, false)
    assertNotNull(dataRow.foreground)

    val identity = NativeListIdentityRowView(context, fonts).apply { listStyle = style }
    val ungrouped = item(
      """{"key":"account","type":"identity","presentation":"accountSelector",
         "title":"Account","height":48}"""
    )
    identity.bind(ungrouped, null, "linear", "vertical", 0, false, checkboxState, false)
    assertNull(identity.foreground)
  }

  @Test
  fun actionRowRetainsBothBadgesThroughCheckboxSelectionUpdates() {
    val row = NativeListActionRowView(context, fonts)
    val action = item(
      """{"key":"action","type":"action","title":"Select","actionKey":"open",
         "checkbox":{"kind":"checkbox","state":"unchecked"},
         "trailing":[{"kind":"badge","text":"New"},{"kind":"badge","text":"Local"}]}"""
    )
    row.bind(action, null, "linear", "vertical", 0, false, checkboxState, false)
    val stack = (0 until row.childCount)
      .map(row::getChildAt)
      .filterIsInstance<NativeListAccessoryStack>()
      .single()
    val controls = (0 until stack.childCount).map(stack::getChildAt)
    val badges = controls.filterIsInstance<TextView>().filter { it.visibility == View.VISIBLE }
    assertEquals(listOf("New", "Local"), badges.map { it.text.toString() })
    badges.forEach { assertFalse(it.isClickable) }
    val checkbox = controls.filterIsInstance<OneKeyCheckboxView>().single()
    assertEquals(View.VISIBLE, checkbox.visibility)
    row.bindSelection(action, null, "linear", 0, true) { _, _, _ -> "checked" }
    assertEquals("CheckboxCheckedCustom", checkbox.iconName)
    assertEquals(listOf(View.VISIBLE, View.VISIBLE), badges.map { it.visibility })
  }

  private fun item(json: String) = NativeListItem.parse(JSONObject(json))
}
