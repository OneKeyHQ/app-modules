import generated.decisions.DeliveryDecisions as Policy

private class HandlerFailure : Exception()

private class Actions : Policy.Actions {
    var interrupt: Policy.Machine? = null
    var downloads = 0
    val steps = mutableListOf<Int>()

    private var checks = 0
    override suspend fun onCheckFallback(step: Int): Policy.CheckFallbackResult {
        check(step == 1 && steps == listOf(1))
        if (++checks == 1) return Policy.CheckFallbackResult.WriteFailed
        return Policy.CheckFallbackResult.Persisted
    }
    override suspend fun onCheckDownload(step: Int): Policy.CheckDownloadResult {
        steps.add(step)
        return Policy.CheckDownloadResult.BundleFound
    }

    override suspend fun onPersistFallback(step: Int): Policy.PersistFallbackResult {
        steps.add(step)
        interrupt?.let { machine ->
            interrupt = null
            expectFailure(Policy.Machine.Failure.Busy) { machine.send(Policy.Event.Built) }
            machine.cancel()
        }
        return Policy.PersistFallbackResult.Persisted
    }

    override suspend fun onDownloadFull(step: Int): Policy.DownloadFullResult {
        steps.add(step)
        downloads++
        return Policy.DownloadFullResult.DownloadFinished
    }

    override suspend fun onVerify(step: Int){
        if (downloads == 0) throw HandlerFailure()
        steps.add(step)
    }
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
    check(machine.send(Policy.Event.BaseMissing) == Policy.State.Verifying)
    check(machine.send(Policy.Event.BaseMissing) == Policy.State.Verifying)
    check(actions.downloads == 1)

    val limited = Policy.Machine(actions, maxSteps = 1)
    expectFailure(Policy.Machine.Failure.StepLimit) { limited.send(Policy.Event.BaseMissing) }
    check(limited.state == Policy.State.Saving && actions.downloads == 1)
    expectFailure(Policy.Machine.Failure.InvalidInput) { limited.send(Policy.Event.Persisted) }
    check(limited.state == Policy.State.Saving)
    expectFailure(Policy.Machine.Failure.RecoveryRequired) { limited.send(Policy.Event.Built) }
    expectFailure(Policy.Machine.Failure.StepLimit) { limited.resume() }
    check(limited.state == Policy.State.Full)
    check(actions.downloads == 2)
    durable()
    boundaries()
    val terminal = Policy.Machine(Actions())
    check(terminal.send(Policy.Event.SignatureRejected) == Policy.State.Stopped)
    check(terminal.state == Policy.State.Stopped)
}

private class Journal(private val conflictAt: Int = 0, private val loseReplyAt: Int = 0) : Policy.Storage {
    var saved: Policy.Machine.Checkpoint? = null
    var cancelOnLoad: Policy.Machine? = null
    private var writes = 0

    override suspend fun load() = saved.also { cancelOnLoad?.cancel() }
    override suspend fun compareAndSet(previous: Policy.Machine.Checkpoint?, next: Policy.Machine.Checkpoint): Boolean {
        check(previous == saved)
        writes++
        if (writes == conflictAt) return false
        saved = next
        if (writes == loseReplyAt) throw HandlerFailure()
        return true
    }
}

private suspend fun durable() {
    val journal = Journal(conflictAt = 2, loseReplyAt = 3)
    val actions = Actions()
    fun restart() = Policy.Machine(actions, storage = journal)
    val first = restart()
    expectFailure(Policy.Machine.Failure.Conflict) { first.send(Policy.Event.BaseMissing) }
    check(first.state == Policy.State.Reconstruct)
    val pending = journal.saved
    expectFailure(Policy.Machine.Failure.InvalidInput) { restart().resume() }
    check(journal.saved == pending && pending?.pending == true)
    try {
        restart().resume()
        throw AssertionError()
    } catch (_: HandlerFailure) {}
    expectFailure(Policy.Machine.Failure.RecoveryRequired) { restart().send(Policy.Event.Built) }
    check(restart().resume() == Policy.State.Verifying)
    check(restart().resume() == Policy.State.Verifying)
    check(actions.steps == listOf(1, 2, 3, 4))
}

private suspend fun boundaries() {
    val actions = Actions()
    val journal = Journal()
    fun make() = Policy.Machine(actions, storage = journal)
    for (limit in listOf(0, -1)) {
        expectFailure(Policy.Machine.Failure.InvalidInput) { Policy.Machine(actions, maxSteps = limit) }
    }
    val machine = make()
    val id = readln()
    while (true) {
        val (policy, step, state, event, pending) = (readlnOrNull() ?: break).split(',')
        val bad = Policy.Machine.Checkpoint(policy, step.toInt(), state, event, pending.toBooleanStrict())
        journal.saved = bad
        expectFailure(Policy.Machine.Failure.InvalidCheckpoint) { machine.send(Policy.Event.Built) }
        expectFailure(Policy.Machine.Failure.InvalidCheckpoint) { machine.resume() }
        check(machine.state == Policy.State.Reconstruct && journal.saved == bad)
    }
    journal.saved = null
    check(machine.resume() == Policy.State.Reconstruct)
    val complete = Policy.Machine.Checkpoint(id, Int.MAX_VALUE, "Full", "", false)
    journal.saved = complete
    journal.cancelOnLoad = machine
    expectFailure(Policy.Machine.Failure.Cancelled) { machine.resume() }
    check(machine.state == Policy.State.Reconstruct)
    journal.cancelOnLoad = null
    for (pending in listOf(true, false)) {
        val blocked = make()
        journal.saved = Policy.Machine.Checkpoint(id, 1, "Saving", "Persisted", pending)
        expectFailure(Policy.Machine.Failure.RecoveryRequired) { blocked.send(Policy.Event.Built) }
        check(blocked.state == Policy.State.Saving)
    }
    journal.saved = complete
    expectFailure(Policy.Machine.Failure.StepLimit) { machine.send(Policy.Event.Built) }
    val conflict = Journal(conflictAt = 1)
    expectFailure(Policy.Machine.Failure.Conflict) {
        Policy.Machine(actions, storage = conflict).send(Policy.Event.BaseMissing)
    }
    check(actions.steps.isEmpty() && conflict.saved == null)
    journal.saved = complete.copy(event = "DownloadFinished", pending = true)
    expectFailure(Policy.Machine.Failure.StepLimit) { make().resume() }
    check(actions.steps == listOf(Int.MAX_VALUE) && journal.saved?.event == "BundleFound")
    journal.saved = null
    check(make().send(Policy.Event.BaseMissing) == Policy.State.Verifying)
    val second = make()
    check(second.send(Policy.Event.BaseMissing) == Policy.State.Verifying)
    check(actions.steps == listOf(Int.MAX_VALUE, 1, 2, 3, 4))
    journal.saved = null
    expectFailure(Policy.Machine.Failure.InvalidCheckpoint) { second.resume() }
}
