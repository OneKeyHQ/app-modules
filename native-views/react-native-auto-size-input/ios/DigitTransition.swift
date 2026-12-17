struct DigitTransition: Equatable {
  let prefix: Int
  let suffix: Int

  func previousIndex(_ index: Int, oldLength: Int, newLength: Int) -> Int? {
    if index < prefix { return index }
    if index >= newLength - suffix { return index + oldLength - newLength }
    return nil
  }

  static func displayText(_ value: String, placeholder: String?) -> String {
    guard value.isEmpty, let placeholder, placeholder.utf8.count == 1,
          let digit = placeholder.utf8.first, (48...57).contains(digit) else { return value }
    return placeholder
  }

  static func between(_ old: String, _ next: String) -> DigitTransition? {
    func canAnimate(_ value: String) -> Bool {
      (1...64).contains(value.utf8.count) &&
        value.utf8.allSatisfy { (48...57).contains($0) || $0 == 46 }
    }
    guard old != next, canAnimate(old), canAnimate(next) else { return nil }
    let prefix = zip(old, next).prefix(while: { $0.0 == $0.1 }).count
    let suffix = zip(old.dropFirst(prefix).reversed(), next.dropFirst(prefix).reversed())
      .prefix(while: { $0.0 == $0.1 }).count
    return DigitTransition(prefix: prefix, suffix: suffix)
  }
}

func keypadOffset(_ caret: Double, length: Int) -> Int {
  caret.isFinite ? Int(max(0, min(caret, Double(length)))) : length
}

// Left position and vertical keyframes have independent clocks, just like
// withTiming(left) and entering/exiting on an individual character.
struct DigitMotion {
  static let duration = 200.0
  let target: Double
  private let from: Double
  private let moved: Double
  private var started: Double?
  private var distance = 0.0
  private var exiting = false

  init(_ target: Double, from: Double? = nil, moved: Double = 0) {
    self.target = target
    self.from = from ?? target
    self.moved = moved
  }

  func x(_ now: Double) -> Double {
    from == target ? target : from + (target - from) * Self.ease(now - moved)
  }

  func move(_ left: Double, at now: Double) -> Self {
    if left == target { return self }
    var result = DigitMotion(left, from: x(now), moved: now)
    result.started = started
    result.distance = distance
    return result
  }

  func enter(_ height: Double, at now: Double) -> Self {
    var result = self
    result.started = now
    result.distance = height
    return result
  }

  func exit(_ height: Double, at now: Double) -> Self {
    var result = DigitMotion(x(now)).enter(height, at: now)
    result.exiting = true
    return result
  }

  func visible(_ now: Double) -> Bool {
    !exiting || now - (started ?? now) < Self.duration
  }

  func opacity(_ now: Double) -> Double {
    guard let started else { return 1 }
    let progress = Self.ease(now - started)
    return exiting ? 1 - progress : progress
  }

  func translationY(_ opacity: Double) -> Double { distance * (1 - opacity) }

  // Solve x(t) for the fixed cubic Bézier (0.215, 0.61, 0.355, 1).
  static func ease(_ elapsed: Double) -> Double {
    if elapsed <= 0 { return 0 }
    if elapsed >= duration { return 1 }
    let time = elapsed / duration
    var t = time
    for _ in 0..<6 {
      let x = ((0.58 * t - 0.225) * t + 0.645) * t
      t -= (x - time) / ((1.74 * t - 0.45) * t + 0.645)
    }
    return ((-0.17 * t - 0.66) * t + 1.83) * t
  }
}
