package com.margelo.nitro.nativelist

import android.app.Activity
import android.content.Intent
import android.test.InstrumentationTestCase
import android.view.View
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

  private fun snapshot(keys: List<String>, sequence: Long): String {
    val rows = JSONArray()
    keys.forEach { key ->
      rows.put(JSONObject().put("key", key).put("type", "action").put("title", "Old")
        .put("actionKey", "open"))
    }
    return JSONObject().put("schemaVersion", 1).put("generation", 1).put("sequence", sequence)
      .put("layout", JSONObject().put("kind", "linear")).put("rows", rows).toString()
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
