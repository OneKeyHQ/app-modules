package com.onekeyfe.reactnativelitecard

import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import kotlinx.coroutines.channels.Channel

// Collect events at the generated RN boundary without loading a JS runtime.
abstract class NativeReactNativeLiteCardSpec(context: ReactApplicationContext) {
    val ui = Channel<Int>(Channel.UNLIMITED)
    val discoveries = Channel<WritableMap>(Channel.UNLIMITED)
    fun emitOnNFCUIEvent(event: WritableMap) { ui.trySend(event["code"] as Int) }
    fun emitOnNFCActiveConnection(event: WritableMap) { discoveries.trySend(event) }
    open fun initialize() {}
    open fun invalidate() {}
    abstract fun getName(): String
    abstract fun getLiteInfo(callback: Callback?)
    abstract fun checkNFCPermission(callback: Callback?)
    abstract fun setMnemonic(mnemonic: String?, pwd: String?, overwrite: Boolean, expectedSerial: String?, callback: Callback?)
    abstract fun getMnemonicWithPin(pwd: String, callback: Callback?)
    abstract fun changePin(oldPin: String, newPin: String, expectedSerial: String?, callback: Callback?)
    abstract fun reset(callback: Callback?)
    abstract fun cancel()
    abstract fun intoSetting()
}
