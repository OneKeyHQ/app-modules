package com.margelo.nitro.nativelist

import android.app.Activity
import android.graphics.Typeface
import android.text.Spanned
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.uimanager.ThemedReactContext
import java.util.TimeZone
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NativeListLiveTableTest {
  private val start = 1_710_000_000_000L
  private val column = JSONObject("""{"key":"a","text":"A","secondaryText":"fallback",
    "secondaryTextStyle":{"fontSize":13,"lineHeight":19},
    "relativeTime":{"timestampMs":$start,"line":"secondary","units":["s","m","h","d","mo","y"]}}""")

  @Test fun roundsDownOnBothSidesAndAdjustsForDaylightSaving() {
    val time = requireNotNull(NativeListRelativeTime.from(column))
    val utc = TimeZone.getTimeZone("UTC")
    for ((seconds, expected) in listOf(0 to "0s", 59 to "59s", 60 to "1m", 3599 to "59m",
      3600 to "1h", 86399 to "23h", 86400 to "1d", 30 * 86400 to "1mo",
      359 * 86400 to "11mo", 360 * 86400 to "1y", 730 * 86400 to "2y")) {
      val delta = seconds * 1000L + 999
      assertEquals(expected, time.text(start + delta, utc))
      assertEquals(expected, time.text(start - delta, utc))
    }
    assertEquals("2d", time.text(start + 47 * 3600_000, TimeZone.getTimeZone("America/Los_Angeles")))
    val descriptor = column.getJSONObject("relativeTime")
    descriptor.put("timestampMs", 1.5)
    assertNull(NativeListRelativeTime.from(column))
    descriptor.put("timestampMs", start).put("line", "primary")
    descriptor.getJSONArray("units").put(0, "秒")
    assertEquals("2秒", NativeListRelativeTime.from(column)?.text(start + 2000))
    descriptor.getJSONArray("units").put(0, "")
    assertNull(NativeListRelativeTime.from(column))
  }

  @Test fun tickPreservesLineHeightSiblingSpansAndActionsAndStopsAfterReuse() {
    val activity = Robolectric.buildActivity(Activity::class.java).get()
    val context = ThemedReactContext(BridgeReactContext(activity.application), activity, "test", 1)
    val row = NativeListBoundedTableView(context, NativeListFonts())
    fun bind() {
      val item = NativeListItem.parse(JSONObject("""{"type":"dataRow","key":"one","height":60,"columns":[],
        "tableColumns":[$column,{"key":"b","text":"0.0001",
          "textSegments":[{"text":"0.0"},{"text":"3","style":"subscript"},{"text":"1"}]},
          {"key":"c","text":"C"},{"key":"d","text":"D"},{"key":"e","text":"E"},{"key":"f","text":"F"},
          {"key":"g","text":"G","textStyle":{"monospace":true},"actions":[{"name":"Copy3Outline","actionKey":"copy","accessibilityLabel":"Copy"},
            {"name":"OpenOutline","actionKey":"open","accessibilityLabel":"Open"}]}]}"""))
      row.bind(item, null, "linear", "vertical", 0, false, { _, _, fallback -> fallback }, false)
    }
    bind()
    assertEquals(7, row.childCount)
    val last = row.getChildAt(6) as NativeListBoundedTableView.Cell
    assertEquals(Typeface.MONOSPACE, last.labels.timeLabel("text").typeface)
    val label = (row.getChildAt(0) as NativeListBoundedTableView.Cell).labels.timeLabel("secondaryText")
    row.updateRelativeTime(start + 61_000)
    assertEquals("1m", label.text.toString())
    assertEquals(13f * context.resources.displayMetrics.density, label.textSize, 0.01f)
    assertTrue((label.text as Spanned).getSpans(0, 2, NativeListLineHeightSpan::class.java).isNotEmpty())
    assertEquals("A, 1m, 0.0001, C, D, E, F, G", row.contentDescription)
    assertTrue(last === row.getChildAt(6))
    column.remove("relativeTime")
    column.remove("secondaryTextStyle")
    bind()
    row.updateRelativeTime(start + 121_000)
    assertEquals("fallback", label.text.toString())
    row.recycle()
    row.dispose()
  }
}
