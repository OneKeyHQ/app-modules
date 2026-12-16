import UIKit
import XCTest
@testable import NativeListModule

@MainActor
final class NativeListLeadingVisualBorderMaskTests: XCTestCase {
  private func child<T>(_ visual: NativeListLeadingVisual, _ label: String, as type: T.Type) throws -> T {
    try XCTUnwrap(Mirror(reflecting: visual).children.first { $0.label == label }?.value as? T)
  }

  // Dark Market token rows pass `borderColor`, which insets the image by the
  // border. The image slot clips to its own (inset) bounds, so its mask must
  // stay inside them; an outset mask was cut by the square bounds and left
  // circular logos with four flat sides.
  func testBorderedCircularImageMaskFollowsTheInsetBox() throws {
    let visual = NativeListLeadingVisual(frame: CGRect(x: 0, y: 0, width: 32, height: 32))
    visual.bitmapBorderWidth = 1
    visual.bind(
      [
        "kind": "token", "shape": "circle", "borderColor": "#1F1F1F",
        "image": ["uri": "https://example.invalid/logo.png", "width": 32, "height": 32],
        "fallbackIcon": ["name": "CryptoCoinOutline"],
      ],
      style: ["shape": "circle", "cornerRadius": 16], key: "bordered", theme: nil,
      isUnread: false, fonts: NativeListFontFamilies())
    visual.layoutIfNeeded()

    let slots = try child(visual, "slots", as: [NativeListImageSlot].self)
    let slot = try XCTUnwrap(slots.first).view
    XCTAssertEqual(slot.frame, CGRect(x: 1, y: 1, width: 30, height: 30))
    XCTAssertTrue(slot.clipsToBounds)
    let path = try XCTUnwrap((slot.layer.mask as? CAShapeLayer)?.path)
    XCTAssertEqual(path.boundingBoxOfPath, slot.bounds, "mask must not extend past the clipped slot")
    // A whole circle: the edge midpoints are inside, the box corners are not.
    XCTAssertTrue(path.contains(CGPoint(x: 0.5, y: 15)))
    XCTAssertTrue(path.contains(CGPoint(x: 15, y: 0.5)))
    XCTAssertFalse(path.contains(CGPoint(x: 1, y: 1)))
    XCTAssertFalse(path.contains(CGPoint(x: 29, y: 29)))
  }
}
