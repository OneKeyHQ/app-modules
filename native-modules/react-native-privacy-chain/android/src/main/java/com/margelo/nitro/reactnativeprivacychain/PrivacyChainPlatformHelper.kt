package com.margelo.nitro.reactnativeprivacychain

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.net.ConnectivityManager
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.NitroModules
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

@Keep
@DoNotStrip
object PrivacyChainPlatformHelper {
  @Volatile
  private var appContext: Context? = null
  private val memoryObserverInstalled = AtomicBoolean(false)

  @JvmStatic
  fun setApplicationContext(context: Context?) {
    if (context != null) {
      appContext = context.applicationContext
    }
  }

  private fun resolveContext(): Context? {
    return appContext ?: NitroModules.applicationContext?.applicationContext
  }

  @JvmStatic
  @Keep
  @DoNotStrip
  fun getDefaultDataDir(): String {
    val ctx = resolveContext() ?: return ""
    val dir = File(ctx.filesDir, "onekey-privacy-chains")
    if (!dir.exists()) {
      dir.mkdirs()
    }
    return dir.absolutePath
  }

  @JvmStatic
  @Keep
  @DoNotStrip
  fun getSystemProxyUrl(): String? {
    val ctx = resolveContext()
    if (ctx != null) {
      try {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val proxy = cm?.defaultProxy
        val host = proxy?.host
        val port = proxy?.port ?: -1
        if (!host.isNullOrBlank() && port > 0) {
          return "http://$host:$port"
        }
      } catch (_: Throwable) {
        // Fallback to JVM system properties below.
      }
    }

    val httpsHost = System.getProperty("https.proxyHost")
    val httpsPort = System.getProperty("https.proxyPort")
    if (!httpsHost.isNullOrBlank() && !httpsPort.isNullOrBlank()) {
      return "http://$httpsHost:$httpsPort"
    }

    val httpHost = System.getProperty("http.proxyHost")
    val httpPort = System.getProperty("http.proxyPort")
    if (!httpHost.isNullOrBlank() && !httpPort.isNullOrBlank()) {
      return "http://$httpHost:$httpPort"
    }

    return null
  }

  @JvmStatic
  @Keep
  @DoNotStrip
  fun installMemoryWarningObserver() {
    val ctx = resolveContext() ?: return
    if (!memoryObserverInstalled.compareAndSet(false, true)) {
      return
    }
    ctx.registerComponentCallbacks(
      object : ComponentCallbacks2 {
        override fun onConfigurationChanged(newConfig: Configuration) = Unit

        @Deprecated("Deprecated in Java")
        override fun onLowMemory() {
          nativeOnMemoryWarning()
        }

        override fun onTrimMemory(level: Int) {
          if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            nativeOnMemoryWarning()
          }
        }
      },
    )
  }

  @JvmStatic
  @Keep
  @DoNotStrip
  external fun nativeOnMemoryWarning()
}
