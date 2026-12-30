const { spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, realpathSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, dirname, delimiter } = require('node:path');

const root = resolve(__dirname, '..');
const output = mkdtempSync(join(tmpdir(), 'lite-card-session-'));
function run(command, args, capture = false) {
  const result = spawnSync(command, args, { stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}`);
  return result.stdout?.trim();
}

// Android lifecycle and transport are fakes; session, guard and operation code are production sources.
const stubs = {
  Activity: 'package android.app\nopen class Activity { var isFinishing = false; var isDestroyed = false }',
  MainThread: `package android.os
object SystemClock { fun elapsedRealtime() = System.nanoTime() / 1000000 }
object Looper {
  fun getMainLooper() = this
  fun myLooper() = this
}
class Handler(looper: Looper) {
  companion object {
    val queue = mutableListOf<Runnable>()
    fun drain() { while (queue.isNotEmpty()) queue.removeAt(0).run() }
  }
  fun post(action: Runnable) = queue.add(action)
  fun removeCallbacks(action: Runnable) { queue.removeAll { it === action } }
}`,
  Receiver: `package com.onekeyfe.reactnativelitecard.nfc.broadcast
open class NfcStatusChangeBroadcastReceiver {
  companion object { val nfcBroadcastReceiverIntentFilter = Any() }
  protected open fun onNfcOn() {}
  fun broadcastOn() = onNfcOn()
}`,
  ReactHost: `package com.facebook.react.bridge
import com.onekeyfe.reactnativelitecard.nfc.broadcast.NfcStatusChangeBroadcastReceiver
fun interface Callback { fun invoke(vararg args: Any?) }
open class BaseActivityEventListener { open fun onNewIntent(intent: android.content.Intent) {} }
object Arguments { fun createMap() = WritableMap() }
class WritableMap : HashMap<String, Any?>() {
  fun putInt(key: String, value: Int) { this[key] = value }
  fun putString(key: String, value: String?) { this[key] = value }
  fun putBoolean(key: String, value: Boolean) { this[key] = value }
  fun copy() = WritableMap().also { it.putAll(this) }
}
interface LifecycleEventListener {
  fun onHostResume()
  fun onHostPause()
  fun onHostDestroy()
}
class ReactApplicationContext {
  lateinit var listener: BaseActivityEventListener
  fun addActivityEventListener(value: BaseActivityEventListener) { listener = value }
  fun removeActivityEventListener(value: BaseActivityEventListener) {}
  fun addLifecycleEventListener(value: LifecycleEventListener) {}
  var currentActivity: android.app.Activity? = null
  var receiver: NfcStatusChangeBroadcastReceiver? = null
  fun registerReceiver(value: NfcStatusChangeBroadcastReceiver, filter: Any) {
    check(receiver == null)
    receiver = value
  }
  fun unregisterReceiver(value: NfcStatusChangeBroadcastReceiver) {
    check(receiver === value)
    receiver = null
  }
  fun removeLifecycleEventListener(listener: LifecycleEventListener) {}
}`,
  ReactModule: 'package com.facebook.react.module.annotations\nannotation class ReactModule(val name: String)',
  Intent: `package android.content
class Intent(val tag: android.nfc.Tag) {
  val action: String? = android.nfc.NfcAdapter.ACTION_TAG_DISCOVERED
  inline fun <reified T> getParcelableExtra(name: String) = tag as? T
}`,
  Tag: `package android.nfc
class TagLostException : java.io.IOException()
class Tag(val isoDep: android.nfc.tech.IsoDep)
object NfcAdapter {
  const val ACTION_NDEF_DISCOVERED = "ndef"
  const val ACTION_TECH_DISCOVERED = "tech"
  const val ACTION_TAG_DISCOVERED = "tag"
  const val EXTRA_TAG = "extra"
}`,
  IsoDep: `package android.nfc.tech
class IsoDep(val label: String, val serial: String = label, val newCard: Boolean = true,
             val backedUp: Boolean = false, val failStage: String? = null, val v2: Boolean = true) {
  companion object { fun get(tag: android.nfc.Tag?) = tag?.isoDep }
  val calls = mutableListOf<String>()
  private fun access(stage: String) {
    calls.add(stage)
    if (failStage == "lost" && stage == "transceive") throw android.nfc.TagLostException()
    if (failStage == stage) throw SecurityException("PRIVATE-TAG-ID")
  }
  var isConnected = false
    get() { access("status"); return field }
  fun connect() { access("connect"); isConnected = true }
  var timeout = 0
    set(value) { access("timeout"); field = value }
  fun transceive(bytes: ByteArray): ByteArray { access("transceive"); return bytes }
}`,
  Lifecycle: `package androidx.lifecycle
class Lifecycle {
  enum class State { STARTED, RESUMED; fun isAtLeast(other: State) = this >= other }
  var currentState = State.RESUMED
}`,
  FragmentActivity: `package androidx.fragment.app
class FragmentActivity : android.app.Activity() { val lifecycle = androidx.lifecycle.Lifecycle() }`,
  OneKeyLog: `package com.margelo.nitro.nativelogger
object OneKeyLog {
  val messages = java.util.concurrent.CopyOnWriteArrayList<String>()
  var throwPreflight = false
  fun info(tag: String, message: String) {
    if (message.contains("stage=input_preflight") && throwPreflight) throw IllegalStateException("PRIVATE-LOGGER-EXCEPTION")
    messages.add(message)
  }
  fun debug(tag: String, message: String) {}
  fun error(tag: String, message: String) {}
}`,
  Gson: 'package com.google.gson\nclass Gson',
  NfcUtils: `package com.onekeyfe.reactnativelitecard.nfc
object NfcUtils {
  val dispatches = mutableListOf<Pair<String, android.app.Activity>>()
  class Adapter {
    fun enableForegroundDispatch(activity: android.app.Activity, intent: Any?, filters: Any?, tech: Any?) { dispatches.add("start" to activity) }
    fun disableForegroundDispatch(activity: android.app.Activity) { dispatches.add("stop" to activity) }
  }
  val mNfcAdapter: Adapter? = Adapter()
  val mPendingIntent: Any? = null
  val mIntentFilter: Any? = null
  val mTechList: Any? = null
  fun isNfcEnable(activity: android.app.Activity) = true
  fun intentToNfcSetting(activity: android.app.Activity) {}
  fun isNfcExits(activity: android.app.Activity) = true
  fun init(activity: android.app.Activity) = mNfcAdapter
}`,
  Utils: `package com.onekeyfe.reactnativelitecard.utils
object LogUtil { fun printLog(tag: String, message: String) {} }
object HexUtils
object Utils {
  fun init(context: com.facebook.react.bridge.ReactApplicationContext) {}
  fun getTopActivity(): android.app.Activity? = android.app.Activity()
}
object NfcPermissionUtils {
  inline fun checkPermission(activity: android.app.Activity, doNext: () -> Unit): Int { doNext(); return 0 }
}`,
  // Status parsing must not need payload conversions.
  ResponseHex: `package com.onekeyfe.reactnativelitecard.onekeyLite.entitys
import com.onekeyfe.reactnativelitecard.utils.HexUtils
fun HexUtils.byteArr2HexStr(value: ByteArray): String = error("Unexpected payload encoding")
fun HexUtils.hexString2Bytes(value: String?): ByteArray = error("Unexpected payload decoding")`,
  GPChannelNatives: `package org.haobtc.onekey.card.gpchannel
object GPChannelNatives {
  fun nativeGPCFinalize() = com.onekeyfe.reactnativelitecard.onekeyLite.nfc.Probe.finalizeCurrent()
}`,
};
try {
  const commands = require('../android/src/main/assets/config/command.json');
  for (const name of ['verify_pin', 'change_pin']) {
    for (const version of ['v1', 'v2']) {
      const command = commands[name][version];
      if (!command.useSafeChannel || command.ignoreSafeChannel) {
        throw new Error(`Expected protected ${name} for ${version}`);
      }
    }
  }
  const compiler = run('which', ['kotlinc'], true);
  const kotlinRoot = dirname(dirname(realpathSync(compiler)));
  const coroutineJar = ['lib', 'libexec/lib']
    .map((directory) => join(kotlinRoot, directory, 'kotlinx-coroutines-core-jvm.jar'))
    .find(existsSync);
  if (!coroutineJar) throw new Error('The Kotlin compiler distribution must include kotlinx-coroutines-core-jvm.jar');
  const fixtures = Object.entries(stubs).map(([name, source]) => {
    const path = join(output, `${name}.kt`);
    writeFileSync(path, source);
    return path;
  });
  const source = join(root, 'android/src/main/java/com/onekeyfe/reactnativelitecard');
  const jar = join(output, 'session-tests.jar');
  run(compiler, [
    ...fixtures,
    join(source, 'ReactNativeLiteCardModule.kt'),
    join(source, 'onekeyLite/OnekeyLiteCard.kt'),
    join(source, 'onekeyLite/entitys/CardState.kt'),
    join(source, 'onekeyLite/entitys/SendResponse.kt'),
    join(source, 'onekeyLite/NfcConstant.kt'),
    join(source, 'nfc/Exceptions.kt'),
    join(source, 'nfc/NfcForegroundDispatch.kt'),
    join(source, 'onekeyLite/NfcTagQueue.kt'),
    join(source, 'onekeyLite/nfc/IsoDepTransport.kt'),
    join(__dirname, 'kotlin/FakeConnection.kt'),
    join(__dirname, 'kotlin/FakeModuleSpec.kt'),
    join(__dirname, 'kotlin/ModuleRetryTest.kt'),
    join(__dirname, 'kotlin/CardSessionTest.kt'),
    '-nowarn', '-cp', coroutineJar, '-include-runtime', '-d', jar,
  ]);
  run('java', ['-cp', [jar, coroutineJar].join(delimiter), 'com.onekeyfe.reactnativelitecard.onekeyLite.CardSessionTestKt']);
} finally {
  rmSync(output, { recursive: true, force: true });
}
