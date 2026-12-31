import UIKit

/// Observe the original touch stream even when the scroll view cancels React touches.
/// This recognizer never recognizes, delays a control or competes with a pan.
final class NativeListInteractionObserver: UIGestureRecognizer {
  var onChange: ((Bool) -> Void)?
  private var contacts = 0
  private var active = false
  private var scrubbing = false
  private var dragging = false
  private var decelerating = false

  init(scrollView: UIScrollView) {
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    scrollView.addGestureRecognizer(self)
    NotificationCenter.default.addObserver(self, selector: #selector(interrupt),
      name: UIApplication.willResignActiveNotification, object: nil)
  }

  override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    decelerating = false
    contacts += touches.count
    setActive(true)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    contacts = max(0, contacts - touches.count)
    if contacts == 0 { state = .failed }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    state = .failed
  }

  override func reset() {
    super.reset()
    contacts = 0
    settle()
  }

  func beginDrag() {
    decelerating = false
    dragging = true
    setActive(true)
  }

  func setScrubbing(_ value: Bool) {
    guard scrubbing != value else { return }
    scrubbing = value
    if value {
      decelerating = false
      setActive(true)
    } else {
      settle()
    }
  }

  func endDrag(decelerating: Bool) {
    dragging = false
    self.decelerating = decelerating
    if !decelerating { settle() }
  }

  func endDeceleration() {
    decelerating = false
    settle()
  }

  private func settle() {
    guard active else { return }
    // UIKit commits the transition to deceleration after touch delivery.
    // A new down can also interrupt deceleration in this same event.
    DispatchQueue.main.async { [weak self] in
      guard let self, self.contacts == 0, !self.scrubbing, !self.dragging, !self.decelerating,
        let scroll = self.view as? UIScrollView,
        !scroll.isDragging, !scroll.isDecelerating else { return }
      self.setActive(false)
    }
  }

  @objc func interrupt() {
    contacts = 0
    scrubbing = false
    dragging = false
    decelerating = false
    setActive(false)
  }

  private func setActive(_ value: Bool) {
    guard active != value else { return }
    active = value
    onChange?(value)
  }
}
