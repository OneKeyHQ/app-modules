import Foundation

/// Applies row patches after the snapshot they were planned against.
///
/// A snapshot prop is applied when the renderer mounts it, an imperative patch
/// batch as soon as it is dispatched, so a batch sent right after the commit
/// that replaced the prop arrives first. Applied then, it would land on the
/// previous snapshot and be overwritten by its own. A batch that names a
/// snapshot this host has not seen is held until that snapshot is in place.
/// Every other batch is applied on arrival.
struct NativeListPatchSequencer {
  /// A host waits for one mount; anything past this is a stuck delivery.
  static let heldBatchLimit = 64

  private var newestSnapshot: Int?
  private var held: [(snapshot: Int, patchesJson: String)] = []

  /// False when the batch is held for a snapshot that has not arrived.
  mutating func appliesNow(patchesJson: String, plannedAgainst snapshot: Int?) -> Bool {
    guard let snapshot else { return true }
    if let newestSnapshot, snapshot <= newestSnapshot { return true }
    held.append((snapshot, patchesJson))
    if held.count > Self.heldBatchLimit { held.removeFirst() }
    return false
  }

  /// The held batches to apply, in arrival order, now that `snapshot` is in
  /// place. A batch whose snapshot was replaced before it arrived is dropped.
  mutating func release(afterApplying snapshot: Int?) -> [String] {
    guard let snapshot else { return [] }
    newestSnapshot = max(newestSnapshot ?? snapshot, snapshot)
    let released = held.filter { $0.snapshot == snapshot }.map(\.patchesJson)
    held.removeAll { $0.snapshot <= snapshot }
    return released
  }

  mutating func reset() {
    newestSnapshot = nil
    held.removeAll()
  }
}
