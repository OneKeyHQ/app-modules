package com.onekeyfe.reactnativelitecard.onekeyLite.entitys

import com.onekeyfe.reactnativelitecard.onekeyLite.NfcConstant
import com.onekeyfe.reactnativelitecard.utils.HexUtils

data class SendResponse(
    // Original return result
    val rawResponse: String,
    val sw1: Byte,
    val sw2: Byte,
    val data: String? = null,
    // Processed result
    var result: String? = null,
    var parseSuccess: Boolean = false
) {
    private fun hasSuccessStatus() = sw1 == 0x90.toByte() && sw2 == 0x00.toByte()

    fun isSuccess() = parseSuccess && hasSuccessStatus()

    // The certificate is fetched directly before the secure channel exists.
    internal fun rawCertificateData() = data?.takeIf { hasSuccessStatus() && it.isNotEmpty() }

    fun isEmptyData() = data.isNullOrEmpty()

    fun getCodeBytes(): ByteArray = byteArrayOf(sw1, sw2)

    fun getCode(): String = HexUtils.byteArr2HexStr(byteArrayOf(sw1, sw2))

    fun getDataBytes(): ByteArray? =
        if (isEmptyData()) null else HexUtils.hexString2Bytes(data)
}

internal fun SendResponse.retryCount(): Int {
    if (!isSuccess() || data?.length != 2) return NfcConstant.GET_RETRY_NUM_INTERRUPT_STATUS
    return data.toIntOrNull(16)?.takeIf { it in 0..NfcConstant.MAX_RETRY_NUM }
        ?: NfcConstant.GET_RETRY_NUM_INTERRUPT_STATUS
}

internal sealed class PinResult {
    object Success : PinResult()
    object Locked : PinResult()
    object Failure : PinResult()
    data class Wrong(val remaining: Int) : PinResult()
}

// Only the protected command's parsed success may authorize an operation.
// Retry information is for error reporting and can never authorize a reset.
internal fun SendResponse.pinResult(readLegacyRetries: () -> Int): PinResult {
    if (isSuccess()) return PinResult.Success
    val status = ((sw1.toInt() and 0xff) shl 8) or (sw2.toInt() and 0xff)
    val remaining = when (status) {
        0x6983 -> return PinResult.Locked
        in 0x63c0..0x63cf -> status and 0xf
        0x9b01 -> readLegacyRetries()
        else -> return PinResult.Failure
    }
    return when (remaining) {
        0 -> PinResult.Locked
        in 1..NfcConstant.MAX_RETRY_NUM -> PinResult.Wrong(remaining)
        else -> PinResult.Failure
    }
}
