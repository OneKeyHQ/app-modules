import generated.decisions.DeliveryDecisions as P
import generated.decisions.DeliveryDecisions.Machine.Checkpoint

private class Cut : Exception()
private class Probe(parts: List<String>) : P.Storage, P.Actions {
    val seed = P.State.valueOf(parts[0])
    val input = P.Event.valueOf(parts[1])
    val schedule = parts[2]
    var log = "$seed:$input"
    var saved: Checkpoint? = null
    lateinit var machine: P.Machine
    var pos = 0
    var persisted = false
    var downloaded = false

    fun record(value: String) {
        log += "/$value"
        when (schedule[pos++]) {
            '!' -> throw Cut()
            '~' -> machine.cancel()
        }
    }

    override suspend fun load(): Checkpoint? {
        val r = saved
        log += if (r == null) "/L0:${machine.state}:$input" else "/L${r.step}:${r.state}:${r.event}"
        return r
    }

    override suspend fun compareAndSet(previous: Checkpoint?, next: Checkpoint): Boolean {
        check(saved == previous)
        saved = next
        record((if (next.pending) "I" else "C") + "${next.step}:${next.state}:${next.event}")
        return true
    }

    suspend fun <T> action(name: String, step: Int, event: T): T {
        check(saved?.pending == true && saved?.step == step && saved?.state == machine.state.name)
        try {
            machine.send(input)
            error("overlapping send accepted")
        } catch (e: P.Machine.MachineError) { check(e.reason == P.Machine.Failure.Busy) }
        record("A$step:$name:Busy")
        return event
    }

    override suspend fun onPersistFallback(step: Int): P.PersistFallbackResult {
        check(!persisted)
        persisted = true
        return action("PersistFallback", step, P.PersistFallbackResult.Persisted)
    }
    override suspend fun onCheckFallback(step: Int) =
        action("CheckFallback", step, if (persisted) P.CheckFallbackResult.Persisted else P.CheckFallbackResult.WriteFailed)
    override suspend fun onDownloadFull(step: Int): P.DownloadFullResult {
        check(persisted && !downloaded)
        downloaded = true
        return action("DownloadFull", step, P.DownloadFullResult.DownloadFinished)
    }
    override suspend fun onCheckDownload(step: Int) =
        action("CheckDownload", step, if (downloaded) P.CheckDownloadResult.BundleFound else P.CheckDownloadResult.BundleMissing)
    override suspend fun onVerify(step: Int): Unit {
        check(downloaded || input == P.Event.Built)
        return action("Verify", step, Unit)
    }

    suspend fun replay(): String {
        for (n in 0..schedule.length) {
            machine = P.Machine(this, maxSteps = 6, storage = this, initialState = if (n == 0) seed else P.State.Verifying)
            try {
                val end = if (n == 0) machine.send(input) else machine.resume()
                check(machine.state == end)
                return log + "/D:$end"
            } catch (_: Cut) { log += "!" }
              catch (e: P.Machine.MachineError) {
                check(e.reason == P.Machine.Failure.Cancelled)
                log += "~"
            }
        }
        error("did not terminate")
    }
}

suspend fun main() {
    while (true) {
        val line = readlnOrNull() ?: break
        println(Probe(line.split(" ")).replay())
    }
}
