import Foundation
import UIKit

final class HybridNativeListCapabilities: HybridNativeListCapabilitiesSpec {
  let liveTable = true
}

final class HybridNativeList: HybridNativeListSpec {
  private var hostView: NativeListView? = NativeListView(frame: .zero)
  private let disposedView = UIView(frame: .zero)

  var view: UIView { hostView ?? disposedView }

  var scrollPositionThresholdsJson: String = "" {
    didSet {
      guard scrollPositionThresholdsJson != oldValue else { return }
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.setScrollPositionThresholdsJson(self.scrollPositionThresholdsJson)
      }
    }
  }

  var onScrollPositionThresholdChange: ((Bool) -> Void)? {
    didSet {
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.onScrollPositionThresholdChange = self.onScrollPositionThresholdChange
      }
    }
  }

  var onScrollInteractionChange: ((Bool) -> Void)? {
    didSet {
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.onScrollInteractionChange = self.onScrollInteractionChange
      }
    }
  }

  var containerSlotHeightsJson: String = "[]" {
    didSet { if containerSlotHeightsJson != oldValue { slotHeightsChanged = true } }
  }

  var sidecarLayoutJson: String = "" {
    didSet {
      guard sidecarLayoutJson != oldValue else { return }
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.setSidecarLayoutJson(self.sidecarLayoutJson)
      }
    }
  }

  private var fontsChanged = false
  private var snapshotChanged = false
  private var slotHeightsChanged = false

  var fontFamiliesJson: String = "{}" {
    didSet { if fontFamiliesJson != oldValue { fontsChanged = true } }
  }

  var topScrollEdgeEffect: NativeListScrollEdgeEffect = .none {
    didSet {
      runOnMain { [weak self] in
        self?.hostView?.setTopScrollEdge(effect: self?.topEdgeStyle ?? .none,
                                     overlayHeight: CGFloat(self?.topOverlayHeight ?? 0))
      }
    }
  }

  private var topEdgeStyle: NativeListTopScrollEdgeEffect {
    switch topScrollEdgeEffect {
    case .none: return .none
    case .hard: return .hard
    case .soft: return .soft
    }
  }

  var topOverlayHeight: Double = 0 {
    didSet {
      runOnMain { [weak self] in
        self?.hostView?.setTopScrollEdge(effect: self?.topEdgeStyle ?? .none,
                                     overlayHeight: CGFloat(self?.topOverlayHeight ?? 0))
      }
    }
  }

  var snapshotJson: String = "" {
    didSet { if snapshotJson != oldValue { snapshotChanged = true } }
  }

  func afterUpdate() {
    let fonts = fontsChanged ? fontFamiliesJson : nil
    let slotHeights = slotHeightsChanged ? containerSlotHeightsJson : nil
    let snapshot = snapshotChanged ? snapshotJson : nil
    fontsChanged = false
    slotHeightsChanged = false
    snapshotChanged = false
    runOnMain { [weak self] in
      if let fonts { self?.hostView?.setFontFamiliesJson(fonts) }
      if let slotHeights {
        self?.hostView?.setContainerSlotHeightsJson(slotHeights, followedBySnapshot: snapshot != nil)
      }
      if let snapshot { self?.hostView?.applySnapshotJson(snapshot) }
    }
  }

  var scrollEnabled = true {
    didSet {
      guard scrollEnabled != oldValue else { return }
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.setUserScrollEnabled(self.scrollEnabled)
      }
    }
  }

  var keyboardDismissMode: NativeListKeyboardDismissMode = .none {
    didSet {
      guard keyboardDismissMode != oldValue else { return }
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.setKeyboardDismissMode(self.keyboardDismissMode)
      }
    }
  }

  var keyboardShouldPersistTaps: NativeListKeyboardShouldPersistTaps = .never {
    didSet {
      guard keyboardShouldPersistTaps != oldValue else { return }
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.setKeyboardShouldPersistTaps(self.keyboardShouldPersistTaps)
      }
    }
  }

  var onRowAction: ((_ payloadJson: String) -> Void)?
  var onActionAnchorInvalidated: ((_ payloadJson: String) -> Void)?
  var onSelectionDelta: ((_ payloadJson: String) -> Void)?
  var onReorder: ((_ payloadJson: String) -> Void)?
  var onEndReached: ((_ payloadJson: String) -> Void)?
  var onStructuralTransitionSettled: ((_ payloadJson: String) -> Void)? {
    didSet {
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.onStructuralTransitionSettled = self.onStructuralTransitionSettled
      }
    }
  }
  var onVisibleRangeChanged: ((_ payloadJson: String) -> Void)? {
    didSet {
      runOnMain { [weak self] in
        guard let self else { return }
        self.hostView?.onVisibleRangeChanged = self.onVisibleRangeChanged
      }
    }
  }

  override init() {
    super.init()
    hostView?.onRowAction = { [weak self] in self?.onRowAction?($0) }
    hostView?.onActionAnchorInvalidated = { [weak self] in self?.onActionAnchorInvalidated?($0) }
    hostView?.onSelectionDelta = { [weak self] in self?.onSelectionDelta?($0) }
    hostView?.onReorder = { [weak self] in self?.onReorder?($0) }
    hostView?.onEndReached = { [weak self] in self?.onEndReached?($0) }
  }

  func applySnapshot(snapshotJson: String) throws {
    runOnMain { [weak self] in self?.hostView?.applySnapshotJson(snapshotJson) }
  }

  func applyPatches(patchesJson: String) throws {
    runOnMain { [weak self] in self?.hostView?.applyPatchesJson(patchesJson) }
  }

  func reconcileSelection(selectedKeysJson: String) throws {
    runOnMain { [weak self] in self?.hostView?.reconcileSelectionJson(selectedKeysJson) }
  }

  func scrollToKey(
    key: String,
    animated: Bool,
    alignment: NativeListScrollAlignment,
    viewPosition: Double,
    viewOffset: Double
  ) throws {
    runOnMain { [weak self] in
      self?.hostView?.scrollToKey(
        key,
        animated: animated,
        alignment: alignment.stringValue,
        viewPosition: viewPosition,
        viewOffset: viewOffset
      )
    }
  }

  func scrollToIndex(
    index: Double,
    animated: Bool,
    alignment: NativeListScrollAlignment,
    viewPosition: Double,
    viewOffset: Double
  ) throws {
    guard index.isFinite,
          index >= 0,
          index.rounded(.towardZero) == index,
          index <= Double(Int.max) else { return }
    runOnMain { [weak self] in
      self?.hostView?.scrollToIndex(
        Int(index),
        animated: animated,
        alignment: alignment.stringValue,
        viewPosition: viewPosition,
        viewOffset: viewOffset
      )
    }
  }

  func scrollToOffset(offset: Double, animated: Bool) throws {
    guard offset.isFinite, offset >= 0 else { return }
    runOnMain { [weak self] in
      self?.hostView?.scrollToOffset(offset, animated: animated)
    }
  }

  func scrollToEnd(animated: Bool) throws {
    runOnMain { [weak self] in self?.hostView?.scrollToEnd(animated: animated) }
  }

  func setActionAnchorState(stateJson: String) throws {
    runOnMain { [weak self] in self?.hostView?.setActionAnchorStateJson(stateJson) }
  }

  func setRefreshing(refreshing: Bool) throws {
    runOnMain { [weak self] in self?.hostView?.setRefreshing(refreshing) }
  }

  func onDropView() {
    runOnMain { [weak self] in self?.disposeHostView() }
  }

  func dispose() {
    runOnMain { [weak self] in self?.disposeHostView() }
  }

  deinit {
    guard let hostView else { return }
    if Thread.isMainThread {
      hostView.dispose()
    } else {
      DispatchQueue.main.async { hostView.dispose() }
    }
  }

  private func disposeHostView() {
    guard let hostView else { return }
    onRowAction = nil
    onActionAnchorInvalidated = nil
    onSelectionDelta = nil
    onReorder = nil
    onEndReached = nil
    onScrollInteractionChange = nil
    onStructuralTransitionSettled = nil
    onVisibleRangeChanged = nil
    onScrollPositionThresholdChange = nil
    hostView.dispose()
    self.hostView = nil
    snapshotJson = ""
  }

  private func runOnMain(_ work: @escaping () -> Void) {
    if Thread.isMainThread {
      work()
    } else {
      DispatchQueue.main.async(execute: work)
    }
  }
}
