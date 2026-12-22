package com.margelo.nitro.reactnativesharing

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.ReactApplication
import com.margelo.nitro.NitroModules
import com.margelo.nitro.core.Promise
import java.io.File
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

internal fun targetIntentFlags(launchMode: AndroidLaunchMode?): Int {
  val taskFlag = if (launchMode == AndroidLaunchMode.CURRENTTASK) 0 else Intent.FLAG_ACTIVITY_NEW_TASK
  return Intent.FLAG_GRANT_READ_URI_PERMISSION or taskFlag
}

@DoNotStrip
class ReactNativeSharing : HybridReactNativeSharingSpec() {
  init {
    OutboundSharing.cleanup()
  }

  override fun shareAsync(filePath: String, options: SharingOptions): Promise<Unit> =
    OutboundSharing.share(filePath, options)

  override fun isAvailableAsync(): Promise<Boolean> = OutboundSharing.isAvailable()
}

internal object OutboundSharing {
  private val main = Handler(Looper.getMainLooper())
  private val storage = Executors.newSingleThreadExecutor()
  private val shareInProgress = AtomicBoolean(false)
  private val authoritySuffix = ".OneKeySharingFileProvider"

  private fun context(): Context = NitroModules.applicationContext?.applicationContext
    ?: throw IllegalStateException("Sharing unavailable")

  private fun staging(context: Context): SharingStaging =
    SharingStaging(File(context.cacheDir.canonicalFile, SharingStaging.DIRECTORY))

  private fun foregroundActivity(): Activity? {
    // Nitro's global context can belong to bg; ReactHost owns the UI activity.
    val activity = (context() as? ReactApplication)?.reactHost?.currentReactContext?.currentActivity
      ?: NitroModules.applicationContext?.currentActivity
      ?: return null
    if (activity.isFinishing || activity.isDestroyed) return null
    val lifecycle = (activity as? LifecycleOwner)?.lifecycle ?: return null
    return activity.takeIf { lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) }
  }

  private fun sourceFile(path: String): File? {
    if (path.startsWith("/")) return File(path)
    if (!path.startsWith("file://")) return null
    val uri = Uri.parse(path)
    if (uri.scheme != "file" || !uri.isHierarchical || uri.query != null || uri.fragment != null ||
      (!uri.authority.isNullOrEmpty() && uri.authority != "localhost")) return null
    return uri.path?.takeIf { it.startsWith("/") }?.let { File(it) }
  }

  private fun allowedRoots(context: Context): List<File> =
    listOf(context.filesDir, context.cacheDir) +
      context.getExternalFilesDirs(null).filterNotNull() + context.externalCacheDirs.filterNotNull()

  private fun mimeType(options: SharingOptions, file: File): String {
    val explicit = options.mimeType?.trim()?.takeIf { it.isNotEmpty() }
    return explicit?.let { Intent.normalizeMimeType(it) }
      ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase(Locale.ROOT))
      ?: "application/octet-stream"
  }

  fun cleanup() {
    storage.execute {
      try { staging(context()).cleanupExpired() } catch (_: Exception) { /* best effort */ }
    }
  }

  fun isAvailable(): Promise<Boolean> {
    val promise = Promise<Boolean>()
    main.post {
      try { promise.resolve(foregroundActivity() != null && !shareInProgress.get()) } catch (_: Exception) { promise.resolve(false) }
    }
    return promise
  }

  fun share(path: String, options: SharingOptions): Promise<Unit> {
    val promise = Promise<Unit>()
    if (!shareInProgress.compareAndSet(false, true)) {
      promise.reject(IllegalStateException("Sharing in progress"))
      return promise
    }
    fun finish(error: Exception? = null) {
      shareInProgress.set(false)
      if (error != null) promise.reject(error) else promise.resolve(Unit)
    }
    main.post {
      try {
        val owner = foregroundActivity() ?: throw IllegalStateException("Sharing unavailable")
        val activityReference = WeakReference(owner)
        val context = context()
        storage.execute {
          var staged: File? = null
          try {
            val store = staging(context)
            try { store.cleanupExpired() } catch (_: Exception) { /* best effort */ }
            val source = sourceFile(path) ?: throw IllegalArgumentException("Unable to read local file")
            val file = store.stage(source, allowedRoots(context))
            staged = file
            val uri = FileProvider.getUriForFile(context, context.packageName + authoritySuffix, file)
            val mimeType = mimeType(options, file)
            main.post {
              try {
                val activity = foregroundActivity()
                if (activity == null || activity !== activityReference.get()) {
                  throw IllegalStateException("Sharing unavailable")
                }
                val target = Intent(Intent.ACTION_SEND).apply {
                  type = mimeType
                  putExtra(Intent.EXTRA_STREAM, uri)
                  clipData = ClipData.newRawUri(file.name, uri)
                  addFlags(targetIntentFlags(options.androidLaunchMode))
                }
                activity.startActivity(Intent.createChooser(target, options.dialogTitle))
              } catch (_: Exception) {
                storage.execute {
                  try { store.discard(file.parentFile!!) } catch (_: Exception) { /* best effort */ }
                  finish(IllegalStateException("Unable to share file"))
                }
                return@post
              }
              finish()
            }
          } catch (_: Exception) {
            try { staged?.parentFile?.let { staging(context).discard(it) } } catch (_: Exception) { /* best effort */ }
            finish(IllegalStateException("Unable to share file"))
          }
        }
      } catch (_: Exception) {
        finish(IllegalStateException("Unable to share file"))
      }
    }
    return promise
  }
}
