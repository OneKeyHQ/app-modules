package com.margelo.nitro.qrscanner

import androidx.camera.core.TorchState
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.Executor

/** A frozen capture can reach STREAMING before it has ever bound a torch. */
internal fun QrTorch?.release(
  generation: Double,
  ready: Boolean,
  listener: ((Double, Boolean, Boolean) -> Unit)?,
) {
  if (this != null) close() else if (ready) listener?.invoke(generation, false, false)
}

/** One streaming back camera. All access, including completions, is on the main thread. */
internal class QrTorch(
  val generation: Double,
  private val state: LiveData<Int>,
  private val request: (Boolean) -> ListenableFuture<*>,
  private val main: Executor,
  private val report: (Double, Boolean, Boolean) -> Unit,
) {
  private var closed = false
  private var pending: Any? = null
  private val observer = Observer<Int> { publish() }

  init {
    if (state.value == TorchState.ON) set(false)
    state.observeForever(observer)
  }

  fun publish() {
    if (!closed && pending == null) report(generation, true, state.value == TorchState.ON)
  }

  fun set(enabled: Boolean) {
    if (closed) return
    // CameraX can post optimistic LiveData before the control future completes.
    val token = Any()
    pending = token
    fun finish(success: Boolean) {
      if (pending !== token || closed) return
      pending = null
      if (!success && enabled && state.value == TorchState.ON) {
        // Undo a rejected enable even if CameraX still reports its optimistic state.
        set(false)
      } else {
        publish()
      }
    }
    try {
      val operation = request(enabled)
      operation.addListener({ finish(runCatching { operation.get() }.isSuccess) }, main)
    } catch (_: RuntimeException) {
      finish(false)
    }
  }

  fun close() {
    if (closed) return
    closed = true
    state.removeObserver(observer)
    if (pending != null || state.value == TorchState.ON) runCatching { request(false) }
    pending = null
    report(generation, false, false)
  }
}
