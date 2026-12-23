import generated.decisions.DeliveryDecisions as Policy

private class HandlerFailure : Exception()

private class Actions : Policy.Actions {
    var interrupt: Policy.Machine? = null
    var downloads = 0
    val steps = mutableListOf<Int>()

    override suspend fun onPersistFallback(step: Int): Policy.Event {
        steps.add(step)
        interrupt?.let { machine ->
            interrupt = null
            expectFailure(Policy.MachineFailure.Busy) { machine.send(Policy.Event.Built) }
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

private suspend fun expectFailure(reason: Policy.MachineFailure, block: suspend () -> Unit) {
    try {
        block()
        throw AssertionError()
    } catch (e: Policy.MachineError) {
        check(e.reason == reason)
    }
}

suspend fun main() {
    val actions = Actions()
    val machine = Policy.Machine(actions)
    actions.interrupt = machine
    expectFailure(Policy.MachineFailure.Cancelled) { machine.send(Policy.Event.BaseMissing) }
    check(machine.state == Policy.State.Reconstruct && actions.downloads == 0)
    try {
        machine.send(Policy.Event.Built)
        throw AssertionError()
    } catch (_: HandlerFailure) {}
    check(machine.send(Policy.Event.BaseMissing) == Policy.State.Full)
    check(machine.send(Policy.Event.BaseMissing) == Policy.State.Full)
    check(actions.downloads == 1)

    val limited = Policy.Machine(actions, maxSteps = 1)
    expectFailure(Policy.MachineFailure.StepLimit) { limited.send(Policy.Event.BaseMissing) }
    check(limited.state == Policy.State.Saving && actions.downloads == 1)
    check(limited.send(Policy.Event.Persisted) == Policy.State.Full)
    check(actions.downloads == 2)
    durable()
}

private class Journal : Policy.Storage {
    private var saved: Policy.Checkpoint? = null
    private var writes = 0

    override suspend fun load() = saved
    override suspend fun compareAndSet(previous: Policy.Checkpoint?, next: Policy.Checkpoint): Boolean {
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
    expectFailure(Policy.MachineFailure.Conflict) { first.send(Policy.Event.BaseMissing) }
    check(first.state == Policy.State.Reconstruct)
    expectFailure(Policy.MachineFailure.RecoveryRequired) { restart().resume() }
    try {
        restart().resume { pending ->
            check(pending.step == 1 && pending.effect == Policy.Effect.PersistFallback)
            Policy.Recovery.Completed(Policy.Event.Persisted)
        }
        throw AssertionError()
    } catch (_: HandlerFailure) {}
    expectFailure(Policy.MachineFailure.RecoveryRequired) { restart().send(Policy.Event.Built) }
    check(restart().resume() == Policy.State.Full)
    check(restart().resume() == Policy.State.Full)
    check(actions.steps == listOf(1, 2))
}
