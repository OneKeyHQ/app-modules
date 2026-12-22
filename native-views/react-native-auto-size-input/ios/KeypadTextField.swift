import UIKit
import UIKit.UIGestureRecognizerSubclass

// AnimatedAmountText measures each character once at the maximum size.
// React Native rounds the measurement up with a small pixel-boundary epsilon.
struct KeypadMetrics {
  let maximum: UIFont
  let scale: CGFloat

  func advance(_ char: Character, at size: CGFloat) -> CGFloat {
    let raw = (String(char) as NSString).size(withAttributes: [.font: maximum]).width
    return ceil((raw + 0.001) * scale) / scale * size / maximum.pointSize
  }

  func width(_ value: String, at size: CGFloat) -> CGFloat {
    value.reduce(CGFloat.zero) { $0 + advance($1, at: size) }
  }
}

private final class KeypadCaretTap: UITapGestureRecognizer {
  var hit: (value: String, offset: Int)?
  private var beganAt: TimeInterval?
  private static let longPressDuration = UILongPressGestureRecognizer().minimumPressDuration

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    beganAt = touches.first?.timestamp
    super.touchesBegan(touches, with: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    // A stationary hold can satisfy UITapGestureRecognizer after UIKit has
    // already handled long press. Leave that interaction to UIKit.
    if let beganAt, let end = touches.first?.timestamp,
       end - beganAt >= Self.longPressDuration {
      state = .failed
    } else {
      super.touchesEnded(touches, with: event)
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    hit = nil
    beganAt = nil
    super.touchesCancelled(touches, with: event)
  }

  override func reset() {
    super.reset()
    hit = nil
    beganAt = nil
  }
}

final class KeypadTextField: UITextField, UIGestureRecognizerDelegate {
  private lazy var caretTap: KeypadCaretTap = {
    let tap = KeypadCaretTap(target: self, action: #selector(placeCaret(_:)))
    tap.cancelsTouchesInView = false
    tap.delegate = self
    return tap
  }()

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                         shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    gestureRecognizer === caretTap
  }

  func caretOffset(at point: CGPoint) -> Int? {
    // UITextInput geometry is in textInputView coordinates. In a scrolling
    // field this differs from the visible bounds of UITextField.
    guard let position = closestPosition(to: convert(point, to: textInputView)) else { return nil }
    return offset(from: beginningOfDocument, to: position)
  }

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === caretTap else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
    guard keypadInput != nil, isEnabled else { return false }
    // Capture the insertion point before UIKit changes the selection and may
    // scroll the field. Do not interfere with the pending initial selection.
    if !pendingSelectAll, let value = text,
       let offset = caretOffset(at: gestureRecognizer.location(in: self)) {
      caretTap.hit = (value, offset)
    }
    return true
  }

  private func tappedCaretRange() -> UITextRange? {
    guard keypadInput != nil, isEnabled, isFirstResponder, caretTap.state == .recognized,
          let hit = caretTap.hit, hit.value == text,
          let position = position(from: beginningOfDocument, offset: hit.offset) else { return nil }
    return textRange(from: position, to: position)
  }

  override var selectedTextRange: UITextRange? {
    get { super.selectedTextRange }
    set {
      // UIKit can snap a single tap to a numeric word boundary. Substitute the
      // hit before applying its collapsed selection, but leave ranges intact.
      if newValue?.isEmpty == true, let range = tappedCaretRange() {
        super.selectedTextRange = range
      } else {
        super.selectedTextRange = newValue
      }
    }
  }

  @objc private func placeCaret(_ tap: UITapGestureRecognizer) {
    cancelDigits()
    // UIKit can skip its setter when the snapped boundary was already selected.
    // Complete that tap synchronously; native multi-tap selections stay intact.
    guard let live = super.selectedTextRange, live.isEmpty, let range = tappedCaretRange(),
          compare(live.start, to: range.start) != .orderedSame else { return }
    super.selectedTextRange = range
  }

  var metrics: KeypadMetrics?

  // Pair kerning would make the field and the separate labels disagree.
  // Only change attributes when the measured advances actually changed:
  // assigning attributedText resets the live selection.
  func alignAdvances() {
    guard let metrics, let font, let text, !text.isEmpty, text.utf8.count <= 64,
          text.utf8.allSatisfy({ (48...57).contains($0) || $0 == 46 }),
          let current = attributedText else { return }
    // A nonzero kern is added to the shaped run, including font-specific
    // pairs such as "24". Subtract its actual advance, not the isolated width.
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
    var updated: NSMutableAttributedString?
    var start: CGFloat = 0
    for (i, char) in text.enumerated() {
      let end = CTLineGetOffsetForStringIndex(line, i + 1, nil)
      let kern = metrics.advance(char, at: font.pointSize) - (end - start)
      start = end
      let previous = current.attribute(.kern, at: i, effectiveRange: nil) as? NSNumber
      if let previous, abs(previous.doubleValue - kern) < 0.0001 { continue }
      if updated == nil { updated = NSMutableAttributedString(attributedString: current) }
      updated?.addAttribute(.kern, value: kern, range: NSRange(location: i, length: 1))
    }
    if let updated {
      let selection = selectedTextRange
      caretTap.hit = nil
      attributedText = updated
      super.selectedTextRange = selection
    }
  }

  // UIKit collapses a pre-attachment range when the field first gains focus.
  private(set) var pendingSelectAll = false

  func selectInitialValue() {
    pendingSelectAll = !isFirstResponder
    caretTap.hit = nil
    super.selectedTextRange = textRange(from: beginningOfDocument, to: endOfDocument)
  }

  override func becomeFirstResponder() -> Bool {
    let focused = super.becomeFirstResponder()
    if focused && pendingSelectAll { selectInitialValue() }
    return focused
  }

  var keypadAutoFocus = true
  var keypadInput: ((String, Bool) -> Void)?
  private var displayLink: CADisplayLink?
  private var started = 0.0
  private var overlay: UIView?
  private var originalColor: UIColor?
  private var hiddenPlaceholder: NSAttributedString?
  private var activeDigits: Digits?
  private var movingSides: [UILabel] = []

  func setKeypadMode(_ enabled: Bool) {
    if enabled {
      addGestureRecognizer(caretTap)
    } else {
      pendingSelectAll = false
      caretTap.hit = nil
      removeGestureRecognizer(caretTap)
    }
    defaultTextAttributes[.kern] = enabled ? 0 : nil
    inputView = enabled ? UIView(frame: .zero) : nil
    if enabled {
      inputAssistantItem.leadingBarButtonGroups = []
      inputAssistantItem.trailingBarButtonGroups = []
      if keypadAutoFocus && isEnabled && window != nil { becomeFirstResponder() }
    }
    if isFirstResponder { reloadInputViews() }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      caretTap.hit = nil
      cancelDigits()
    } else if keypadAutoFocus && isEnabled && keypadInput != nil {
      becomeFirstResponder()
    }
  }

  func applyKeypadCaret(_ caret: Double, onSelection: ((String, Double, Double) -> Void)?) {
    pendingSelectAll = false
    caretTap.hit = nil
    guard let value = text else { return }
    let offset = keypadOffset(caret, length: value.utf16.count)
    guard let position = position(from: beginningOfDocument, offset: offset) else { return }
    super.selectedTextRange = textRange(from: position, to: position)
    onSelection?(value, Double(offset), Double(offset))
  }

  func shouldChangeKeypadText(in range: NSRange, replacement string: String,
                              onSelection: ((String, Double, Double) -> Void)?) -> Bool {
    guard let input = keypadInput else { return true }
    guard isEnabled else { return false }
    if string.isEmpty {
      // The live caret alone cannot distinguish Backspace from forward Delete.
      guard let onSelection, let value = text, range.length > 0,
            range.location >= 0, range.location <= value.utf16.count,
            range.length <= value.utf16.count - range.location else { return false }
      onSelection(value, Double(range.location), Double(NSMaxRange(range)))
      input("", false)
      // The range above belongs only to this request. Until the caller
      // accepts it the field still owns the original caret or selection.
      if text == value, let live = selectedTextRange {
        let start = offset(from: beginningOfDocument, to: live.start)
        let end = offset(from: beginningOfDocument, to: live.end)
        onSelection(value, Double(start), Double(end))
      }
    } else {
      input(string, string.utf16.count > 1)
    }
    return false
  }

  override func paste(_ sender: Any?) {
    guard let input = keypadInput else { return super.paste(sender) }
    guard isEnabled else { return }
    if let text = UIPasteboard.general.string { input(text, true) }
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    cancelDigits()
    super.touchesBegan(touches, with: event)
  }

  struct Glyph {
    let label: UILabel
    let centerY: CGFloat
    var motion: DigitMotion
  }

  struct Digits {
    var active: [Glyph]
    var leaving: [Glyph] = []
    var sides: [DigitMotion]
  }

  func captureDigits(sides: [UILabel]) -> Digits? {
    guard let host = superview, window != nil, let font,
          !UIAccessibility.isReduceMotionEnabled else { return nil }
    if let activeDigits { return activeDigits }
    let hint = attributedPlaceholder
    let empty = (text ?? "").isEmpty
    let value = empty ? hint?.string ?? "" : text ?? ""
    guard !value.isEmpty, value.utf16.count == value.count else { return nil }
    let color = empty ? hint?.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor : textColor
    layoutIfNeeded()
    var glyphs: [Glyph] = []
    func append(_ char: String, left: CGFloat, centerY: CGFloat) {
      let label = UILabel()
      label.font = font
      label.text = char
      label.textColor = color
      label.sizeToFit()
      let point = convert(CGPoint(x: left, y: centerY), to: host)
      glyphs.append(Glyph(label: label, centerY: point.y, motion: DigitMotion(Double(point.x))))
    }
    let rect = empty ? placeholderRect(forBounds: bounds) : editingRect(forBounds: bounds)
    let advances = value.map {
      metrics?.advance($0, at: font.pointSize) ?? (String($0) as NSString).size(withAttributes: [.font: font]).width
    }
    let width = advances.reduce(0, +)
    guard (!empty || value.count == 1), width <= rect.width + 0.01 else { return nil }
    // A caret is centered on the insertion point and clamped at the ends.
    // Its left edge is not the origin of the next glyph.
    var x: CGFloat
    switch textAlignment {
    case .center: x = rect.midX - width / 2
    case .right: x = rect.maxX - width
    default: x = rect.minX
    }
    for (char, advance) in zip(value, advances) {
      append(String(char), left: x, centerY: rect.midY)
      x += advance
    }
    return Digits(active: glyphs, sides: sides.map { DigitMotion(Double($0.frame.minX)) })
  }

  func cancelDigitsIfResized(to size: CGSize) {
    if let overlay, overlay.bounds.size != size { cancelDigits() }
  }

  func cancelDigits() {
    displayLink?.invalidate()
    displayLink = nil
    guard let overlay else { return }
    overlay.removeFromSuperview()
    self.overlay = nil
    activeDigits = nil
    for side in movingSides { side.transform = .identity }
    movingSides.removeAll()
    textColor = originalColor
    originalColor = nil
    if let hiddenPlaceholder, attributedPlaceholder == nil { attributedPlaceholder = hiddenPlaceholder }
    hiddenPlaceholder = nil
  }

  func animateDigits(from old: Digits, change: DigitTransition, sides: [UILabel]) {
    guard let host = superview, var next = captureDigits(sides: sides) else { return }
    let now = CACurrentMediaTime() * 1000
    started = now
    let container = UIView(frame: host.bounds)
    container.clipsToBounds = true
    container.isUserInteractionEnabled = false
    container.accessibilityElementsHidden = true
    host.addSubview(container)
    overlay = container
    originalColor = textColor
    movingSides = sides
    for i in sides.indices {
      next.sides[i] = old.sides[i].move(next.sides[i].target, at: now)
    }
    var removed = old.leaving.filter { $0.motion.visible(now) }
    for var glyph in old.active[change.prefix..<(old.active.count - change.suffix)] {
      glyph.motion = glyph.motion.exit(Double(glyph.label.font.pointSize), at: now)
      removed.append(glyph)
    }
    next.leaving = Array(removed.suffix(128))
    for glyph in next.leaving { container.addSubview(glyph.label) }
    for j in next.active.indices {
      let glyph = next.active[j]
      if let i = change.previousIndex(j, oldLength: old.active.count, newLength: next.active.count) {
        next.active[j].motion = old.active[i].motion.move(glyph.motion.target, at: now)
      } else {
        next.active[j].motion = glyph.motion.enter(Double(glyph.label.font.pointSize), at: now)
      }
      container.addSubview(glyph.label)
    }
    activeDigits = next
    if (text ?? "").isEmpty {
      hiddenPlaceholder = attributedPlaceholder
      attributedPlaceholder = nil
    }
    textColor = .clear
    drawDigits(at: now)
    let link = CADisplayLink(target: self, selector: #selector(advanceDigits(_:)))
    displayLink = link
    link.add(to: .main, forMode: .common)
  }

  @objc private func advanceDigits(_ link: CADisplayLink) {
    // Sample the upcoming presentation, as AnimatedAmountText does on iOS.
    let now = link.targetTimestamp * 1000
    guard now - started < DigitMotion.duration else { return cancelDigits() }
    drawDigits(at: now)
  }

  private func drawDigits(at now: Double) {
    guard let digits = activeDigits else { return }
    for (i, side) in movingSides.enumerated() where !side.isHidden {
      let track = digits.sides[i]
      side.transform = CGAffineTransform(translationX: CGFloat(track.x(now) - track.target), y: 0)
    }
    func draw(_ glyph: Glyph) {
      let alpha = glyph.motion.opacity(now)
      glyph.label.alpha = CGFloat(alpha)
      glyph.label.center = CGPoint(
        x: CGFloat(glyph.motion.x(now)) + glyph.label.bounds.width / 2,
        y: glyph.centerY + CGFloat(glyph.motion.translationY(alpha))
      )
    }
    digits.leaving.forEach(draw)
    digits.active.forEach(draw)
  }
}
