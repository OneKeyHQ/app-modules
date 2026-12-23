import generated.decisions.DeliveryDecisions as Policy

class Handlers(
    private val persist: suspend () -> Boolean,
    private val download: suspend () -> Unit,
    private val verify: suspend () -> Unit,
) : Policy.Actions {
    override suspend fun onPersistFallback(step: Int): Policy.Event =
        if (persist()) Policy.Event.Persisted else Policy.Event.WriteFailed

    override suspend fun onDownloadFull(step: Int): Policy.Event? {
        download()
        return null
    }

    override suspend fun onVerify(step: Int): Policy.Event? {
        verify()
        return null
    }
}

class Downloader {
    var count = 0
    suspend fun download() { count++ }
}

suspend fun main() {
    for (saved in listOf(true, false)) {
        val downloader = Downloader()
        val actions = Handlers(
            persist = { saved },
            download = downloader::download,
            verify = { throw IllegalStateException() },
        )
        val machine = Policy.Machine(actions)
        val state = machine.send(Policy.Event.BaseMissing)
        check(state == (if (saved) Policy.State.Full else Policy.State.Stopped))
        check(downloader.count == (if (saved) 1 else 0))
        println(listOf(state, downloader.count).joinToString(" "))
    }
}
