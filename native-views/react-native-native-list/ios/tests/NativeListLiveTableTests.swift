import UIKit
import XCTest
@testable import NativeListModule

@MainActor
final class NativeListLiveTableTests: XCTestCase {
  private let units = ["s", "m", "h", "d", "mo", "y"]

  func testRoundingAndLocalDays() throws {
    let start: Int64 = 1_710_000_000_000
    let column: [String: Any] = ["text": "0s", "relativeTime": [
      "timestampMs": start, "line": "primary", "units": units]]
    let value = try XCTUnwrap(NativeListRelativeTime(column: column))
    let zone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
    for (seconds, expected) in [(0, "0s"), (59, "59s"), (60, "1m"), (3599, "59m"),
      (3600, "1h"), (86399, "23h"), (86400, "1d"), (30 * 86400, "1mo"),
      (359 * 86400, "11mo"), (360 * 86400, "1y"), (730 * 86400, "2y")] {
      let delta = Int64(seconds) * 1000 + 999
      XCTAssertEqual(value.text(at: start + delta, zone: zone), expected)
      XCTAssertEqual(value.text(at: start - delta, zone: zone), expected)
    }
    let la = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
    XCTAssertEqual(value.text(at: start + 47 * 3600_000, zone: la), "2d")
    let localized = try XCTUnwrap(NativeListRelativeTime(column: ["text": "0", "relativeTime": [
      "timestampMs": start, "line": "primary", "units": ["秒", "分", "时", "天", "月", "年"]]]))
    XCTAssertEqual(localized.text(at: start + 2000), "2秒")
    XCTAssertNil(NativeListRelativeTime(column: ["text": "0s", "relativeTime": [
      "timestampMs": 1.5, "line": "primary", "units": units]]))
    XCTAssertNil(NativeListRelativeTime(column: ["text": "0s", "relativeTime": [
      "timestampMs": start, "line": "secondary", "units": units]]))
  }

  func testInteractionEndsOnceAfterMomentumOrInterruption() async throws {
    let view = NativeListView(frame: .zero)
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    var changes = [Bool]()
    XCTAssertNil(collection.gestureRecognizers?.first { $0 is NativeListInteractionObserver })
    view.onScrollInteractionChange = { changes.append($0) }
    let observer = try XCTUnwrap(collection.gestureRecognizers?.compactMap { $0 as? NativeListInteractionObserver }.first)
    view.scrollViewWillBeginDragging(collection)
    observer.reset()
    view.scrollViewDidEndDragging(collection, willDecelerate: true)
    await drainMainQueue()
    XCTAssertEqual(changes, [true])
    view.scrollViewDidEndDecelerating(collection)
    view.scrollViewWillBeginDragging(collection)
    await drainMainQueue()
    XCTAssertEqual(changes, [true])
    view.scrollViewDidEndDragging(collection, willDecelerate: false)
    await drainMainQueue()
    XCTAssertEqual(changes, [true, false])
    view.scrollViewWillBeginDragging(collection)
    view.setUserScrollEnabled(false)
    view.scrollViewDidEndDecelerating(collection)
    await drainMainQueue()
    XCTAssertEqual(changes, [true, false, true, false])
    view.setUserScrollEnabled(true)
    view.scrollViewWillBeginDragging(collection)
    view.scrollViewDidEndDragging(collection, willDecelerate: false)
    view.onScrollInteractionChange = nil
    XCTAssertNil(observer.view)
    view.dispose()
    await drainMainQueue()
    XCTAssertEqual(changes, [true, false, true, false, true])
  }

  func testSectionIndexScrubEndsOnReleaseOrCancellation() async throws {
    final class IndexTouch: UITouch {
      override func location(in view: UIView?) -> CGPoint {
        CGPoint(x: 8, y: view?.bounds.midY ?? 0)
      }
    }
    let view = NativeListView(frame: CGRect(x: 0, y: 0, width: 240, height: 360))
    defer { view.dispose() }
    var changes = [Bool]()
    view.onScrollInteractionChange = { changes.append($0) }
    var snapshot: [String: Any] = ["schemaVersion": 1, "generation": 1,
      "layout": ["kind": "sectioned"], "capabilities": ["sectionIndex": ["enabled": true]],
      "rows": [["key": "a", "type": "sectionHeader", "title": "A", "indexTitle": "A"]]]
    view.applySnapshotJson(String(decoding: try JSONSerialization.data(withJSONObject: snapshot), as: UTF8.self))
    view.layoutIfNeeded()
    let index = try XCTUnwrap(view.subviews.compactMap { $0 as? UIControl }.first {
      $0.accessibilityTraits.contains(.adjustable)
    })
    let touch = IndexTouch()
    for cancel in [false, true] {
      changes.removeAll()
      XCTAssertTrue(index.beginTracking(touch, with: nil))
      XCTAssertTrue(index.continueTracking(touch, with: nil))
      let preview = try XCTUnwrap(view.subviews.first { subview in
        subview !== index && subview.subviews.compactMap { ($0 as? UILabel)?.text } == [cancel ? "B" : "A"]
      })
      if !cancel {
        snapshot["generation"] = 2
        view.applySnapshotJson(String(decoding: try JSONSerialization.data(withJSONObject: snapshot), as: UTF8.self))
        XCTAssertFalse(preview.isHidden)
      }
      let title = cancel ? "C" : "B"
      snapshot["generation"] = cancel ? 4 : 3
      snapshot["rows"] = [["key": title, "type": "sectionHeader", "title": title, "indexTitle": title]]
      view.applySnapshotJson(String(decoding: try JSONSerialization.data(withJSONObject: snapshot), as: UTF8.self))
      XCTAssertTrue(preview.isHidden)
      if !cancel {
        XCTAssertTrue(index.continueTracking(touch, with: nil))
        XCTAssertFalse(preview.isHidden)
        XCTAssertEqual(preview.subviews.compactMap { ($0 as? UILabel)?.text }, [title])
        XCTAssertEqual(index.accessibilityValue, title)
      }
      await drainMainQueue()
      XCTAssertEqual(changes, [true])
      if cancel { index.cancelTracking(with: nil) } else { index.endTracking(touch, with: nil) }
      await drainMainQueue()
      XCTAssertEqual(changes, [true, false])
      XCTAssertEqual(index.accessibilityValue, title)
    }
  }

  private func drainMainQueue() async {
    await withCheckedContinuation { continuation in
      DispatchQueue.main.async { continuation.resume() }
    }
  }

  func testWrappingTimeKeepsBelowActionsInsideMeasuredHeight() throws {
    let view = NativeListView(frame: CGRect(x: 0, y: 0, width: 240, height: 360))
    defer { view.dispose() }
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    let time: [String: Any] = ["timestampMs": 0, "line": "primary",
      "units": ["s", "m", " hours since last update", "d", "mo", "y"]]
    let column: [String: Any] = ["key": "time", "text": "1m", "width": 48, "relativeTime": time,
      "actionPlacement": "below", "actions": [["name": "Copy3Outline", "actionKey": "copy", "accessibilityLabel": "Copy"]]]
    let row: [String: Any] = ["key": "auto", "type": "dataRow", "columns": [],
      "tableColumns": [column, ["key": "value", "text": "42"]],
      "style": ["columns": ["lines": 3, "lineHeight": 20], "container": ["contentVerticalAlignment": "top"]]]
    var fixed = row
    fixed["key"] = "fixed"
    fixed["height"] = 64
    let snapshot: [String: Any] = ["schemaVersion": 1, "generation": 1,
      "layout": ["kind": "linear"], "rows": [row, fixed]]
    view.applySnapshotJson(String(decoding: try JSONSerialization.data(withJSONObject: snapshot), as: UTF8.self))
    view.layoutIfNeeded()
    func height(_ index: Int) -> CGFloat {
      view.collectionView(collection, layout: collection.collectionViewLayout,
        sizeForItemAt: IndexPath(item: index, section: 0)).height
    }
    XCTAssertEqual(height(1), 64)
    let cell = NativeListBoundedTableCell(frame: CGRect(x: 0, y: 0, width: 240, height: height(0)))
    cell.bind(item: try NativeListItem(data: row), theme: nil, layout: "linear", selected: false,
      checkboxState: { _, _, fallback in fallback }, fonts: NativeListFontFamilies())
    cell.layoutIfNeeded()
    let content = try XCTUnwrap(cell.root.arrangedSubviews.first?.subviews.first)
    let icon = try XCTUnwrap(content.subviews.compactMap { $0 as? NativeListIconButton }.first)
    let initialY = icon.frame.minY
    cell.updateRelativeTime(at: 3_600_000)
    content.layoutIfNeeded()
    XCTAssertGreaterThan(icon.frame.minY, initialY + 20)
    XCTAssertLessThanOrEqual(icon.frame.maxY, content.bounds.height)
    XCTAssertTrue(content.hitTest(icon.center, with: nil) === icon)
  }

  func testVisibleCellTickReuseAndDisposal() throws {
    let view = NativeListView(frame: CGRect(x: 0, y: 0, width: 600, height: 240))
    let window = UIWindow(frame: view.frame)
    let controller = UIViewController()
    window.rootViewController = controller
    window.isHidden = false
    controller.view.addSubview(view)
    defer {
      view.dispose()
      window.isHidden = true
    }
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    let now = NativeListRelativeClock.now
    let actions = [["name": "Copy3Outline", "actionKey": "copy", "accessibilityLabel": "Copy"],
                   ["name": "OpenOutline", "actionKey": "open", "accessibilityLabel": "Open"]]
    let time: [String: Any] = ["timestampMs": now, "line": "secondary", "units": units]
    var columns: [[String: Any]] = [
      ["key": "a", "text": "A", "secondaryText": "fallback", "relativeTime": time,
        "secondaryTextStyle": ["fontSize": 13, "lineHeight": 19]],
      ["key": "b", "text": "0.0001", "textSegments": [["text": "0.0"], ["text": "3", "style": "subscript"], ["text": "1"]]],
      ["key": "c", "text": "C"], ["key": "d", "text": "D"], ["key": "e", "text": "E"],
      ["key": "f", "text": "F"], ["key": "g", "text": "G", "actions": actions, "width": 110,
        "textStyle": ["monospace": true]]]
    func apply(_ columns: [[String: Any]]) throws {
      let row: [String: Any] = ["key": "one", "type": "dataRow", "height": 60, "columns": [],
        "tableColumns": columns]
      let value: [String: Any] = ["schemaVersion": 1, "generation": 1,
        "layout": ["kind": "linear"], "rows": [row]]
      view.applySnapshotJson(String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self))
      view.layoutIfNeeded()
      collection.layoutIfNeeded()
    }
    try apply(columns)
    let cell = try XCTUnwrap(collection.visibleCells.first as? NativeListBoundedTableCell)
    let clock = NativeListRelativeClock.shared
    XCTAssertTrue(clock.running)
    view.collectionView(collection, didEndDisplaying: cell, forItemAt: IndexPath(item: 0, section: 0))
    XCTAssertFalse(clock.running)
    view.collectionView(collection, willDisplay: cell, forItemAt: IndexPath(item: 0, section: 0))
    XCTAssertTrue(clock.running)
    cell.updateRelativeTime(at: now + 61_000)
    XCTAssertEqual(cell.accessibilityLabel, "A, 1m, 0.0001, C, D, E, F, G")
    func descendants(_ root: UIView) -> [UIView] { [root] + root.subviews.flatMap(descendants) }
    let views = descendants(cell)
    XCTAssertEqual(views.compactMap { $0 as? UILabel }.first { $0.text == "1m" }?.font.pointSize, 13)
    let mono = try XCTUnwrap(views.compactMap { $0 as? UILabel }.first { $0.text == "G" })
    XCTAssertTrue(mono.font.fontDescriptor.symbolicTraits.contains(.traitMonoSpace))
    XCTAssertEqual(views.compactMap { $0 as? UIButton }.compactMap(\.accessibilityLabel), ["Copy", "Open"])
    NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
    XCTAssertFalse(clock.running)
    NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
    XCTAssertTrue(clock.running)
    columns[0].removeValue(forKey: "relativeTime")
    try apply(columns)
    XCTAssertFalse(clock.running)
    let rebound = try XCTUnwrap(collection.visibleCells.first as? NativeListBoundedTableCell)
    rebound.updateRelativeTime(at: now + 121_000)
    XCTAssertEqual(rebound.accessibilityLabel, "A, fallback, 0.0001, C, D, E, F, G")
    columns[0]["relativeTime"] = time
    try apply(columns)
    XCTAssertTrue(clock.running)
    view.dispose()
    XCTAssertFalse(clock.running)
  }
}
