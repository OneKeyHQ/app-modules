package com.margelo.nitro.qrscanner

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CaptureRequest
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Size
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.Surface
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import androidx.annotation.OptIn
import androidx.camera.camera2.interop.Camera2CameraControl
import androidx.camera.camera2.interop.Camera2Interop
import androidx.camera.camera2.interop.CaptureRequestOptions
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.camera.view.TransformExperimental
import androidx.camera.view.transform.CoordinateTransform
import androidx.camera.view.transform.ImageProxyTransformFactory
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.Observer
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.uimanager.ThemedReactContext
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * React Native drives layout from Yoga and suppresses Android's native
 * `requestLayout()` pass for children added or updated after initial layout.
 * Re-measuring on `requestLayout()` keeps the dynamically replaced CameraX
 * `PreviewView` and its internal `TextureView` sized to this container.
 */
internal class QrScannerContainer(context: Context) : FrameLayout(context) {
  private var layoutPosted = false
  private val reLayout = Runnable {
    layoutPosted = false
    if (width > 0 && height > 0) {
      measure(
        MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
      )
      layout(left, top, right, bottom)
    }
  }

  override fun requestLayout() {
    super.requestLayout()
    if (!layoutPosted && width > 0 && height > 0) {
      layoutPosted = true
      post(reLayout)
    }
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(reLayout)
    layoutPosted = false
    super.onDetachedFromWindow()
  }
}

/**
 * CameraX preview plus ML Kit QR detection. Native code reports raw text only;
 * mode handling and BC-UR assembly run in JS through `./ur`.
 */
@DoNotStrip
class HybridQrScanner(val context: ThemedReactContext) : HybridQrScannerSpec(), LifecycleOwner {
  internal companion object {
    const val DECODE_ERROR_INTERVAL_MS = 1_000L
    private const val RESUME_CAPTURE_TIMEOUT_MS = 1_000L
    const val FOCUS_INDICATOR_DP = 73
    // A tapped focus point is held this long, then CameraX returns to
    // continuous focus over the whole frame.
    const val FOCUS_HOLD_SECONDS = 5L

    // Shared and never shut down: ML Kit completion listeners may still be
    // queued on it after a view is dropped.
    val analysisExecutor = Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "QrScannerAnalysis").apply { isDaemon = true }
    }

    /**
     * Maps a bounding rect in upright `InputImage` pixel coordinates into
     * normalized `[0, 1]` visible `PreviewView` coordinates under `FILL_CENTER`
     * (`cover`), optionally mirrored horizontally for the front camera.
     */
    fun mapFillCenterRect(
      left: Double,
      top: Double,
      right: Double,
      bottom: Double,
      imageWidth: Double,
      imageHeight: Double,
      viewWidth: Double,
      viewHeight: Double,
      mirrored: Boolean,
    ): Pair<Pair<Double, Double>, QrSymbolBounds> {
      val scale = maxOf(viewWidth / imageWidth, viewHeight / imageHeight)
      val offsetX = (imageWidth * scale - viewWidth) / 2.0
      val offsetY = (imageHeight * scale - viewHeight) / 2.0
      val rawLeft = (left * scale - offsetX) / viewWidth
      val rawRight = (right * scale - offsetX) / viewWidth
      val rawTop = (top * scale - offsetY) / viewHeight
      val rawBottom = (bottom * scale - offsetY) / viewHeight
      val rawCx = ((left + right) * 0.5 * scale - offsetX) / viewWidth
      val rawCy = ((top + bottom) * 0.5 * scale - offsetY) / viewHeight
      val cx = if (mirrored) 1.0 - rawCx else rawCx
      val normLeft = if (mirrored) 1.0 - rawRight else rawLeft
      val normWidth = (rawRight - rawLeft).coerceAtLeast(0.0)
      val normHeight = (rawBottom - rawTop).coerceAtLeast(0.0)
      return (cx to rawCy) to QrSymbolBounds(normLeft, rawTop, normWidth, normHeight)
    }
  }

  private fun newPreviewView() = PreviewView(context).apply {
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    scaleType = PreviewView.ScaleType.FILL_CENTER
    setBackgroundColor(Color.BLACK)
  }
  private var previewView = newPreviewView()
  private val frozenImageView = ImageView(context).apply {
    layoutParams = FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
    )
    scaleType = ImageView.ScaleType.FIT_XY
    visibility = View.GONE
    isClickable = false
  }
  private val density = context.resources.displayMetrics.density
  private val focusIndicator = View(context).apply {
    val size = (FOCUS_INDICATOR_DP * density).toInt()
    layoutParams = FrameLayout.LayoutParams(size, size)
    background = GradientDrawable().apply {
      setStroke((1f * density).toInt().coerceAtLeast(1), Color.YELLOW)
    }
    alpha = 0f
    isClickable = false
  }
  private val container = QrScannerContainer(context).apply {
    setBackgroundColor(Color.BLACK)
    addView(previewView, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
    ))
    addView(frozenImageView)
    addView(focusIndicator)
  }
  override val view: View
    get() = container

  // Props
  override var active: Boolean = false
  override var cameraId: String? = null
  override var multiSymbol: Boolean? = null
  override var frozen: Boolean? = null
  override var focusRequest: QrFocusRequest? = null
  override var onPreviewTap: ((generation: Double) -> Unit)? = null
  override var onReady: ((generation: Double, cameraId: String) -> Unit)? = null
  override var onFrameText: ((text: String, generation: Double) -> Unit)? = null
  override var onFrameSymbols: ((symbols: Array<QrDetectedSymbol>, generation: Double) -> Unit)? = null
  override var onError: ((code: String, message: String, generation: Double) -> Unit)? = null

  private data class CaptureCallbacks(
    val multiSymbol: Boolean = false,
    val frozen: Boolean = false,
    val freezeRevision: Long = 0L,
    // Null blocks analysis until the running capture acknowledges resume.
    val frameCutoff: Long? = Long.MIN_VALUE,
    val previewTap: ((Double) -> Unit)? = null,
    val ready: ((Double, String) -> Unit)? = null,
    val frame: ((String, Double) -> Unit)? = null,
    val symbols: ((Array<QrDetectedSymbol>, Double) -> Unit)? = null,
    val error: ((String, String, Double) -> Unit)? = null,
  )
  @Volatile private var callbacks = CaptureCallbacks()
  @Volatile private var boundLensFacing: Int = CameraSelector.LENS_FACING_BACK
  private var isFrozenMain = false
  private var lastFocusRequestId = Double.NEGATIVE_INFINITY

  // The camera follows this lifecycle: RESUMED only while capturing and the
  // host activity is resumed. Touched on the main thread only.
  private val lifecycleRegistry = LifecycleRegistry(this)
  override val lifecycle: Lifecycle
    get() = lifecycleRegistry

  private val main = Handler(Looper.getMainLooper())
  private val gate = QrFrameTextGate(repeatIntervalMs = 1_000)
  private val scanner = BarcodeScanning.getClient(
    BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build(),
  )
  private var cameraProvider: ProcessCameraProvider? = null
  /** The bound camera while running. Main thread only. */
  private var camera: Camera? = null
  private var torch: QrTorch? = null
  private var torchListener: ((Double, Boolean, Boolean) -> Unit)? = null

  /** Last `cameraId` prop value, and the id actually bound. Main thread only. */
  private var requestedCameraId: String? = null
  private var boundCameraId: String? = null
  private var previewUseCase: Preview? = null
  private var analysisUseCase: ImageAnalysis? = null
  private var cameraFrameClock: AtomicLong? = null
  private var resumeTimeout: Runnable? = null
  private var streamObserver: Observer<PreviewView.StreamState>? = null
  private var cameraObserver: Observer<CameraState>? = null
  private var pinchRatio = 1f
  private var pinchGeneration: Int? = null
  private var shouldRun = false
  private var starting = false
  private class PermissionWait(var cancel: (() -> Unit)? = null)
  private var permissionWait: PermissionWait? = null
  private var permissionDenied = false
  private var lastDecodeFailureAt: Long? = null
  private var hostLifecycle: Lifecycle? = null
  private var running = false
  private var hostResumed = true
  private var dropped = false
  private val displayManager = context.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
  private var displayListenerRegistered = false
  private var lastTargetRotation: Int? = null
  private val displayListener = object : DisplayManager.DisplayListener {
    override fun onDisplayAdded(displayId: Int) = Unit
    override fun onDisplayRemoved(displayId: Int) = Unit
    override fun onDisplayChanged(displayId: Int) {
      val display = container.display ?: return
      if (display.displayId == displayId) {
        updateTargetRotation(display.rotation)
      }
    }
  }
  private val hideFocusRunnable = Runnable {
    focusIndicator.animate()
      .setStartDelay(0)
      .alpha(0f)
      .setDuration(200)
      .withEndAction(null)
      .start()
  }
  private val hostObserver = LifecycleEventObserver { _, event ->
    when (event) {
      Lifecycle.Event.ON_RESUME -> { hostResumed = true; start() }
      Lifecycle.Event.ON_PAUSE -> { hostResumed = false; stop() }
      Lifecycle.Event.ON_DESTROY -> dispose()
      else -> Unit
    }
  }

  init {
    main.post {
      lifecycleRegistry.currentState = Lifecycle.State.CREATED
      hostLifecycle = (context.currentActivity as? LifecycleOwner)?.lifecycle
      hostResumed = hostLifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) ?: true
      hostLifecycle?.addObserver(hostObserver)
    }
    container.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      container.display?.rotation?.let(::updateTargetRotation)
    }
    installGestures()
  }

  private fun updateTargetRotation(rotation: Int) {
    if (lastTargetRotation == rotation) return
    lastTargetRotation = rotation
    previewUseCase?.targetRotation = rotation
    analysisUseCase?.targetRotation = rotation
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun installGestures() {
    val scaleDetector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
      override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
        val zoom = camera?.cameraInfo?.zoomState?.value ?: return false
        pinchGeneration = gate.currentGeneration
        pinchRatio = zoom.zoomRatio
        return true
      }

      override fun onScale(detector: ScaleGestureDetector): Boolean {
        if (pinchGeneration != gate.currentGeneration) return false
        val camera = camera ?: return false
        val zoom = camera.cameraInfo.zoomState.value ?: return false
        pinchRatio *= detector.scaleFactor
        pinchRatio = QrCameraZoom.clampRatio(pinchRatio, zoom.minZoomRatio, zoom.maxZoomRatio)
        camera.cameraControl.setZoomRatio(pinchRatio)
        return true
      }
    }).apply { isQuickScaleEnabled = false; isStylusScaleEnabled = false }
    val tapDetector = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
      override fun onDown(event: MotionEvent): Boolean = true

      override fun onSingleTapUp(event: MotionEvent): Boolean {
        if (canFocusPreview()) {
          callbacks.previewTap?.invoke(gate.currentGeneration.toDouble())
          focusAt(event.x, event.y)
        }
        return true
      }
    }).apply { setOnDoubleTapListener(null) }
    var multiTouch = false
    container.setOnTouchListener { _, event ->
      if (isFrozenMain) return@setOnTouchListener false
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          multiTouch = false
          container.parent?.requestDisallowInterceptTouchEvent(true)
        }
        MotionEvent.ACTION_POINTER_DOWN -> {
          multiTouch = true
          val cancel = MotionEvent.obtain(event)
          cancel.action = MotionEvent.ACTION_CANCEL
          tapDetector.onTouchEvent(cancel)
          cancel.recycle()
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
          container.parent?.requestDisallowInterceptTouchEvent(false)
      }
      scaleDetector.onTouchEvent(event)
      if (!multiTouch) tapDetector.onTouchEvent(event)
      true
    }
  }

  private fun canFocusPreview(): Boolean =
    shouldRun && running && !isFrozenMain &&
      previewView.previewStreamState.value == PreviewView.StreamState.STREAMING

  private fun focusAt(x: Float, y: Float) {
    val camera = camera ?: return
    val point = previewView.meteringPointFactory.createPoint(x, y)
    val action = FocusMeteringAction.Builder(point, FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE)
      .setAutoCancelDuration(FOCUS_HOLD_SECONDS, TimeUnit.SECONDS)
      .build()
    if (!camera.cameraInfo.isFocusMeteringSupported(action)) return
    showFocusIndicator(x, y)
    // Rejected when the camera cannot meter that point; scanning goes on.
    camera.cameraControl.startFocusAndMetering(action)
  }

  private fun showFocusIndicator(x: Float, y: Float) {
    main.removeCallbacks(hideFocusRunnable)
    focusIndicator.animate().cancel()
    focusIndicator.x = x - focusIndicator.width / 2f
    focusIndicator.y = y - focusIndicator.height / 2f
    focusIndicator.alpha = 0f
    focusIndicator.scaleX = 2f
    focusIndicator.scaleY = 2f
    focusIndicator.animate()
      .setStartDelay(0)
      .alpha(1f)
      .scaleX(1f)
      .scaleY(1f)
      .setDuration(200)
      .withEndAction {
        main.postDelayed(hideFocusRunnable, 800)
      }
      .start()
  }

  override fun setTorchListener(listener: ((Double, Boolean, Boolean) -> Unit)?) {
    main.post {
      if (dropped) return@post
      torchListener = listener
      if (listener == null || torch == null) {
        updateTorch(previewView.previewStreamState.value == PreviewView.StreamState.STREAMING)
      } else {
        torch?.publish()
      }
    }
  }

  override fun setTorch(generation: Double, enabled: Boolean) {
    main.post {
      torch?.takeIf { it.generation == generation }?.set(enabled)
    }
  }

  private fun updateTorch(streaming: Boolean) {
    val bound = camera
    val generation = gate.currentGeneration.toDouble()
    if (!streaming || isFrozenMain || bound == null || torchListener == null) {
      torch.release(generation, ready = streaming && bound != null, listener = torchListener)
      torch = null
      return
    }
    if (torch != null) return
    val info = bound.cameraInfo
    if (boundLensFacing != CameraSelector.LENS_FACING_BACK || !info.hasFlashUnit()) {
      torchListener?.invoke(generation, false, false)
      return
    }
    torch = QrTorch(
      generation, info.torchState, bound.cameraControl::enableTorch, ContextCompat.getMainExecutor(context),
    ) { id, available, enabled -> torchListener?.invoke(id, available, enabled) }
  }

  override fun afterUpdate() {
    val shouldRun = active
    val requested = cameraId
    val nextFrozen = frozen == true
    val nextFocus = focusRequest
    val nextCallbacks = CaptureCallbacks(
      multiSymbol = multiSymbol == true,
      frozen = nextFrozen,
      previewTap = onPreviewTap,
      ready = onReady,
      frame = onFrameText,
      symbols = onFrameSymbols,
      error = onError,
    )
    main.post {
      if (dropped) return@post
      val previous = callbacks
      val freezeChanged = previous.frozen != nextFrozen
      if (freezeChanged) {
        clearResumeTimeout()
        gate.resetRepeatFilter()
      }
      callbacks = nextCallbacks.copy(
        freezeRevision = previous.freezeRevision + if (freezeChanged) 1L else 0L,
        frameCutoff = if (freezeChanged) null else previous.frameCutoff,
      )
      applyFrozen(if (shouldRun) nextFrozen else false)
      if (freezeChanged && shouldRun) {
        updateTorch(previewView.previewStreamState.value == PreviewView.StreamState.STREAMING)
      }
      val changed = requested != requestedCameraId || shouldRun != this.shouldRun
      requestedCameraId = requested
      this.shouldRun = shouldRun
      when {
        !shouldRun -> {
          cancelPermissionWait()
          permissionDenied = false
          stop()
        }
        running -> {
          val generation = gate.currentGeneration
          switchCameraIfNeeded()
          if (freezeChanged && !nextFrozen && generation == gate.currentGeneration) {
            beginResumeBoundary(generation, callbacks.freezeRevision, retry = true)
          }
        }
        changed -> start()
      }
      if (nextFocus != null && nextFocus.id.isFinite() && nextFocus.id > lastFocusRequestId) {
        lastFocusRequestId = nextFocus.id
        if (!changed && canFocusPreview() && nextFocus.x in 0.0..1.0 && nextFocus.y in 0.0..1.0) {
          focusAt((nextFocus.x * previewView.width).toFloat(), (nextFocus.y * previewView.height).toFloat())
        }
      }
    }
  }

  private var pendingFreezeSnapshot = false
  private var pendingBindLayoutListener: View.OnLayoutChangeListener? = null
  private var pendingBindLayoutHost: View? = null

  private fun captureFrozenSnapshot(): Boolean {
    val snapshot = previewView.bitmap ?: return false
    frozenImageView.setImageBitmap(snapshot)
    frozenImageView.visibility = View.VISIBLE
    pendingFreezeSnapshot = false
    return true
  }

  private fun applyFrozen(nextFrozen: Boolean) {
    if (isFrozenMain == nextFrozen) {
      if (nextFrozen && pendingFreezeSnapshot) captureFrozenSnapshot()
      return
    }
    isFrozenMain = nextFrozen
    if (nextFrozen) {
      focusIndicator.animate().cancel()
      focusIndicator.alpha = 0f
      if (!captureFrozenSnapshot()) {
        // PreviewView is not streaming yet; retry once STREAMING arrives.
        pendingFreezeSnapshot = true
      }
    } else {
      pendingFreezeSnapshot = false
      frozenImageView.visibility = View.GONE
      frozenImageView.setImageBitmap(null)
    }
  }

  /** Rebinds to a changed `cameraId` in a new capture generation. */
  private fun switchCameraIfNeeded() {
    val provider = cameraProvider ?: return
    val target = selectorFor(provider) ?: return
    if (target.second == boundCameraId) return
    bind(provider, gate.nextGeneration())
  }

  /** The requested camera when connected, else back, else front. */
  private fun selectorFor(provider: ProcessCameraProvider): Pair<CameraSelector, String>? {
    val infos = provider.availableCameraInfos
    val requested = requestedCameraId?.let { id -> infos.firstOrNull { HybridQrCameraList.cameraId(it) == id } }
    val info = requested
      ?: infos.firstOrNull { it.lensFacing == CameraSelector.LENS_FACING_BACK }
      ?: infos.firstOrNull { it.lensFacing == CameraSelector.LENS_FACING_FRONT }
      ?: infos.firstOrNull()
      ?: return null
    val id = HybridQrCameraList.cameraId(info)
    val selector = CameraSelector.Builder()
      .addCameraFilter { candidates -> candidates.filter { HybridQrCameraList.cameraId(it) == id } }
      .build()
    return selector to id
  }

  override fun onDropView() = dispose()

  override fun dispose() {
    main.post {
      if (dropped) return@post
      dropped = true
      torchListener = null
      callbacks = CaptureCallbacks()
      applyFrozen(false)
      cancelPermissionWait()
      stop()
      hostLifecycle?.removeObserver(hostObserver)
      hostLifecycle = null
      lifecycleRegistry.currentState = Lifecycle.State.DESTROYED
      scanner.close()
    }
  }

  private fun syncLifecycle() {
    if (lifecycleRegistry.currentState == Lifecycle.State.DESTROYED) return
    lifecycleRegistry.currentState =
      if (running && hostResumed) Lifecycle.State.RESUMED else Lifecycle.State.CREATED
  }

  private fun emitError(code: String, message: String, generation: Int) {
    callbacks.error?.invoke(code, message, generation.toDouble())
  }

  private fun cancelPermissionWait() {
    permissionWait?.cancel?.invoke()
    permissionWait = null
  }

  private fun start() {
    if (running || dropped || !shouldRun || !hostResumed || starting || permissionWait != null) return
    val generation = gate.nextGeneration()
    // Check for hardware first: a device without a camera must not prompt.
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
      emitError("no-camera", "No camera is available", generation)
      return
    }
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      val activity = context.currentActivity as? PermissionAwareActivity
      if (activity == null) {
        emitError("permission-denied", "Camera access is not allowed", generation)
        return
      }
      if (permissionDenied) return
      val wait = PermissionWait()
      permissionWait = wait
      wait.cancel = QrCameraPermission.request(activity, container::hasWindowFocus) { result ->
        main.post {
          if (permissionWait !== wait) return@post
          permissionWait = null
          if (!shouldRun || dropped) return@post
          when (result) {
            QrCameraPermission.Result.GRANTED -> start()
            QrCameraPermission.Result.DENIED -> {
              permissionDenied = true
              emitError("permission-denied", "Camera access was denied", gate.currentGeneration)
            }
            QrCameraPermission.Result.CANCELLED ->
              emitError("camera-busy", "The camera permission prompt could not open", gate.currentGeneration)
          }
        }
      }
      return
    }
    starting = true
    val future = ProcessCameraProvider.getInstance(context)
    future.addListener({
      if (gate.currentGeneration != generation || !shouldRun || dropped) return@addListener
      starting = false
      val provider = try {
        future.get()
      } catch (error: Exception) {
        emitError("camera-busy", error.message ?: "The camera could not start", generation)
        return@addListener
      }
      cameraProvider = provider
      bind(provider, generation)
    }, ContextCompat.getMainExecutor(context))
  }

  private fun bind(provider: ProcessCameraProvider, generation: Int) {
    val selector = selectorFor(provider)?.first ?: run {
      emitError("no-camera", "No camera is available", generation)
      return
    }
    unbind()
    val oldPreview = previewView
    val targetPreview = newPreviewView()
    previewView = targetPreview
    container.removeView(oldPreview)
    container.addView(targetPreview, 0, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
    ))
    // React Native Fabric's ReactViewGroup.requestLayout() is a no-op for
    // dynamically inserted children, so lay out targetPreview synchronously
    // using container's committed bounds when available; only defer to a
    // layout listener on `container` if container itself is still 0x0.
    val layoutAndBind = {
      val w = container.width
      val h = container.height
      if (w > 0 && h > 0) {
        targetPreview.measure(
          View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
          View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY),
        )
        targetPreview.layout(0, 0, w, h)
      }
      bindLaidOutPreview(provider, selector, targetPreview, generation)
    }
    if (container.width > 0 && container.height > 0) {
      layoutAndBind()
      return
    }
    val listener = object : View.OnLayoutChangeListener {
      override fun onLayoutChange(
        v: View,
        left: Int,
        top: Int,
        right: Int,
        bottom: Int,
        oldLeft: Int,
        oldTop: Int,
        oldRight: Int,
        oldBottom: Int,
      ) {
        if (right - left <= 0 || bottom - top <= 0) return
        v.removeOnLayoutChangeListener(this)
        if (pendingBindLayoutListener === this) {
          pendingBindLayoutListener = null
          pendingBindLayoutHost = null
        }
        if (gate.currentGeneration != generation || !shouldRun || dropped || previewView !== targetPreview) {
          return
        }
        layoutAndBind()
      }
    }
    pendingBindLayoutListener = listener
    pendingBindLayoutHost = container
    container.addOnLayoutChangeListener(listener)
  }

  @OptIn(ExperimentalCamera2Interop::class)
  private fun bindLaidOutPreview(
    provider: ProcessCameraProvider,
    selector: CameraSelector,
    targetPreview: PreviewView,
    generation: Int,
  ) {
    val initialRotation = container.display?.rotation ?: Surface.ROTATION_0
    lastTargetRotation = initialRotation
    val preview = Preview.Builder()
      .setTargetRotation(initialRotation)
      .build()
      .also { it.surfaceProvider = targetPreview.surfaceProvider }
    val frameClock = AtomicLong(-1L)
    val analysisBuilder = ImageAnalysis.Builder()
      .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
      .setTargetRotation(initialRotation)
      .setResolutionSelector(
        ResolutionSelector.Builder()
          .setResolutionStrategy(
            ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER),
          )
          .build(),
      )
    Camera2Interop.Extender(analysisBuilder)
      .setSessionCaptureCallback(object : CameraCaptureSession.CaptureCallback() {
        override fun onCaptureStarted(
          session: CameraCaptureSession,
          request: CaptureRequest,
          timestamp: Long,
          frameNumber: Long,
        ) {
          frameClock.set(timestamp)
        }
      })
    val analysis = analysisBuilder.build()
    analysis.setAnalyzer(analysisExecutor) { proxy -> analyze(proxy, generation) }
    callbacks = callbacks.copy(frameCutoff = if (callbacks.frozen) null else Long.MIN_VALUE)
    lastDecodeFailureAt = null
    val bound = try {
      val groupBuilder = UseCaseGroup.Builder()
        .addUseCase(preview)
        .addUseCase(analysis)
      targetPreview.viewPort?.let { groupBuilder.setViewPort(it) }
      provider.bindToLifecycle(this, selector, groupBuilder.build())
    } catch (error: Exception) {
      analysis.clearAnalyzer()
      provider.unbind(preview, analysis)
      emitError("camera-busy", error.message ?: "The camera could not start", generation)
      return
    }
    previewUseCase = preview
    analysisUseCase = analysis
    cameraFrameClock = frameClock
    camera = bound
    val activeCameraId = HybridQrCameraList.cameraId(bound.cameraInfo)
    boundCameraId = activeCameraId
    boundLensFacing = bound.cameraInfo.lensFacing
    running = true
    var ready = false
    var lastErrorCode: Int? = null
    val previewStateObserver = Observer<PreviewView.StreamState> { state ->
      if (gate.currentGeneration != generation) return@Observer
      if (state == PreviewView.StreamState.STREAMING) {
        if (!ready) {
          ready = true
          gate.setCapturing(true)
          callbacks.ready?.invoke(generation.toDouble(), activeCameraId)
        }
        updateTorch(true)
        if (isFrozenMain && pendingFreezeSnapshot && !captureFrozenSnapshot()) {
          targetPreview.post {
            if (isFrozenMain && pendingFreezeSnapshot && gate.currentGeneration == generation) {
              captureFrozenSnapshot()
            }
          }
        }
      } else {
        updateTorch(false)
      }
    }
    val cameraStateObserver = Observer<CameraState> { state ->
      if (gate.currentGeneration == generation) {
        val error = state.error
        if (error != null && error.code != lastErrorCode) {
          updateTorch(false)
          emitError("camera-busy", error.cause?.message ?: "The camera is unavailable", generation)
        }
        lastErrorCode = error?.code
      }
    }
    streamObserver = previewStateObserver
    cameraObserver = cameraStateObserver
    targetPreview.previewStreamState.observeForever(previewStateObserver)
    bound.cameraInfo.cameraState.observeForever(cameraStateObserver)
    if (!displayListenerRegistered) {
      displayManager?.registerDisplayListener(displayListener, main)
      displayListenerRegistered = true
    }
    syncLifecycle()
  }

  @OptIn(ExperimentalCamera2Interop::class)
  private fun beginResumeBoundary(generation: Int, revision: Long, retry: Boolean) {
    val bound = camera ?: return
    val frameClock = cameraFrameClock ?: return
    lateinit var timeout: Runnable
    fun finish(cutoff: Long?) {
      if (
        resumeTimeout !== timeout || !running || camera !== bound ||
        gate.currentGeneration != generation || callbacks.freezeRevision != revision || callbacks.frozen
      ) return
      clearResumeTimeout()
      if (cutoff != null && cutoff >= 0L) {
        callbacks = callbacks.copy(frameCutoff = cutoff)
      } else if (retry) {
        beginResumeBoundary(generation, revision, retry = false)
      } else {
        // Recover once through a new capture session if the running one cannot
        // acknowledge a repeating request. The normal resume leaves preview bound.
        cameraProvider?.let { bind(it, gate.nextGeneration()) }
      }
    }
    timeout = Runnable { finish(null) }
    resumeTimeout = timeout
    main.postDelayed(timeout, RESUME_CAPTURE_TIMEOUT_MS)

    // Empty options change no camera settings. CameraX 1.6.0 sends a tagged
    // repeating request and completes the future on its result. The corresponding
    // capture-start callback has already run on the same CameraX serial executor.
    // ImageAnalysis timestamps and capture-start timestamps come from this camera.
    val marker = try {
      Camera2CameraControl.from(bound.cameraControl)
        .addCaptureRequestOptions(CaptureRequestOptions.Builder().build())
    } catch (_: IllegalArgumentException) {
      finish(null)
      return
    }
    marker.addListener({
      val cutoff = try {
        marker.get()
        frameClock.get()
      } catch (_: Exception) {
        null
      }
      main.post { finish(cutoff) }
    }, Executor { it.run() })
  }

  private fun clearResumeTimeout() {
    resumeTimeout?.let { main.removeCallbacks(it) }
    resumeTimeout = null
  }

  private fun stop() {
    // A new generation makes late detections from the old one stale.
    gate.nextGeneration()
    starting = false
    unbind()
  }

  private fun unbind() {
    updateTorch(false)
    clearResumeTimeout()
    gate.setCapturing(false)
    pendingBindLayoutListener?.let { listener ->
      pendingBindLayoutHost?.removeOnLayoutChangeListener(listener)
    }
    pendingBindLayoutListener = null
    pendingBindLayoutHost = null
    // Preserve frozenImageView and isFrozenMain across temporary rebinds
    // (camera switch or host pause/resume) while `frozen` remains true;
    // `afterUpdate` and `dispose` clear the freeze explicitly.
    pinchGeneration = null
    main.removeCallbacks(hideFocusRunnable)
    focusIndicator.animate().cancel()
    focusIndicator.alpha = 0f
    if (displayListenerRegistered) {
      displayManager?.unregisterDisplayListener(displayListener)
      displayListenerRegistered = false
    }
    lastTargetRotation = null
    streamObserver?.let { previewView.previewStreamState.removeObserver(it) }
    cameraObserver?.let { camera?.cameraInfo?.cameraState?.removeObserver(it) }
    streamObserver = null
    cameraObserver = null
    val useCases = listOfNotNull(previewUseCase, analysisUseCase)
    analysisUseCase?.clearAnalyzer()
    previewUseCase = null
    analysisUseCase = null
    cameraFrameClock = null
    camera = null
    boundCameraId = null
    running = false
    syncLifecycle()
    if (useCases.isNotEmpty()) cameraProvider?.unbind(*useCases.toTypedArray())
  }

  private fun reportDecodeFailure(generation: Int, freezeRevision: Long) {
    main.post {
      if (
        !running || gate.currentGeneration != generation ||
        callbacks.frozen || callbacks.freezeRevision != freezeRevision
      ) return@post
      val now = SystemClock.elapsedRealtime()
      val last = lastDecodeFailureAt
      if (last != null && now - last < DECODE_ERROR_INTERVAL_MS) return@post
      lastDecodeFailureAt = now
      emitError("decoder-unavailable", "The camera QR decoder could not read a frame", generation)
    }
  }

  /** Runs on the analysis executor; KEEP_ONLY_LATEST keeps one frame in flight. */
  @OptIn(ExperimentalGetImage::class, TransformExperimental::class)
  private fun analyze(proxy: ImageProxy, generation: Int) {
    // Capture callbacks before async ML Kit decode so session-identity guards
    // on the original callback still discard stale frames if sessionKey/mode
    // changed mid-decode (SPEC section 4).
    val frameCallbacks = callbacks
    val cutoff = frameCallbacks.frameCutoff
    if (
      frameCallbacks.frozen || cutoff == null || proxy.imageInfo.timestamp < cutoff ||
      gate.currentGeneration != generation
    ) {
      proxy.close()
      return
    }
    val mediaImage = proxy.image
    if (mediaImage == null) {
      proxy.close()
      return
    }
    val rotation = proxy.imageInfo.rotationDegrees
    val rotatedWidth = if (rotation == 90 || rotation == 270) proxy.height else proxy.width
    val rotatedHeight = if (rotation == 90 || rotation == 270) proxy.width else proxy.height
    val sourceTransform = if (frameCallbacks.multiSymbol && frameCallbacks.symbols != null) {
      try {
        ImageProxyTransformFactory().apply {
          isUsingRotationDegrees = true
          isUsingCropRect = false
        }.getOutputTransform(proxy)
      } catch (_: Exception) {
        null
      }
    } else {
      null
    }
    val task = try {
      val input = InputImage.fromMediaImage(mediaImage, rotation)
      scanner.process(input)
    } catch (_: RuntimeException) {
      proxy.close()
      reportDecodeFailure(generation, frameCallbacks.freezeRevision)
      return
    }
    task
      .addOnSuccessListener(analysisExecutor) { barcodes ->
        val current = callbacks
        if (current.frozen || current.freezeRevision != frameCallbacks.freezeRevision) return@addOnSuccessListener

        val symbolsCallback = frameCallbacks.symbols
        if (frameCallbacks.multiSymbol && symbolsCallback != null) {
          val nonEmpty = barcodes.filter { !it.rawValue.isNullOrEmpty() }
          if (nonEmpty.isEmpty()) return@addOnSuccessListener
          val isMirrored = boundLensFacing == CameraSelector.LENS_FACING_FRONT
          main.post {
            if (
              gate.currentGeneration != generation || isFrozenMain ||
              callbacks.freezeRevision != frameCallbacks.freezeRevision
            ) return@post
            val viewW = previewView.width.toDouble()
            val viewH = previewView.height.toDouble()
            if (viewW <= 0 || viewH <= 0 || rotatedWidth <= 0 || rotatedHeight <= 0) return@post
            val targetTransform = previewView.outputTransform
            val coordinateTransform = if (sourceTransform != null && targetTransform != null) {
              CoordinateTransform(sourceTransform, targetTransform)
            } else {
              null
            }
            val imgW = rotatedWidth.toDouble()
            val imgH = rotatedHeight.toDouble()
            val symbols = nonEmpty.mapNotNull { barcode ->
              val text = barcode.rawValue?.takeIf(String::isNotEmpty) ?: return@mapNotNull null
              val box = barcode.boundingBox
              if (box != null) {
                if (coordinateTransform != null) {
                  val mapped = RectF(box)
                  coordinateTransform.mapRect(mapped)
                  val cx = ((mapped.left + mapped.right) * 0.5) / viewW
                  val cy = ((mapped.top + mapped.bottom) * 0.5) / viewH
                  val bounds = QrSymbolBounds(
                    x = mapped.left.toDouble() / viewW,
                    y = mapped.top.toDouble() / viewH,
                    width = mapped.width().toDouble().coerceAtLeast(0.0) / viewW,
                    height = mapped.height().toDouble().coerceAtLeast(0.0) / viewH,
                  )
                  QrDetectedSymbol(
                    text = text,
                    centerX = cx,
                    centerY = cy,
                    bounds = bounds,
                  )
                } else {
                  val (center, bounds) = mapFillCenterRect(
                    left = box.left.toDouble(),
                    top = box.top.toDouble(),
                    right = box.right.toDouble(),
                    bottom = box.bottom.toDouble(),
                    imageWidth = imgW,
                    imageHeight = imgH,
                    viewWidth = viewW,
                    viewHeight = viewH,
                    mirrored = isMirrored,
                  )
                  QrDetectedSymbol(
                    text = text,
                    centerX = center.first,
                    centerY = center.second,
                    bounds = bounds,
                  )
                }
              } else {
                QrDetectedSymbol(text = text, centerX = 0.5, centerY = 0.5, bounds = null)
              }
            }.toTypedArray()
            if (symbols.isNotEmpty()) {
              symbolsCallback.invoke(symbols, generation.toDouble())
            }
          }
          return@addOnSuccessListener
        }

        val texts = barcodes.mapNotNull { it.rawValue }
        if (texts.isEmpty()) return@addOnSuccessListener
        main.post {
          if (
            gate.currentGeneration != generation || isFrozenMain ||
            callbacks.freezeRevision != frameCallbacks.freezeRevision
          ) return@post
          val reports = gate.filter(texts, SystemClock.elapsedRealtime(), generation)
          for (report in reports) frameCallbacks.frame?.invoke(report.text, report.generation.toDouble())
        }
      }
      .addOnCompleteListener(analysisExecutor) { result ->
        proxy.close()
        if (!result.isSuccessful && !result.isCanceled) reportDecodeFailure(generation, frameCallbacks.freezeRevision)
      }
  }
}
