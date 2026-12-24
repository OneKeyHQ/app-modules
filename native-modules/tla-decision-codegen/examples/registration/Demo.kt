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

private class Handlers(private val fallback: Boolean) : Policy.Actions {
    var downloads = 0
    override suspend fun onPersistFallback(step: Int) =
        if (fallback) Policy.PersistFallbackResult.Persisted else Policy.PersistFallbackResult.WriteFailed
    override suspend fun onCheckFallback(step: Int) =
        if (fallback) Policy.CheckFallbackResult.Persisted else Policy.CheckFallbackResult.WriteFailed
    override suspend fun onDownloadFull(step: Int): Policy.DownloadFullResult {
        downloads++
        throw Interrupted() // The download finished but its acknowledgement was lost.
    }
    override suspend fun onCheckDownload(step: Int) =
        if (downloads > 0) Policy.CheckDownloadResult.BundleFound else Policy.CheckDownloadResult.BundleMissing
    override suspend fun onVerify(step: Int) {}
}

suspend fun main() {
    for (fallback in listOf(true, false)) {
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
