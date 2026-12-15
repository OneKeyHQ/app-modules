package com.margelo.nitro.nativelist

import android.app.Activity
import android.graphics.Color
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.uimanager.ThemedReactContext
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
class NativeListMarketLayoutAndBadgeTest {
  private val activity = Robolectric.buildActivity(Activity::class.java).get()
  private val context = ThemedReactContext(BridgeReactContext(activity.application), activity, "test", 1)
  private val fonts = NativeListFonts()
  private val checkboxState: (NativeListItem, NativeSelectionTarget?, String) -> String =
    { _, _, fallback -> fallback }

  @Test
  fun namedIconBadgeUsesIconNameTintSizeAndNoRoundedBackground() {
    val row = NativeListMarketRowView(context, fonts)
    val stock = item(
      """{
        "key":"stock-vtv","type":"market","variant":"stock","height":72,
        "leading":{"kind":"token","fallbackIcon":{"name":"CryptoCoinOutline"}},
        "title":"Vanguard Morningstar Value ETF",
        "subtitle":"VTV",
        "price":"$175.42",
        "change":{"text":"-2.51%","tone":"negative"},
        "badges":[{
          "key":"always-open",
          "iconName":"Clock247Outline",
          "tintColor":"#218358",
          "iconSize":16,
          "accessibilityLabel":"24/7"
        }],
        "style":{"horizontalPadding":20,"leadingGap":14,"contentTrailingGap":8,"trailingGap":8}
      }"""
    )
    row.bind(stock, null, "linear", "vertical", 0, false, checkboxState, false)

    val mainColumn = row.getChildAt(1) as LinearLayout
    val titleLine = mainColumn.getChildAt(0) as PackedTitleLineLayout
    val badgeView = titleLine.getChildAt(1) as LinearLayout
    val glyph = badgeView.getChildAt(0) as OneKeyIconView

    assertEquals(View.VISIBLE, badgeView.visibility)
    assertNull(badgeView.background)
    assertEquals(View.VISIBLE, glyph.visibility)
    assertEquals("Clock247Outline", glyph.iconName)
    assertEquals(Color.parseColor("#218358"), glyph.tintColor)
    assertEquals(16, glyph.layoutParams.width)
    assertEquals(16, glyph.layoutParams.height)

    // Malformed iconSize falls back safely to 16dp instead of crashing on NaN.
    val malformed = item(
      """{
        "key":"stock-vtv-bad-size","type":"market","variant":"stock","height":72,
        "leading":{"kind":"token","fallbackIcon":{"name":"CryptoCoinOutline"}},
        "title":"Apple",
        "subtitle":"AAPL",
        "price":"$200.00",
        "change":{"text":"+1.00%","tone":"positive"},
        "badges":[{
          "key":"always-open",
          "iconName":"Clock247Outline",
          "iconSize":null
        }]
      }"""
    )
    row.bind(malformed, null, "linear", "vertical", 0, false, checkboxState, false)
    assertEquals(16, glyph.layoutParams.width)
    assertEquals(16, glyph.layoutParams.height)
  }

  @Test
  fun recyclingFromBadgedRowToUnbadgedStockResetsTitleMaxWidthAndPreservesPrice() {
    val row = NativeListMarketRowView(context, fonts)
    val badged = item(
      """{
        "key":"perp-btc","type":"market","variant":"perp","height":72,
        "leading":{"kind":"token","fallbackIcon":{"name":"CryptoCoinOutline"}},
        "title":"BTC",
        "subtitle":"$1.2B",
        "price":"$95,000",
        "change":{"text":"+3.10%","tone":"positive"},
        "badges":[{"key":"lev","text":"40x","tone":"info"}],
        "style":{"horizontalPadding":20,"leadingGap":14,"contentTrailingGap":8,"trailingGap":8}
      }"""
    )
    val widthSpec = View.MeasureSpec.makeMeasureSpec(375, View.MeasureSpec.EXACTLY)
    val heightSpec = View.MeasureSpec.makeMeasureSpec(72, View.MeasureSpec.EXACTLY)
    val shortStock = item(
      """{
        "key":"stock-aapl","type":"market","variant":"stock","height":72,
        "leading":{"kind":"token","fallbackIcon":{"name":"CryptoCoinOutline"}},
        "title":"Apple",
        "subtitle":"AAPL",
        "price":"$175.42",
        "change":{"text":"-2.51%","tone":"negative"},
        "style":{"horizontalPadding":20,"leadingGap":14,"contentTrailingGap":8,"trailingGap":8}
      }"""
    )
    row.bind(shortStock, null, "linear", "vertical", 0, false, checkboxState, false)
    row.measure(widthSpec, heightSpec)
    row.layout(0, 0, 375, 72)
    val shortPriceWidth = ((row.getChildAt(2) as LinearLayout).getChildAt(0) as TextView).measuredWidth
    assertTrue("short stock price must have positive width", shortPriceWidth > 0)

    row.bind(badged, null, "linear", "vertical", 0, false, checkboxState, false)
    row.measure(widthSpec, heightSpec)
    row.layout(0, 0, 375, 72)

    val unbadgedLongStock = item(
      """{
        "key":"stock-vtv","type":"market","variant":"stock","height":72,
        "leading":{"kind":"token","fallbackIcon":{"name":"CryptoCoinOutline"}},
        "title":"Vanguard Morningstar Value ETF Extremely Long Company Name",
        "subtitle":"VTV",
        "price":"$175.42",
        "change":{"text":"-2.51%","tone":"negative"},
        "style":{"horizontalPadding":20,"leadingGap":14,"contentTrailingGap":8,"trailingGap":8}
      }"""
    )
    row.bind(unbadgedLongStock, null, "linear", "vertical", 0, false, checkboxState, false)

    val mainColumn = row.getChildAt(1) as LinearLayout
    val trailingColumn = row.getChildAt(2) as LinearLayout
    val titleLine = mainColumn.getChildAt(0) as PackedTitleLineLayout
    val titleView = titleLine.getChildAt(0) as TextView
    assertEquals(Int.MAX_VALUE, titleView.maxWidth)

    row.measure(widthSpec, heightSpec)
    row.layout(0, 0, 375, 72)
    val priceView = trailingColumn.getChildAt(0) as TextView
    val changeView = trailingColumn.getChildAt(1) as TextView
    assertEquals(shortPriceWidth, priceView.measuredWidth)
    assertEquals(80, changeView.measuredWidth)
    assertEquals(1, titleLine.childCount)
    assertEquals(mainColumn.measuredWidth, titleView.measuredWidth)
  }

  private fun item(json: String) = NativeListItem.parse(JSONObject(json))
}
