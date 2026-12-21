import Foundation
import UIKit

class HybridAutoSizeInput: HybridAutoSizeInputSpec {

  // MARK: - Subviews
  private let prefixLabel = UILabel()
  private let suffixLabel = UILabel()
  private let singleLineInput = KeypadTextField()
  private let multiLineInput = UITextView()

  // MARK: - State
  private var isUpdatingFromJS = false
  private var isRecalculating = false
  private var currentFontSize: CGFloat = 48
  private var hasAppliedFont = false
  private var inputDelegate: InputDelegate?
  private var containerTapGesture: UITapGestureRecognizer?

  // MARK: - HybridView
  var view: UIView = UIView()

  // MARK: - Props
  // Mirrors Android's TextUpdateEventCounter: every user edit bumps
  // nativeEventCount, and a controlled `text` update only applies once the
  // caller's acknowledged count has caught up — otherwise a delayed JS value
  // would overwrite newer typed input. Callers that never supply
  // mostRecentEventCount do not participate and their updates always apply.
  private var nativeEventCount = 0

  // Last text JS requested (cached even when the update is rejected as
  // stale): a sanitize-to-same-string edit is acknowledged with a count-only
  // prop update, and the reapply in mostRecentEventCount.didSet is what rolls
  // the view back.
  private var lastJsText: String?

  var mostRecentEventCount: Double? {
    didSet {
      // React does not re-send an unchanged text prop, so a count-only
      // acknowledgement that catches up must reapply the cached JS text.
      guard acknowledgedEventCount != nil, canApplyJsUpdate,
            let pending = lastJsText, pending != currentInputText else { return }
      text = pending
    }
  }

  // JS supplies the count as a Double; Int(_:) traps on NaN/infinity/
  // out-of-range. Valid acknowledgements are exact, non-negative values in
  // the Android Int range — identical to the Android sanitization, so the
  // same prop value can never be stale on one platform and current on the
  // other. Anything else degrades to uncounted (nil).
  private var acknowledgedEventCount: Int? {
    guard let acknowledged = mostRecentEventCount,
          acknowledged.isFinite,
          acknowledged >= 0,
          acknowledged <= Double(Int32.max),
          acknowledged.rounded(.down) == acknowledged
    else { return nil }
    return Int(acknowledged)
  }

  private var canApplyJsUpdate: Bool {
    guard let acknowledged = acknowledgedEventCount else { return true }
    return acknowledged >= nativeEventCount
  }

  private var currentInputText: String {
    (multiline == true ? multiLineInput.text : singleLineInput.text) ?? ""
  }

  var text: String? {
    didSet {
      guard !isUpdatingFromJS else { return }
      lastJsText = text ?? ""
      guard canApplyJsUpdate else {
        // Stale controlled update: keep the freshly typed value and realign
        // the stored prop with what is actually displayed. (Assigning here
        // does not re-trigger didSet.)
        text = currentInputText
        return
      }
      isUpdatingFromJS = true
      if multiline == true {
        multiLineInput.text = text ?? ""
      } else {
        singleLineInput.text = text ?? ""
      }
      isUpdatingFromJS = false
      view.setNeedsLayout()
      recalculateFontSize()
    }
  }

  var prefix: String? {
    didSet {
      prefixLabel.text = prefix
      prefixLabel.isHidden = (prefix ?? "").isEmpty
      recalculateFontSize()
    }
  }

  var suffix: String? {
    didSet {
      suffixLabel.text = suffix
      suffixLabel.isHidden = (suffix ?? "").isEmpty
      recalculateFontSize()
    }
  }

  var placeholder: String? {
    didSet {
      updatePlaceholder()
    }
  }

  var fontSize: Double? {
    didSet {
      recalculateFontSize()
    }
  }

  var minFontSize: Double? {
    didSet {
      recalculateFontSize()
    }
  }

  var multiline: Bool? {
    didSet {
      updateInputMode()
    }
  }

  var maxNumberOfLines: Double? {
    didSet {
      recalculateFontSize()
    }
  }

  var textColor: String? {
    didSet {
      let color = colorFromHex(textColor) ?? .label
      singleLineInput.cancelDigits()
      singleLineInput.textColor = color
      multiLineInput.textColor = color
      // Update prefix/suffix if they don't have custom colors
      if prefixColor == nil { prefixLabel.textColor = color }
      if suffixColor == nil { suffixLabel.textColor = color }
    }
  }

  var prefixColor: String? {
    didSet {
      prefixLabel.textColor = colorFromHex(prefixColor) ?? colorFromHex(textColor) ?? .label
    }
  }

  var suffixColor: String? {
    didSet {
      suffixLabel.textColor = colorFromHex(suffixColor) ?? colorFromHex(textColor) ?? .label
    }
  }

  var placeholderColor: String? {
    didSet {
      updatePlaceholder()
    }
  }

  var textAlign: String? {
    didSet {
      let alignment = textAlignmentFrom(textAlign)
      singleLineInput.textAlignment = alignment
      multiLineInput.textAlignment = alignment
      prefixLabel.textAlignment = .left
      suffixLabel.textAlignment = .right
    }
  }

  var fontFamily: String? {
    didSet {
      recalculateFontSize()
    }
  }

  var fontWeight: String? {
    didSet {
      recalculateFontSize()
    }
  }

  var editable: Bool? {
    didSet {
      let isEditable = editable ?? true
      singleLineInput.isEnabled = isEditable
      multiLineInput.isEditable = isEditable
    }
  }

  var keyboardType: String? {
    didSet {
      let kt = keyboardTypeFrom(keyboardType)
      singleLineInput.keyboardType = kt
      multiLineInput.keyboardType = kt
    }
  }

  var keyboardAppearance: String? {
    didSet {
      let appearance = keyboardAppearanceFrom(keyboardAppearance)
      singleLineInput.keyboardAppearance = appearance
      multiLineInput.keyboardAppearance = appearance
    }
  }

  var returnKeyType: String? {
    didSet {
      let rkt = returnKeyTypeFrom(returnKeyType)
      singleLineInput.returnKeyType = rkt
      multiLineInput.returnKeyType = rkt
    }
  }

  var autoCorrect: Bool? {
    didSet {
      let type: UITextAutocorrectionType = (autoCorrect == true) ? .yes : .no
      singleLineInput.autocorrectionType = type
      multiLineInput.autocorrectionType = type
    }
  }

  var autoCapitalize: String? {
    didSet {
      let type = autoCapitalizeTypeFrom(autoCapitalize)
      singleLineInput.autocapitalizationType = type
      multiLineInput.autocapitalizationType = type
    }
  }

  var selectionColor: String? {
    didSet {
      let color = colorFromHex(selectionColor) ?? .tintColor
      singleLineInput.tintColor = color
      multiLineInput.tintColor = color
    }
  }

  var prefixMarginRight: Double? {
    didSet {
      view.setNeedsLayout()
    }
  }

  var suffixMarginLeft: Double? {
    didSet {
      view.setNeedsLayout()
    }
  }

  var showBorder: Bool? {
    didSet {
      updateInputAppearance()
    }
  }

  var inputBackgroundColor: String? {
    didSet {
      updateInputAppearance()
    }
  }

  var contentAutoWidth: Bool? {
    didSet {
      view.setNeedsLayout()
    }
  }

  var contentCentered: Bool? {
    didSet {
      view.setNeedsLayout()
    }
  }

  var keypadSelectAllOnEntry: Bool?
  var keypadState: KeypadState?
  var keypadAutoFocus: Bool? {
    didSet { singleLineInput.keypadAutoFocus = keypadAutoFocus ?? true }
  }
  var onKeypadSelection: ((String, Double, Double) -> Void)?
  var onKeypadInput: ((String, Bool) -> Void)?
  private var appliedKeypad: KeypadState?

  func afterUpdate() {
    let next = multiline == true ? nil : keypadState
    let old = appliedKeypad
    guard old?.revision != next?.revision || old?.value != next?.value ||
          old?.caret != next?.caret else {
      if next?.animated != true { singleLineInput.cancelDigits() }
      appliedKeypad = next
      return
    }

    let change: DigitTransition?
    if let old, let next, old.animated, next.animated {
      change = DigitTransition.between(
        DigitTransition.displayText(old.value, placeholder: placeholder),
        DigitTransition.displayText(next.value, placeholder: placeholder)
      )
    } else {
      change = nil
    }
    let sides = [prefixLabel, suffixLabel]
    let before = change == nil ? nil : singleLineInput.captureDigits(sides: sides)
    singleLineInput.cancelDigits()
    isUpdatingFromJS = true
    defer { isUpdatingFromJS = false }
    appliedKeypad = next
    guard let next else {
      singleLineInput.keypadInput = nil
      singleLineInput.setKeypadMode(false)
      singleLineInput.isEnabled = editable ?? true
      return
    }
    if old == nil {
      singleLineInput.keypadInput = { [weak self] text, paste in self?.onKeypadInput?(text, paste) }
      singleLineInput.setKeypadMode(true)
      view.setNeedsLayout()
    }
    if singleLineInput.text != next.value {
      singleLineInput.text = next.value
      performLayout()
    }
    if old == nil, keypadSelectAllOnEntry == true, editable != false, !next.value.isEmpty {
      singleLineInput.selectInitialValue()
    } else {
      singleLineInput.applyKeypadCaret(next.caret, onSelection: old?.value == next.value ? onKeypadSelection : nil)
    }
    if let before, let change { singleLineInput.animateDigits(from: before, change: change, sides: sides) }
  }

  func onDropView() {
    singleLineInput.cancelDigits()
    singleLineInput.keypadInput = nil
  }

  fileprivate func reportSelection(_ field: UITextField) {
    guard !isUpdatingFromJS, !singleLineInput.pendingSelectAll,
          let current = appliedKeypad, field.text == current.value,
          let range = field.selectedTextRange else { return }
    let start = field.offset(from: field.beginningOfDocument, to: range.start)
    let end = field.offset(from: field.beginningOfDocument, to: range.end)
    onKeypadSelection?(current.value, Double(start), Double(end))
  }

  var onChangeText: ((String) -> Void)?
  var onFocus: (() -> Void)?
  var onBlur: (() -> Void)?

  // MARK: - Init

  override init() {
    super.init()
    setupView()
  }

  private func setupView() {
    view.clipsToBounds = true

    // Configure prefix label
    prefixLabel.isHidden = true
    prefixLabel.setContentHuggingPriority(.required, for: .horizontal)
    prefixLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    // Configure suffix label
    suffixLabel.isHidden = true
    suffixLabel.setContentHuggingPriority(.required, for: .horizontal)
    suffixLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    // Configure delegate helper
    let delegate = InputDelegate(owner: self)
    self.inputDelegate = delegate

    // Configure single-line input
    singleLineInput.borderStyle = .none
    singleLineInput.delegate = delegate
    singleLineInput.addTarget(delegate, action: #selector(InputDelegate.textFieldDidChange(_:)), for: .editingChanged)

    // Configure multi-line input
    multiLineInput.delegate = delegate
    multiLineInput.textContainerInset = .zero
    multiLineInput.textContainer.lineFragmentPadding = 0
    multiLineInput.isScrollEnabled = false
    multiLineInput.isHidden = true

    view.addSubview(prefixLabel)
    view.addSubview(singleLineInput)
    view.addSubview(multiLineInput)
    view.addSubview(suffixLabel)

    // Override layoutSubviews
    let layoutView = LayoutView()
    layoutView.layoutCallback = { [weak self] in
      self?.performLayout()
    }
    // Replace view with our layout-aware view
    let oldView = view
    view = layoutView
    view.clipsToBounds = true
    for subview in oldView.subviews {
      subview.removeFromSuperview()
      view.addSubview(subview)
    }

    // Keep input usable when contentAutoWidth starts from 0 width.
    let tapGesture = UITapGestureRecognizer(target: self, action: #selector(handleContainerTap))
    tapGesture.cancelsTouchesInView = false
    view.addGestureRecognizer(tapGesture)
    containerTapGesture = tapGesture
    updateInputAppearance()
  }

  private func performLayout() {
    let bounds = view.bounds
    guard bounds.width > 0 && bounds.height > 0 else { return }

    singleLineInput.cancelDigitsIfResized(to: bounds.size)
    // First, calculate font size (this updates prefix/suffix fonts too)
    recalculateFontSize()

    let metrics = singleLineInput.metrics
    if metrics != nil { singleLineInput.alignAdvances() }
    // Now measure prefix/suffix with the correct font applied
    let prefixW: CGFloat
    if prefixLabel.isHidden {
      prefixW = 0
    } else {
      prefixW = metrics?.width(prefix ?? "", at: currentFontSize) ?? prefixLabel.sizeThatFits(bounds.size).width
    }

    let suffixW: CGFloat
    if suffixLabel.isHidden {
      suffixW = 0
    } else {
      suffixW = metrics?.width(suffix ?? "", at: currentFontSize) ?? suffixLabel.sizeThatFits(bounds.size).width
    }

    let prefixGap = prefixLabel.isHidden ? 0 : CGFloat(prefixMarginRight ?? 0)
    let suffixGap = suffixLabel.isHidden ? 0 : CGFloat(suffixMarginLeft ?? 0)

    let isContentAutoWidthEnabled = contentAutoWidth == true && multiline != true
    let isContentCenteredEnabled = contentCentered == true && multiline != true
    let prefixSegment = prefixW + prefixGap
    let suffixSegment = suffixLabel.isHidden ? 0 : (suffixGap + suffixW)
    let maxInputWidth = max(bounds.width - prefixSegment - suffixSegment, 0)
    let inputW: CGFloat

    if isContentAutoWidthEnabled {
      let typedText = singleLineInput.text ?? ""
      let displayText = typedText.isEmpty ? (placeholder ?? "") : typedText
      let minInputWidth: CGFloat = keypadState == nil ? 24 : 1
      let desiredInputWidth = max(
        measuredSingleLineTextWidth(displayText, font: singleLineInput.font) + (keypadState == nil ? contentAutoWidthPadding() : 0),
        minInputWidth
      )
      inputW = min(desiredInputWidth, maxInputWidth)
    } else {
      inputW = maxInputWidth
    }

    // UIKit scrolls a tight field by the caret width when editing at the end.
    // Keep that space out of both the centered group and the suffix gap.
    let caretSpace: CGFloat = metrics != nil && singleLineInput.textAlignment == .left ? 2 : 0
    let groupWidth = prefixSegment + inputW + suffixSegment
    let groupStartX = isContentCenteredEnabled
      ? max((bounds.width - groupWidth) / 2, 0)
      : 0
    let prefixX = groupStartX
    let inputX = prefixX + prefixSegment
    let suffixX = inputX + inputW + (suffixLabel.isHidden ? 0 : suffixGap)

    // Setting frame on a translated label would incorporate its current
    // animation offset into the destination on a subsequent layout pass.
    func place(_ label: UILabel, at x: CGFloat, width: CGFloat) {
      label.bounds = CGRect(x: 0, y: 0, width: width, height: bounds.height)
      label.center = CGPoint(x: x + width / 2, y: bounds.midY)
    }
    place(prefixLabel, at: prefixX, width: prefixW)
    place(suffixLabel, at: suffixX, width: suffixW)

    let activeInput: UIView = (multiline == true) ? multiLineInput : singleLineInput
    activeInput.frame = CGRect(x: inputX, y: 0, width: inputW + caretSpace, height: bounds.height)
  }

  private func updateInputMode() {
    let isMulti = multiline == true
    singleLineInput.isHidden = isMulti
    multiLineInput.isHidden = !isMulti

    // Transfer text between inputs
    if isMulti {
      multiLineInput.text = singleLineInput.text
    } else {
      singleLineInput.text = multiLineInput.text
    }

    view.setNeedsLayout()
  }

  // MARK: - Font Size Calculation

  private func recalculateFontSize() {
    guard !isRecalculating else { return }
    let bounds = view.bounds
    guard bounds.width > 0 && bounds.height > 0 else { return }
    isRecalculating = true
    defer { isRecalculating = false }

    let maxSize = CGFloat(fontSize ?? 48)
    let minSize = CGFloat(minFontSize ?? 16)

    let prefixText = prefix ?? ""
    let suffixText = suffix ?? ""
    let inputText: String
    if multiline == true {
      inputText = multiLineInput.text ?? ""
    } else {
      inputText = singleLineInput.text ?? ""
    }

    singleLineInput.metrics = nil
    // If no text, use max font size
    let displayText = inputText.isEmpty ? (placeholder ?? "") : inputText
    let fullText = prefixText + displayText + suffixText

    guard !fullText.isEmpty else {
      applyFontSize(maxSize)
      return
    }

    let prefixGap = prefixLabel.isHidden ? 0 : CGFloat(prefixMarginRight ?? 0)
    let suffixGap = suffixLabel.isHidden ? 0 : CGFloat(suffixMarginLeft ?? 0)
    let totalGap = prefixGap + suffixGap
    let availableWidth = bounds.width - totalGap

    let optimalSize: CGFloat
    if keypadState != nil, contentAutoWidth == true, multiline != true {
      let metrics = KeypadMetrics(maximum: makeFont(size: maxSize), scale: max(view.traitCollection.displayScale, 1))
      singleLineInput.metrics = metrics
      let natural = metrics.width(fullText, at: maxSize)
      let fit = floor(maxSize * max(availableWidth - 2, 0) / max(natural, 1))
      optimalSize = max(minSize, min(maxSize, fit))
    } else if multiline == true {
      let maxLines = Int(maxNumberOfLines ?? 1)
      optimalSize = findOptimalFontSizeMultiline(
        fullText: fullText,
        availableWidth: availableWidth,
        availableHeight: bounds.height,
        maxLines: maxLines,
        minSize: minSize,
        maxSize: maxSize
      )
    } else {
      optimalSize = findOptimalFontSizeSingleLine(
        fullText: fullText,
        availableWidth: availableWidth,
        minSize: minSize,
        maxSize: maxSize
      )
    }

    applyFontSize(optimalSize)
  }

  private func findOptimalFontSizeSingleLine(
    fullText: String,
    availableWidth: CGFloat,
    minSize: CGFloat,
    maxSize: CGFloat
  ) -> CGFloat {
    var low = minSize
    var high = maxSize

    while high - low > 0.5 {
      let mid = (low + high) / 2
      let font = makeFont(size: mid)
      let textWidth = (fullText as NSString).size(withAttributes: [.font: font]).width
      if textWidth <= availableWidth {
        low = mid
      } else {
        high = mid
      }
    }

    return low
  }

  private func findOptimalFontSizeMultiline(
    fullText: String,
    availableWidth: CGFloat,
    availableHeight: CGFloat,
    maxLines: Int,
    minSize: CGFloat,
    maxSize: CGFloat
  ) -> CGFloat {
    var low = minSize
    var high = maxSize

    while high - low > 0.5 {
      let mid = (low + high) / 2
      let font = makeFont(size: mid)
      let constraintSize = CGSize(width: availableWidth, height: .greatestFiniteMagnitude)
      let boundingRect = (fullText as NSString).boundingRect(
        with: constraintSize,
        options: [.usesLineFragmentOrigin, .usesFontLeading],
        attributes: [.font: font],
        context: nil
      )
      let lineHeight = font.lineHeight
      let lineCount = max(1, Int(ceil(boundingRect.height / lineHeight)))

      if lineCount <= maxLines && boundingRect.height <= availableHeight {
        low = mid
      } else {
        high = mid
      }
    }

    return low
  }

  private func applyFontSize(_ size: CGFloat) {
    guard !hasAppliedFont || abs(currentFontSize - size) > 0.25 else { return }
    hasAppliedFont = true
    currentFontSize = size
    let font = makeFont(size: size)
    singleLineInput.font = font
    multiLineInput.font = font
    prefixLabel.font = font
    suffixLabel.font = font
    updatePlaceholder()
  }

  private func makeFont(size: CGFloat) -> UIFont {
    let weight = fontWeightFrom(fontWeight)

    if let family = fontFamily, !family.isEmpty {
      if let font = UIFont(name: family, size: size) {
        return font
      }
    }

    return UIFont.systemFont(ofSize: size, weight: weight)
  }

  private func updatePlaceholder() {
    let phText = placeholder ?? ""
    let phColor = colorFromHex(placeholderColor) ?? .placeholderText
    let font = makeFont(size: currentFontSize)
    singleLineInput.attributedPlaceholder = NSAttributedString(
      string: phText,
      attributes: [.foregroundColor: phColor, .font: font]
    )
    // For multiline, placeholder would need custom handling
  }

  // MARK: - Methods

  // Nitro hybrid view methods are invoked on the JS thread. UIKit responder
  // changes (becomeFirstResponder / resignFirstResponder) must run on the
  // main thread — otherwise FrontBoardServices' `assertBarrierOnQueue`
  // trips and the process is killed with SIGTRAP.
  private func runOnMain(_ block: @escaping () -> Void) {
    if Thread.isMainThread {
      block()
    } else {
      DispatchQueue.main.async(execute: block)
    }
  }

  func focus() throws {
    runOnMain { [weak self] in
      guard let self else { return }
      if self.multiline == true {
        self.multiLineInput.becomeFirstResponder()
      } else {
        self.singleLineInput.becomeFirstResponder()
      }
    }
  }

  func blur() throws {
    runOnMain { [weak self] in
      guard let self else { return }
      if self.multiline == true {
        self.multiLineInput.resignFirstResponder()
      } else {
        self.singleLineInput.resignFirstResponder()
      }
    }
  }

  // MARK: - Delegate callbacks (called by InputDelegate)

  fileprivate func handleTextFieldChange(_ textField: UITextField) {
    guard !isUpdatingFromJS else { return }
    nativeEventCount += 1
    view.setNeedsLayout()
    recalculateFontSize()
    onChangeText?(textField.text ?? "")
  }

  fileprivate func handleTextViewChange(_ textView: UITextView) {
    guard !isUpdatingFromJS else { return }
    nativeEventCount += 1
    view.setNeedsLayout()
    recalculateFontSize()
    onChangeText?(textView.text ?? "")
  }

  fileprivate func handleFocus() {
    onFocus?()
  }

  fileprivate func handleBlur() {
    onBlur?()
  }

  @objc private func handleContainerTap() {
    guard editable != false else { return }
    if multiline == true {
      _ = multiLineInput.becomeFirstResponder()
    } else {
      _ = singleLineInput.becomeFirstResponder()
    }
  }

  // MARK: - Helpers

  private func colorFromHex(_ hex: String?) -> UIColor? {
    guard let hex = hex, !hex.isEmpty else { return nil }
    var sanitized = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if sanitized.hasPrefix("#") {
      sanitized.remove(at: sanitized.startIndex)
    }

    var color: UInt64 = 0
    Scanner(string: sanitized).scanHexInt64(&color)

    if sanitized.count == 8 {
      // RRGGBBAA
      let r = CGFloat((color >> 24) & 0xFF) / 255.0
      let g = CGFloat((color >> 16) & 0xFF) / 255.0
      let b = CGFloat((color >> 8) & 0xFF) / 255.0
      let a = CGFloat(color & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: a)
    } else {
      // RRGGBB
      let r = CGFloat((color >> 16) & 0xFF) / 255.0
      let g = CGFloat((color >> 8) & 0xFF) / 255.0
      let b = CGFloat(color & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    }
  }

  private func updateInputAppearance() {
    let borderWidth: CGFloat = (showBorder == true) ? 1 : 0
    let backgroundColor = colorFromHex(inputBackgroundColor) ?? UIColor.clear

    singleLineInput.layer.borderWidth = borderWidth
    singleLineInput.layer.borderColor = UIColor.separator.cgColor
    singleLineInput.backgroundColor = backgroundColor

    multiLineInput.layer.borderWidth = borderWidth
    multiLineInput.layer.borderColor = UIColor.separator.cgColor
    multiLineInput.backgroundColor = backgroundColor
  }

  private func measuredSingleLineTextWidth(_ text: String, font: UIFont?) -> CGFloat {
    guard !text.isEmpty else { return 0 }
    let effectiveFont = font ?? makeFont(size: currentFontSize)
    if let metrics = singleLineInput.metrics {
      return metrics.width(text, at: effectiveFont.pointSize)
    }
    return (text as NSString).size(withAttributes: [.font: effectiveFont]).width
  }

  private func contentAutoWidthPadding() -> CGFloat {
    return 8
  }

  private func textAlignmentFrom(_ align: String?) -> NSTextAlignment {
    switch align {
    case "center": return .center
    case "right": return .right
    default: return .left
    }
  }

  private func keyboardTypeFrom(_ type: String?) -> UIKeyboardType {
    switch type {
    case "numberPad": return .numberPad
    case "decimalPad": return .decimalPad
    case "emailAddress": return .emailAddress
    case "phonePad": return .phonePad
    case "url": return .URL
    default: return .default
    }
  }

  private func keyboardAppearanceFrom(_ appearance: String?) -> UIKeyboardAppearance {
    switch appearance {
    case "light": return .light
    case "dark": return .dark
    default: return .default
    }
  }

  private func autoCapitalizeTypeFrom(_ type: String?) -> UITextAutocapitalizationType {
    switch type {
    case "characters": return .allCharacters
    case "words": return .words
    case "sentences": return .sentences
    case "none": return .none
    default: return .none
    }
  }

  private func returnKeyTypeFrom(_ type: String?) -> UIReturnKeyType {
    switch type {
    case "done": return .done
    case "go": return .go
    case "next": return .next
    case "search": return .search
    case "send": return .send
    default: return .default
    }
  }

  private func fontWeightFrom(_ weight: String?) -> UIFont.Weight {
    switch weight {
    case "bold": return .bold
    case "semibold": return .semibold
    case "medium": return .medium
    case "light": return .light
    case "thin": return .thin
    case "ultraLight": return .ultraLight
    case "heavy": return .heavy
    case "black": return .black
    default: return .regular
    }
  }
}

// MARK: - NSObject-based delegate for UITextField/UITextView

private class InputDelegate: NSObject, UITextFieldDelegate, UITextViewDelegate {
  private weak var owner: HybridAutoSizeInput?

  init(owner: HybridAutoSizeInput) {
    self.owner = owner
    super.init()
  }

  @objc func textFieldDidChange(_ textField: UITextField) {
    owner?.handleTextFieldChange(textField)
  }

  func textFieldDidChangeSelection(_ textField: UITextField) {
    owner?.reportSelection(textField)
  }

  func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange,
                 replacementString string: String) -> Bool {
    guard let field = textField as? KeypadTextField else { return true }
    return field.shouldChangeKeypadText(in: range, replacement: string, onSelection: owner?.onKeypadSelection)
  }

  func textFieldDidBeginEditing(_ textField: UITextField) {
    owner?.handleFocus()
  }

  func textFieldDidEndEditing(_ textField: UITextField) {
    owner?.handleBlur()
  }

  func textViewDidChange(_ textView: UITextView) {
    owner?.handleTextViewChange(textView)
  }

  func textViewDidBeginEditing(_ textView: UITextView) {
    owner?.handleFocus()
  }

  func textViewDidEndEditing(_ textView: UITextView) {
    owner?.handleBlur()
  }
}

// MARK: - Layout-aware UIView subclass

private class LayoutView: UIView {
  var layoutCallback: (() -> Void)?

  override func layoutSubviews() {
    super.layoutSubviews()
    layoutCallback?()
  }
}
