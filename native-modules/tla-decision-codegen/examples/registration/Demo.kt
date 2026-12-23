import generated.decisions.DeliveryDecisions as Policy
import generated.decisions.DeliveryDecisions.Machine.Checkpoint

// Demonstration only. A production adapter must commit durably and atomically.
private class MemoryStorage : Policy.Storage {
    private var saved: Checkpoint? = null
    override suspend fun load() = saved
    override suspend fun compareAndSet(previous: Checkpoint?, next: Checkpoint): Boolean {
        if (previous != saved) return false
        saved = next
        return true
    }
}

private class Interrupted : Exception()

private class Handlers(private val fallback: Policy.Event) : Policy.Actions {
    var downloads = 0
    override suspend fun onPersistFallback(step: Int) = fallback
    override suspend fun onCheckFallback(step: Int) = fallback
    override suspend fun onDownloadFull(step: Int): Policy.Event? {
        downloads++
        throw Interrupted() // The download finished but its acknowledgement was lost.
    }
    override suspend fun onCheckDownload(step: Int) =
        if (downloads > 0) Policy.Event.BundleFound else Policy.Event.BundleMissing
    override suspend fun onVerify(step: Int): Policy.Event? = null
}

suspend fun main() {
    for (fallback in listOf(Policy.Event.Persisted, Policy.Event.WriteFailed)) {
        val storage = MemoryStorage()
        val actions = Handlers(fallback)
        fun start() = Policy.Machine(actions, storage = storage)
        try {
            start().send(Policy.Event.BaseMissing)
        } catch (_: Interrupted) {}
        val state = start().resume()
        println("$state ${actions.downloads}")
    }
}
