package com.onekeyfe.reactnativelitecard.onekeyLite

import android.nfc.tech.IsoDep
import com.onekeyfe.reactnativelitecard.nfc.NFCExceptions
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.select

internal class NfcTagQueue {
    private val channel = Channel<PendingTag>(1)
    private var lastOffered: PendingTag? = null

    private val pending = ArrayDeque<CompletableDeferred<Unit>>()

    // Register before the coroutine is scheduled. A cancel belongs to this
    // acquisition only, never to a later tap or a subsequent operation.
    @Synchronized
    fun beginAcquisition(): Deferred<Unit> = CompletableDeferred<Unit>().also { pending.addLast(it) }

    @Synchronized
    fun cancel() {
        // The active dialog is the newest request. Teardown cancels each
        // pending call, so earlier waiters must remain reachable.
        pending.removeLastOrNull()?.complete(Unit)
    }

    @Synchronized
    fun endAcquisition(request: Deferred<Unit>) {
        pending.remove(request)
    }

    @Synchronized
    fun offer(tag: PendingTag): Boolean {
        // Only replace a buffered discovery. A direct handoff already has an owner.
        channel.tryReceive().getOrNull()?.claim()
        if (channel.trySend(tag).isFailure) return false
        lastOffered = tag
        return true
    }

    @Synchronized
    fun discard(tag: PendingTag) {
        // A waiter may already own this tag. Only drain its own slot, never a
        // subsequent discovery sent while inspection ran.
        if (lastOffered === tag) {
            channel.tryReceive()
            lastOffered = null
        }
    }

    @Synchronized
    fun forget(connection: IsoDep) {
        if (lastOffered?.isoDep === connection) lastOffered = null
    }

    private fun reusableConnection(): IsoDep? {
        // Only the latest accepted tap can be reused. A delayed receiver
        // still owns its handoff, but cannot put an older tag back in the queue.
        val previous = synchronized(this) {
            lastOffered?.takeIf { it.isClaimed() }?.isoDep
        } ?: return null
        return try {
            previous.takeIf { it.isConnected }
        } catch (_: SecurityException) {
            forget(previous)
            throw NFCExceptions.TagUnavailableException()
        }
    }

    suspend fun acquire(
        cancelled: Deferred<Unit> = beginAcquisition(),
        onSource: (String) -> Unit
    ): IsoDep? {
        try {
            return takeTag(cancelled, onSource)
        } finally {
            endAcquisition(cancelled)
        }
    }

    private suspend fun takeTag(cancelled: Deferred<Unit>, onSource: (String) -> Unit): IsoDep? {
        val queued = synchronized(this) {
            if (cancelled.isCompleted) return null
            channel.tryReceive().getOrNull()
        }
        if (queued != null) {
            onSource("channel")
            return queued.claim()
        }
        reusableConnection()?.let {
            if (cancelled.isCompleted) return null
            onSource("last")
            return it
        }
        onSource("wait")
        return select {
            cancelled.onAwait { null }
            channel.onReceive { it.claim() }
        }
    }
}
