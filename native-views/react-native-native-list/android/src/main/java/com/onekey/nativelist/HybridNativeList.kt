package com.margelo.nitro.nativelist

import android.os.Looper
import android.view.View
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.uimanager.ThemedReactContext

@DoNotStrip
class HybridNativeListCapabilities : HybridNativeListCapabilitiesSpec() {
  override val liveTable = true
}

@DoNotStrip
class HybridNativeList(context: ThemedReactContext) : HybridNativeListSpec() {
  private val hostView = NativeListView(context)

  override val view: View = hostView

  override var scrollPositionThresholdsJson: String = ""
    set(value) {
      if (field == value) return
      field = value
      dispatchToUi { hostView.setScrollPositionThresholdsJson(value) }
    }

  override var onScrollPositionThresholdChange: ((isBeyondThreshold: Boolean) -> Unit)? = null
    set(value) {
      field = value
      dispatchToUi { hostView.onScrollPositionThresholdChange = value }
    }

  override var onScrollInteractionChange: ((active: Boolean) -> Unit)? = null
    set(value) {
      field = value
      dispatchToUi { hostView.onScrollInteractionChange = value }
    }

  override var containerSlotHeightsJson: String = "[]"
    set(value) {
      if (field == value) return
      field = value
      slotHeightsChanged = true
    }

  override var sidecarLayoutJson: String = ""
    set(value) {
      if (field == value) return
      field = value
      dispatchToUi { hostView.setSidecarLayoutJson(value) }
    }

  private var fontsChanged = false
  private var snapshotChanged = false
  private var slotHeightsChanged = false

  override var fontFamiliesJson: String = "{}"
    set(value) {
      if (field == value) return
      field = value
      fontsChanged = true
    }

  override fun afterUpdate() {
    super.afterUpdate()
    val fonts = if (fontsChanged) fontFamiliesJson else null
    val slotHeights = if (slotHeightsChanged) containerSlotHeightsJson else null
    val snapshot = if (snapshotChanged) snapshotJson else null
    fontsChanged = false
    slotHeightsChanged = false
    snapshotChanged = false
    dispatchToUi {
      fonts?.let { hostView.setFontFamiliesJson(it) }
      slotHeights?.let { hostView.setContainerSlotHeightsJson(it, snapshot) }
      snapshot?.let { hostView.applySnapshot(it) }
    }
  }
  override var topScrollEdgeEffect: NativeListScrollEdgeEffect = NativeListScrollEdgeEffect.NONE
  override var topOverlayHeight: Double = 0.0

  override var snapshotJson: String = ""
    get() = field
    set(value) {
      if (field == value) return
      field = value
      snapshotChanged = true
    }

  override var scrollEnabled: Boolean = true
    set(value) {
      if (field == value) return
      field = value
      dispatchToUi { hostView.setUserScrollEnabled(value) }
    }

  override var keyboardDismissMode: NativeListKeyboardDismissMode = NativeListKeyboardDismissMode.NONE
    set(value) {
      if (field == value) return
      field = value
      dispatchToUi { hostView.keyboardDismissMode = value }
    }

  override var keyboardShouldPersistTaps: NativeListKeyboardShouldPersistTaps =
    NativeListKeyboardShouldPersistTaps.NEVER
    set(value) {
      if (field == value) return
      field = value
      dispatchToUi { hostView.keyboardShouldPersistTaps = value }
    }

  override var onRowAction: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onRowAction = value }
  override var onActionAnchorInvalidated: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onActionAnchorInvalidated = value }
  override var onSelectionDelta: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onSelectionDelta = value }
  override var onReorder: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onReorder = value }
  override var onEndReached: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onEndReached = value }
  override var onVisibleRangeChanged: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onVisibleRangeChanged = value }
  override var onStructuralTransitionSettled: ((payloadJson: String) -> Unit)? = null
    set(value) { field = value; hostView.onStructuralTransitionSettled = value }

  override fun applySnapshot(snapshotJson: String) {
    dispatchToUi { hostView.applySnapshot(snapshotJson) }
  }

  override fun applyPatches(patchesJson: String) {
    dispatchToUi { hostView.applyPatches(patchesJson) }
  }

  override fun reconcileSelection(selectedKeysJson: String) {
    dispatchToUi { hostView.reconcileSelection(selectedKeysJson) }
  }

  override fun scrollToKey(
    key: String,
    animated: Boolean,
    alignment: NativeListScrollAlignment,
    viewPosition: Double,
    viewOffset: Double,
  ) {
    dispatchToUi {
      hostView.scrollToKey(
        key,
        animated,
        alignment.stringValue(),
        viewPosition,
        viewOffset,
      )
    }
  }

  override fun scrollToIndex(
    index: Double,
    animated: Boolean,
    alignment: NativeListScrollAlignment,
    viewPosition: Double,
    viewOffset: Double,
  ) {
    if (!index.isFinite() || index < 0 || index % 1.0 != 0.0 || index > Int.MAX_VALUE) return
    dispatchToUi {
      hostView.scrollToIndex(
        index.toInt(),
        animated,
        alignment.stringValue(),
        viewPosition,
        viewOffset,
      )
    }
  }

  override fun scrollToOffset(offset: Double, animated: Boolean) {
    if (!offset.isFinite() || offset < 0) return
    dispatchToUi { hostView.scrollToOffset(offset, animated) }
  }

  override fun scrollToEnd(animated: Boolean) {
    dispatchToUi { hostView.scrollToEnd(animated) }
  }

  override fun setActionAnchorState(stateJson: String) {
    dispatchToUi { hostView.setActionAnchorState(stateJson) }
  }

  override fun setRefreshing(refreshing: Boolean) {
    dispatchToUi { hostView.setRefreshing(refreshing) }
  }

  override fun onDropView() {
    hostView.dispose()
    super.onDropView()
  }

  override fun dispose() {
    hostView.dispose()
    super.dispose()
  }

  /**
   * Nitro prop setters can run off the Android UI thread. Apply synchronously
   * during a UI commit; only off-main calls need to be posted to this host.
   */
  private fun dispatchToUi(action: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) action() else hostView.post(action)
  }

  private fun NativeListScrollAlignment.stringValue(): String = when (this) {
    NativeListScrollAlignment.START -> "start"
    NativeListScrollAlignment.CENTER -> "center"
    NativeListScrollAlignment.END -> "end"
    NativeListScrollAlignment.NEAREST -> "nearest"
  }
}
