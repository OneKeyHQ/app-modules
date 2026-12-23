import generated.decisions.DeliveryDecisions as Policy

private class HandlerFailure : Exception()

private class Actions : Policy.Actions {
    var interrupt: Policy.Machine? = null
    var downloads = 0
    val steps = mutableListOf<Int>()

    private var checks = 0
    override suspend fun onCheckFallback(step: Int): Policy.Event? {
        check(step == 1 && steps == listOf(1))
        return if (++checks == 1) null else Policy.Event.Persisted
    }
    override suspend fun onCheckDownload(step: Int): Policy.Event? = throw AssertionError()

    override suspend fun onPersistFallback(step: Int): Policy.Event {
        steps.add(step)
        interrupt?.let { machine ->
            interrupt = null
            expectFailure(Policy.Machine.Failure.Busy) { machine.send(Policy.Event.Built) }
            machine.cancel()
        }
        return Policy.Event.Persisted
    }

    override suspend fun onDownloadFull(step: Int): Policy.Event? {
        steps.add(step)
        downloads++
        return null
    }

    override suspend fun onVerify(step: Int): Policy.Event? = throw HandlerFailure()
}

private suspend fun expectFailure(reason: Policy.Machine.Failure, block: suspend () -> Unit) {
    try {
        block()
        throw AssertionError()
    } catch (e: Policy.Machine.MachineError) {
        check(e.reason == reason)
    }
}

suspend fun main() {
    val actions = Actions()
    val machine = Policy.Machine(actions)
    actions.interrupt = machine
    expectFailure(Policy.Machine.Failure.Cancelled) { machine.send(Policy.Event.BaseMissing) }
    check(machine.state == Policy.State.Reconstruct && actions.downloads == 0)
    try {
        machine.send(Policy.Event.Built)
        throw AssertionError()
    } catch (_: HandlerFailure) {}
    check(machine.send(Policy.Event.BaseMissing) == Policy.State.Full)
    check(machine.send(Policy.Event.BaseMissing) == Policy.State.Full)
    check(actions.downloads == 1)

    val limited = Policy.Machine(actions, maxSteps = 1)
    expectFailure(Policy.Machine.Failure.StepLimit) { limited.send(Policy.Event.BaseMissing) }
    check(limited.state == Policy.State.Saving && actions.downloads == 1)
    check(limited.send(Policy.Event.Persisted) == Policy.State.Full)
    check(actions.downloads == 2)
    durable()
    val terminal = Policy.Machine(Actions())
    check(terminal.send(Policy.Event.SignatureRejected) == Policy.State.Stopped)
    check(terminal.state == Policy.State.Stopped)
}

private class Journal : Policy.Storage {
    private var saved: Policy.Machine.Checkpoint? = null
    private var writes = 0

    override suspend fun load() = saved
    override suspend fun compareAndSet(previous: Policy.Machine.Checkpoint?, next: Policy.Machine.Checkpoint): Boolean {
        check(previous == saved)
        writes++
        if (writes == 2) return false
        saved = next
        if (writes == 3) throw HandlerFailure()
        return true
    }
}

private suspend fun durable() {
    val journal = Journal()
    val actions = Actions()
    fun restart() = Policy.Machine(actions, storage = journal)
    val first = restart()
    expectFailure(Policy.Machine.Failure.Conflict) { first.send(Policy.Event.BaseMissing) }
    check(first.state == Policy.State.Reconstruct)
    expectFailure(Policy.Machine.Failure.RecoveryRequired) { restart().resume() }
    try {
        restart().resume()
        throw AssertionError()
    } catch (_: HandlerFailure) {}
    expectFailure(Policy.Machine.Failure.RecoveryRequired) { restart().send(Policy.Event.Built) }
    check(restart().resume() == Policy.State.Full)
    check(restart().resume() == Policy.State.Full)
    check(actions.steps == listOf(1, 2))
}
