package com.onekeyfe.reactnativelitecard.onekeyLite

import android.nfc.tech.IsoDep
import com.onekeyfe.reactnativelitecard.nfc.NFCExceptions
import kotlinx.coroutines.channels.Channel

internal class NfcTagQueue {
    private val channel = Channel<PendingTag?>(1)
    private var lastOffered: PendingTag? = null
    private var lastConnection: IsoDep? = null

    @Synchronized
    fun offer(tag: PendingTag?): Boolean {
        // Only replace a buffered discovery. A tag already handed to a waiter
        // belongs to that operation, and a pending cancellation must survive.
        if (tag != null && lastOffered != null) {
            channel.tryReceive().getOrNull()?.claim()
        }
        if (channel.trySend(tag).isFailure) return false
        lastOffered = tag
        return true
    }

    @Synchronized
    fun discard(tag: PendingTag) {
        // A waiter may already own this tag. Only drain its own slot, never a
        // subsequent discovery or cancellation sent while inspection ran.
        if (lastOffered === tag) {
            channel.tryReceive()
            lastOffered = null
        }
    }

    // Active acquisition and completion run on the module's single NFC dispatcher.
    @Synchronized
    fun forget(connection: IsoDep) {
        if (lastConnection === connection) lastConnection = null
        if (lastOffered?.isoDep === connection) lastOffered = null
    }

    private fun reusableConnection(): IsoDep? {
        val previous = lastConnection ?: return null
        return try {
            previous.takeIf { it.isConnected }
        } catch (_: SecurityException) {
            forget(previous)
            throw NFCExceptions.TagUnavailableException()
        }
    }

    // Never inspect the cached connection halfway through a slot replacement.
    @Synchronized
    private fun poll() = channel.tryReceive()

    suspend fun acquire(onSource: (String) -> Unit): IsoDep? {
        val queued = poll()
        if (queued.isSuccess) onSource("channel")
        val connection = queued.getOrNull()?.claim()
            ?: reusableConnection()?.also { onSource("last") }
            ?: run {
                onSource("wait")
                channel.receive()?.claim()
            }
        lastConnection = connection
        return connection
    }
}
