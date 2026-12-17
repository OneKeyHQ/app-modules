// swiftc ios/DigitTransition.swift tests/DigitTransitionTests.swift -o /tmp/digits && /tmp/digits
@main
enum DigitTransitionTests {
  static func main() {
    precondition(DigitTransition.between("0.5029", "0.50829") == DigitTransition(prefix: 4, suffix: 2))
    precondition(DigitTransition.between("0.5029", "0.529") == DigitTransition(prefix: 3, suffix: 2))
    precondition(DigitTransition.between("1203", "143") == DigitTransition(prefix: 1, suffix: 1))
    precondition(DigitTransition.between("111", "11") == DigitTransition(prefix: 2, suffix: 0))
    precondition(DigitTransition.between("1", "12") == DigitTransition(prefix: 1, suffix: 0))
    precondition(DigitTransition.between("", "7") == nil)
    precondition(DigitTransition.between("7", "") == nil)
    precondition(DigitTransition.between("7", "7") == nil)
    precondition(DigitTransition.between("7", "7M") == nil)
    precondition(DigitTransition.between(String(repeating: "1", count: 65), "2") == nil)
    precondition(DigitTransition.between(String(repeating: "1", count: 64), "2") != nil)
    let add = DigitTransition.between("0.5029", "0.50829")!
    precondition((0...6).map { add.previousIndex($0, oldLength: 6, newLength: 7) } == [0, 1, 2, 3, nil, 4, 5])
    let remove = DigitTransition.between("0.50829", "0.5029")!
    precondition((0...5).map { remove.previousIndex($0, oldLength: 7, newLength: 6) } == [0, 1, 2, 3, 5, 6])
    let replace = DigitTransition.between("0.5029", "0.79")!
    precondition((0...3).map { replace.previousIndex($0, oldLength: 6, newLength: 4) } == [0, 1, nil, 5])
    precondition(DigitTransition.displayText("", placeholder: "0") == "0")
    precondition(DigitTransition.displayText("12", placeholder: "0") == "12")
    precondition(DigitTransition.displayText("", placeholder: "Amount") == "")
    precondition(DigitTransition.displayText("", placeholder: nil) == "")
    precondition(DigitTransition.displayText("", placeholder: ".") == "")
    precondition(keypadOffset(4, length: 6) == 4)
    precondition(keypadOffset(-1, length: 6) == 0)
    precondition(keypadOffset(.nan, length: 6) == 6)
    precondition(keypadOffset(.greatestFiniteMagnitude, length: 6) == 6)

    precondition(DigitMotion.ease(0) == 0 && DigitMotion.ease(200) == 1)
    precondition(abs(DigitMotion.ease(50) - 0.6003000532022035) < 1e-12)
    let digit = DigitMotion(80).enter(46, at: 0).move(60, at: 80)
    let moved = digit.move(40, at: 100)
    precondition(moved.x(100) == digit.x(100))
    precondition(moved.move(40, at: 160).x(180) == moved.x(180))
    precondition(abs(moved.opacity(100) - 0.8750941162570913) < 1e-12)
    precondition(moved.translationY(moved.opacity(100)) == 46 * (1 - moved.opacity(100)))
    precondition(moved.opacity(200) == 1 && abs(moved.x(300) - 40) < 1e-12)
    let exit = digit.exit(36, at: 100)
    precondition(exit.x(220) == digit.x(100))
    precondition(exit.opacity(100) == 1)
    precondition(abs(exit.opacity(200) - 0.1249058837429087) < 1e-12)
    precondition(exit.visible(299) && !exit.visible(300))
    precondition(exit.translationY(exit.opacity(300)) == 36)
  }
}
