package com.reactnativepagerview

import android.app.Activity
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.test.InstrumentationTestCase
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.views.view.ReactViewGroup
import com.facebook.soloader.SoLoader
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.roundToInt

class CollapsiblePagerHitTestActivity : Activity()

class CollapsiblePagerTabReservationTest : InstrumentationTestCase() {
  override fun setUp() {
    super.setUp()
    SoLoader.init(instrumentation.targetContext, OpenSourceMergedSoMapping)
  }

  fun testSegmentedNativeTabsTrackFractionalProgressAndReset() {
    val context = instrumentation.targetContext
    assertTrue(context.applicationInfo.flags and ApplicationInfo.FLAG_SUPPORTS_RTL != 0)
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    val density = context.resources.displayMetrics.density
    fun dp(value: Int) = (value * density).roundToInt()
    lateinit var tab: CollapsiblePagerNativeTabBarView
    lateinit var row: HorizontalScrollView
    lateinit var content: ViewGroup
    lateinit var track: View
    lateinit var thumb: View
    lateinit var buttons: List<TextView>
    fun layout(width: Int = 320, height: Int = 56) {
      tab.measure(View.MeasureSpec.makeMeasureSpec(dp(width), View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(dp(height), View.MeasureSpec.EXACTLY))
      tab.layout(0, 0, dp(width), dp(height))
    }
    try {
      instrumentation.runOnMainSync {
      tab = CollapsiblePagerNativeTabBarView(context)
      activity.setContentView(tab)
      val presses = mutableListOf<String>()
      tab.onItemPress = { _, key -> presses.add(key) }
      tab.updateItemsJSON("""[{"key":"recent","title":"Recents"},""" +
        """{"key":"account","title":"Accounts"},""" +
        """{"key":"book","title":"Address Book"}]""")
      tab.updateStyle(56.0, "segmented", 20.0, 12.0, 0.0, 14.0, null, 2.0, 0.0)
      tab.updateColors(Color.LTGRAY, Color.BLACK, Color.GRAY, Color.WHITE)
      layout()
      row = tab.getChildAt(0) as HorizontalScrollView
      content = row.getChildAt(0) as ViewGroup
      track = content.getChildAt(0)
      thumb = content.getChildAt(1)
      buttons = (0 until content.childCount).map(content::getChildAt).filterIsInstance<TextView>()
      assertEquals(3, buttons.size)
      assertEquals(dp(20), track.left)
      assertTrue(kotlin.math.abs(dp(32) - track.height) <= 1)
      assertEquals(0, row.scrollX)
      assertTrue(kotlin.math.abs(buttons[0].width - buttons[1].width) <= 1)
      tab.setProgress(0f)
      val firstX = thumb.left
      tab.setProgress(1f)
      val secondX = thumb.left
      tab.setProgress(0.25f)
      assertTrue(kotlin.math.abs(thumb.left - (firstX + (secondX - firstX) * 0.25f)) <= 1)
      tab.setProgress(0.5f)
      assertTrue(kotlin.math.abs(thumb.left - (firstX + secondX) / 2f) <= 1)
      tab.setProgress(0f)
      assertEquals(firstX, thumb.left)
      buttons[1].performClick()
      assertEquals(listOf("account"), presses)

      tab.layoutDirection = View.LAYOUT_DIRECTION_RTL
      }
      instrumentation.waitForIdleSync()
      instrumentation.runOnMainSync {
      layout()
      assertEquals(View.LAYOUT_DIRECTION_RTL, row.layoutDirection)
      val rtlFirst = buttons[0].layoutParams as android.widget.FrameLayout.LayoutParams
      val rtlSecond = buttons[1].layoutParams as android.widget.FrameLayout.LayoutParams
      assertTrue(rtlFirst.leftMargin > rtlSecond.leftMargin)
      val rtlGeometry = "rowDir=${row.layoutDirection} contentDir=${content.layoutDirection} " +
        buttons.mapIndexed { index, button ->
          val params = button.layoutParams as android.widget.FrameLayout.LayoutParams
          "$index:${button.left}-${button.right} margin=${params.leftMargin}/${params.rightMargin} gravity=${params.gravity}"
        }.joinToString(" ")
      assertTrue(rtlGeometry, buttons[0].left >= buttons[1].right)
      assertEquals(dp(20), track.left)
      tab.setProgress(0f)
      val rtlFirstX = thumb.left
      tab.setProgress(1f)
      val rtlSecondX = thumb.left
      assertTrue(rtlFirstX > rtlSecondX)
      tab.setProgress(0.5f)
      assertTrue(kotlin.math.abs(thumb.left - (rtlFirstX + rtlSecondX) / 2f) <= 1)
      tab.layoutDirection = View.LAYOUT_DIRECTION_LTR
      }
      instrumentation.waitForIdleSync()
      instrumentation.runOnMainSync {
      layout()
      assertTrue(buttons[0].right <= buttons[1].left)
      tab.updateItemsJSON("""[{"key":"recent","title":"Recents (8)"},""" +
        """{"key":"account","title":"Accounts"}]""")
      layout()
      val twoButtons = (0 until content.childCount).map(content::getChildAt).filterIsInstance<TextView>()
      assertEquals(2, twoButtons.size)
      assertTrue(kotlin.math.abs(twoButtons[0].width - track.width / 2) <= 1)
      layout(width = 30)
      assertEquals(dp(15), track.left)
      assertEquals(0, track.width)
      tab.updateStyle(56.0, "segmented", 20.0, 40.0, 0.0, 14.0, null, 2.0, 0.0)
      layout(width = 30)
      assertTrue(kotlin.math.abs(dp(28) - track.top) <= 1)
      assertEquals(0, track.height)
      assertEquals(View.GONE, thumb.visibility)
      tab.updateItemsJSON("[]")
      assertEquals(View.GONE, tab.visibility)
      tab.updateItemsJSON("""[{"key":"recent","title":"Recents"}]""")
      tab.updateStyle(44.0, "underline", 20.0, 0.0, 8.0, 16.0, null, 2.0, 0.0)
      layout(height = 44)
      assertEquals(View.GONE, track.visibility)
      assertEquals(dp(2), thumb.height)
      }
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
    }
  }

  fun testUnderlineTabsHonorItemMinWidthAndLabelOffset() {
    val context = instrumentation.targetContext
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    val density = context.resources.displayMetrics.density
    fun dp(value: Int) = (value * density).roundToInt()
    try {
      instrumentation.runOnMainSync {
        val tab = CollapsiblePagerNativeTabBarView(context)
        activity.setContentView(tab)
        fun layout() {
          tab.measure(View.MeasureSpec.makeMeasureSpec(dp(320), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(dp(28), View.MeasureSpec.EXACTLY))
          tab.layout(0, 0, dp(320), dp(28))
        }
        tab.updateItemsJSON("""[{"key":"chart","title":"Chart"},{"key":"info","title":"Info"}]""")
        tab.updateStyle(28.0, "underline", 20.0, 0.0, 24.0, 12.0, null, 2.0, 0.0)
        tab.updateColors(Color.TRANSPARENT, Color.BLACK, Color.GRAY, Color.BLACK)
        val row = tab.getChildAt(0) as HorizontalScrollView
        val content = row.getChildAt(0) as ViewGroup
        fun buttons() = (0 until content.childCount).map(content::getChildAt).filterIsInstance<TextView>()

        // Defaults: short labels sit in 44dp items and stay vertically centered.
        tab.updateConfigJSON("""{"itemPaddingHorizontal":0}""")
        layout()
        assertEquals(2, buttons().size)
        assertTrue(kotlin.math.abs(buttons()[1].width - dp(44)) <= 1)
        assertEquals(0, buttons()[1].paddingTop)
        assertEquals(0, buttons()[1].paddingBottom)

        // A zero minimum sizes each item to its label; the offset lifts only
        // the label through asymmetric padding.
        tab.updateConfigJSON("""{"itemPaddingHorizontal":0,"itemMinWidth":0,"labelOffsetY":-4}""")
        layout()
        val info = buttons()[1]
        val infoWidth = kotlin.math.ceil(info.paint.measureText("Info").toDouble()).toInt()
        assertTrue(infoWidth < dp(44))
        assertTrue("info width ${info.width} vs $infoWidth", kotlin.math.abs(info.width - infoWidth) <= 1)
        assertEquals(dp(28), info.height)
        assertEquals(0, info.paddingTop)
        assertEquals(dp(8), info.paddingBottom)

        // Invalid values fall back to the defaults.
        tab.updateConfigJSON("""{"itemPaddingHorizontal":0,"itemMinWidth":-1}""")
        layout()
        assertTrue(kotlin.math.abs(buttons()[1].width - dp(44)) <= 1)
        assertEquals(0, buttons()[1].paddingBottom)
      }
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
    }
  }

  fun testTabViewportToolbarHitAndResetInBothDirections() {
    val context = instrumentation.targetContext
    assertTrue(context.applicationInfo.flags and ApplicationInfo.FLAG_SUPPORTS_RTL != 0)
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    val toolbarPresses = AtomicInteger()
    val tabPresses = AtomicInteger()
    try {
      instrumentation.runOnMainSync {
      val density = context.resources.displayMetrics.density
      fun dp(value: Int) = (value * density).roundToInt()
      val width = dp(320)
      val height = dp(500)
      val reserved = dp(64)
      val tabHeight = dp(44)
      val host = CollapsiblePagerHost(context)
      activity.setContentView(host)
      assertTrue(host.isAttachedToWindow)
      val sticky = ReactViewGroup(context).apply { pointerEvents = PointerEvents.BOX_NONE }
      val fade = View(context).apply { setBackgroundColor(Color.RED) }
      val toolbar = View(context).apply {
        setBackgroundColor(Color.BLUE)
        isClickable = true
      }
      sticky.addView(fade)
      sticky.addView(toolbar)
      host.addReactChild(View(context), 0)
      host.addReactChild(sticky, 1)
      host.headerHeightPx = 0
      host.stickyHeaderHeightPx = tabHeight
      host.nativeTabBarBackgroundColor = Color.GREEN
      host.applyNativeHeaderStyle()
      host.updateNativeTabBarItems(
        """[{"key":"a","title":"Overview"},{"key":"b","title":"Ethereum"},""" +
          """{"key":"c","title":"BNB Chain"},{"key":"d","title":"Polygon"}]""",
      )
      val tab = (0 until host.childCount).map(host::getChildAt)
        .first { it.javaClass.simpleName == "CollapsiblePagerNativeTabBarView" } as ViewGroup
      val row = tab.getChildAt(0) as HorizontalScrollView
      toolbar.setOnClickListener { toolbarPresses.incrementAndGet() }
      host.onNativeTabPress = { _, _ -> tabPresses.incrementAndGet() }

      fun layout() {
        host.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        host.layout(0, 0, width, height)
      }
      fun tap(x: Int) {
        val time = android.os.SystemClock.uptimeMillis()
        val down = MotionEvent.obtain(time, time, MotionEvent.ACTION_DOWN,
          x.toFloat(), (tabHeight / 2).toFloat(), 0)
        val up = MotionEvent.obtain(time, time + 20, MotionEvent.ACTION_UP,
          x.toFloat(), (tabHeight / 2).toFloat(), 0)
        host.dispatchTouchEvent(down)
        host.dispatchTouchEvent(up)
        down.recycle()
        up.recycle()
      }
      fun colorAt(x: Int): Int {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        host.draw(Canvas(bitmap))
        val color = bitmap.getPixel(x, tabHeight / 2)
        bitmap.recycle()
        return color
      }

      host.nativeTabBarTrailingReservedWidth = 64.0
      layout()
      fade.layout(width - reserved - dp(20), 0, width - reserved, tabHeight)
      toolbar.layout(width - reserved, 0, width, tabHeight)
      assertEquals(width - reserved, tab.width)
      assertEquals(0, tab.left)
      assertEquals(width, sticky.width)
      assertEquals(Color.RED, colorAt(width - reserved - dp(10)))
      tap(width - dp(10))
      tap(dp(28))
      host.updateNativeTabProgress(3, 0f)
      val content = row.getChildAt(0) as ViewGroup
      val lastTab = (0 until content.childCount).map(content::getChildAt)
        .filterIsInstance<TextView>().last()
      assertTrue(lastTab.left >= row.scrollX - dp(1))
      assertTrue(lastTab.right <= row.scrollX + row.width + dp(1))

      host.setPagerLayoutDirection(View.LAYOUT_DIRECTION_RTL)
      host.nativeTabBarTrailingReservedWidth = 64.0
      layout()
      assertEquals(View.LAYOUT_DIRECTION_RTL, tab.layoutDirection)
      toolbar.layout(0, 0, reserved, tabHeight)
      fade.layout(reserved, 0, reserved + dp(20), tabHeight)
      assertEquals(reserved, tab.left)
      assertEquals(width, tab.right)
      assertEquals(Color.RED, colorAt(reserved + dp(10)))
      tap(dp(10))

      host.nativeTabBarTrailingReservedWidth = 500.0
      layout()
      assertEquals(0, tab.width)
      host.nativeTabBarTrailingReservedWidth = 0.0
      layout()
      assertEquals(0, tab.left)
      assertEquals(width, tab.width)
      assertTrue(host.indexOfChild(sticky) < host.indexOfChild(tab))
      }
      instrumentation.waitForIdleSync()
      assertEquals(2, toolbarPresses.get())
      assertEquals(1, tabPresses.get())
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
      instrumentation.waitForIdleSync()
    }
  }

  fun testScrollableRtlTabsSharePhysicalFramesWithTheIndicator() {
    val context = instrumentation.targetContext
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    try {
      runTestOnUiThread {
        fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
        val tab = CollapsiblePagerNativeTabBarView(context)
        activity.setContentView(tab)
        tab.updateItemsJSON(
          """[{"key":"chart","title":"Overview"},{"key":"trades","title":"Recent trades"},""" +
            """{"key":"holders","title":"Holders (1234)"},{"key":"info","title":"Information"}]""",
        )
        tab.updateConfigJSON(
          """{"controlled":true,"selectedKey":"chart","labelOffsetY":-1.25,""" +
            """"pageKeys":["chart","trades","holders","info"]}""",
        )
        tab.updateStyle(45.0, "underline", 20.0, 0.0, 2.0, 14.0, null, 1.5, 0.0)
        val row = tab.getChildAt(0) as HorizontalScrollView
        val content = row.getChildAt(0) as ViewGroup
        val buttons = (0 until content.childCount).map(content::getChildAt).filterIsInstance<TextView>()
        val indicator = content.getChildAt(1)
        fun layout(direction: Int, width: Int) {
          tab.layoutDirection = direction
          tab.measure(View.MeasureSpec.makeMeasureSpec(dp(width), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(dp(45), View.MeasureSpec.EXACTLY))
          tab.layout(0, 0, dp(width), dp(45))
        }
        fun assertVisible(index: Int) {
          val button = buttons[index]
          assertTrue(button.left >= row.scrollX && button.right <= row.scrollX + row.width)
          assertEquals((button.left + button.right) / 2f, (indicator.left + indicator.right) / 2f, 1f)
        }
        layout(View.LAYOUT_DIRECTION_RTL, 320)
        assertTrue(buttons.zipWithNext().all { (a, b) -> b.right <= a.left })
        assertVisible(0)
        val start = indicator.left
        tab.setProgress(0.5f)
        assertTrue(indicator.left < start)
        tab.setProgress(3f)
        assertVisible(3)
        layout(View.LAYOUT_DIRECTION_LTR, 280)
        assertTrue(buttons.zipWithNext().all { (a, b) -> a.right <= b.left })
        assertVisible(3)
      }
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
    }
  }

  fun testSecondaryReservationKeepsLastItemAndSiblingClickableInBothDirections() {
    val context = instrumentation.targetContext
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    val presses = mutableListOf<String>()
    try {
      runTestOnUiThread {
        fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
        val width = dp(320)
        val slot = dp(44)
        val host = CollapsiblePagerHost(context)
        activity.setContentView(host)
        val sticky = ReactViewGroup(context).apply { pointerEvents = PointerEvents.BOX_NONE }
        val edit = View(context).apply { setOnClickListener { presses.add("edit") } }
        sticky.addView(edit)
        host.addReactChild(View(context), 0)
        host.addReactChild(sticky, 1)
        host.stickyHeaderHeightPx = dp(100)
        host.updateNativeTabBarItems("""[{"key":"main","title":"Main"}]""")
        host.onNativeSubHeaderPress = { index, key -> presses.add("$index:$key") }
        val children = (0 until host.childCount).map(host::getChildAt)
        val primary = children.filterIsInstance<CollapsiblePagerNativeTabBarView>().single()
        val secondary = children.filterIsInstance<CollapsiblePagerNativeSubHeaderView>().single()
        val row = secondary.getChildAt(0) as HorizontalScrollView
        val content = row.getChildAt(0) as ViewGroup
        val columns = secondary.getChildAt(1) as ViewGroup
        val labels = (0..2).map { columns.getChildAt(it) as TextView }
        fun layout(reservation: Int?, withColumns: Boolean = false) {
          val reserved = reservation?.let { ""","trailingReservedWidth":$it""" }.orEmpty()
          val headings = if (withColumns) {
            """"columns":{"leading":"Very long leading column heading",
               "middle":"Very long middle column heading","trailing":"Very long trailing column heading"},"""
          } else ""
          host.updateNativeSubHeader(
            """{"items":[{"key":"all","title":"Все"},{"key":"spot","title":"Криптовалюта"},
               {"key":"stock","title":"Акции"},{"key":"last","title":"Бессрочные"}],
               $headings "selectedKey":"last","style":{"height":56,
               "tabsHeight":${if (withColumns) 32 else 56},"trailingColumnWidth":120$reserved}}""",
          )
          host.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(dp(500), View.MeasureSpec.EXACTLY))
          host.layout(0, 0, width, dp(500))
          assertEquals(width, sticky.width)
          assertEquals(width, primary.width)
        }
        fun tap(x: Int, y: Int = dp(72)) {
          val time = android.os.SystemClock.uptimeMillis()
          for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(time, time, action, x.toFloat(), y.toFloat(), 0)
            host.dispatchTouchEvent(event)
            event.recycle()
          }
        }
        for (rtl in listOf(false, true)) {
          host.setPagerLayoutDirection(if (rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR)
          layout(null, withColumns = true)
          assertEquals(width, row.width)
          val (leading, middle, trailing) = labels
          assertEquals(width / 2 - dp(20), leading.width)
          assertEquals(width / 2 - dp(20) - dp(120) - dp(8), middle.width)
          assertEquals(dp(120), trailing.width)
          layout(64, withColumns = true)
          val edge = if (rtl) dp(64) else width - dp(64)
          edit.layout(if (rtl) 0 else edge, slot, if (rtl) edge else width, dp(100))
          assertEquals(width - dp(64), columns.width)
          assertEquals(dp(56) - dp(32), columns.height)
          val end = columns.width - dp(20)
          val split = end - dp(120) - dp(8)
          assertEquals(if (rtl) columns.width - split else dp(20), leading.left)
          assertEquals(split - dp(20), leading.width)
          assertEquals(if (rtl) columns.width - split else split, middle.left)
          assertEquals(0, middle.width)
          assertEquals(if (rtl) dp(20) else end - dp(120), trailing.left)
          assertEquals(dp(120), trailing.width)
          for (label in labels) {
            assertEquals(columns.height, label.height)
            assertEquals(label.width, label.measuredWidth)
            if (label.width > 0) assertTrue(label.layout.getEllipsisCount(0) > 0)
          }
          tap(if (rtl) edge else edge - 1, dp(88))
          tap(if (rtl) edge - 1 else edge, dp(88))
          layout(44)
          val left = if (rtl) 0 else width - slot
          edit.layout(left, slot, left + slot, dp(100))
          assertEquals(if (rtl) slot else 0, secondary.left)
          assertEquals(width - slot, row.width)
          val buttons = (0 until content.childCount).map(content::getChildAt).filterIsInstance<TextView>()
          assertTrue(buttons.zipWithNext().all { (a, b) -> if (rtl) b.right <= a.left else a.right <= b.left })
          val last = buttons.last()
          assertTrue(last.isSelected)
          assertTrue(last.left >= row.scrollX && last.right <= row.scrollX + row.width)
          tap(secondary.left + (last.left + last.right) / 2 - row.scrollX)
          tap(left + slot / 2)
        }
        layout(500, withColumns = true)
        assertEquals(0, secondary.width)
        assertTrue(labels.all { it.width == 0 })
        layout(-1)
        assertEquals(width, secondary.width)
        layout(null)
        assertEquals(0, secondary.left)
        assertEquals(width, secondary.width)
      }
      instrumentation.waitForIdleSync()
      assertEquals(listOf("edit", "3:last", "edit", "edit", "3:last", "edit"), presses)
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
    }
  }

  fun testSecondaryColumnTextAlignsToViewEdgesRegardlessOfScript() {
    runTestOnUiThread {
      val context = instrumentation.targetContext
      fun dp(value: Int) = (value * context.resources.displayMetrics.density).roundToInt()
      val secondary = CollapsiblePagerNativeSubHeaderView(context)
      val columns = secondary.getChildAt(1) as ViewGroup
      for ((leading, middle, trailing) in listOf(Triple("L", "M", "R"), Triple("ل", "م", "ر"))) {
        secondary.updateConfigJSON(
          """{"items":[{"key":"all","title":"All"}],"selectedKey":"all",
             "columns":{"leading":"$leading","middle":"$middle","trailing":"$trailing"},
             "style":{"height":64,"tabsHeight":32}}""",
        )
        for (rtl in listOf(false, true, false)) {
          secondary.layoutDirection = if (rtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
          secondary.measure(View.MeasureSpec.makeMeasureSpec(dp(320), View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(dp(64), View.MeasureSpec.EXACTLY))
          secondary.layout(0, 0, dp(320), dp(64))
          for (i in 0..2) {
            val label = columns.getChildAt(i) as TextView
            // Single-line TextViews position the line with scrollX just before drawing.
            label.onPreDraw()
            val left = label.layout.getLineLeft(0) - label.scrollX
            val right = label.layout.getLineRight(0) - label.scrollX
            val alignLeft = (i == 0) != rtl
            val detail = "rtl=$rtl ${label.text} line=$left..$right width=${label.width}"
            assertTrue(detail, right > left && right - left < label.width / 2)
            val inset = if (alignLeft) left else label.width - right
            assertEquals(detail, 0f, inset, 1f)
          }
        }
      }
    }
  }

  fun testUnmountWithTransitioningPageHoldersSkipsEmptyRecyclerLayout() {
    val context = instrumentation.targetContext
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    try {
      instrumentation.runOnMainSync {
        val density = context.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).roundToInt()
        val width = dp(320)
        val height = dp(500)
        val host = CollapsiblePagerHost(context)
        activity.setContentView(host)
        val header = View(context)
        val sticky = View(context)
        val page0 = View(context)
        val page1 = View(context)
        host.addReactChild(header, 0)
        host.addReactChild(sticky, 1)
        host.addReactChild(page0, 2)
        host.addReactChild(page1, 3)
        host.measure(
          View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY),
        )
        host.layout(0, 0, width, height)
        val pager = (0 until host.childCount).map(host::getChildAt).filterIsInstance<ViewPager2>().first()
        val recycler = pager.getChildAt(0) as RecyclerView
        assertNull(recycler.itemAnimator)
        assertTrue(host.attachedPageCount() > 0)

        val transitioningHolders = (0 until recycler.childCount).map(recycler::getChildAt)
        transitioningHolders.forEach { recycler.startViewTransition(it) }

        host.removeReactChild(page1)
        host.removeReactChild(page0)
        host.removeReactChild(sticky)
        host.removeReactChild(header)

        host.viewTreeObserver.dispatchOnPreDraw()
        host.measure(
          View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY),
        )
        host.layout(0, 0, width, height)
        assertTrue(host.attachedPageCount() > 0)

        transitioningHolders.forEach { recycler.endViewTransition(it) }
      }
      instrumentation.waitForIdleSync()
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
      instrumentation.waitForIdleSync()
    }
  }
  fun testControlledPagerSettlesWhenOnlyParentLayoutRequestRemains() {
    val context = instrumentation.targetContext
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    lateinit var host: CollapsiblePagerHost
    lateinit var tab: CollapsiblePagerNativeTabBarView
    val drain = CollapsiblePagerHost::class.java.getDeclaredMethod("layoutPagerIfRequested").apply { isAccessible = true }
    try {
      instrumentation.runOnMainSync {
        val density = context.resources.displayMetrics.density
        val width = (320 * density).roundToInt()
        val height = (500 * density).roundToInt()
        host = CollapsiblePagerHost(context)
        host.pendingInitialPage = 1
        activity.setContentView(host)
        repeat(4) { host.addReactChild(View(context), it) }
        host.applyPendingInitialPage()
        host.nativeTabBarVariant = "text"
        host.applyNativeHeaderStyle()
        host.updateNativeTabBarItems("""[{"key":"a","title":"A"},{"key":"b","title":"B"}]""")
        host.updateNativeTabBarConfig("""{"controlled":true,"selectedKey":"b","pageKeys":["a","b"],"toolbar":{}}""")
        host.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
        host.layout(0, 0, width, height)
        tab = (0 until host.childCount).map(host::getChildAt)
          .filterIsInstance<CollapsiblePagerNativeTabBarView>().single()
        host.pager.setCurrentItem(1, false)
        val recycler = host.pager.getChildAt(0) as RecyclerView
        host.pager.requestLayout()
        recycler.requestLayout()
        recycler.measure(View.MeasureSpec.makeMeasureSpec(recycler.width, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(recycler.height, View.MeasureSpec.EXACTLY))
        recycler.layout(recycler.left, recycler.top, recycler.right, recycler.bottom)
        assertFalse(recycler.isLayoutRequested)
        assertTrue(host.pager.isLayoutRequested)
        assertTrue(tab.needsToolbarPagerSettlement(1))
        drain.invoke(host)
        assertFalse(host.pager.isLayoutRequested)
      }
      instrumentation.waitForIdleSync()
      instrumentation.runOnMainSync {
        assertFalse(tab.needsToolbarPagerSettlement(1))
        val posted = CollapsiblePagerHost::class.java.getDeclaredField("toolbarSettlePostedGeneration").apply { isAccessible = true }
        repeat(50) { drain.invoke(host) }
        assertNull(posted.get(host))
        assertFalse(host.pager.isLayoutRequested)
      }
      instrumentation.runOnMainSync {
        val parent = host.parent as ViewGroup
        val index = parent.indexOfChild(host)
        parent.removeView(host)
        parent.addView(host, index)
        assertTrue(host.isAttachedToWindow)
        assertTrue(host.isShown)
        assertTrue(host.width > 0 && host.height > 0)
        assertFalse(host.isLaidOut)
        assertEquals(1, host.pager.currentItem)
        drain.invoke(host)
        assertTrue(host.isLaidOut)
      }
      instrumentation.waitForIdleSync()
      instrumentation.runOnMainSync {
        assertEquals(1, host.pager.currentItem)
        assertFalse(tab.needsToolbarPagerSettlement(1))
      }
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
      instrumentation.waitForIdleSync()
    }
  }

  fun testTextToolbarBackgroundCoversSlotWithSingleTranslucentLayer() {
    val context = instrumentation.targetContext
    val activity = instrumentation.startActivitySync(
      Intent(context, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    try {
      instrumentation.runOnMainSync {
        val density = context.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).roundToInt()
        val width = dp(320)
        val height = dp(44)
        val tab = CollapsiblePagerNativeTabBarView(context)
        tab.layoutDirection = View.LAYOUT_DIRECTION_LTR
        activity.setContentView(tab)
        tab.updateItemsJSON("""[{"key":"a","title":"A"}]""")
        fun configure(variant: String, background: Int, entry: Boolean) {
          tab.updateStyle(44.0, variant, 20.0, 0.0, 8.0, 18.0, null, 2.0, 0.0)
          val toolbar = if (entry) """{"a":{"iconName":"SliderHorOutline"}}""" else "{}"
          tab.updateConfigJSON("""{"controlled":true,"selectedKey":"a","pageKeys":["a"],"toolbar":$toolbar}""")
          tab.updateToolbarPagerState(0, false)
          tab.updateColors(background, Color.BLACK, Color.GRAY, Color.BLACK)
          tab.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY))
          tab.layout(0, 0, width, height)
        }
        for (background in listOf(0xff204060.toInt(), 0x80204060.toInt(), Color.TRANSPARENT)) {
          for (entry in listOf(false, true)) {
            configure("text", background, entry)
            val row = tab.getChildAt(0) as HorizontalScrollView
            assertEquals(width - dp(44), row.width)
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            tab.draw(Canvas(bitmap))
            assertEquals(Color.alpha(background), Color.alpha(bitmap.getPixel(1, height - 1)))
            assertEquals(Color.alpha(background), Color.alpha(bitmap.getPixel(width - 1, height - 1)))
            assertEquals(Color.TRANSPARENT, (row.background as ColorDrawable).color)
            assertEquals(Color.TRANSPARENT, ((row.getChildAt(0) as ViewGroup).background as ColorDrawable).color)
            bitmap.recycle()
          }
        }
        for (variant in listOf("underline", "text", "segmented", "text")) {
          val background = 0xff204060.toInt()
          configure(variant, background, false)
          val row = tab.getChildAt(0) as HorizontalScrollView
          assertEquals(if (variant == "text") background else Color.TRANSPARENT,
            (tab.background as ColorDrawable).color)
          if (variant == "underline") assertEquals(background, (row.background as ColorDrawable).color)
          if (variant == "segmented") {
            val content = row.getChildAt(0) as ViewGroup
            val track = content.getChildAt(0)
            assertEquals(background, (track.background as GradientDrawable).color?.defaultColor)
          }
        }
      }
    } finally {
      instrumentation.runOnMainSync { activity.finish() }
      instrumentation.waitForIdleSync()
    }
  }

  fun testTextActiveTypefaceInheritsNormalFamilyAndKeepsExplicitFace() {
    instrumentation.runOnMainSync {
      val tab = CollapsiblePagerNativeTabBarView(instrumentation.targetContext)
      tab.updateItemsJSON("""[{"key":"a","title":"Wide glyphs pygy"}]""")
      tab.updateStyle(44.0, "text", 0.0, 0.0, 0.0, 18.0, "serif", 0.0, 0.0)
      val row = tab.getChildAt(0) as HorizontalScrollView
      val content = row.getChildAt(0) as ViewGroup
      val button = (0 until content.childCount).map(content::getChildAt).filterIsInstance<TextView>().single()
      val normal = com.facebook.react.common.assets.ReactFontManager.getInstance()
        .getTypeface("serif", Typeface.NORMAL, instrumentation.targetContext.assets)
      val expected = if (android.os.Build.VERSION.SDK_INT >= 28) Typeface.create(normal, 600, normal.isItalic)
        else Typeface.create(normal, Typeface.BOLD)
      for (config in listOf("{}", """{"activeFontFamily":""}""")) {
        tab.updateConfigJSON(config)
        tab.measure(View.MeasureSpec.makeMeasureSpec(320, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(44, View.MeasureSpec.EXACTLY))
        tab.layout(0, 0, 320, 44)
        assertEquals(expected, button.typeface)
        if (android.os.Build.VERSION.SDK_INT >= 28) assertEquals(600, button.typeface.weight)
      }
      tab.updateConfigJSON("""{"activeFontFamily":"monospace"}""")
      tab.setProgress(0f)
      val explicit = com.facebook.react.common.assets.ReactFontManager.getInstance()
        .getTypeface("monospace", Typeface.NORMAL, instrumentation.targetContext.assets)
      assertEquals(explicit, button.typeface)
      tab.updateStyle(44.0, "text", 0.0, 0.0, 0.0, 18.0, null, 0.0, 0.0)
      tab.updateConfigJSON("{}")
      tab.setProgress(0f)
      val system = if (android.os.Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.create("sans-serif", Typeface.NORMAL), 600, false)
        else Typeface.create("sans-serif", Typeface.BOLD)
      assertEquals(system, button.typeface)
    }
  }

}
