package com.onekeyfe.reactnativelitecard.onekeyLite.nfc

import android.nfc.tech.IsoDep
import com.onekeyfe.reactnativelitecard.nfc.NFCExceptions

internal fun IsoDep.exchange(request: ByteArray): ByteArray? {
    try {
        if (!isConnected) {
            connect()
            timeout = 15000
        }
        return transceive(request)
    } catch (_: SecurityException) {
        // Android can revoke a Tag between any two calls. Never propagate its ID.
        throw NFCExceptions.ConnectionFailException()
    }
}
