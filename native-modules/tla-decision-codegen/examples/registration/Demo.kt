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

private class Handlers(val saved: Boolean) : Policy.Actions {
    var downloads = 0
    override suspend fun onPersistFallback(step: Int) =
        if (saved) Policy.Event.Persisted else Policy.Event.WriteFailed
    override suspend fun onCheckFallback(step: Int) =
        if (saved) Policy.Event.Persisted else Policy.Event.WriteFailed
    override suspend fun onDownloadFull(step: Int): Policy.Event? {
        downloads++
        throw Interrupted() // The download finished but its acknowledgement was lost.
    }
    override suspend fun onCheckDownload(step: Int) =
        if (downloads > 0) Policy.Event.BundleFound else Policy.Event.BundleMissing
    override suspend fun onVerify(step: Int): Policy.Event? = null
}

suspend fun main() {
    for (saved in listOf(true, false)) {
        val storage = MemoryStorage()
        val actions = Handlers(saved)
        try {
            Policy.Machine(actions, storage = storage).send(Policy.Event.BaseMissing)
        } catch (_: Interrupted) {}
        val state = Policy.Machine(actions, storage = storage).resume()
        check(state == (if (saved) Policy.State.Verifying else Policy.State.Stopped))
        check(actions.downloads == (if (saved) 1 else 0))
        println(listOf(state, actions.downloads).joinToString(" "))
    }
}
