import UIKit
import XCTest
@testable import NativeListModule

@MainActor
final class NativeListContextMenuTests: XCTestCase {
  private let menu: [String: Any] = [
    "actions": [
      ["actionKey": "move", "title": "Move to top", "iosSystemImage": "arrow.up.to.line"],
      ["actionKey": "remove", "title": "Remove", "iosSystemImage": "star.slash", "destructive": true],
      ["actionKey": "locked", "title": "Locked", "disabled": true],
      // Entries without a usable key or title, and repeated keys, are not presented.
      ["actionKey": "", "title": "No key"],
      ["actionKey": "blank", "title": "  "],
      ["actionKey": "move", "title": "Duplicate"],
    ],
  ]

  private func marketRow(_ key: String, contextMenu: [String: Any]? = nil) -> [String: Any] {
    var row: [String: Any] = [
      "key": key, "type": "market", "variant": "token", "height": 72,
      "leading": ["kind": "token", "fallbackIcon": ["name": "CryptoCoinOutline"]],
      "title": key.uppercased(), "price": "$1", "change": ["text": "+1%", "tone": "positive"],
      "pressActionKey": "open", "longPressActionKey": "legacy-menu",
    ]
    if let contextMenu { row["contextMenu"] = contextMenu }
    return row
  }

  private func snapshot(_ rows: [[String: Any]], generation: Int = 1) throws -> String {
    let body: [String: Any] = [
      "schemaVersion": 1, "generation": generation, "layout": ["kind": "linear"],
      "theme": ["rowBackground": "#101010", "rowPressedBackground": "#202020"],
      "rows": rows,
    ]
    return String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
  }

  private func makeList() -> (UIWindow, NativeListView) {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 697))
    let controller = UIViewController()
    window.rootViewController = controller
    window.makeKeyAndVisible()
    let view = NativeListView(frame: window.bounds)
    controller.view.addSubview(view)
    return (window, view)
  }

  func testOnlyEnabledContentRowsWithEntriesPresentTheMenu() throws {
    let (window, view) = makeList()
    defer {
      view.dispose()
      window.isHidden = true
    }
    let withMenu = try NativeListItem(data: marketRow("btc", contextMenu: menu))
    var disabled = marketRow("eth", contextMenu: menu)
    disabled["disabled"] = true
    var pressDisabled = marketRow("sol", contextMenu: menu)
    pressDisabled["pressDisabled"] = true

    guard #available(iOS 16.0, *) else {
      // Older systems keep the row's long-press action.
      XCTAssertFalse(view.presentsNativeContextMenu(withMenu))
      return
    }
    XCTAssertEqual(
      view.nativeContextMenuActions(for: withMenu).map { $0["actionKey"] as? String },
      ["move", "remove", "locked"])
    XCTAssertTrue(view.presentsNativeContextMenu(withMenu))
    XCTAssertFalse(view.presentsNativeContextMenu(try NativeListItem(data: marketRow("ada"))))
    XCTAssertFalse(view.presentsNativeContextMenu(try NativeListItem(data: disabled)))
    XCTAssertFalse(view.presentsNativeContextMenu(try NativeListItem(data: pressDisabled)))
    XCTAssertFalse(view.presentsNativeContextMenu(
      try NativeListItem(data: marketRow("dot", contextMenu: ["actions": []]))))

    func item(ofType type: String) throws -> NativeListItem {
      var row = marketRow(type, contextMenu: menu)
      row["type"] = type
      return try NativeListItem(data: row)
    }
    for type in [
      "identity", "rail", "activity", "message", "dataRow", "mediaTile", "metricCard", "market",
    ] {
      XCTAssertTrue(view.presentsNativeContextMenu(try item(ofType: type)), type)
    }
    for type in ["sectionHeader", "action", "buttonGroup", "system", "walletGroup"] {
      XCTAssertFalse(view.presentsNativeContextMenu(try item(ofType: type)), type)
    }
  }

  func testReorderAndNestedControlsKeepTheirOwnLongPress() throws {
    guard #available(iOS 16.0, *) else { throw XCTSkip("System context menus require iOS 16") }
    let (window, view) = makeList()
    defer {
      view.dispose()
      window.isHidden = true
    }
    let row: [String: Any] = [
      "type": "identity", "key": "a", "title": "A", "height": 60, "draggable": true,
      "leading": ["kind": "icon", "name": "Circle"], "trailing": [["kind": "drag"]],
      "contextMenu": menu,
    ]
    func snapshot(activation: String, generation: Int) throws -> String {
      let body: [String: Any] = [
        "schemaVersion": 1, "generation": generation, "layout": ["kind": "linear"],
        "capabilities": ["reorderable": true, "reorderActivation": activation], "rows": [row],
      ]
      return String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
    }
    func findHandle(in view: UIView) -> NativeListAccessoryButton? {
      if let button = view as? NativeListAccessoryButton, button.isReorderHandle { return button }
      return view.subviews.lazy.compactMap { findHandle(in: $0) }.first
    }
    let item = try NativeListItem(data: row)
    view.applySnapshotJson(try snapshot(activation: "row", generation: 1))
    XCTAssertFalse(view.presentsNativeContextMenu(item))

    view.applySnapshotJson(try snapshot(activation: "handle", generation: 2))
    XCTAssertTrue(view.presentsNativeContextMenu(item))
    window.layoutIfNeeded()
    view.layoutIfNeeded()
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    collection.layoutIfNeeded()
    let first = IndexPath(item: 0, section: 0)
    let cell = try XCTUnwrap(collection.cellForItem(at: first))
    let handle = try XCTUnwrap(findHandle(in: cell))
    let handlePoint = handle.convert(
      CGPoint(x: handle.bounds.midX, y: handle.bounds.midY), to: collection)
    XCTAssertNil(view.collectionView(
      collection, contextMenuConfigurationForItemsAt: [first], point: handlePoint))
    let titlePoint = cell.convert(CGPoint(x: 80, y: cell.bounds.midY), to: collection)
    XCTAssertNotNil(view.collectionView(
      collection, contextMenuConfigurationForItemsAt: [first], point: titlePoint))
  }

  func testCardsLiftInTheirOwnShapeAndSeeThroughRowsOverTheListBackground() throws {
    guard #available(iOS 16.0, *) else { throw XCTSkip("System context menus require iOS 16") }
    let (window, view) = makeList()
    defer {
      view.dispose()
      window.isHidden = true
    }
    var card = marketRow("card", contextMenu: menu)
    card["style"] = ["container": ["cornerRadius": 10, "backgroundColor": "#00000000"]]
    let body: [String: Any] = [
      "schemaVersion": 1, "generation": 1, "layout": ["kind": "linear", "contentPadding": 16],
      "theme": ["background": "#F0F0F0", "rowBackground": "#FFFFFF"], "rows": [card],
    ]
    view.applySnapshotJson(
      String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self))
    window.layoutIfNeeded()
    view.layoutIfNeeded()
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    collection.layoutIfNeeded()
    let first = IndexPath(item: 0, section: 0)
    let cell = try XCTUnwrap(collection.cellForItem(at: first) as? NativeListRendererCell)
    XCTAssertLessThan(cell.bounds.width, collection.bounds.width)
    XCTAssertEqual(cell.restingCornerRadius, 10)
    let configuration = try XCTUnwrap(
      view.collectionView(collection, contextMenuConfigurationForItemsAt: [first], point: .zero))
    let preview = try XCTUnwrap(
      view.collectionView(collection, contextMenuConfiguration: configuration, highlightPreviewForItemAt: first))
    XCTAssertEqual(preview.parameters.visiblePath?.bounds, cell.bounds)
    XCTAssertEqual(
      preview.parameters.backgroundColor, UIColor(nativeListHex: "#F0F0F0", fallback: .clear))
  }

  func testMenuEntriesEmitTheChosenEnabledActionForTheCurrentRow() throws {
    guard #available(iOS 16.0, *) else { throw XCTSkip("System context menus require iOS 16") }
    let (window, view) = makeList()
    defer {
      view.dispose()
      window.isHidden = true
    }
    var actions: [[String: String]] = []
    view.onRowAction = { payload in
      guard let action = (try? JSONSerialization.jsonObject(with: Data(payload.utf8))) as? [String: Any]
      else { return }
      actions.append(action.compactMapValues { $0 as? String })
    }
    view.applySnapshotJson(try snapshot([marketRow("btc", contextMenu: menu), marketRow("eth")]))
    let menuModel = try XCTUnwrap(
      view.nativeContextMenu(for: try NativeListItem(data: marketRow("btc", contextMenu: menu))))
    let entries = menuModel.children.compactMap { $0 as? UIAction }
    XCTAssertEqual(entries.map(\.title), ["Move to top", "Remove", "Locked"])
    XCTAssertNotNil(entries[0].image)
    XCTAssertTrue(entries[1].attributes.contains(.destructive))
    XCTAssertTrue(entries[2].attributes.contains(.disabled))

    let sender = UIButton()
    sender.sendAction(entries[1])
    sender.sendAction(entries[2])
    XCTAssertEqual(actions, [["rowKey": "btc", "actionKey": "remove"]])

    // An entry chosen after its row lost the menu, or left the list, emits nothing.
    view.applySnapshotJson(try snapshot([marketRow("btc"), marketRow("eth")], generation: 2))
    sender.sendAction(entries[0])
    view.applySnapshotJson(try snapshot([marketRow("eth")], generation: 3))
    sender.sendAction(entries[0])
    XCTAssertEqual(actions.count, 1)
  }

  func testDataUpdatesKeepTheMenuWhileItsRowStillBacksIt() throws {
    guard #available(iOS 16.0, *) else { throw XCTSkip("System context menus require iOS 16") }
    let (window, view) = makeList()
    defer {
      view.dispose()
      window.isHidden = true
    }
    let rows = [marketRow("btc", contextMenu: menu), marketRow("eth", contextMenu: menu)]
    view.applySnapshotJson(try snapshot(rows))
    window.layoutIfNeeded()
    view.layoutIfNeeded()
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    collection.layoutIfNeeded()
    let configuration = try XCTUnwrap(view.collectionView(
      collection, contextMenuConfigurationForItemsAt: [IndexPath(item: 0, section: 0)], point: .zero))
    let items = { (rows: [[String: Any]]) throws -> [NativeListItem] in
      try rows.map { try NativeListItem(data: $0) }
    }

    view.collectionView(collection, willDisplayContextMenu: configuration, animator: nil)
    // A refresh that keeps the row (same or reordered) leaves the menu open.
    XCTAssertTrue(view.nativeContextMenuStaysOpen(in: try items(rows)))
    XCTAssertTrue(view.nativeContextMenuStaysOpen(in: try items(Array(rows.reversed()))))
    var quote = rows[0]
    quote["subtitle"] = "$22.40B"
    XCTAssertTrue(view.nativeContextMenuStaysOpen(in: try items([quote])))
    // A removed row, a row without a menu, or a renderer change closes it.
    XCTAssertFalse(view.nativeContextMenuStaysOpen(in: try items([rows[1]])))
    XCTAssertFalse(view.nativeContextMenuStaysOpen(in: try items([marketRow("btc")])))
    var table = rows[0]
    table["tableColumns"] = [["key": "price", "text": "$1"], ["key": "change", "text": "+1%"]]
    XCTAssertFalse(view.nativeContextMenuStaysOpen(in: try items([table])))

    view.collectionView(collection, willEndContextMenuInteraction: configuration, animator: nil)
    XCTAssertTrue(view.nativeContextMenuStaysOpen(in: []))
  }

  func testConfigurationAndPreviewFollowTheRowCell() throws {
    guard #available(iOS 16.0, *) else { throw XCTSkip("System context menus require iOS 16") }
    let (window, view) = makeList()
    defer {
      view.dispose()
      window.isHidden = true
    }
    view.applySnapshotJson(try snapshot([marketRow("btc", contextMenu: menu), marketRow("eth")]))
    window.layoutIfNeeded()
    view.layoutIfNeeded()
    let collection = try XCTUnwrap(view.subviews.compactMap { $0 as? UICollectionView }.first)
    collection.layoutIfNeeded()
    let first = IndexPath(item: 0, section: 0)
    let second = IndexPath(item: 1, section: 0)

    XCTAssertNil(view.collectionView(collection, contextMenuConfigurationForItemsAt: [second], point: .zero))
    XCTAssertNil(view.collectionView(collection, contextMenuConfigurationForItemsAt: [], point: .zero))
    XCTAssertNil(
      view.collectionView(collection, contextMenuConfigurationForItemsAt: [first, second], point: .zero))
    let configuration = try XCTUnwrap(
      view.collectionView(collection, contextMenuConfigurationForItemsAt: [first], point: .zero))
    XCTAssertEqual(configuration.identifier as? NSString, "btc")

    let cell = try XCTUnwrap(collection.cellForItem(at: first) as? NativeListRendererCell)
    let preview = try XCTUnwrap(
      view.collectionView(collection, contextMenuConfiguration: configuration, highlightPreviewForItemAt: first))
    XCTAssertTrue(preview.view === cell)
    XCTAssertEqual(preview.parameters.visiblePath?.bounds, cell.bounds.insetBy(dx: 8, dy: 0))
    // The lifted card uses the resting fill even when the touch left the row pressed.
    cell.isHighlighted = true
    let pressedPreview = try XCTUnwrap(
      view.collectionView(collection, contextMenuConfiguration: configuration, dismissalPreviewForItemAt: first))
    let resting = UIColor(nativeListHex: "#101010", fallback: .clear)
    XCTAssertEqual(pressedPreview.parameters.backgroundColor, nativeListLiftedColor(resting))
    cell.isHighlighted = false
    // A dark row rises one tone while it is lifted and through updates made meanwhile.
    view.collectionView(collection, willDisplayContextMenu: configuration, animator: nil)
    XCTAssertEqual(cell.contentView.backgroundColor, nativeListLiftedColor(resting))
    XCTAssertNotEqual(nativeListLiftedColor(resting), resting)
    XCTAssertEqual(nativeListLiftedColor(.white), .white)
    cell.applyAppearance()
    XCTAssertEqual(cell.contentView.backgroundColor, nativeListLiftedColor(resting))
    view.collectionView(collection, willEndContextMenuInteraction: configuration, animator: nil)
    XCTAssertEqual(cell.contentView.backgroundColor, resting)
    // A cell bound to another row never stands in for the menu's row.
    XCTAssertNil(
      view.collectionView(collection, contextMenuConfiguration: configuration, highlightPreviewForItemAt: second))
  }
}
