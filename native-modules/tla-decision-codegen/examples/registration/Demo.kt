import generated.decisions.DeliveryDecisions as Policy

class Handlers(
    private val persist: suspend () -> Boolean,
    private val download: suspend () -> Unit,
    private val verify: suspend () -> Unit,
) : Policy.Actions {
    override suspend fun onPersistFallback(): Policy.Event =
        if (persist()) Policy.Event.Persisted else Policy.Event.WriteFailed

    override suspend fun onDownloadFull(): Policy.Event? {
        download()
        return null
    }

    override suspend fun onVerify(): Policy.Event? {
        verify()
        return null
    }
}

suspend fun deliver(actions: Policy.Actions): Policy.State {
    var state = Policy.start
    var event: Policy.Event? = Policy.Event.BaseMissing
    while (event != null) {
        val step = checkNotNull(Policy.decide(state, event))
        state = step.nextState
        event = Policy.execute(step.effect, actions)
    }
    return state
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
        val state = deliver(actions)
        check(state == (if (saved) Policy.State.Full else Policy.State.Stopped))
        check(downloader.count == (if (saved) 1 else 0))
        println(listOf(state, downloader.count).joinToString(" "))
    }
}
