import UIKit
import XCTest
@testable import NativeListModule

@MainActor
final class NativeListAccessoryStackTests: XCTestCase {
  private func makeStack(trailing: [[String: Any]]) throws -> NativeListAccessoryStack {
    let stack = NativeListAccessoryStack(frame: CGRect(x: 0, y: 0, width: 160, height: 48))
    let item = try NativeListItem(data: [
      "key": "doge--0",
      "type": "identity",
      "presentation": "networkSelector",
      "height": 48,
      "title": "Dogecoin",
      "trailing": trailing,
    ])
    stack.bind(
      item,
      descriptors: trailing,
      theme: nil,
      style: [:],
      checkboxState: { _, _, fallback in fallback },
      fonts: NativeListFontFamilies()
    )
    stack.layoutIfNeeded()
    return stack
  }

  private func visibleControl(_ stack: NativeListAccessoryStack) throws -> UIView {
    let control = try XCTUnwrap(stack.firstVisibleControl)
    XCTAssertGreaterThan(control.bounds.width, 0)
    XCTAssertGreaterThan(control.bounds.height, 0)
    return control
  }

  // OK-65494: a network balance is display only, so a tap on it must reach the
  // cell and select the row instead of stopping at the accessory button.
  func testValueAccessoryLeavesTouchesToTheRow() throws {
    let stack = try makeStack(trailing: [["kind": "value", "text": "¥110.42"]])
    let value = try visibleControl(stack)
    XCTAssertFalse(value.isUserInteractionEnabled)
    XCTAssertTrue(stack.hitTest(value.center, with: nil) === stack)
  }

  func testSwapMenuUsesTheDotVerSolidImage() throws {
    let metadata = try XCTUnwrap(nativeListIconMetadata(named: "DotVerSolid"))
    XCTAssertGreaterThan(metadata.size.width, 0)
    XCTAssertGreaterThan(metadata.size.height, 0)
    let stack = try makeStack(trailing: [[
      "kind": "icon", "name": "DotVerSolid", "buttonStyle": "tertiary",
      "actionKey": "menu",
    ]])
    let button = try XCTUnwrap(try visibleControl(stack) as? UIButton)
    XCTAssertNotNil(button.image(for: .normal))
  }

  func testValuePairAccessoryLeavesTouchesToTheRow() throws {
    let stack = try makeStack(trailing: [
      ["kind": "valuePair", "primary": "$15.60", "secondary": "0.002 BTC"],
    ])
    let value = try visibleControl(stack)
    XCTAssertFalse(value.isUserInteractionEnabled)
    XCTAssertTrue(stack.hitTest(value.center, with: nil) === stack)
  }

  func testTextAccessoryWithActionKeepsItsOwnTouches() throws {
    let stack = try makeStack(trailing: [
      ["kind": "radio", "checked": true, "actionKey": "network.select"],
    ])
    let radio = try visibleControl(stack)
    XCTAssertTrue(radio.isUserInteractionEnabled)
    XCTAssertTrue(stack.hitTest(radio.center, with: nil) === radio)
  }

  func testActionRowKeepsBothBadgesAndUpdatesTheStandaloneCheckbox() throws {
    let cell = NativeListActionCell(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
    let item = try NativeListItem(data: [
      "key": "action",
      "type": "action",
      "title": "Select",
      "actionKey": "open",
      "checkbox": ["kind": "checkbox", "state": "unchecked"],
      "trailing": [
        ["kind": "badge", "text": "New"],
        ["kind": "badge", "text": "Local"],
      ],
    ])
    cell.bind(
      item: item, theme: nil, layout: "linear", selected: false,
      checkboxState: { _, _, fallback in fallback }, fonts: NativeListFontFamilies())

    let stack = try XCTUnwrap(cell.root.arrangedSubviews.last as? NativeListAccessoryStack)
    let controls = stack.arrangedSubviews.compactMap { $0 as? UIButton }.filter { !$0.isHidden }
    let badges = controls.filter { !$0.isUserInteractionEnabled }
    XCTAssertEqual(badges.compactMap(\.currentTitle), ["New", "Local"])
    let checkbox = try XCTUnwrap(controls.first(where: \.isUserInteractionEnabled))
    XCTAssertNil(checkbox.image(for: .normal))
    cell.bindSelectionContent(item, checkboxState: { _, _, _ in "checked" })
    XCTAssertNotNil(checkbox.image(for: .normal))
    XCTAssertTrue(badges.allSatisfy { !$0.isHidden })
  }

  func testRebindRestoresTouchOwnershipOfTheReusedButton() throws {
    let stack = try makeStack(trailing: [["kind": "value", "text": "¥110.42"]])
    let value = try visibleControl(stack)
    XCTAssertFalse(value.isUserInteractionEnabled)
    let radioItem = try NativeListItem(data: [
      "key": "doge--0",
      "type": "identity",
      "presentation": "networkSelector",
      "height": 48,
      "title": "Dogecoin",
    ])
    let radio: [[String: Any]] = [["kind": "radio", "checked": false, "actionKey": "network.select"]]
    stack.bind(
      radioItem,
      descriptors: radio,
      theme: nil,
      style: [:],
      checkboxState: { _, _, fallback in fallback },
      fonts: NativeListFontFamilies()
    )
    stack.layoutIfNeeded()
    let reused = try visibleControl(stack)
    XCTAssertTrue(reused === value)
    XCTAssertTrue(reused.isUserInteractionEnabled)
    XCTAssertTrue(stack.hitTest(reused.center, with: nil) === reused)
  }
}
