package com.onekeyfe.reactnativelitecard.nfc

import android.os.Handler
import android.os.Looper
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReactApplicationContext
import com.margelo.nitro.nativelogger.OneKeyLog
import com.onekeyfe.reactnativelitecard.nfc.broadcast.NfcStatusChangeBroadcastReceiver
import com.onekeyfe.reactnativelitecard.onekeyLite.OneKeyLiteCard

internal class NfcForegroundDispatch(private val context: ReactApplicationContext) :
    NfcStatusChangeBroadcastReceiver(), LifecycleEventListener {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var disposed = false
    private var registered = false
    private var owner: FragmentActivity? = null

    // React can call onHostResume before AndroidX finishes dispatching RESUME.
    private val start = Runnable {
        val activity = context.currentActivity as? FragmentActivity ?: return@Runnable
        if (disposed || !registered || activity.isFinishing || activity.isDestroyed ||
            !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return@Runnable
        try {
            OneKeyLiteCard.startNfcOnMain(activity) { enabled ->
                if (enabled) owner = activity
            }
        } catch (_: IllegalStateException) {
            OneKeyLog.error("LiteCard", "stage=start_nfc_failure")
        } catch (_: SecurityException) {
            OneKeyLog.error("LiteCard", "stage=start_nfc_failure")
        }
    }

    override fun onHostResume() {
        if (disposed) return
        if (!registered) {
            context.registerReceiver(this, nfcBroadcastReceiverIntentFilter)
            registered = true
        }
        onNfcOn()
    }

    override fun onNfcOn() {
        main.removeCallbacks(start)
        if (registered) main.post(start)
    }

    override fun onHostPause() {
        main.removeCallbacks(start)
        if (registered) {
            context.unregisterReceiver(this)
            registered = false
        }
        val activity = owner ?: return
        owner = null
        try {
            OneKeyLiteCard.stopNfc(activity)
        } catch (_: IllegalStateException) {
            OneKeyLog.error("LiteCard", "stage=stop_nfc_failure")
        } catch (_: SecurityException) {
            OneKeyLog.error("LiteCard", "stage=stop_nfc_failure")
        }
    }

    override fun onHostDestroy() = onHostPause()

    fun dispose() {
        disposed = true
        context.removeLifecycleEventListener(this)
        if (Looper.myLooper() == Looper.getMainLooper()) onHostPause() else main.post { onHostPause() }
    }
}
