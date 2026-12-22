import UIKit
import XCTest
@testable import AutoSizeInput

@MainActor
final class KeypadTextFieldTests: XCTestCase {
  func testInitialSelectionSurvivesAutoFocusOnlyUntilTheUserEdits() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 840))
    let input = HybridAutoSizeInput()
    input.view.frame = CGRect(x: 0, y: 0, width: 140, height: 40)
    var reported: [NSRange] = []
    input.onKeypadSelection = { _, start, end in
      reported.append(NSRange(location: Int(start), length: Int(end - start)))
    }
    input.keypadSelectAllOnEntry = true
    input.keypadState = KeypadState(value: "87,5", caret: 4, revision: 0, animated: false)
    input.afterUpdate()
    window.addSubview(input.view)
    let field = try XCTUnwrap(input.view.subviews.compactMap { $0 as? KeypadTextField }.first)
    func selection() throws -> NSRange {
      let range = try XCTUnwrap(field.selectedTextRange)
      return NSRange(location: field.offset(from: field.beginningOfDocument, to: range.start),
                     length: field.offset(from: range.start, to: range.end))
    }
    XCTAssertTrue(field.isFirstResponder)
    XCTAssertEqual(try selection(), NSRange(location: 0, length: 4))
    XCTAssertTrue(reported.allSatisfy { $0 == NSRange(location: 0, length: 4) })
    field.applyKeypadCaret(2, onSelection: nil)
    input.afterUpdate()
    XCTAssertEqual(try selection(), NSRange(location: 2, length: 0))
    field.resignFirstResponder()
    field.becomeFirstResponder()
    XCTAssertEqual(try selection().length, 0)
    input.keypadState = KeypadState(value: "9", caret: 1, revision: 1, animated: false)
    input.afterUpdate()
    XCTAssertEqual(try selection(), NSRange(location: 1, length: 0))
  }

  func testNewRevisionCancelsSelectionBeforeFirstFocus() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 840))
    let input = HybridAutoSizeInput()
    input.keypadSelectAllOnEntry = true
    input.keypadState = KeypadState(value: "87", caret: 2, revision: 0, animated: false)
    input.afterUpdate()
    input.keypadState = KeypadState(value: "87", caret: 2, revision: 1, animated: false)
    input.afterUpdate()
    window.addSubview(input.view)
    let field = try XCTUnwrap(input.view.subviews.compactMap { $0 as? KeypadTextField }.first)
    XCTAssertTrue(field.isFirstResponder)
    XCTAssertTrue(try XCTUnwrap(field.selectedTextRange).isEmpty)
  }

  func testManualFocusSurvivesKeypadEntryAndReattachment() {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 840))
    let field = KeypadTextField(frame: CGRect(x: 0, y: 0, width: 140, height: 40))
    field.keypadAutoFocus = false
    field.keypadInput = { _, _ in }
    window.addSubview(field)
    field.setKeypadMode(true)
    XCTAssertFalse(field.isFirstResponder)
    field.removeFromSuperview()
    window.addSubview(field)
    XCTAssertFalse(field.isFirstResponder)
    XCTAssertTrue(field.becomeFirstResponder())
    XCTAssertEqual(field.inputView?.bounds.height, 0)
    field.resignFirstResponder()
    field.keypadAutoFocus = true
    XCTAssertFalse(field.isFirstResponder)
    field.removeFromSuperview()
    window.addSubview(field)
    XCTAssertTrue(field.isFirstResponder)
  }

  func testDisplayOnlyKeypadIgnoresEditsAndKeepsItsText() {
    let field = KeypadTextField()
    field.isEnabled = false
    field.text = "12"
    field.keypadInput = { _, _ in XCTFail("A display cannot request edits") }
    field.setKeypadMode(true)
    XCTAssertFalse(field.shouldChangeKeypadText(
      in: NSRange(location: 2, length: 0), replacement: "3", onSelection: nil))
    XCTAssertEqual(field.text, "12")
    XCTAssertFalse(field.isFirstResponder)
  }

  func testSameValueCommitReportsTheAppliedCaret() throws {
    let field = KeypadTextField()
    field.text = "1234"
    var ranges: [NSRange] = []
    field.applyKeypadCaret(9) { value, start, end in
      XCTAssertEqual(value, "1234")
      ranges.append(NSRange(location: Int(start), length: Int(end - start)))
    }
    XCTAssertEqual(ranges, [NSRange(location: 4, length: 0)])
    let live = try XCTUnwrap(field.selectedTextRange)
    XCTAssertEqual(field.offset(from: field.beginningOfDocument, to: live.start), 4)
  }

  func testCaretHitTestingUsesVisibleTextCoordinates() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 840))
    let controller = UIViewController()
    window.rootViewController = controller
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    let field = KeypadTextField(frame: CGRect(x: 20, y: 80, width: 207, height: 40))
    field.font = .monospacedDigitSystemFont(ofSize: 32, weight: .regular)
    field.keypadInput = { _, _ in }
    controller.view.addSubview(field)
    field.setKeypadMode(true)
    XCTAssertTrue(field.isFirstResponder)

    field.text = "12345"
    field.applyKeypadCaret(5, onSelection: nil)
    window.layoutIfNeeded()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
    let middle = try XCTUnwrap(field.position(from: field.beginningOfDocument, offset: 2))
    let middleRect = field.caretRect(for: middle)
    let middlePoint = field.convert(CGPoint(x: middleRect.midX, y: middleRect.midY), from: field.textInputView)
    XCTAssertEqual(field.caretOffset(at: middlePoint), 2)

    let overflow = "616464.848488487878787877"
    field.text = overflow
    field.applyKeypadCaret(Double(overflow.utf16.count), onSelection: nil)
    window.layoutIfNeeded()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
    // The caret at the actual end remains visible even when its text-space
    // coordinate exceeds the field width.
    let right = CGPoint(x: field.bounds.maxX - 1, y: field.bounds.midY)
    XCTAssertEqual(field.caretOffset(at: right), overflow.utf16.count)
    let visibleMiddle = CGPoint(x: field.bounds.midX, y: field.bounds.midY)
    let scrolledMiddle = try XCTUnwrap(field.caretOffset(at: visibleMiddle))
    XCTAssertGreaterThan(scrolledMiddle, 0)
    XCTAssertLessThan(scrolledMiddle, overflow.utf16.count)

    field.applyKeypadCaret(0, onSelection: nil)
    window.layoutIfNeeded()
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.1))
    let left = CGPoint(x: field.bounds.minX + 1, y: field.bounds.midY)
    XCTAssertEqual(field.caretOffset(at: left), 0)
    XCTAssertLessThan(try XCTUnwrap(field.caretOffset(at: visibleMiddle)), scrolledMiddle)
    XCTAssertLessThan(try XCTUnwrap(field.caretOffset(at: right)), overflow.utf16.count)
  }

  func testDeletionReportsUIKitRangeBeforeRequestingAnEdit() throws {
    let field = KeypadTextField()
    field.text = "1234"
    let caret = try XCTUnwrap(field.position(from: field.beginningOfDocument, offset: 2))
    field.selectedTextRange = field.textRange(from: caret, to: caret)
    var range: NSRange?
    var deletions: [NSRange?] = []
    field.keypadInput = { text, paste in
      XCTAssertEqual(text, "")
      XCTAssertFalse(paste)
      deletions.append(range)
    }
    let targets = [NSRange(location: 2, length: 1), NSRange(location: 1, length: 1),
                   NSRange(location: 1, length: 2)]
    for target in targets + [NSRange(location: 4, length: 0), NSRange(location: NSNotFound, length: 1)] {
      XCTAssertFalse(field.shouldChangeKeypadText(in: target, replacement: "") { value, start, end in
        XCTAssertEqual(value, "1234")
        range = NSRange(location: Int(start), length: Int(end - start))
      })
      // Reject the request. The next typed digit still belongs at 12|34.
      let live = try XCTUnwrap(range)
      XCTAssertEqual(("1234" as NSString).replacingCharacters(in: live, with: "7"), "12734")
    }
    XCTAssertFalse(field.shouldChangeKeypadText(in: targets[0], replacement: "", onSelection: nil))
    XCTAssertEqual(deletions, targets)
    XCTAssertEqual(field.text, "1234")
    let selection = try XCTUnwrap(field.selectedTextRange)
    XCTAssertEqual(field.offset(from: field.beginningOfDocument, to: selection.start), 2)
    field.keypadInput = nil
    XCTAssertTrue(field.shouldChangeKeypadText(in: targets[0], replacement: "", onSelection: nil))
  }

  func testOverlayStartsAtGlyphOriginsRatherThanCaretEdges() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 840))
    let field = KeypadTextField(frame: CGRect(x: 30, y: 80, width: 320, height: 64))
    window.addSubview(field)
    field.font = .systemFont(ofSize: 52)
    field.textAlignment = .left
    field.setKeypadMode(true)
    field.text = "123.24"
    let digits = try XCTUnwrap(field.captureDigits(sides: []))
    let font = try XCTUnwrap(field.font)
    var origin = field.frame.minX
    XCTAssertEqual(digits.active.count, 6)
    for (glyph, char) in zip(digits.active, "123.24") {
      XCTAssertEqual(glyph.motion.target, Double(origin), accuracy: 0.001)
      origin += (String(char) as NSString).size(withAttributes: [.font: font]).width
    }
  }

  func testScaledAdvancesPreserveSelectionAndUseMaximumSizePixelRounding() throws {
    let field = KeypadTextField(frame: CGRect(x: 0, y: 0, width: 320, height: 64))
    let maximum = UIFont.systemFont(ofSize: 56)
    let metrics = KeypadMetrics(maximum: maximum, scale: 3)
    field.metrics = metrics
    field.font = maximum.withSize(37)
    field.setKeypadMode(true)
    field.text = "0.5029"
    let start = try XCTUnwrap(field.position(from: field.beginningOfDocument, offset: 2))
    let end = try XCTUnwrap(field.position(from: field.beginningOfDocument, offset: 4))
    field.selectedTextRange = field.textRange(from: start, to: end)
    field.alignAdvances()
    field.alignAdvances()
    let range = try XCTUnwrap(field.selectedTextRange)
    XCTAssertEqual(field.text(in: range), "50")
    let line = CTLineCreateWithAttributedString(try XCTUnwrap(field.attributedText))
    var x: CGFloat = 0
    for (index, char) in "0.5029".enumerated() {
      // Core Text can split a pair's spacing across both neighbors. Bound
      // each rendered insertion point to half a physical pixel.
      XCTAssertEqual(CTLineGetOffsetForStringIndex(line, index, nil), x, accuracy: 0.5 / metrics.scale)
      let width = (String(char) as NSString).size(withAttributes: [.font: maximum]).width
      x += ceil((width + 0.001) * 3) / 3 * 37 / 56
    }
    XCTAssertEqual(metrics.width("0.5029", at: 37), x, accuracy: 0.001)
  }

  func testInterruptionPreservesMovingDigitsAndRestoresTheFieldOnDetach() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 840))
    let field = KeypadTextField(frame: CGRect(x: 30, y: 80, width: 320, height: 64))
    window.addSubview(field)
    field.setKeypadMode(true)
    field.textColor = .blue
    field.text = "12"
    let before = try XCTUnwrap(field.captureDigits(sides: []))
    field.text = "182"
    let insert = try XCTUnwrap(DigitTransition.between("12", "182"))
    field.animateDigits(from: before, change: insert, sides: [])
    let moving = try XCTUnwrap(field.captureDigits(sides: []))
    XCTAssertEqual(moving.active.count, 3)
    XCTAssertEqual(moving.active[1].label.alpha, 0)
    XCTAssertEqual(moving.active[2].label.alpha, 1)
    XCTAssertEqual(field.textColor, .clear)
    field.cancelDigits()
    field.text = "12"
    let delete = try XCTUnwrap(DigitTransition.between("182", "12"))
    field.animateDigits(from: moving, change: delete, sides: [])
    let after = try XCTUnwrap(field.captureDigits(sides: []))
    XCTAssertEqual(after.leaving.map { $0.label.text }, ["8"])
    XCTAssertEqual(after.active.map { $0.label.text }, ["1", "2"])
    field.removeFromSuperview()
    XCTAssertEqual(field.textColor, .blue)
    XCTAssertTrue(window.subviews.isEmpty)
  }

  func testKeypadSuppressesKeyboardUntilDisabled() {
    let field = KeypadTextField()
    field.setKeypadMode(true)
    XCTAssertEqual(field.inputView?.bounds.height, 0)
    XCTAssertTrue(field.inputAssistantItem.leadingBarButtonGroups.isEmpty)
    XCTAssertTrue(field.inputAssistantItem.trailingBarButtonGroups.isEmpty)
    field.setKeypadMode(false)
    XCTAssertNil(field.inputView)
  }
}
