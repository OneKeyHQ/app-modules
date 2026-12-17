import UIKit

final class KeypadTextField: UITextField {
  var keypadInput: ((String, Bool) -> Void)?
  private var displayLink: CADisplayLink?
  private var started = 0.0
  private var overlay: UIView?
  private var originalColor: UIColor?
  private var hiddenPlaceholder: NSAttributedString?
  private var activeDigits: Digits?
  private var movingSides: [UILabel] = []

  func setKeypadMode(_ enabled: Bool) {
    inputView = enabled ? UIView(frame: .zero) : nil
    if enabled {
      inputAssistantItem.leadingBarButtonGroups = []
      inputAssistantItem.trailingBarButtonGroups = []
      if window != nil { becomeFirstResponder() }
    }
    if isFirstResponder { reloadInputViews() }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      cancelDigits()
    } else if keypadInput != nil {
      becomeFirstResponder()
    }
  }

  override func paste(_ sender: Any?) {
    guard let input = keypadInput else { return super.paste(sender) }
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
    if empty {
      let rect = placeholderRect(forBounds: bounds)
      let width = (value as NSString).size(withAttributes: [.font: font]).width
      guard value.count == 1, width <= rect.width else { return nil }
      let x: CGFloat
      switch textAlignment {
      case .center: x = rect.midX - width / 2
      case .right: x = rect.maxX - width
      default: x = rect.minX
      }
      append(value, left: x, centerY: rect.midY)
    } else {
      var left = caretRect(for: beginningOfDocument)
      for (index, char) in value.enumerated() {
        guard let position = position(from: beginningOfDocument, offset: index + 1) else { return nil }
        let right = caretRect(for: position)
        guard right.minX > left.minX, left.minX >= -1, right.minX <= bounds.width + 1 else { return nil }
        append(String(char), left: left.minX, centerY: bounds.midY)
        left = right
      }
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
    let now = link.timestamp * 1000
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
