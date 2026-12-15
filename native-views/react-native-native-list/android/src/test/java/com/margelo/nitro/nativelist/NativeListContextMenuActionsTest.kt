package com.margelo.nitro.nativelist

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// org.json needs the Robolectric runtime; the android.jar stubs throw.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeListContextMenuActionsTest {
  private fun action(key: String, title: String = "Title $key") =
    JSONObject().put("actionKey", key).put("title", title)

  private fun market(actions: List<JSONObject>?, extra: JSONObject.() -> Unit = {}) =
    NativeListItem.parse(
      JSONObject()
        .put("key", "market-btc")
        .put("type", "market")
        .put("variant", "token")
        .put("title", "BTC")
        .put("price", "$1")
        .put("change", JSONObject().put("text", "+1%").put("tone", "positive"))
        .put("longPressActionKey", "legacy-menu")
        .apply { actions?.let { put("contextMenu", JSONObject().put("actions", JSONArray(it))) } }
        .apply(extra)
    )

  private fun keys(item: NativeListItem) =
    nativeListContextMenuActions(item).map { it.getString("actionKey") }

  @Test
  fun keepsValidUniqueEntriesInOrderUpToTheLimit() {
    val entries = listOf(
      action("move").put("icon", "AlignTopOutline"),
      action("", "No key"),
      action("blank", " "),
      action("move", "Duplicate"),
      JSONObject().put("title", "Missing key"),
      action("remove").put("destructive", true),
    ) + (0 until 10).map { action("extra$it") }

    assertEquals(
      listOf("move", "remove") + (0 until 6).map { "extra$it" },
      keys(market(entries)),
    )
  }

  @Test
  fun onlyEnabledContentRowsPresentTheMenu() {
    val entries = listOf(action("remove"))
    assertEquals(emptyList<String>(), keys(market(null)))
    assertEquals(emptyList<String>(), keys(market(emptyList())))
    assertEquals(emptyList<String>(), keys(market(entries) { put("disabled", true) }))
    assertEquals(emptyList<String>(), keys(market(entries) { put("pressDisabled", true) }))
    val contentTypes = listOf(
      "identity", "rail", "activity", "message", "dataRow", "mediaTile", "metricCard", "market",
    )
    contentTypes.forEach { type ->
      assertEquals(type, listOf("remove"), keys(market(entries) { put("type", type) }))
    }
    listOf("sectionHeader", "action", "buttonGroup", "walletGroup").forEach { type ->
      assertEquals(type, emptyList<String>(), keys(market(entries) { put("type", type) }))
    }
  }
}
