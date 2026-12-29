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

  private func drainMainQueue() async {
    await withCheckedContinuation { continuation in
      DispatchQueue.main.async { continuation.resume() }
    }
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
