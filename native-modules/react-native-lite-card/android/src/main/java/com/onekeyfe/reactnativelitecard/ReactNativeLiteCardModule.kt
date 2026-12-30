package com.onekeyfe.reactnativelitecard

import android.content.Intent
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.IsoDep
import android.os.SystemClock
import com.margelo.nitro.nativelogger.OneKeyLog
import kotlinx.coroutines.*
import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import com.onekeyfe.reactnativelitecard.nfc.NFCExceptions
import com.onekeyfe.reactnativelitecard.nfc.NfcForegroundDispatch
import com.onekeyfe.reactnativelitecard.nfc.NfcUtils
import com.onekeyfe.reactnativelitecard.onekeyLite.NfcTagQueue
import com.onekeyfe.reactnativelitecard.onekeyLite.OneKeyLiteCard
import com.onekeyfe.reactnativelitecard.onekeyLite.PendingTag
import com.onekeyfe.reactnativelitecard.onekeyLite.entitys.CardState
import com.onekeyfe.reactnativelitecard.utils.NfcPermissionUtils
import com.onekeyfe.reactnativelitecard.utils.Utils
import java.util.concurrent.atomic.AtomicInteger
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.WritableMap
import java.util.concurrent.Executors.newFixedThreadPool

private val NFCDispatcher = newFixedThreadPool(1).asCoroutineDispatcher()
public fun NFCScope(): CoroutineScope = CoroutineScope(SupervisorJob() + NFCDispatcher)

@ReactModule(name = ReactNativeLiteCardModule.NAME)
class ReactNativeLiteCardModule(val reactContext: ReactApplicationContext) :
  NativeReactNativeLiteCardSpec(reactContext), CoroutineScope by NFCScope() {

  companion object {
    const val NAME = "ReactNativeLiteCard"
  }

  override fun getName(): String {
    return NAME
  }

  override fun initialize() {
    super.initialize()
    Utils.init(reactContext)
    // React also delivers onHostResume to listeners added to a resumed host.
    reactContext.addLifecycleEventListener(foregroundDispatch)
    reactContext.addActivityEventListener(mActivityEventListener)
  }

  override fun invalidate() {
    foregroundDispatch.dispose()
    reactContext.removeActivityEventListener(mActivityEventListener)
    super.invalidate()
  }

  private val foregroundDispatch = NfcForegroundDispatch(reactContext)
  private val tags = NfcTagQueue()
  private val diagnosticSequence = AtomicInteger(0)
  private val mShowDialogNumber = AtomicInteger(0)

  private val mActivityEventListener = object : BaseActivityEventListener() {
    override fun onNewIntent(intent: Intent) {
      super.onNewIntent(intent)
      val action = intent.action
      if (action == null) {
        return
      }
      if ((action == NfcAdapter.ACTION_NDEF_DISCOVERED)
        || action == NfcAdapter.ACTION_TECH_DISCOVERED
        || action == NfcAdapter.ACTION_TAG_DISCOVERED
      ) {
        val tag = intent.getParcelableExtra<Tag>(NfcAdapter.EXTRA_TAG)
        val isoDep: IsoDep? = IsoDep.get(tag)
        if (isoDep == null) {
          // 未知设备
          val dataMap = Arguments.createMap().apply {
            putString("type", "unknown")
          }
          emitOnNFCActiveConnection(dataMap.copy())
          OneKeyLog.debug("LiteCard","Unknown device")
          return
        }

        OneKeyLog.info("LiteCard", "stage=tag_received wallTimeMs=${System.currentTimeMillis()}")
        val pendingTag = PendingTag(isoDep)
        if (!tags.offer(pendingTag)) return
        launch(Dispatchers.IO) {
          try {
            // 处理主动触发 NFC
            delay(100)
            val startRequest = OneKeyLiteCard.tryDiscover(pendingTag)
            if (startRequest != null && !pendingTag.isClaimed()) {
              val dataMap = Arguments.createMap().apply {
                putInt("code", -1)
                putString("type", "OneKey_Lite")
                putString("serialNum", startRequest.serialNum)
                putBoolean("isNewCard", startRequest.isNewCard)
                putBoolean("hasBackup", startRequest.hasBackup)
              }
              emitOnNFCActiveConnection(dataMap.copy())
            }
          } catch (e: Exception) {
            OneKeyLog.error("LiteCard", "stage=connection_failure type=${if (e is NFCExceptions) "nfc" else "other"}")
            if (e is NFCExceptions.TagUnavailableException) tags.discard(pendingTag)
            if (pendingTag.isClaimed()) return@launch
            // 未知设备或连接失败
            val dataMap = Arguments.createMap().apply {
              putInt("code", -1)
              putString("type", "unknown")
            }
            emitOnNFCActiveConnection(dataMap.copy())
          }
        }
      }
    }
  }

  private fun releaseDevice() {
    if (mShowDialogNumber.get() <= 0) return

    val decrementAndGet = mShowDialogNumber.decrementAndGet()

    // 关闭连接结束 ui
    emitOnNFCUIEvent(Arguments.createMap().also {
      it.putInt("code", 3)
      it.putString("message", "close_connect_ui")
    }.copy())

    // 还有需要处理的 NFC 事件
    if (decrementAndGet > 0) {
      // 展示连接 ui
      emitOnNFCUIEvent(Arguments.createMap().also {
        it.putInt("code", 1)
        it.putString("message", "show_connect_ui")
      }.copy())
    }
  }

  @Throws(NFCExceptions::class)
  private suspend fun acquireDevice(cancelled: Deferred<Unit>): IsoDep? {
    val acquireID = diagnosticSequence.incrementAndGet()
    OneKeyLog.info("LiteCard", "acquireID=$acquireID stage=acquire_begin wallTimeMs=${System.currentTimeMillis()}")
    // 展示连接 ui
    emitOnNFCUIEvent(Arguments.createMap().also {
      it.putInt("code", 1)
      it.putString("message", "show_connect_ui")
    }.copy())
    mShowDialogNumber.incrementAndGet()
    val receiveIsoDep = tags.acquire(cancelled) { source ->
      OneKeyLog.info("LiteCard", "acquireID=$acquireID stage=acquire_source source=$source")
    }
    OneKeyLog.info("LiteCard", "acquireID=$acquireID stage=acquire_result available=${receiveIsoDep != null}")
    return receiveIsoDep
  }

  private fun <T> launchOperation(
    callback: Callback?,
    operation: String,
    execute: (OneKeyLiteCard.CardSession) -> T
  ) {
    val cancelled = tags.beginAcquisition()
    launch { handleOperation(cancelled, callback, operation, execute) }
      // Also release registrations when activity or permission checks exit before acquisition.
      .invokeOnCompletion { tags.endAcquisition(cancelled) }
  }

  private suspend fun <T> handleOperation(
    cancelled: Deferred<Unit>,
    callback: Callback?,
    operation: String,
    execute: (session: OneKeyLiteCard.CardSession) -> T
  ) {
    val operationID = diagnosticSequence.incrementAndGet()
    val started = SystemClock.elapsedRealtime()
    OneKeyLog.info("LiteCard", "operation=$operation operationID=$operationID stage=entry wallTimeMs=${System.currentTimeMillis()}")
    val topActivity = Utils.getTopActivity() ?: run {
      OneKeyLog.info("LiteCard", "operation=$operation operationID=$operationID stage=no_activity")
      return
    }
    NfcPermissionUtils.checkPermission(topActivity) {
      var cardState: CardState? = null
      var acquired: IsoDep? = null
      try {
        OneKeyLog.debug("LiteCard","NFC permission check success")
        val isoDep = acquireDevice(cancelled) ?: return
        acquired = isoDep
        val executeResult = OneKeyLiteCard.withCardSession(isoDep) { session ->
          OneKeyLog.info("LiteCard", "operation=$operation operationID=$operationID stage=card_state isNewCard=${session.cardState.isNewCard} hasBackup=${session.cardState.hasBackup}")
          // This queues a React Native event; completion callbacks stay outside ownership.
          emitOnNFCUIEvent(Arguments.createMap().also {
            it.putInt("code", 2)
            it.putString("message", "connected")
          }.copy())
          try {
            execute(session)
          } finally {
            cardState = session.callbackState
          }
        }
        OneKeyLog.info("LiteCard", "operation=$operation operationID=$operationID stage=callback code=0 elapsedMs=${SystemClock.elapsedRealtime() - started}")
        callback?.invoke(null, executeResult, cardState?.createArguments())
      } catch (e: NFCExceptions) {
        if (e is NFCExceptions.TagUnavailableException) acquired?.let(tags::forget)
        OneKeyLog.info("LiteCard", "operation=$operation operationID=$operationID stage=callback code=${e.code} elapsedMs=${SystemClock.elapsedRealtime() - started}")
        callback?.invoke(e.createArguments(), null, cardState?.createArguments())
      } finally {
        releaseDevice()
      }
      return
    }
    // 没有 NFC 使用权限
    OneKeyLog.debug("LiteCard","NFC device not permission")
    OneKeyLog.info("LiteCard", "operation=$operation operationID=$operationID stage=callback code=${NFCExceptions.NotNFCPermission().code}")
    callback?.invoke(NFCExceptions.NotNFCPermission().createArguments(), null, null)
  }

  private fun CardState.createArguments(): WritableMap {
    val map = Arguments.createMap()
    map.putBoolean("hasBackup", this.hasBackup)
    map.putBoolean("isNewCard", this.isNewCard)
    map.putString("serialNum", this.serialNum)
    map.putInt("pinRetryCount", this.pinRetryCount)
    map.putInt("cardVersion", this.cardVersion)
    return map.copy()
  }

  private fun NFCExceptions?.createArguments(): WritableMap {
    val map = Arguments.createMap()
    if (this == null) return map
    map.putInt("code", this.code)
    map.putString("message", this.message)
    return map.copy()
  }

  override fun getLiteInfo(callback: Callback?) {
    launchOperation<Any>(callback, "getLiteInfo") { session ->
      OneKeyLog.debug("LiteCard","getLiteInfo Obtain the device")
      val cardInfo = OneKeyLiteCard.getCardInfo(session)
      OneKeyLog.debug("LiteCard","getLiteInfo result obtained")
      cardInfo.createArguments()
    }
  }

  override fun checkNFCPermission(callback: Callback?) {
    val topActivity = Utils.getTopActivity()
    if (topActivity == null) {
      callback?.invoke(NFCExceptions.InitializedException().createArguments(), null, null)
      return
    }
    val isNfcExists = NfcUtils.isNfcExits(topActivity)
    if (!isNfcExists) {
      // 没有 NFC 设备
      OneKeyLog.debug("LiteCard","NFC device not found")
      callback?.invoke(NFCExceptions.NotExistsNFC().createArguments(), null, null)
      return
    }

    val isNfcEnable = NfcUtils.isNfcEnable(topActivity)
    if (!isNfcEnable) {
      // 没有打开 NFC 开关
      OneKeyLog.debug("LiteCard","NFC device not enable")
      callback?.invoke(NFCExceptions.NotEnableNFC().createArguments(), null, null)
      return
    }
    NfcPermissionUtils.checkPermission(topActivity) {
      callback?.invoke(null, null, null)
      return
    }
    // 没有 NFC 使用权限
    OneKeyLog.debug("LiteCard","NFC device not permission")
    callback?.invoke(NFCExceptions.NotNFCPermission().createArguments(), null, null)
  }

  override fun setMnemonic(
    mnemonic: String?,
    pwd: String?,
    overwrite: Boolean,
    expectedSerial: String?,
    callback: Callback?
  ) {
    if (pwd.isNullOrEmpty() || pwd.length != 6 || !pwd.all { it.isDigit() }) {
      callback?.invoke(NFCExceptions.InputPasswordEmptyException().createArguments(), null, null)
      return
    }
    if (mnemonic.isNullOrEmpty()) {
      callback?.invoke(NFCExceptions.ExecFailureException().createArguments(), null, null)
      return
    }
    launchOperation(callback, "setMnemonic") { session ->
      OneKeyLog.debug("LiteCard","setMnemonic Obtain the device")
      val isSuccess =
        OneKeyLiteCard.setMnemonic(
          session,
          mnemonic,
          pwd,
          overwrite,
          expectedSerial
        )
      if (!isSuccess) throw NFCExceptions.ExecFailureException()
      OneKeyLog.debug("LiteCard","setMnemonic result success")
      true
    }
  }

  override fun getMnemonicWithPin(
    pwd: String,
    callback: Callback?
  ) {
    if (pwd.isEmpty() || pwd.length != 6 || !pwd.all { it.isDigit() }) {
      callback?.invoke(NFCExceptions.InputPasswordEmptyException().createArguments(), null, null)
      return
    }
    launchOperation(callback, "getMnemonicWithPin") { session ->
      OneKeyLog.debug("LiteCard","getMnemonicWithPin Obtain the device")
      OneKeyLiteCard.getMnemonicWithPin(session, pwd)
    }
  }

  override fun changePin(
    oldPin: String,
    newPin: String,
    expectedSerial: String?,
    callback: Callback?
  ) {
    launchOperation(callback, "changePin") { session ->
      OneKeyLog.debug("LiteCard","changePin Obtain the device")
      OneKeyLiteCard.changPin(session, oldPin, newPin, expectedSerial)
    }
  }

  override fun reset(callback: Callback?) {
    launchOperation(callback, "reset") { session ->
      OneKeyLog.debug("LiteCard","reset Obtain the device")
      val isSuccess = OneKeyLiteCard.reset(session)
      if (!isSuccess) throw NFCExceptions.ExecFailureException()
      OneKeyLog.debug("LiteCard","reset result success")
      true
    }
  }

  override fun cancel() {
    tags.cancel()
  }

  override fun intoSetting() {
    launch {
      OneKeyLog.debug("LiteCard","intoSetting")
      Utils.getTopActivity()?.let {
        NfcUtils.intentToNfcSetting(it)
      }
    }
  }
}
