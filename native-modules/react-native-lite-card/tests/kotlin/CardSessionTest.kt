package com.onekeyfe.reactnativelitecard.onekeyLite

import android.app.Activity
import android.nfc.tech.IsoDep
import android.os.Handler
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import com.facebook.react.bridge.ReactApplicationContext
import com.onekeyfe.reactnativelitecard.nfc.NfcForegroundDispatch
import com.onekeyfe.reactnativelitecard.nfc.NfcUtils
import com.onekeyfe.reactnativelitecard.onekeyLite.nfc.exchange
import com.onekeyfe.reactnativelitecard.nfc.NFCExceptions
import com.onekeyfe.reactnativelitecard.onekeyLite.nfc.Probe
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.v2HasBackup
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.v2HasPin
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.SendResponse
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.PinResult
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.pinResult
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.retryCount
import com.margelo.nitro.nativelogger.OneKeyLog
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*

private var assertions = 0
internal fun expect(value: Boolean, scenario: String) {
    check(value) { scenario }
    assertions++
}
private fun CountDownLatch.awaitBounded() {
    check(await(5, TimeUnit.SECONDS)) { "Controlled operation did not advance" }
}
private fun write(session: OneKeyLiteCard.CardSession, expected: String? = session.cardState.serialNum) =
    OneKeyLiteCard.setMnemonic(session, "12345678901234567890123456789012345678900000001", "synthetic-pin", false, expected)
private fun phases(tag: IsoDep) = Probe.events.filter { it.connection.isoDep === tag }.map { it.phase }

private fun checkDispatch() {
    val host = ReactApplicationContext()
    val dispatch = NfcForegroundDispatch(host)
    val alias = Activity()
    val activity = FragmentActivity()
    host.currentActivity = alias
    dispatch.onHostResume()
    Handler.drain()
    for (invalid in listOf(null, alias, FragmentActivity().apply { isFinishing = true },
        FragmentActivity().apply { isDestroyed = true },
        FragmentActivity().apply { lifecycle.currentState = Lifecycle.State.STARTED })) {
        host.currentActivity = invalid
        checkNotNull(host.receiver).broadcastOn()
        Handler.drain()
        expect(NfcUtils.dispatches.isEmpty(), "Invalid host never enables foreground dispatch")
    }
    dispatch.onHostPause()
    host.currentActivity = activity
    activity.lifecycle.currentState = Lifecycle.State.STARTED
    dispatch.onHostResume()
    activity.lifecycle.currentState = Lifecycle.State.RESUMED
    Handler.drain()
    checkNotNull(host.receiver).broadcastOn()
    Handler.drain()
    expect(NfcUtils.dispatches == listOf("start" to activity, "start" to activity),
        "Resume and NFC-on both enable dispatch on a resumed host")
    checkNotNull(host.receiver).broadcastOn()
    host.currentActivity = alias
    dispatch.onHostPause()
    dispatch.onHostDestroy()
    Handler.drain()
    expect(host.receiver == null && NfcUtils.dispatches.drop(2) == listOf("stop" to activity),
        "Pause stops the original owner once and removes pending starts and the receiver")
    host.currentActivity = activity
    dispatch.onHostResume()
    dispatch.dispose()
    Handler.drain()
    expect(host.receiver == null && NfcUtils.dispatches.size == 3, "Disposal cancels a queued resume")
    println("PASS foreground dispatch host changes and receiver cleanup")
}

private suspend fun checkTransport() = coroutineScope {
    val queue = NfcTagQueue()
    val stages = listOf("status", "connect", "timeout", "transceive")
    for ((index, stage) in stages.withIndex()) {
        Probe.reset()
        val tag = IsoDep("expired", failStage = stage)
        val pending = PendingTag(tag)
        expect(queue.offer(pending), "A fresh discovery can be queued")
        expect(queue.acquire {} === tag, "An unconnected discovery can be acquired")
        Probe.hook = { _, phase ->
            if (phase == "construct") {
                tag.isConnected = false
                tag.exchange(byteArrayOf(1))
            }
        }
        val error = runCatching { OneKeyLiteCard.withCardSession(tag) { write(it) } }.exceptionOrNull()
        expect(error is NFCExceptions.TagUnavailableException && error.code == 2001 &&
            error.message == null && error.cause == null, "Revocation returns only the connection error")
        expect(tag.calls == stages.take(index + 1), "No further transport calls after revocation")
        expect(phases(tag) == listOf("construct", "finalize"), "No card operation after revocation")
        queue.forget(tag)
        val next = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
        expect(!next.isCompleted, "Never reuse a failed connection even if it still reports connected")
        val fresh = IsoDep("fresh")
        expect(queue.offer(PendingTag(fresh)) && next.await() === fresh, "A new tap unblocks acquisition")
        Probe.hook = { _, _ -> }
        expect(fresh.exchange(byteArrayOf(1))!!.contentEquals(byteArrayOf(1)) && fresh.timeout == 15000,
            "Fresh connection keeps timeout and response")
        expect(OneKeyLiteCard.withCardSession(fresh) { write(it) }, "Fresh session succeeds after failure")
    }
    val cached = IsoDep("cached", failStage = "status")
    expect(queue.offer(PendingTag(cached)) && queue.acquire {} === cached, "Fresh tag does not require a status probe")
    expect(runCatching { queue.acquire {} }.exceptionOrNull() is NFCExceptions.TagUnavailableException,
        "A revoked cached tag fails the current operation explicitly")
    val waiter = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
    expect(!waiter.isCompleted, "A failed cache cannot deliver a card")
    queue.cancel()
    expect(waiter.await() == null,
        "Failed cache is cleared and a later wait can be cancelled")
    val expired = PendingTag(IsoDep("expired"))
    val fresh = PendingTag(IsoDep("fresh"))
    expect(queue.offer(expired), "Passive discovery queued")
    queue.discard(expired)
    expect(queue.offer(fresh), "Discarded passive failure frees the slot")
    queue.discard(expired)
    expect(queue.acquire {} === fresh.isoDep, "Late discard cannot remove a newer tap")
    println("PASS revoked tag boundaries, cleanup and rediscovery")
}

fun main() = runBlocking {
    withTimeout(20_000) {
        checkDispatch()
        checkTransport()
        Probe.reset()
        val active = IsoDep("active")
        val passive = PendingTag(IsoDep("passive"))
        val otherClient = IsoDep("other-client")
        val cancelledClient = IsoDep("cancelled-client")
        val phaseEntered = CountDownLatch(1)
        val phaseRelease = CountDownLatch(1)
        Probe.hook = { connection, phase ->
            if (connection.isoDep === active && phase == "setup") {
                phaseEntered.countDown()
                phaseRelease.awaitBounded()
            }
        }
        val firstClient = async(Dispatchers.IO) { OneKeyLiteCard.withCardSession(active) { write(it) } }
        withContext(Dispatchers.IO) { phaseEntered.awaitBounded() }
        try {
            expect(OneKeyLiteCard.tryDiscover(passive) == null, "Busy passive discovery must skip")
            expect(phases(passive.isoDep).isEmpty(), "Busy discovery must not construct a connection")
            expect(!passive.isoDep.isConnected, "Skipped fresh tag remains unconnected")
            // Separate callers share the process singleton, like separate module/runtime instances.
            val secondClient = async(Dispatchers.IO, start = CoroutineStart.UNDISPATCHED) {
                OneKeyLiteCard.withCardSession(otherClient) { write(it) }
            }
            val cancelled = launch(Dispatchers.IO, start = CoroutineStart.UNDISPATCHED) {
                OneKeyLiteCard.withCardSession(cancelledClient) { write(it) }
            }
            cancelled.cancelAndJoin()
            expect(phases(cancelledClient).isEmpty(), "Cancelled gate waiter must not initialize or write")
            expect(phases(otherClient).isEmpty(), "Second active client waits for full operation")
            phaseRelease.countDown()
            expect(firstClient.await() && secondClient.await(), "Both serialized active clients complete")
        } finally {
            phaseRelease.countDown()
        }
        expect(phases(active) == listOf("construct", "info", "setup", "verify", "backup", "finalize"), "Full write phases belong to one connection")
        val firstOwner = Probe.events.first().connection
        expect(Probe.events.filter { it.connection.isoDep === active }.all { it.connection === firstOwner }, "Every active phase uses the checked instance")
        expect(Probe.events.indexOfFirst { it.connection.isoDep === active && it.phase == "finalize" } <
            Probe.events.indexOfFirst { it.connection.isoDep === otherClient }, "Finalize precedes next client construction")
        expect(Probe.finalized.get() == 2, "Each active owner finalizes once")
        expect(OneKeyLiteCard.withCardSession(passive.claim()) { write(it) }, "Busy-skipped unconnected tag remains available to active acquisition")
        expect(passive.isClaimed(), "Acquisition marks the exact discovery token consumed")
        expect(OneKeyLiteCard.tryDiscover(passive) == null, "Consumed discovery must not run later")
        expect(Probe.finalized.get() == 3, "Skipped discovery does not finalize another owner")
        println("PASS shared operation ownership, passive skip and cancelled waiter")

        for ((expected, serial) in listOf(
            "different" to "matching", "" to "matching", "" to "", "matching" to "",
            NfcConstant.NOT_MATCH_DEVICE to NfcConstant.NOT_MATCH_DEVICE
        )) {
            Probe.reset()
            val tag = IsoDep("guard-case", serial)
            val result = runCatching { OneKeyLiteCard.withCardSession(tag) {
                try { write(it, expected) } finally {
                    expect(it.callbackState?.serialNum == serial, "Mismatch preserves the checked card for retap")
                }
            } }
            expect((result.exceptionOrNull() as? NFCExceptions)?.code == 2003, "Mismatch and unavailable identity return existing error")
            expect(phases(tag) == listOf("construct", "info", "finalize"), "Mismatch performs no PIN or backup phase")
            expect(Probe.finalized.get() == 1, "Mismatch finalizes once")
        }
        Probe.reset()
        val unguarded = IsoDep("unguarded", "")
        expect(OneKeyLiteCard.withCardSession(unguarded) { write(it, null) }, "Omitted guard retains existing write behavior")
        for (newCard in listOf(false, true)) {
            for (overwrite in listOf(false, true)) {
                for (backedUp in listOf(false, true)) {
                    val tag = IsoDep("v2", newCard = newCard, backedUp = backedUp)
                    val result = runCatching {
                        OneKeyLiteCard.withCardSession(tag) {
                            val written = OneKeyLiteCard.setMnemonic(it, "1234", "synthetic-pin", overwrite, tag.serial)
                            expect(it.callbackState?.hasBackup == true && !it.cardState.isNewCard, "Successful V2 write reports current state")
                            written
                        }
                    }
                    val allowed = !backedUp && (newCard != overwrite)
                    val commands = when {
                        !allowed -> emptyList()
                        newCard -> listOf("setup", "verify", "backup")
                        else -> listOf("verify", "backup")
                    }
                    expect(phases(tag) == listOf("construct", "info") + commands + "finalize",
                        "V2 must never reinitialize a PIN or write over a backup")
                    expect(if (allowed) result.getOrNull() == true else result.exceptionOrNull() is NFCExceptions,
                        "V2 rejects occupied cards and stale write modes")
                }
            }
        }
        expect(v2HasPin("00") == true && v2HasPin("01") == true && v2HasPin("02") == false, "PIN flags")
        expect(v2HasBackup("00") == false && v2HasBackup("02") == true && v2HasBackup("01") == null, "Backup flags")
        for (flag in listOf(null, "", "03", "FF", "0000", "0200")) {
            expect(v2HasBackup(flag) == null && v2HasPin(flag) == null, "Malformed status fails closed")
        }
        checkPinOutcomes()
        expect(!SendResponse("", 0x90.toByte(), 0).isSuccess(), "An unparsed status cannot prove PIN success")
        val occupied = IsoDep("occupied", newCard = false, backedUp = true)
        expect(runCatching {
            OneKeyLiteCard.withCardSession(occupied) {
                OneKeyLiteCard.setMnemonic(it, "12", "synthetic-pin", true, occupied.serial)
            }
        }.exceptionOrNull() is NFCExceptions.InitializedException, "Occupied V2 reports an existing backup")
        expect(OneKeyLiteCard.withCardSession(occupied) {
            OneKeyLiteCard.getMnemonicWithPin(it, "synthetic-pin")
        } == "synthetic-result", "Refused overwrite leaves import available")
        expect(phases(occupied) == listOf("construct", "info", "finalize", "construct", "info", "verify", "export", "finalize"),
            "Only import may verify the existing backup")

        val resumed = IsoDep("resumed", newCard = false)
        OneKeyLiteCard.withCardSession(resumed) {
            it.connection.verifyResult = PinResult.Wrong(7)
            val error = runCatching {
                OneKeyLiteCard.setMnemonic(it, "12", "synthetic-pin", true, resumed.serial)
            }.exceptionOrNull()
            expect(error is NFCExceptions.PasswordWrongException && it.callbackState?.pinRetryCount == 7,
                "Resume reports the remaining attempts without mutating the PIN")
        }
        expect(phases(resumed) == listOf("construct", "info", "verify", "finalize"), "Wrong PIN stops before backup")
        suspend fun refusedContinuation(tag: IsoDep, serial: String? = null): Throwable? {
            val error = runCatching {
                OneKeyLiteCard.withCardSession(tag) {
                    OneKeyLiteCard.setMnemonic(it, "12", "synthetic-pin", true, serial)
                }
            }.exceptionOrNull()
            expect(phases(tag) == listOf("construct", "info", "finalize"), "Refusal precedes PIN and write")
            return error
        }
        expect(refusedContinuation(IsoDep("missing", newCard = false)) is NFCExceptions.DeviceMismatchException,
            "PIN-only continuation requires identity")
        expect(refusedContinuation(IsoDep("fresh")) is NFCExceptions.ConnectionFailException,
            "Fresh card cannot resume")
        for (serial in listOf(null, "", "other")) {
            val error = refusedContinuation(IsoDep("occupied", newCard = false, backedUp = true), serial)
            expect(if (serial == null) error is NFCExceptions.InitializedException else error is NFCExceptions.DeviceMismatchException,
                "Only an explicit mismatch takes precedence over an existing backup")
        }
        val v1 = IsoDep("v1", newCard = false, backedUp = true, v2 = false)
        expect(OneKeyLiteCard.withCardSession(v1) {
            OneKeyLiteCard.setMnemonic(it, "1234", "synthetic-pin", true, v1.serial)
        }, "V1 retains explicit overwrite")
        expect(phases(v1) == listOf("construct", "info", "verify", "backup", "finalize"), "V1 uses existing PIN")
        println("PASS V2 resume and V1 overwrite")

        for (v2 in listOf(false, true)) {
            for ((expected, serial) in listOf(
                "verified-card" to "other-card", "" to "verified-card",
                "" to "", "verified-card" to "",
                NfcConstant.NOT_MATCH_DEVICE to NfcConstant.NOT_MATCH_DEVICE
            )) {
                Probe.reset()
                val tag = IsoDep("pin-mismatch", serial, newCard = false, backedUp = true, v2 = v2)
                val result = runCatching {
                    OneKeyLiteCard.withCardSession(tag) {
                        OneKeyLiteCard.changPin(it, "synthetic-old-pin", "synthetic-new-pin", expected)
                    }
                }
                expect((result.exceptionOrNull() as? NFCExceptions)?.code == 2003, "PIN identity mismatch returns DeviceMismatch")
                expect(phases(tag) == listOf("construct", "info", "finalize"), "Mismatching card executes no PIN command")
                expect(Probe.finalized.get() == 1, "Rejected PIN change releases its session once")
            }
            for (expected in listOf("verified-card", null)) {
                Probe.reset()
                val tag = IsoDep("pin-success", "verified-card", newCard = false, backedUp = true, v2 = v2)
                expect(OneKeyLiteCard.withCardSession(tag) {
                    OneKeyLiteCard.changPin(it, "synthetic-old-pin", "synthetic-new-pin", expected)
                }, "Matching or omitted PIN identity retains successful mutation")
                expect(phases(tag) == listOf("construct", "info", "change", "finalize"), "PIN change uses the identity-checked connection")
            }
        }
        println("PASS PIN change identity before mutation on V1/V2")

        for (v2 in listOf(false, true)) {
            val maxDigits = (if (v2) 65511 else 65535) * 2
            for (overwrite in listOf(false, true)) {
                for (input in listOf(null, "", "g", "12g", " 1", "0x1", "1\u0000", "１２", "a".repeat(maxDigits + 1))) {
                    Probe.reset()
                    OneKeyLog.messages.clear()
                    val tag = IsoDep("invalid-input", newCard = !overwrite, backedUp = overwrite, v2 = v2)
                    val result = runCatching {
                        OneKeyLiteCard.withCardSession(tag) {
                            OneKeyLiteCard.setMnemonic(it, input, "synthetic-pin", overwrite)
                        }
                    }
                    expect((result.exceptionOrNull() as? NFCExceptions)?.code == 4000, "Invalid input returns existing execution error")
                    expect(phases(tag) == listOf("construct", "info", "finalize"), "Input rejection precedes PIN, reset, overwrite and backup phases")
                    val reason = when {
                        input == null -> "missing"
                        input.isEmpty() -> "empty"
                        input.length > maxDigits -> "too_large"
                        else -> "non_hex"
                    }
                    expect(OneKeyLog.messages.filter { it.contains("stage=input_preflight") } == listOf(
                        "operation=setMnemonic stage=input_preflight inputPresent=${input != null} inputChars=${input?.length ?: 0} odd=${(input?.length ?: 0) % 2 != 0} versionKnown=true cardVersion=${if (v2) 2 else 1} overwrite=$overwrite reason=$reason accepted=false"
                    ), "Preflight logs only exact allowlisted rejection metadata")
                }
            }
            for (input in listOf("1", "AbC", "12", "a".repeat(maxDigits - 1), "a".repeat(maxDigits))) {
                Probe.reset()
                OneKeyLog.messages.clear()
                val tag = IsoDep("valid-input", v2 = v2)
                expect(OneKeyLiteCard.withCardSession(tag) {
                    OneKeyLiteCard.setMnemonic(it, input, "synthetic-pin")
                }, "Odd/even input and decoded-byte boundaries retain write phases")
                expect(phases(tag) == listOf("construct", "info", "setup", "verify", "backup", "finalize"), "Valid input executes original write sequence")
                expect(OneKeyLog.messages.filter { it.contains("stage=input_preflight") } == listOf(
                    "operation=setMnemonic stage=input_preflight inputPresent=true inputChars=${input.length} odd=${input.length % 2 != 0} versionKnown=true cardVersion=${if (v2) 2 else 1} overwrite=false reason=accepted accepted=true"
                ), "Accepted preflight logs correct counts and parity without input")
            }
        }
        for (input in listOf("12345678901234567890123456789012345678900000001", "PRIVATE-SEED-CERT-KEY-WALLET\n/path/user@host")) {
            Probe.reset()
            OneKeyLog.messages.clear()
            val privatePin = "PRIVATE-PIN"
            val privateSerial = "PRIVATE-SERIAL"
            val result = runCatching {
                OneKeyLiteCard.withCardSession(IsoDep("private", privateSerial)) {
                    OneKeyLiteCard.setMnemonic(it, input, privatePin, false, privateSerial)
                }
            }
            expect(result.isSuccess == input.all { it in '0'..'9' }, "Privacy fixture retains validation result")
            val allowed = listOf(
                Regex("operation=setMnemonic stage=input_preflight inputPresent=(true|false) inputChars=[0-9]+ odd=(true|false) versionKnown=true cardVersion=[12] overwrite=(true|false) reason=(missing|empty|too_large|non_hex|accepted) accepted=(true|false)"),
                Regex("operation=setMnemonic stage=card_state isNewCard=(true|false) hasBackup=(true|false) overwrite=(true|false) wallTimeMs=[0-9]+"),
                Regex("operation=setMnemonic stage=(identity_mismatch|already_initialized|overwrite_verify_begin|set_pin_begin|verify_pin_begin|backup_begin)"),
                Regex("operation=setMnemonic stage=(overwrite_verify_result|set_pin_result|verify_pin_result|backup_result) success=(true|false)")
            )
            for (line in OneKeyLog.messages) {
                expect(allowed.any { it.matches(line) }, "Every captured log field is allowlisted without extra text")
                expect(listOf(input, privatePin, privateSerial, "PRIVATE-SEED", "/path/user@host").none { line.contains(it) }, "No synthetic sensitive input, path or identity appears in logs")
            }
        }
        Probe.reset()
        OneKeyLog.throwPreflight = true
        expect(runCatching { OneKeyLiteCard.withCardSession(IsoDep("logger-failure")) {
            OneKeyLiteCard.setMnemonic(it, "PRIVATE-INVALID", "PRIVATE-PIN")
        } }.exceptionOrNull() is NFCExceptions.ExecFailureException, "Logger failure preserves existing input error")
        Probe.reset()
        expect(OneKeyLiteCard.withCardSession(IsoDep("logger-success")) {
            OneKeyLiteCard.setMnemonic(it, "123", "PRIVATE-PIN")
        }, "Logger failure preserves accepted input and successful operation")
        OneKeyLog.throwPreflight = false
        println("PASS input preflight without PIN or write side effects")

        for (failure in listOf("construct", "info", "setup", "verify", "backup")) {
            Probe.reset()
            val failed = IsoDep("failure-case", failStage = failure)
            val result = runCatching { OneKeyLiteCard.withCardSession(failed) {
                try { write(it) } finally {
                    expect(it.callbackState == null, "Interrupted setup or write cannot report the old empty state")
                }
            } }
            expect((result.exceptionOrNull() as? NFCExceptions)?.code == 2001, "Native failure is preserved")
            expect(Probe.finalized.get() == 1 && Probe.current == null, "Every failure releases and finalizes once")
            val next = IsoDep("after-failure")
            expect(OneKeyLiteCard.withCardSession(next) { write(it) }, "A subsequent operation succeeds after failure")
            expect(Probe.finalized.get() == 2, "Subsequent owner also finalizes once")
        }
        Probe.reset()
        val thrown = IsoDep("execution-failure")
        expect(runCatching {
            OneKeyLiteCard.withCardSession(thrown) { throw NFCExceptions.ExecFailureException() }
        }.exceptionOrNull() is NFCExceptions.ExecFailureException, "Execution exception is preserved")
        expect(Probe.finalized.get() == 1 && Probe.current == null, "Execution failure releases once")
        val afterThrown = IsoDep("after-execution-failure")
        expect(OneKeyLiteCard.withCardSession(afterThrown) { write(it) }, "Reentry after execution failure succeeds")
        println("PASS initialization and command failure cleanup")

        Probe.reset()
        val staleBefore = PendingTag(IsoDep("consumed-before-discovery"))
        staleBefore.claim()
        expect(OneKeyLiteCard.tryDiscover(staleBefore) == null && Probe.events.isEmpty(), "Consumed token is ignored before inspection")
        val staleDuring = PendingTag(IsoDep("consumed-during-discovery"))
        Probe.hook = { connection, phase ->
            if (connection.isoDep === staleDuring.isoDep && phase == "construct") staleDuring.claim()
        }
        expect(OneKeyLiteCard.tryDiscover(staleDuring) == null, "Consumed passive inspection discards its result")
        expect(staleDuring.isClaimed(), "A token may be consumed during passive initialization")
        expect(Probe.current == null && Probe.finalized.get() == 1, "Consumed passive owner still releases")
        Probe.hook = { _, _ -> }

        val queue = NfcTagQueue()
        val queued = PendingTag(IsoDep("queued"))
        val newer = PendingTag(IsoDep("newer"))
        expect(queue.offer(queued), "Fresh discovery can be queued")
        expect(queue.offer(newer), "A rapid retap replaces a buffered discovery")
        expect(queued.isClaimed() && OneKeyLiteCard.tryDiscover(queued) == null,
            "The displaced discovery no longer triggers passive work")
        queue.discard(queued)
        val acquired = queue.acquire {}
        expect(acquired === newer.isoDep && newer.isClaimed(), "Late cleanup preserves the latest discovery")
        expect(OneKeyLiteCard.tryDiscover(newer) == null, "Consumed discovery becomes stale")
        val waiting = async(start = CoroutineStart.UNDISPATCHED) {
            queue.acquire {}?.let { tag -> OneKeyLiteCard.withCardSession(tag) { write(it) } }
        }
        val delivered = PendingTag(IsoDep("delivered-to-waiter"))
        val following = PendingTag(IsoDep("following"))
        expect(queue.offer(delivered) && queue.offer(following), "A direct handoff leaves room for the next tap")
        expect(waiting.await() == true && phases(delivered.isoDep).contains("backup"),
            "A new tap never replaces the active operation's tag")
        expect(queue.acquire {} === following.isoDep, "Next operation gets the following tap")
        val cancelled = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
        queue.cancel()
        expect(queue.offer(PendingTag(IsoDep("after-cancel"))),
            "A cancelled waiter and a subsequent tap are independent")
        expect(cancelled.await() == null && Probe.current == null, "Cancellation holds no session")
        expect(queue.acquire {}?.label == "after-cancel", "A tap after cancellation remains available")

        val lateOwner = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
        val handedOff = PendingTag(IsoDep("handed-off").apply { isConnected = true })
        val lost = PendingTag(IsoDep("lost"))
        expect(queue.offer(handedOff) && queue.offer(lost), "A new discovery may follow a direct handoff")
        queue.discard(lost)
        expect(lateOwner.await() === handedOff.isoDep, "Losing the next tag must not switch the in-flight owner")
        val retry = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
        expect(!retry.isCompleted && handedOff.isoDep.calls.isEmpty(), "Late handoff cannot restore a superseded connection")
        val replacement = PendingTag(IsoDep("replacement"))
        expect(queue.offer(replacement) && retry.await() === replacement.isoDep, "Only a fresh tap can satisfy the retry")
        replacement.isoDep.isConnected = true
        expect(queue.acquire {} === replacement.isoDep, "The connected replacement still supports same-tap reuse")
        val beforePoll = queue.beginAcquisition()
        queue.cancel()
        val immediateTap = PendingTag(IsoDep("immediate-retap"))
        expect(queue.offer(immediateTap), "A retap may arrive before the cancelled coroutine starts")
        expect(queue.acquire(beforePoll) { error("Cancelled request cannot select a source") } == null &&
            !immediateTap.isClaimed(), "Cancellation survives a newer discovery before poll")
        expect(queue.acquire {} === immediateTap.isoDep, "Only the next operation can claim the retap")
        val earlier = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
        val activeWaiter = async(start = CoroutineStart.UNDISPATCHED) { queue.acquire {} }
        queue.cancel()
        val remainingTap = PendingTag(IsoDep("remaining-request"))
        expect(queue.offer(remainingTap) && activeWaiter.await() == null && earlier.await() === remainingTap.isoDep,
            "A single cancel targets the active dialog and preserves an earlier waiter")
        println("PASS consumed discovery and channel delivery")

        Probe.reset()
        val callbackTag = IsoDep("callback-owner")
        val callbackState = OneKeyLiteCard.withCardSession(callbackTag) { write(it); it.cardState }
        expect(Probe.current == null, "Ownership releases before caller completion callback")
        val callbackResult = OneKeyLiteCard.withCardSession(IsoDep("callback-reentry")) { write(it) }
        expect(callbackResult && callbackState.serialNum == "callback-owner", "Callback reentry uses a new owner and preserves earlier state")
        expect(Probe.finalized.get() == 2, "Reentrant completions each finalize once")
        println("PASS completion reentry with local state")
        checkModuleRetries()
    }
    println("CardSession: $assertions assertions passed")
}

private suspend fun checkPinOutcomes() {
    fun response(word: Int, parsed: Boolean = false) =
        SendResponse("", (word shr 8).toByte(), word.toByte(), parseSuccess = parsed)

    val certificate = SendResponse("01029000", 0x90.toByte(), 0, "0102")
    expect(certificate.rawCertificateData() == "0102", "Raw certificate data reaches TLV decoding before channel setup")
    expect(!certificate.isSuccess() && certificate.pinResult { error("Unexpected retry read") } == PinResult.Failure,
        "Raw success cannot authorize a protected command")
    for (rejected in listOf(certificate.copy(data = null), certificate.copy(data = ""),
        certificate.copy(sw1 = 0x6f), certificate.copy(sw2 = 1))) {
        expect(rejected.rawCertificateData() == null, "A certificate requires data and exactly 9000")
    }

    for (raw in listOf(null, "", "0b", "64", "ff", "0001", "zz", "ffffffffffff")) {
        val retry = response(0x9000, true).copy(data = raw).retryCount()
        expect(response(0x9b01).pinResult { retry } == PinResult.Failure, "Invalid retry response fails closed")
    }
    expect(response(0x9000).copy(data = "03").retryCount() == NfcConstant.GET_RETRY_NUM_INTERRUPT_STATUS,
        "An unparsed retry response is unusable")
    expect(response(0x9000, true).copy(data = "0A").retryCount() == 10, "Valid retry response")
    for ((count, expected) in listOf(
        0 to PinResult.Locked, 1 to PinResult.Wrong(1), 10 to PinResult.Wrong(10),
        11 to PinResult.Failure, 100 to PinResult.Failure, -1 to PinResult.Failure,
        NfcConstant.GET_RETRY_NUM_INTERRUPT_STATUS to PinResult.Failure
    )) {
        expect(response(0x9b01).pinResult { count } == expected, "A retry count can only describe a failure")
    }
    for ((reply, expected) in listOf(
        response(0x9000, true) to PinResult.Success, response(0x9000) to PinResult.Failure,
        response(0x9001, true) to PinResult.Failure, response(0x6983) to PinResult.Locked,
        response(0x63c0) to PinResult.Locked, response(0x63c7) to PinResult.Wrong(7),
        response(0x63cf) to PinResult.Failure, response(0x6f00) to PinResult.Failure,
        response(0x6982) to PinResult.Failure
    )) {
        val outcome = reply.pinResult { error("Unexpected retry read") }
        expect(outcome == expected, "Protected PIN outcome must match the full status and parser result")
        for (v2 in listOf(false, true)) {
            for (operation in listOf("backup", "restore", "change")) {
                val tag = IsoDep("pin", newCard = false, backedUp = operation != "backup" || !v2, v2 = v2)
                lateinit var observedSession: OneKeyLiteCard.CardSession
                val result = runCatching {
                    OneKeyLiteCard.withCardSession(tag) {
                        it.cardState.pinRetryCount = 1
                        it.connection.verifyResult = outcome
                        observedSession = it
                        when (operation) {
                            "backup" -> OneKeyLiteCard.setMnemonic(it, "ab", "000000", true, tag.serial)
                            "restore" -> OneKeyLiteCard.getMnemonicWithPin(it, "000000") == "synthetic-result"
                            else -> OneKeyLiteCard.changPin(it, "000000", "111111", tag.serial)
                        }
                    }
                }
                val expectedCode = when (expected) {
                    PinResult.Success -> null
                    PinResult.Locked -> 3005
                    PinResult.Failure -> 2001
                    is PinResult.Wrong -> 3001
                }
                expect(if (expectedCode == null) result.getOrNull() == true
                       else (result.exceptionOrNull() as? NFCExceptions)?.code == expectedCode,
                    "Backup, restore and change must agree on PIN failures")
                if (expected == PinResult.Locked) {
                    expect(observedSession.callbackState?.pinRetryCount == 0, "Lock clears the last attempt in callback state")
                }
                val commands = when {
                    operation == "change" -> listOf("change")
                    expected != PinResult.Success -> listOf("verify")
                    else -> listOf("verify", if (operation == "backup") "backup" else "export")
                }
                expect(phases(tag) == listOf("construct", "info") + commands + "finalize",
                    "PIN failure must not dispatch data, reset or retry")
            }
        }
    }
    val tag = IsoDep("reset", newCard = false, backedUp = true)
    expect(OneKeyLiteCard.withCardSession(tag) { OneKeyLiteCard.reset(it) }, "Explicit reset remains available")
    expect(phases(tag) == listOf("construct", "info", "reset", "finalize"), "Explicit reset runs once")
    println("PASS protected PIN dispatch, retry bounds and explicit reset")
}
