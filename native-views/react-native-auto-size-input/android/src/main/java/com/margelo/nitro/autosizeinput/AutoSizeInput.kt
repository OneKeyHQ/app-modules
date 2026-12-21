package com.margelo.nitro.autosizeinput

import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.TextView
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.uimanager.ThemedReactContext

@DoNotStrip
class HybridAutoSizeInput(val context: ThemedReactContext) : HybridAutoSizeInputSpec() {

  // Subviews
  private val prefixView = TextView(context)
  private val inputView = KeypadEditText(context)
  private val suffixView = TextView(context)

  // State
  private var isUpdatingFromJS = false
  private var isRecalculating = false
  private var currentFontSize = 48f
  private var isDisposed = false
  private var maxFontSizeProp: Double? = null
  private var minFontSizeProp: Double? = null
  private val textUpdateEventCounter = TextUpdateEventCounter()

  // Container view
  override val view: View = object : ViewGroup(context) {
    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
      performLayout(r - l, b - t)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
      cancelDigits()
      super.onSizeChanged(w, h, oldw, oldh)
      if (w > 0 && h > 0) {
        post { recalculateFontSize() }
      }
    }
  }

  // TextWatcher
  private val textWatcher = object : TextWatcher {
    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
    override fun afterTextChanged(s: Editable?) {
      if (isUpdatingFromJS || isDisposed) return
      textUpdateEventCounter.recordNativeChange()
      recalculateFontSize()
      onChangeText?.invoke(s?.toString() ?: "")
    }
  }

  // Last text JS requested (cached even when the update is rejected as
  // stale): a sanitize-to-same-string edit is acknowledged with a count-only
  // prop update, and the reapply below is what rolls the view back.
  private var lastJsText: String? = null

  // Props
  override var mostRecentEventCount: Double?
    get() = textUpdateEventCounter.mostRecentEventCount?.toDouble()
    set(value) {
      // null keeps the caller out of stale-update filtering (legacy callers
      // that never send the count must not have their text updates dropped).
      // Sanitization (finite, integral, non-negative, Int-range — identical
      // to iOS) also degrades malformed values to uncounted.
      val count = TextUpdateEventCounter.sanitizeAcknowledgement(value)
      if (textUpdateEventCounter.acknowledge(count)) {
        lastJsText?.let { applyJsText(it) }
      }
    }

  override var text: String?
    get() = inputView.text?.toString()
    set(value) {
      if (isDisposed) return
      lastJsText = value ?: ""
      if (!textUpdateEventCounter.canApplyJsUpdate()) return
      applyJsText(value ?: "")
    }

  private fun applyJsText(nextText: String) {
    if (isDisposed) return
    if (inputView.text?.toString() == nextText) return
    isUpdatingFromJS = true
    inputView.removeTextChangedListener(textWatcher)
    inputView.setText(nextText)
    inputView.setSelection(inputView.text?.length ?: 0)
    inputView.addTextChangedListener(textWatcher)
    isUpdatingFromJS = false
    recalculateFontSize()
  }

  override var prefix: String?
    get() = prefixView.text?.toString()
    set(value) {
      if (isDisposed) return
      prefixView.text = value ?: ""
      prefixView.visibility = if ((value ?: "").isEmpty()) View.GONE else View.VISIBLE
      view.requestLayout()
      recalculateFontSize()
    }

  override var suffix: String?
    get() = suffixView.text?.toString()
    set(value) {
      if (isDisposed) return
      suffixView.text = value ?: ""
      suffixView.visibility = if ((value ?: "").isEmpty()) View.GONE else View.VISIBLE
      view.requestLayout()
      recalculateFontSize()
    }

  override var placeholder: String?
    get() = inputView.hint?.toString()
    set(value) {
      if (isDisposed) return
      inputView.hint = value ?: ""
    }

  override var fontSize: Double?
    get() = maxFontSizeProp
    set(value) {
      if (isDisposed) return
      maxFontSizeProp = value
      recalculateFontSize()
    }

  override var minFontSize: Double?
    get() = minFontSizeProp
    set(value) {
      if (isDisposed) return
      minFontSizeProp = value
      recalculateFontSize()
    }

  override var multiline: Boolean? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      updateInputMode()
    }

  override var maxNumberOfLines: Double? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      recalculateFontSize()
    }

  override var textColor: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      val color = parseColor(value) ?: Color.BLACK
      cancelDigits()
      inputView.setTextColor(color)
      if (prefixColor == null) prefixView.setTextColor(color)
      if (suffixColor == null) suffixView.setTextColor(color)
    }

  override var prefixColor: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      prefixView.setTextColor(parseColor(value) ?: parseColor(textColor) ?: Color.BLACK)
    }

  override var suffixColor: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      suffixView.setTextColor(parseColor(value) ?: parseColor(textColor) ?: Color.BLACK)
    }

  override var placeholderColor: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      cancelDigits()
      inputView.setHintTextColor(parseColor(value) ?: Color.GRAY)
    }

  override var textAlign: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      val gravity = when (value) {
        "center" -> Gravity.CENTER
        "right" -> Gravity.CENTER_VERTICAL or Gravity.END
        else -> Gravity.CENTER_VERTICAL or Gravity.START
      }
      inputView.gravity = gravity
    }

  override var fontFamily: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      recalculateFontSize()
    }

  override var fontWeight: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      recalculateFontSize()
    }

  override var editable: Boolean? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      val isEditable = value != false
      inputView.isFocusable = isEditable
      inputView.isFocusableInTouchMode = isEditable
      inputView.isCursorVisible = isEditable
    }

  override var keyboardType: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      // Use setRawInputType so the IME shows the correct keyboard layout
      // without restricting which characters the EditText accepts.
      // JS-side sanitization handles character filtering.
      inputView.setRawInputType(when (value) {
        "numberPad" -> InputType.TYPE_CLASS_NUMBER
        "decimalPad" -> InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
        "emailAddress" -> InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        "phonePad" -> InputType.TYPE_CLASS_PHONE
        else -> InputType.TYPE_CLASS_TEXT
      })
    }

  override var keyboardAppearance: String? = null

  override var returnKeyType: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      inputView.imeOptions = when (value) {
        "done" -> EditorInfo.IME_ACTION_DONE
        "go" -> EditorInfo.IME_ACTION_GO
        "next" -> EditorInfo.IME_ACTION_NEXT
        "search" -> EditorInfo.IME_ACTION_SEARCH
        "send" -> EditorInfo.IME_ACTION_SEND
        else -> EditorInfo.IME_ACTION_UNSPECIFIED
      }
    }

  override var autoCorrect: Boolean? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      // autoCorrect only applies to text-class inputs. Modifying inputType on
      // number/phone classes would install a restrictive KeyListener and
      // override the raw input type set by keyboardType.
      val inputClass = inputView.inputType and InputType.TYPE_MASK_CLASS
      if (inputClass != InputType.TYPE_CLASS_TEXT) return
      val currentType = inputView.inputType
      inputView.inputType = if (value == true) {
        currentType or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
      } else {
        currentType and InputType.TYPE_TEXT_FLAG_AUTO_CORRECT.inv()
      }
    }

  override var autoCapitalize: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      // Cap flags share bit positions with number flags
      // (TYPE_TEXT_FLAG_CAP_WORDS=0x2000 == TYPE_NUMBER_FLAG_DECIMAL=0x2000,
      //  TYPE_TEXT_FLAG_CAP_CHARACTERS=0x1000 == TYPE_NUMBER_FLAG_SIGNED=0x1000).
      // Modifying inputType on number/phone classes would strip decimal/signed
      // flags and install a restrictive KeyListener. Skip for non-text classes.
      val inputClass = inputView.inputType and InputType.TYPE_MASK_CLASS
      if (inputClass != InputType.TYPE_CLASS_TEXT) return
      val capFlag = when (value) {
        "characters" -> InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
        "words" -> InputType.TYPE_TEXT_FLAG_CAP_WORDS
        "sentences" -> InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        else -> 0
      }
      // Clear existing cap flags, then apply new one
      val cleared = inputView.inputType and
        (InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or
         InputType.TYPE_TEXT_FLAG_CAP_WORDS or
         InputType.TYPE_TEXT_FLAG_CAP_SENTENCES).inv()
      inputView.inputType = cleared or capFlag
    }

  override var selectionColor: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      val color = parseColor(value)
      if (color != null) {
        inputView.highlightColor = color
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
          inputView.textCursorDrawable?.setTint(color)
          inputView.textSelectHandle?.setTint(color)
          inputView.textSelectHandleLeft?.setTint(color)
          inputView.textSelectHandleRight?.setTint(color)
        }
      }
    }

  override var prefixMarginRight: Double? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      view.requestLayout()
      // requestLayout() is a no-op under React Native (the parent
      // ReactViewGroup swallows it), so a gap change that arrives after the
      // prefix/suffix props has to re-run the fit, which lays the row out again.
      recalculateFontSize()
    }

  override var suffixMarginLeft: Double? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      view.requestLayout()
      // requestLayout() is a no-op under React Native (the parent
      // ReactViewGroup swallows it), so a gap change that arrives after the
      // prefix/suffix props has to re-run the fit, which lays the row out again.
      recalculateFontSize()
    }

  override var showBorder: Boolean? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      updateInputAppearance()
    }

  override var inputBackgroundColor: String? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      updateInputAppearance()
    }

  override var contentAutoWidth: Boolean? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      view.requestLayout()
    }

  override var contentCentered: Boolean? = null
    get() = field
    set(value) {
      if (isDisposed) return
      field = value
      view.requestLayout()
    }


  override var onChangeText: ((String) -> Unit)? = null
  override var onFocus: (() -> Unit)? = null
  override var onBlur: (() -> Unit)? = null

  init {
    setupViews()
  }

  private fun setupViews() {
    // Configure prefix
    prefixView.visibility = View.GONE
    prefixView.includeFontPadding = false
    prefixView.isSingleLine = true
    prefixView.maxLines = 1
    prefixView.setHorizontallyScrolling(true)
    prefixView.gravity = Gravity.CENTER_VERTICAL

    // Configure suffix
    suffixView.visibility = View.GONE
    suffixView.includeFontPadding = false
    suffixView.isSingleLine = true
    suffixView.maxLines = 1
    suffixView.setHorizontallyScrolling(true)
    suffixView.gravity = Gravity.CENTER_VERTICAL

    // Configure input
    inputView.background = null
    inputView.setPadding(0, 0, 0, 0)
    inputView.includeFontPadding = false
    inputView.isSingleLine = true
    inputView.maxLines = 1
    inputView.setHorizontallyScrolling(true)
    inputView.isVerticalScrollBarEnabled = false
    inputView.overScrollMode = View.OVER_SCROLL_NEVER
    inputView.gravity = Gravity.CENTER_VERTICAL or Gravity.START
    inputView.addTextChangedListener(textWatcher)

    inputView.setOnFocusChangeListener { _, hasFocus ->
      if (isDisposed) return@setOnFocusChangeListener
      if (hasFocus) onFocus?.invoke() else onBlur?.invoke()
    }

    // Make the whole composed area (prefix + input + suffix) tappable for focus.
    val focusFromContainer = View.OnClickListener {
      if (isDisposed || editable == false) return@OnClickListener
      requestInputFocus()
    }
    view.isClickable = true
    view.setOnClickListener(focusFromContainer)
    prefixView.setOnClickListener(focusFromContainer)
    inputView.setOnClickListener(focusFromContainer)
    suffixView.setOnClickListener(focusFromContainer)

    // Add to container
    (view as ViewGroup).addView(prefixView)
    (view as ViewGroup).addView(inputView)
    (view as ViewGroup).addView(suffixView)
    updateInputAppearance()
  }

  private fun updateInputMode() {
    val isMulti = multiline == true
    if (isMulti) {
      inputView.isSingleLine = false
      inputView.maxLines = (maxNumberOfLines ?: 1.0).toInt()
      inputView.inputType = inputView.inputType or InputType.TYPE_TEXT_FLAG_MULTI_LINE
    } else {
      inputView.isSingleLine = true
      inputView.maxLines = 1
    }
    view.requestLayout()
    recalculateFontSize()
  }

  private val keypadAutoWidth: Boolean
    get() = keypadState != null && contentAutoWidth == true && multiline != true

  private fun performLayout(width: Int, height: Int) {
    if (width <= 0 || height <= 0) return

    val density = context.resources.displayMetrics.density
    val edgeInset = if (keypadAutoWidth) 0 else (2f * density).toInt()

    // Measure prefix
    val prefixW = if (prefixView.visibility == View.VISIBLE) {
      measureTextViewWidthPx(prefixView)
    } else 0

    // Measure suffix
    val suffixW = if (suffixView.visibility == View.VISIBLE) {
      measureTextViewWidthPx(suffixView)
    } else 0

    val prefixGap = if (prefixView.visibility == View.VISIBLE) ((prefixMarginRight ?: 0.0) * density).toInt() else 0
    val suffixGap = if (suffixView.visibility == View.VISIBLE) ((suffixMarginLeft ?: 0.0) * density).toInt() else 0

    val isContentAutoWidthEnabled = contentAutoWidth == true && multiline != true
    val isContentCenteredEnabled = contentCentered == true && multiline != true
    val prefixSegment = prefixW + prefixGap
    val suffixSegment = if (suffixView.visibility == View.VISIBLE) suffixGap + suffixW else 0
    val availableTrackWidth = maxOf(width - (edgeInset * 2), 0)
    val maxInputWidth = maxOf(availableTrackWidth - prefixSegment - suffixSegment, 0)
    val rawInputText = inputView.text?.toString() ?: ""
    val displayInputText = if (rawInputText.isEmpty()) (placeholder ?: "") else rawInputText
    val inputW: Int

    if (isContentAutoWidthEnabled) {
      val minInputWidth = if (keypadAutoWidth) 1 else (24f * density).toInt()
      val singleLineWidthPadding = if (keypadAutoWidth) 0 else contentAutoWidthPaddingPx()
      val desiredInputWidth = maxOf(
        measureSingleLineTextWidthPx(displayInputText) + singleLineWidthPadding,
        minInputWidth
      )
      inputW = minOf(desiredInputWidth, maxInputWidth)
    } else {
      inputW = maxInputWidth
    }

    val groupWidth = prefixSegment + inputW + suffixSegment
    val groupStartX = if (isContentCenteredEnabled) {
      edgeInset + maxOf((availableTrackWidth - groupWidth) / 2, 0)
    } else {
      edgeInset
    }
    val inputX = groupStartX + prefixSegment
    val suffixX = inputX + inputW + if (suffixView.visibility == View.VISIBLE) suffixGap else 0

    // Re-measure with the exact final slot size before layout.
    if (prefixView.visibility == View.VISIBLE) {
      prefixView.measure(
        View.MeasureSpec.makeMeasureSpec(prefixW, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST)
      )
    }
    if (suffixView.visibility == View.VISIBLE) {
      suffixView.measure(
        View.MeasureSpec.makeMeasureSpec(suffixW, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST)
      )
    }

    val inputHeightSpec = if (multiline == true) {
      View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY)
    } else {
      View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.AT_MOST)
    }
    inputView.measure(
      View.MeasureSpec.makeMeasureSpec(inputW, View.MeasureSpec.EXACTLY),
      inputHeightSpec
    )
    val inputH = if (multiline == true) {
      height
    } else {
      inputView.measuredHeight.coerceAtMost(height)
    }
    val targetBaseline: Int = if (multiline == true) {
      0
    } else {
      centeredBaselineY(height)
    }
    val inputTop = if (multiline == true) {
      0
    } else {
      topForBaseline(inputView, targetBaseline, height)
    }
    inputView.layout(inputX, inputTop, inputX + inputW, inputTop + inputH)
    resetSingleLineVerticalOffset()
    if (appliedKeypad != null) revealCaret()

    val prefixTop = if (multiline == true) {
      ((height - prefixView.measuredHeight) / 2).coerceAtLeast(0)
    } else {
      topForBaseline(prefixView, targetBaseline, height)
    }
    val suffixTop = if (multiline == true) {
      ((height - suffixView.measuredHeight) / 2).coerceAtLeast(0)
    } else {
      topForBaseline(suffixView, targetBaseline, height)
    }

    // Layout prefix
    prefixView.layout(
      groupStartX,
      prefixTop,
      groupStartX + prefixW,
      prefixTop + prefixView.measuredHeight
    )

    // Layout suffix
    suffixView.layout(
      suffixX,
      suffixTop,
      suffixX + suffixW,
      suffixTop + suffixView.measuredHeight
    )

  }

  // MARK: - Font Size Calculation

  private fun recalculateFontSize() {
    if (isDisposed || isRecalculating) return
    isRecalculating = true
    try {
      val maxSize = (maxFontSizeProp ?: 48.0).toFloat()
      val minSize = (minFontSizeProp ?: 16.0).toFloat()
      val isContentAutoWidthEnabled = contentAutoWidth == true && multiline != true
      val width = view.width
      val height = view.height
      val inputText = inputView.text?.toString() ?: ""
      if (width <= 0 || height <= 0) {
        // Keep text size in sync even before first valid layout pass.
        applyFontSize(maxSize)
        return
      }

      // In contentAutoWidth mode, prioritize width expansion instead of shrinking text.
      if (isContentAutoWidthEnabled) {
        val density = context.resources.displayMetrics.density
        val scaledDensity = context.resources.displayMetrics.scaledDensity
        val edgeInset = if (keypadAutoWidth) 0 else (2f * density).toInt()
        val singleLineWidthPadding = contentAutoWidthPaddingPx()
        val minInputWidth = (24f * density).toInt()
        // Measure prefix/suffix at every candidate size instead of
        // once at the current size. applyFontSize scales them together with the
        // input, so a fit that used their old (smaller) width left performLayout
        // with a slot narrower than the text and the EditText scrolled the
        // leading digits out of view (send-amount fiat toggle: "$" prefix appears
        // while the token suffix disappears and the font grows).
        val prefixText = if (prefixView.visibility == View.VISIBLE) prefixView.text?.toString().orEmpty() else ""
        val suffixText = if (suffixView.visibility == View.VISIBLE) suffixView.text?.toString().orEmpty() else ""
        val prefixGap = if (prefixView.visibility == View.VISIBLE) ((prefixMarginRight ?: 0.0) * density).toInt() else 0
        val suffixGap = if (suffixView.visibility == View.VISIBLE) ((suffixMarginLeft ?: 0.0) * density).toInt() else 0
        val availableTrackWidth = maxOf(width - (edgeInset * 2), 0)
        val availableGroupWidth = maxOf(availableTrackWidth - prefixGap - suffixGap, 0)
        val maxTextHeight = maxOf(height - inputView.paddingTop - inputView.paddingBottom, 0)
        val textForSizing = if (inputText.isEmpty()) (placeholder ?: "") else inputText
        val probeText = if (textForSizing.isEmpty()) "0" else textForSizing
        val typeface = makeTypeface()

        if (keypadAutoWidth) {
          // The amount uses unscaled logical units, like allowFontScaling=false.
          val probe = TextPaint(inputView.paint).apply {
            isSubpixelText = true
            textSize = maxSize * density
            this.typeface = typeface
          }
          val glyphs = prefixText + probeText + suffixText
          fun advance(i: Int) = kotlin.math.ceil(probe.measureText(glyphs, i, i + 1).toDouble())
          val natural = glyphs.indices.sumOf(::advance)
          val available = maxOf(0.0, availableGroupWidth - 2.0 * density)
          val fit = kotlin.math.floor(maxSize * available / maxOf(natural, density.toDouble()))
          val widthFit = maxOf(minSize, minOf(maxSize, fit.toFloat()))
          val size = findOptimalFontSizeForSingleLineHeight(maxTextHeight.toFloat(), minSize, widthFit)
          inputView.setDigitWidths(size.toDouble() / maxSize) { advance(prefixText.length + it) }
          applyFontSize(size)
          return
        }

        // Keep both width and line-height within the input slot. The width probe
        // mirrors performLayout: input slot (text + padding, at least the minimum
        // width) plus both side labels, all at the candidate size.
        val widthFitSize = AutoWidthFontFit.findLargestFittingSize(
          minSize = minSize,
          maxSize = maxSize,
          availableWidth = availableGroupWidth.toFloat()
        ) { candidateSize ->
          val textSizePx = candidateSize * scaledDensity
          val inputW = maxOf(
            measureSingleLineTextWidthPx(probeText, textSizePx, typeface) + singleLineWidthPadding,
            minInputWidth
          )
          (inputW +
            measureSideLabelWidthPx(prefixText, textSizePx, typeface) +
            measureSideLabelWidthPx(suffixText, textSizePx, typeface)).toFloat()
        }
        val heightFitSize = if (maxTextHeight <= 0) {
          minSize
        } else {
          findOptimalFontSizeForSingleLineHeight(
            availableHeight = maxTextHeight.toFloat(),
            minSize = minSize,
            maxSize = maxSize
          )
        }
        val targetSize = minOf(widthFitSize, heightFitSize).coerceIn(minSize, maxSize)
        applyFontSize(targetSize)
        return
      }

      val density = context.resources.displayMetrics.density

      val prefixText = prefix ?: ""
      val suffixText = suffix ?: ""
      val displayText = if (inputText.isEmpty()) (placeholder ?: "") else inputText
      val fullText = prefixText + displayText + suffixText

      if (fullText.isEmpty()) {
        applyFontSize(maxSize)
        return
      }

      val prefixGap = if (prefixView.visibility == View.VISIBLE) ((prefixMarginRight ?: 0.0) * density) else 0.0
      val suffixGap = if (suffixView.visibility == View.VISIBLE) ((suffixMarginLeft ?: 0.0) * density) else 0.0
      val availableWidth = width - prefixGap.toFloat() - suffixGap.toFloat()

      val optimalSize = if (multiline == true) {
        val maxLines = (maxNumberOfLines ?: 1.0).toInt()
        findOptimalFontSizeMultiline(fullText, availableWidth, height.toFloat(), maxLines, minSize, maxSize)
      } else {
        val widthFit = findOptimalFontSizeSingleLine(fullText, availableWidth, minSize, maxSize)
        if (keypadState == null) widthFit
        else findOptimalFontSizeForSingleLineHeight(height.toFloat(), minSize, widthFit)
      }

      applyFontSize(optimalSize)
    } finally {
      isRecalculating = false
    }
  }

  private fun findOptimalFontSizeSingleLine(
    fullText: String,
    availableWidth: Float,
    minSize: Float,
    maxSize: Float
  ): Float {
    var low = minSize
    var high = maxSize
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)

    while (high - low > 0.5f) {
      val mid = (low + high) / 2f
      paint.textSize = mid * context.resources.displayMetrics.scaledDensity
      paint.typeface = makeTypeface()
      val textWidth = paint.measureText(fullText)
      if (textWidth <= availableWidth) {
        low = mid
      } else {
        high = mid
      }
    }

    return low
  }

  private fun findOptimalFontSizeMultiline(
    fullText: String,
    availableWidth: Float,
    availableHeight: Float,
    maxLines: Int,
    minSize: Float,
    maxSize: Float
  ): Float {
    var low = minSize
    var high = maxSize
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)

    while (high - low > 0.5f) {
      val mid = (low + high) / 2f
      paint.textSize = mid * context.resources.displayMetrics.scaledDensity
      paint.typeface = makeTypeface()

      val layout = StaticLayout.Builder
        .obtain(fullText, 0, fullText.length, paint, availableWidth.toInt())
        .build()

      if (layout.lineCount <= maxLines && layout.height <= availableHeight) {
        low = mid
      } else {
        high = mid
      }
    }

    return low
  }

  private fun findOptimalFontSizeForSingleLineHeight(
    availableHeight: Float,
    minSize: Float,
    maxSize: Float
  ): Float {
    if (availableHeight <= 0f) return minSize
    var low = minSize
    var high = maxSize
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)
    paint.typeface = makeTypeface()
    val metrics = context.resources.displayMetrics
    val scale = if (keypadAutoWidth) metrics.density else metrics.scaledDensity
    fun fits(size: Float): Boolean {
      paint.textSize = size * scale
      val fm = paint.fontMetrics
      val lineHeight = kotlin.math.ceil((fm.descent - fm.ascent).toDouble())
      return lineHeight <= availableHeight
    }
    // Keep the exact width fit when there is enough vertical room.
    if (keypadState != null && fits(maxSize)) return maxSize
    while (high - low > 0.5f) {
      val mid = (low + high) / 2f
      if (fits(mid)) {
        low = mid
      } else {
        high = mid
      }
    }

    return low
  }

  private fun applyFontSize(size: Float) {
    currentFontSize = size
    val typeface = makeTypeface()
    val unit = if (keypadAutoWidth) TypedValue.COMPLEX_UNIT_DIP else TypedValue.COMPLEX_UNIT_SP
    inputView.setTextSize(unit, size)
    inputView.typeface = typeface
    prefixView.setTextSize(unit, size)
    prefixView.typeface = typeface
    suffixView.setTextSize(unit, size)
    suffixView.typeface = typeface
    resetSingleLineVerticalOffset()
    if (contentAutoWidth == true && multiline != true && view.width > 0 && view.height > 0) {
      performLayout(view.width, view.height)
    } else {
      view.requestLayout()
    }
  }

  // Resolve fonts the way React Native Text does. ReactFontManager reads bundled
  // assets/fonts/<family>.ttf and fonts registered at runtime (expo-font);
  // Typeface.create only knows system families and silently falls back to the
  // default font, so an app font such as "Roobert-Medium" never applied.
  private fun makeTypeface(): Typeface {
    val style = when (fontWeight) {
      "bold" -> Typeface.BOLD
      else -> Typeface.NORMAL
    }
    val family = fontFamily?.takeIf { it.isNotEmpty() }
      ?: return Typeface.defaultFromStyle(style)
    return ReactFontManager.getInstance().getTypeface(family, style, context.assets)
  }

  // MARK: - Methods

  // Nitro hybrid view methods may be invoked off the UI thread. Android view
  // operations (`requestFocus` / `clearFocus`) and `InputMethodManager` calls
  // must run on the view's looper — otherwise we hit
  // `CalledFromWrongThreadException`. `View.post` is thread-safe and queues
  // onto the main looper.
  private fun runOnViewThread(action: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      action()
    } else {
      inputView.post {
        if (isDisposed) return@post
        action()
      }
    }
  }

  override fun focus() {
    if (isDisposed) return
    runOnViewThread {
      requestInputFocus()
    }
  }

  override fun blur() {
    if (isDisposed) return
    runOnViewThread {
      inputView.clearFocus()
      if (appliedKeypad != null) return@runOnViewThread
      val imm = context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
      imm?.hideSoftInputFromWindow(inputView.windowToken, 0)
    }
  }

  // MARK: - Helpers

  private fun parseColor(hex: String?): Int? {
    if (hex.isNullOrEmpty()) return null
    return try {
      Color.parseColor(if (hex.startsWith("#")) hex else "#$hex")
    } catch (e: Exception) {
      null
    }
  }

  private fun updateInputAppearance() {
    val drawable = GradientDrawable()
    drawable.setColor(parseColor(inputBackgroundColor) ?: Color.TRANSPARENT)
    if (showBorder == true) {
      val borderWidthPx = context.resources.displayMetrics.density.toInt().coerceAtLeast(1)
      drawable.setStroke(borderWidthPx, parseColor(textColor) ?: Color.parseColor("#D1D5DB"))
    } else {
      drawable.setStroke(0, Color.TRANSPARENT)
    }
    inputView.background = drawable
  }

  private fun measureSingleLineTextWidthPx(text: String): Int {
    if (keypadAutoWidth) inputView.digitWidth?.let { return it }
    return measureSingleLineTextWidthPx(
      text,
      if (keypadAutoWidth) inputView.textSize else currentFontSize * context.resources.displayMetrics.scaledDensity,
      makeTypeface()
    )
  }

  // Size-parameterized so the auto-width fit can probe candidates.
  private fun measureSingleLineTextWidthPx(text: String, textSizePx: Float, typeface: Typeface): Int {
    if (text.isEmpty()) return 0
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)
    paint.textSize = textSizePx
    paint.typeface = typeface
    return kotlin.math.ceil(paint.measureText(text).toDouble()).toInt()
  }

  // Width a prefix/suffix label occupies at [textSizePx]. Shared by
  // the auto-width fit and measureTextViewWidthPx so both agree per size.
  private fun measureSideLabelWidthPx(text: String, textSizePx: Float, typeface: Typeface): Int {
    if (text.isEmpty()) return 0
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG)
    paint.textSize = textSizePx
    paint.typeface = typeface
    val bounds = Rect()
    paint.getTextBounds(text, 0, text.length, bounds)
    val advanceWidth = kotlin.math.ceil(paint.measureText(text).toDouble()).toInt()
    return maxOf(advanceWidth, bounds.width()) + sideLabelSafetyPaddingPx(textSizePx)
  }

  // Keep extra room for side bearings/kerning to avoid clipping on some glyphs/fonts.
  private fun sideLabelSafetyPaddingPx(textSizePx: Float): Int {
    val density = context.resources.displayMetrics.density
    return maxOf((4f * density).toInt(), kotlin.math.ceil(textSizePx * 0.5f).toInt())
  }

  private fun measureTextViewWidthPx(textView: TextView): Int {
    val content = textView.text?.toString().orEmpty()
    if (content.isEmpty()) return 0
    textView.measure(
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
    )
    if (keypadAutoWidth) return textView.measuredWidth
    val desiredWidth = textView.measuredWidth + sideLabelSafetyPaddingPx(textView.textSize)
    val paintWidth = measureSideLabelWidthPx(content, textView.textSize, textView.typeface)
    return maxOf(paintWidth, desiredWidth)
  }

  private fun revealCaret() {
    val line = inputView.layout ?: return
    if (inputView.isFocused && inputView.selectionEnd >= 0 &&
      (inputView.scrollX != 0 || line.getLineWidth(0) > inputView.width)) {
      inputView.bringPointIntoView(inputView.selectionEnd)
    }
  }

  private fun requestInputFocus() {
    inputView.requestFocus()
    if (appliedKeypad != null) return
    val imm = context.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
    imm?.showSoftInput(inputView, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT)
  }

  private fun resetSingleLineVerticalOffset() {
    if (multiline == true) return
    if (inputView.scrollY != 0) {
      inputView.scrollTo(inputView.scrollX, 0)
    }
  }

  private fun contentAutoWidthPaddingPx(): Int {
    val density = context.resources.displayMetrics.density
    return (8f * density).toInt()
  }

  private fun centeredBaselineY(containerHeight: Int): Int {
    val paint = inputView.paint
    return kotlin.math.round(
      (containerHeight / 2f) - ((paint.descent() + paint.ascent()) / 2f)
    ).toInt()
  }

  private fun topForBaseline(textView: TextView, targetBaseline: Int, containerHeight: Int): Int {
    val measuredHeight = textView.measuredHeight
    if (measuredHeight <= 0) return 0
    val baseline = textView.baseline
    val fallback = ((containerHeight - measuredHeight) / 2).coerceAtLeast(0)
    if (baseline < 0) return fallback
    val rawTop = targetBaseline - baseline
    val maxTop = maxOf(containerHeight - measuredHeight, 0)
    return rawTop.coerceIn(0, maxTop)
  }

  override var keypadAutoFocus: Boolean? = null
    set(value) {
      field = value
      inputView.keypadAutoFocus = value != false
    }
  override var keypadSelectAllOnEntry: Boolean? = null
  override var keypadState: KeypadState? = null
  override var onKeypadSelection: ((String, Double, Double) -> Unit)? = null
  override var onKeypadInput: ((String, Boolean) -> Unit)? = null
  private var appliedKeypad: KeypadState? = null
  private var digits: DigitOverlay? = null

  private fun cancelDigits() {
    digits?.cancel()
    digits = null
  }

  private fun requestKeypadEdit(text: String, paste: Boolean, range: Pair<Int, Int>?) {
    if (isDisposed || isUpdatingFromJS || editable == false) return
    val input = onKeypadInput ?: return
    if (range != null) {
      // Paste-only consumers replace the full value. A deletion without a
      // selection listener would instead become an unintended backspace.
      val select = onKeypadSelection
      if (select == null && !paste) return
      val value = appliedKeypad?.value ?: return
      select?.invoke(value, range.first.toDouble(), range.second.toDouble())
    }
    input(text, paste)
  }

  private fun configureKeypad(enabled: Boolean) {
    inputView.selectionChanged = if (!enabled) null else { start, end ->
      val value = appliedKeypad?.value
      if (!isUpdatingFromJS && !isDisposed && value != null) {
        onKeypadSelection?.invoke(value, start.toDouble(), end.toDouble())
      }
    }
    inputView.externalInput = if (enabled) ::requestKeypadEdit else null
    inputView.cancelTransition = if (enabled) ::cancelDigits else null
    inputView.setKeypadMode(enabled)
  }

  private fun updateKeypad() {
    val state = keypadState.takeUnless { multiline == true }
    val previous = appliedKeypad
    if (state == null && previous == null) return
    if (previous != null && previous.value == state?.value &&
      previous.revision == state.revision && previous.caret == state.caret) {
      if (!state.animated) cancelDigits()
      appliedKeypad = state
      return
    }

    val change = if (previous?.animated == true && state?.animated == true) {
      DigitTransition.between(
        DigitTransition.displayText(previous.value, placeholder),
        DigitTransition.displayText(state.value, placeholder)
      )
    } else null
    val before = change?.let {
      digits?.currentLayout() ?: DigitLayout.capture(inputView, prefixView, suffixView)
    }
    cancelDigits()
    isUpdatingFromJS = true
    try {
      appliedKeypad = state
      if ((state == null) != (previous == null)) configureKeypad(state != null)
      if (state == null) return
      if (inputView.text.toString() != state.value) {
        inputView.applyAcceptedText(state.value)
      }
      if (previous?.value != state.value) recalculateFontSize()
      val offset = keypadOffset(state.caret, inputView.length())
      val selectInitial = previous == null && keypadSelectAllOnEntry == true &&
        editable != false && state.value.isNotEmpty()
      inputView.applyKeypadSelection(offset, selectInitial)
      // Fabric can keep the same frame after setText. Resolve the new glyph
      // positions before asking EditText to reveal the accepted caret.
      if (!keypadAutoWidth) performLayout(view.width, view.height)
      else revealCaret()
      // A same-value commit supersedes the live range restored after a request.
      if (previous?.value == state.value) {
        onKeypadSelection?.invoke(state.value, offset.toDouble(), offset.toDouble())
      }
      if (change != null && before != null) {
        val after = DigitLayout.capture(inputView, prefixView, suffixView) ?: return
        digits = DigitOverlay(
          view as ViewGroup, inputView, prefixView, suffixView, before, after, change
        ).also { it.start() }
      }
    } finally {
      isUpdatingFromJS = false
    }
  }

  override fun afterUpdate() {
    super.afterUpdate()
    if (!isDisposed) {
      updateKeypad()
      view.requestLayout()
    }
  }

  override fun onDropView() {
    cancelDigits()
    inputView.externalInput = null
    inputView.selectionChanged = null
    inputView.cancelTransition = null
    super.onDropView()
  }

  override fun dispose() {
    isDisposed = true
    val cleanup = Runnable {
      cancelDigits()
      inputView.removeTextChangedListener(textWatcher)
      inputView.onFocusChangeListener = null
    }
    if (Looper.myLooper() == Looper.getMainLooper()) cleanup.run() else inputView.post(cleanup)
  }
}
