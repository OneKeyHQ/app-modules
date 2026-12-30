package com.onekeyfe.reactnativelitecard.onekeyLite.entitys

data class CardState(
        var hasBackup: Boolean = false,
        var isNewCard: Boolean = true,
        var serialNum: String = "",
        var pinRetryCount: Int = 0,
        val cardVersion: Int
)

// V2 status commands each return one byte. Unknown values cannot authorize setup.
internal fun v2HasBackup(data: String?): Boolean? = when (data) {
    "00" -> false
    "02" -> true
    else -> null
}

internal fun v2HasPin(data: String?): Boolean? = when (data) {
    "00", "01" -> true
    "02" -> false
    else -> null
}
