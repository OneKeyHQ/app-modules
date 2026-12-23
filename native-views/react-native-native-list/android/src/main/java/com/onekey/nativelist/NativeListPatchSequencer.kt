package com.margelo.nitro.nativelist

/**
 * Applies row patches after the snapshot they were planned against.
 *
 * A snapshot prop is applied when the renderer mounts it, an imperative patch
 * batch as soon as it is posted, so a batch sent right after the commit that
 * replaced the prop arrives first. Applied then, it would land on the previous
 * snapshot and be overwritten by its own. A batch that names a snapshot this
 * host has not seen is held and presented with that snapshot. Every other
 * batch is applied on arrival.
 */
internal class NativeListPatchSequencer {
  private var newestSnapshot: Long? = null
  private val held = ArrayDeque<Pair<Long, String>>()

  /** False when the batch is held for a snapshot that has not arrived. */
  fun appliesNow(patchesJson: String, plannedAgainst: Long?): Boolean {
    if (plannedAgainst == null) return true
    val newest = newestSnapshot
    if (newest != null && plannedAgainst <= newest) return true
    held.addLast(plannedAgainst to patchesJson)
    if (held.size > HELD_BATCH_LIMIT) held.removeFirst()
    return false
  }

  /**
   * The held batches that belong to the snapshot being applied, in arrival
   * order. A batch whose snapshot was replaced before it arrived is dropped.
   */
  fun release(snapshot: Long?): List<String> {
    if (snapshot == null) return emptyList()
    newestSnapshot = maxOf(newestSnapshot ?: snapshot, snapshot)
    val released = held.filter { it.first == snapshot }.map { it.second }
    held.removeAll { it.first <= snapshot }
    return released
  }

  fun reset() {
    newestSnapshot = null
    held.clear()
  }

  companion object {
    /** A host waits for one mount; anything past this is a stuck delivery. */
    const val HELD_BATCH_LIMIT = 64
  }
}
