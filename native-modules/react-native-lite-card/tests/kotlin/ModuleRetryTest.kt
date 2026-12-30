package com.onekeyfe.reactnativelitecard.onekeyLite

import android.content.Intent
import android.nfc.Tag
import android.nfc.tech.IsoDep
import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import com.onekeyfe.reactnativelitecard.ReactNativeLiteCardModule
import com.onekeyfe.reactnativelitecard.nfc.NFCExceptions
import com.onekeyfe.reactnativelitecard.onekeyLite.nfc.Probe
import com.onekeyfe.reactnativelitecard.onekeyLite.nfc.exchange
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

internal suspend fun checkModuleRetries() {
    val context = ReactApplicationContext()
    val module = ReactNativeLiteCardModule(context)
    module.initialize()
    val replies = Channel<Array<out Any?>>(Channel.UNLIMITED)
    val callback = Callback { replies.trySend(it) }
    fun tap(tag: IsoDep) = context.listener.onNewIntent(Intent(Tag(tag)))

    suspend fun result(code: Int?, serial: String?) = withTimeout(3000) {
        val (error, data, info) = replies.receive()
        expect((error as WritableMap?)?.get("code") == code, "Expected callback code $code")
        expect(if (serial == null) info == null else (info as WritableMap)["serialNum"] == serial,
            "Only a session with card state supplies card info")
        expect((data != null) == (code == null), "Failed operations never return success data")
        expect(module.ui.receive() == 1, "Each operation opens the NFC UI")
        if (serial != null) expect(module.ui.receive() == 2, "Only initialized sessions signal connected")
        expect(module.ui.receive() == 3 && replies.tryReceive().isFailure, "One callback and UI cleanup")
    }

    try {
        Probe.reset()
        Probe.hook = { connection, phase ->
            if (connection.isoDep.failStage == "lost" && phase == "info") connection.isoDep.exchange(byteArrayOf(1))
        }
        for (previous in listOf(null, IsoDep("connected"), IsoDep("revoked", failStage = "status"))) {
            if (previous != null) {
                tap(previous)
                module.getLiteInfo(callback)
                result(null, previous.serial)
            }
            tap(IsoDep("removed", failStage = "lost"))
            expect(module.discoveries.receive()["type"] == "unknown", "Passive loss reports an unrecognized discovery")
            val finalized = Probe.finalized.get()
            module.getLiteInfo(callback)
            // Queue behind acquisition on the NFC dispatcher, before the replacement tap.
            withContext(module.coroutineContext[ContinuationInterceptor]!!) {
                expect(previous == null || previous.calls.isEmpty(), "Never probe an older tag after passive loss")
                expect(Probe.finalized.get() == finalized && replies.tryReceive().isFailure,
                    "The next read must wait for a fresh tap")
            }
            val replacement = IsoDep("replacement")
            tap(replacement)
            result(null, replacement.serial)
        }

        val beforeActiveLoss = Probe.finalized.get()
        tap(IsoDep("active-loss", failStage = "lost"))
        module.getLiteInfo(callback)
        result(2001, null)
        module.getLiteInfo(callback)
        withContext(module.coroutineContext[ContinuationInterceptor]!!) {
            expect(Probe.finalized.get() == beforeActiveLoss + 1 && replies.tryReceive().isFailure, "Active loss evicts even a cached tag reporting connected")
        }
        val retap = IsoDep("retap")
        tap(retap)
        result(null, retap.serial)
        Probe.reset()
        // Queue reset and cancel on the NFC dispatcher so reset cannot poll
        // until after cancel returns. The preceding read left a connected card.
        val dispatcher = module.coroutineContext[ContinuationInterceptor]!!
        withContext(dispatcher) {
            module.reset(callback)
            module.cancel()
        }
        withContext(dispatcher) {}
        val nextCard = IsoDep("next-card")
        tap(nextCard)
        withTimeout(3000) { module.coroutineContext[Job]!!.children.toList().joinAll() }
        expect(Probe.events.none { it.phase == "reset" }, "Cancelled reset must never reach the next card")
        expect(module.discoveries.tryReceive().getOrNull()?.get("serialNum") == nextCard.serial,
            "The new tap remains available for passive discovery")
        expect(module.ui.receive() == 1 && module.ui.receive() == 3 && module.ui.tryReceive().isFailure,
            "Cancelled reset closes the UI once without connecting")
        expect(replies.tryReceive().isFailure, "Cancelled reset cannot report a card result")
        module.getLiteInfo(callback)
        result(null, nextCard.serial)

        // Neither an idle cancel nor a cancel with a buffered discovery can
        // consume the discovery or suppress a later explicitly requested reset.
        module.cancel()
        val buffered = IsoDep("buffered")
        withContext(dispatcher) {
            tap(buffered)
            module.reset(callback)
            module.cancel()
        }
        expect(module.ui.receive() == 1 && module.ui.receive() == 3,
            "Cancellation wins before taking an already buffered tag")
        module.getLiteInfo(callback)
        result(null, buffered.serial)
        expect(Probe.events.none { it.phase == "reset" }, "An unrelated read cannot trigger reset")
        // useNFC cancels each pending native call when the screen unmounts.
        withContext(dispatcher) {
            module.reset(callback)
            module.getLiteInfo(callback)
            module.cancel()
            module.cancel()
        }
        withTimeout(3000) { module.coroutineContext[Job]!!.children.toList().joinAll() }
        expect(Probe.events.none { it.phase == "reset" } && replies.tryReceive().isFailure,
            "Cancelling both pending calls cannot strand an earlier reset")
        repeat(2) {
            expect(module.ui.receive() == 1 && module.ui.receive() == 3,
                "Each cancelled call releases its own UI")
        }
        module.cancel()
        module.reset(callback)
        result(null, buffered.serial)
        expect(Probe.events.filter { it.phase == "reset" }.single().connection.isoDep === buffered,
            "A new explicit reset still runs once on the connected card")
        println("PASS cancellation before reset acquisition and independent subsequent taps")

        Probe.reset()
        val first = IsoDep("first", failStage = "status")
        tap(first)
        module.getLiteInfo(callback)
        result(null, first.serial)
        module.setMnemonic("ab", "000000", false, first.serial, callback)
        result(2001, null)
        expect(Probe.finalized.get() == 1, "A revoked cached tag fails before another session")
        val other = IsoDep("other")
        module.setMnemonic("ab", "000000", false, first.serial, callback)
        tap(other)
        result(2003, other.serial)
        expect(Probe.events.none { it.phase == "setup" }, "Retap must still check the original serial")
        tap(IsoDep(first.label))
        module.setMnemonic("ab", "000000", false, first.serial, callback)
        result(null, first.serial)
        expect(Probe.events.count { it.phase == "backup" } == 1, "Only the matching retry writes once")

        for (passive in listOf(false, true)) {
            Probe.reset()
            val card = IsoDep("still-connected")
            Probe.hook = { _, phase ->
                if (phase == "info") throw NFCExceptions.ConnectionFailException()
            }
            if (!passive) module.getLiteInfo(callback)
            tap(card)
            if (passive) {
                expect(module.discoveries.receive()["type"] == "unknown", "Failed passive inspection reports unknown")
            } else {
                result(2001, null)
            }
            Probe.hook = { _, _ -> }
            module.getLiteInfo(callback)
            result(null, card.serial)
            expect(Probe.finalized.get() == 2, "Ordinary failure allows explicit same-tap retry in a new session")
        }
        Probe.reset()
        val old = IsoDep("old")
        val fresh = IsoDep("fresh")
        val inspecting = CountDownLatch(1)
        val release = CountDownLatch(1)
        Probe.hook = { connection, phase ->
            if (connection.isoDep === old && phase == "info") {
                inspecting.countDown()
                check(release.await(3, TimeUnit.SECONDS))
                throw NFCExceptions.TagUnavailableException()
            }
        }
        tap(old)
        try {
            expect(inspecting.await(3, TimeUnit.SECONDS), "Old tag inspection started")
            tap(fresh)
        } finally {
            release.countDown()
        }
        withTimeout(3000) {
            module.coroutineContext[Job]!!.children.toList().joinAll()
        }
        module.getLiteInfo(callback)
        result(null, fresh.serial)
        expect(module.discoveries.tryReceive().getOrNull()?.get("type") != "unknown",
            "Late failure of a superseded passive discovery cannot report an unknown card")
        println("PASS Android module retry callbacks, identity and connected card reuse")
    } finally {
        module.invalidate()
        module.cancel("test finished")
        (module.coroutineContext[ContinuationInterceptor] as ExecutorCoroutineDispatcher).close()
    }
}
