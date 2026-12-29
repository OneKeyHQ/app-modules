package com.reactnativepagerview

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.test.InstrumentationTestCase
import android.view.MotionEvent
import android.view.MotionEvent.ACTION_CANCEL
import android.view.MotionEvent.ACTION_DOWN
import android.view.MotionEvent.ACTION_MOVE
import android.view.MotionEvent.ACTION_UP
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.facebook.react.uimanager.RootView

@Suppress("DEPRECATION")
class CollapsiblePagerHeaderTouchTest : InstrumentationTestCase() {
  private lateinit var activity: CollapsiblePagerHitTestActivity
  private lateinit var root: GestureRoot
  private lateinit var host: CollapsiblePagerHost
  private lateinit var page: FrameLayout
  private lateinit var target: RecordingList
  private var downTime = 0L
  private var eventTime = SystemClock.uptimeMillis()

  private class GestureRoot(context: Context) : FrameLayout(context), RootView {
    val ends = mutableListOf<Int>()
    override fun onChildStartedNativeGesture(childView: View?, ev: MotionEvent) = Unit
    override fun onChildEndedNativeGesture(childView: View, ev: MotionEvent) {
      ends.add(ev.actionMasked)
    }
    override fun handleException(t: Throwable) { throw t }
  }

  private class RecordingList(context: Context) : RecyclerView(context) {
    val actions = mutableListOf<Int>()
    val preFlings = mutableListOf<Boolean>()
    init {
      layoutManager = LinearLayoutManager(context)
      adapter = object : Adapter<ViewHolder>() {
        override fun getItemCount() = 100
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
          object : ViewHolder(View(parent.context).apply { minimumHeight = 100 }) {}
        override fun onBindViewHolder(holder: ViewHolder, position: Int) = Unit
      }
    }
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
      actions.add(event.actionMasked)
      return super.dispatchTouchEvent(event)
    }
    override fun dispatchNestedPreFling(velocityX: Float, velocityY: Float): Boolean =
      super.dispatchNestedPreFling(velocityX, velocityY).also { preFlings.add(it) }
  }

  override fun setUp() {
    super.setUp()
    activity = instrumentation.startActivitySync(
      Intent(instrumentation.targetContext, CollapsiblePagerHitTestActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    ) as CollapsiblePagerHitTestActivity
    onMain {
      root = GestureRoot(activity)
      host = CollapsiblePagerHost(activity)
      target = RecordingList(activity)
      page = FrameLayout(activity).apply { addView(target) }
      host.addReactChild(View(activity).apply { isClickable = true }, 0)
      host.addReactChild(View(activity), 1)
      host.addReactChild(page, 2)
      host.headerHeightPx = 320
      host.nativeSmoothHeaderScrollEnabled = true
      root.addView(host)
      activity.setContentView(root)
      host.measure(
        View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(1400, View.MeasureSpec.EXACTLY),
      )
      host.layout(0, 0, 800, 1400)
      assertTrue(target.isAttachedToWindow)
    }
  }

  override fun tearDown() {
    onMain { activity.finish() }
    super.tearDown()
  }

  private fun onMain(action: () -> Unit) {
    var failure: Throwable? = null
    instrumentation.runOnMainSync { failure = runCatching(action).exceptionOrNull() }
    failure?.let { throw it }
  }

  private fun send(action: Int, y: Float = 90f, originalDown: Long? = null) {
    eventTime += 16
    if (action == ACTION_DOWN) downTime = eventTime
    val event = MotionEvent.obtain(originalDown ?: downTime, eventTime, action, 100f, y, 0)
    try { host.dispatchTouchEvent(event) } finally { event.recycle() }
  }

  private fun startDrag() {
    host.nativeSmoothHeaderScrollEnabled = true
    send(ACTION_DOWN, 220f)
    send(ACTION_MOVE)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE), target.actions)
    host.nativeSmoothHeaderScrollEnabled = false
    assertTrue(root.ends.isEmpty())
  }

  fun testReleaseAfterDisablingSmoothHeader() = onMain {
    startDrag()
    send(ACTION_MOVE, 80f)
    send(ACTION_UP, 80f)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_MOVE, ACTION_UP), target.actions)
    assertEquals(listOf(ACTION_UP), root.ends)
    target.actions.clear()
    send(ACTION_DOWN, 32f)
    send(ACTION_MOVE, -70f)
    send(ACTION_UP, -70f)
    assertTrue(target.actions.isEmpty())
  }

  fun testCancellationAfterDisablingSmoothHeader() = onMain {
    startDrag()
    send(ACTION_CANCEL)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_CANCEL), target.actions)
    assertEquals(listOf(ACTION_CANCEL), root.ends)
  }

  fun testDisabledPressCannotReuseAnEarlierHeaderDown() = onMain {
    send(ACTION_DOWN, 220f)
    host.nativeSmoothHeaderScrollEnabled = false
    send(ACTION_UP, 220f)
    send(ACTION_DOWN, 190f)
    host.nativeSmoothHeaderScrollEnabled = true
    send(ACTION_MOVE)
    send(ACTION_UP)
    assertTrue(target.actions.toString(), target.actions.isEmpty())
    startDrag()
    send(ACTION_CANCEL)
    assertEquals(listOf(ACTION_CANCEL), root.ends)
  }

  fun testDelayedMoveCannotStartForwardingAnotherPress() = onMain {
    send(ACTION_DOWN, 220f)
    val previous = downTime
    send(ACTION_UP, 220f)
    send(ACTION_DOWN, 220f)
    send(ACTION_MOVE, originalDown = previous)
    send(ACTION_UP, 220f)
    assertTrue(target.actions.toString(), target.actions.isEmpty())
  }

  fun testRefreshReversalSettlesWhenSmoothModeChangesBeforeRelease() = onMain {
    val refresh = SwipeRefreshLayout(activity)
    page.removeView(target)
    refresh.addView(target)
    page.addView(refresh)
    refresh.measure(
      View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(1000, View.MeasureSpec.EXACTLY),
    )
    refresh.layout(0, 0, 800, 1000)
    send(ACTION_DOWN, 70f)
    send(ACTION_MOVE, 190f)
    send(ACTION_MOVE, 330f)
    send(ACTION_MOVE, 430f)
    eventTime += 120
    send(ACTION_MOVE, 430f)
    send(ACTION_MOVE, 408f)
    send(ACTION_MOVE, 379f)
    val indicator = (0 until refresh.childCount)
      .map { refresh.getChildAt(it) }
      .filterIsInstance<ImageView>()
      .single()
    assertEquals(View.VISIBLE, indicator.visibility)
    assertEquals(0, host.headerOffsetPx)
    host.nativeSmoothHeaderScrollEnabled = false
    send(ACTION_UP, 350f)
    assertEquals(listOf(true), target.preFlings)
    assertEquals(RecyclerView.SCROLL_STATE_IDLE, target.scrollState)
    assertEquals(listOf(ACTION_UP), root.ends)
  }

  fun testNewDownInterruptsPreviousGestureAndUsesLatestSetting() = onMain {
    startDrag()
    send(ACTION_DOWN, 32f)
    send(ACTION_UP, 32f)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_CANCEL), target.actions)
    assertEquals(listOf(ACTION_CANCEL), root.ends)
  }

  fun testOldReleaseCannotFinishANewDragAndParentCancellationStillWorks() = onMain {
    startDrag()
    val previous = downTime
    host.nativeSmoothHeaderScrollEnabled = true
    send(ACTION_DOWN, 32f)
    send(ACTION_MOVE, -70f)
    send(ACTION_UP, originalDown = previous)
    assertEquals(listOf(ACTION_CANCEL), root.ends)
    // ViewGroup can synthesize a cancellation with a fresh down time.
    send(ACTION_CANCEL, originalDown = eventTime + 16)
    assertEquals(listOf(ACTION_CANCEL, ACTION_CANCEL), root.ends)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_CANCEL), target.actions.takeLast(3))
  }

  fun testFlingAndRetouchAfterModeChange() = onMain {
    startDrag()
    send(ACTION_MOVE, -100f)
    send(ACTION_MOVE, -260f)
    send(ACTION_UP, -380f)
    assertEquals(RecyclerView.SCROLL_STATE_SETTLING, target.scrollState)
    assertEquals(listOf(ACTION_UP), root.ends)
    send(ACTION_DOWN, 550f)
    assertEquals(RecyclerView.SCROLL_STATE_DRAGGING, target.scrollState)
    send(ACTION_CANCEL, 550f)
    assertEquals(RecyclerView.SCROLL_STATE_IDLE, target.scrollState)
  }

  fun testReplacingTargetDoesNotRetargetTheGesture() = onMain {
    startDrag()
    val replacement = RecordingList(activity)
    page.removeView(target)
    page.addView(replacement)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_CANCEL), target.actions)
    host.nativeSmoothHeaderScrollEnabled = true
    send(ACTION_MOVE)
    send(ACTION_UP)
    assertTrue(replacement.actions.isEmpty())
    assertEquals(listOf(ACTION_CANCEL), root.ends)
  }

  fun testPageChangeCancelsEvenWhenThePreviousPageIsRetained() = onMain {
    val next = RecordingList(activity)
    host.addReactChild(next, 3)
    startDrag()
    host.selectPage(1)
    send(ACTION_UP)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_CANCEL), target.actions)
    assertTrue(next.actions.isEmpty())
    assertEquals(listOf(ACTION_CANCEL), root.ends)
  }

  fun testHostDetachClearsTheForwardedTouchOnce() = onMain {
    startDrag()
    root.removeView(host)
    assertEquals(listOf(ACTION_DOWN, ACTION_MOVE, ACTION_CANCEL), target.actions)
    assertEquals(listOf(ACTION_CANCEL), root.ends)
  }

  fun testNativeHostAdvertisesForwardedTouchCompletion() = onMain {
    val constants = CollapsiblePagerViewManager().getExportedViewConstants()
    assertEquals(true, constants["supportsForwardedHeaderTouchCompletion"])
  }
}
