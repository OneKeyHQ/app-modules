package com.margelo.nitro.nativelist

import android.app.Activity
import android.content.Intent
import android.os.SystemClock
import android.test.InstrumentationTestCase
import android.view.View
import androidx.recyclerview.widget.RecyclerView
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.soloader.SoLoader
import com.margelo.nitro.nativelogger.OneKeyLog
import org.json.JSONArray
import org.json.JSONObject

/** A real NativeListView driven through its production snapshot and patch entry points. */
@Suppress("DEPRECATION")
class NativeListPatchDeliveryOrderTest : InstrumentationTestCase() {
  private lateinit var activity: Activity
  private lateinit var list: NativeListView

  override fun setUp() {
    super.setUp()
    activity = instrumentation.startActivitySync(
      Intent(instrumentation.context, NativeListReorderTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
    onMain {
      SoLoader.init(activity, OpenSourceMergedSoMapping)
      OneKeyLog.init(activity)
      val context = ThemedReactContext(BridgeReactContext(activity), activity, "PatchOrderTest", 1)
      list = NativeListView(context)
      activity.setContentView(list)
    }
  }

  override fun tearDown() {
    onMain {
      activity.setContentView(View(activity))
      list.dispose()
      activity.finish()
    }
    super.tearDown()
  }

  fun testPatchThatArrivesAheadOfItsSnapshotIsAppliedAfterIt() {
    onMain {
      list.applySnapshot(snapshot(listOf("alpha", "beta"), sequence = 1))
      // The renderer mounts the reordered snapshot after this imperative batch.
      list.applyPatches(patch("beta", "New", plannedAgainst = 2))
      assertEquals("Old", title("beta"))
      list.applySnapshot(snapshot(listOf("beta", "alpha"), sequence = 2))
      assertEquals(listOf("beta", "alpha"), config().items.map { it.key })
      assertEquals("New", title("beta"))
      assertEquals("Old", title("alpha"))
      list.applyPatches(patch("alpha", "Later", plannedAgainst = 2))
      assertEquals("Later", title("alpha"))
    }
  }

  fun testHeldPatchLeavesTheSnapshotItsCommitWork() {
    // A Market list at its top keeps a new first row at the top when the
    // snapshot's adapter submission commits. A second submission for the held
    // batch would discard that commit and leave the new first row above the
    // viewport.
    val keys = (0 until 30).map { "market-$it" }
    onMain { list.applySnapshot(markets(keys, sequence = 1)) }
    awaitTopRow("market-0")
    onMain {
      list.applyPatches(quote("market-5", "$9", plannedAgainst = 2))
      list.applySnapshot(markets(listOf("market-5") + (keys - "market-5"), sequence = 2))
    }
    awaitTopRow("market-5")
    onMain { assertEquals("$9", config().items.first().json.getString("price")) }
  }

  fun testHeldPatchLeavesAStructuralTransitionToStart() {
    // Removing a middle row leaves a pending transition that the snapshot's
    // adapter commit starts. Nothing else starts it.
    onMain { list.applySnapshot(snapshot(listOf("alpha", "beta", "gamma"), sequence = 1)) }
    awaitTopRow("alpha")
    onMain {
      list.applyPatches(patch("gamma", "New", plannedAgainst = 2))
      list.applySnapshot(
        snapshot(listOf("alpha", "gamma"), sequence = 2, transitionId = "remove-beta"))
      assertNotNull(pendingStructuralTransition())
    }
    var pending: Any? = Unit
    repeat(60) {
      onMain { pending = pendingStructuralTransition() }
      if (pending == null) return@repeat
      SystemClock.sleep(50)
    }
    assertNull("The structural transition never started", pending)
    onMain { assertEquals("New", title("gamma")) }
  }

  private fun pendingStructuralTransition(): Any? =
    NativeListView::class.java.getDeclaredField("pendingStructuralTransition")
      .apply { isAccessible = true }.get(list)

  private fun markets(keys: List<String>, sequence: Long): String {
    val rows = JSONArray()
    keys.forEach { key ->
      rows.put(JSONObject().put("key", key).put("type", "market").put("variant", "token")
        .put("title", key).put("subtitle", "Market")
        .put("leading", JSONObject().put("kind", "icon").put("name", "coin"))
        .put("price", "$1").put("change", JSONObject().put("text", "+1%").put("tone", "positive")))
    }
    return JSONObject().put("schemaVersion", 1).put("generation", 1).put("sequence", sequence)
      .put("layout", JSONObject().put("kind", "linear")).put("rows", rows).toString()
  }

  private fun quote(key: String, price: String, plannedAgainst: Long): String =
    JSONArray().put(JSONObject().put("snapshotSequence", plannedAgainst).put("key", key)
      .put("type", "market").put("changes", JSONObject().put("price", price))).toString()

  /** The key of the topmost row that is at least partly inside the list. */
  private fun topRowKey(): String? {
    val field = NativeListView::class.java.getDeclaredField("recyclerView").apply { isAccessible = true }
    val recycler = field.get(list) as RecyclerView
    if (recycler.isLayoutRequested || recycler.hasPendingAdapterUpdates()) return null
    var top: Pair<Int, String>? = null
    for (index in 0 until recycler.childCount) {
      val child = recycler.getChildAt(index)
      val holder = recycler.getChildViewHolder(child) as? NativeListViewHolder ?: continue
      val key = (holder.rowView.tag as? NativeListItem)?.key ?: continue
      if (child.bottom <= recycler.paddingTop) continue
      if (top == null || child.top < top.first) top = child.top to key
    }
    return top?.second
  }

  private fun awaitTopRow(key: String) {
    var seen: String? = null
    repeat(60) {
      onMain { seen = topRowKey() }
      if (seen == key) return
      SystemClock.sleep(50)
    }
    fail("Expected $key as the top row but the list shows $seen")
  }

  private fun snapshot(keys: List<String>, sequence: Long, transitionId: String? = null): String {
    val rows = JSONArray()
    keys.forEach { key ->
      rows.put(JSONObject().put("key", key).put("type", "action").put("title", "Old")
        .put("actionKey", "open"))
    }
    val root = JSONObject().put("schemaVersion", 1).put("generation", 1).put("sequence", sequence)
      .put("layout", JSONObject().put("kind", "linear")).put("rows", rows)
    if (transitionId != null) {
      root.put("structuralTransition", JSONObject().put("id", transitionId).put("durationMs", 120))
    }
    return root.toString()
  }

  private fun patch(key: String, title: String, plannedAgainst: Long): String =
    JSONArray().put(JSONObject().put("snapshotSequence", plannedAgainst).put("key", key)
      .put("type", "action").put("changes", JSONObject().put("title", title))).toString()

  private fun config(): NativeListConfig {
    val field = NativeListView::class.java.getDeclaredField("config").apply { isAccessible = true }
    return field.get(list) as NativeListConfig
  }

  private fun title(key: String): String =
    config().items.first { it.key == key }.json.getString("title")

  private fun onMain(block: () -> Unit) {
    var failure: Throwable? = null
    instrumentation.runOnMainSync {
      try { block() } catch (error: Throwable) { failure = error }
    }
    failure?.let { throw it }
  }
}
