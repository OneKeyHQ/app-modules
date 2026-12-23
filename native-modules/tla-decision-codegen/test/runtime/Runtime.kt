import generated.decisions.DeliveryDecisions as Policy

private class HandlerFailure : Exception()

private class Actions : Policy.Actions {
    var interrupt: Policy.Machine? = null
    var downloads = 0

    override suspend fun onPersistFallback(): Policy.Event {
        interrupt?.let { machine ->
            interrupt = null
            expectFailure(Policy.MachineFailure.Busy) { machine.send(Policy.Event.Built) }
            machine.cancel()
        }
        return Policy.Event.Persisted
    }

    override suspend fun onDownloadFull(): Policy.Event? {
        downloads++
        return null
    }

    override suspend fun onVerify(): Policy.Event? = throw HandlerFailure()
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
}
