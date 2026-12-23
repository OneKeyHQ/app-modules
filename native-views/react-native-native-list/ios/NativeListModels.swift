import Foundation
import CoreFoundation
import UIKit

// Template type alone partitions reuse; data keys and styles never select a renderer.
enum NativeListRendererKey: String, CaseIterable {
  case message, rail, mediaTile, action, buttonGroup, system, activity, dataRow, metricCard, market, identity, sectionHeader, walletGroup
  /// Not a template: legacy accepted any non-empty type and drew an empty row with the
  /// shared chrome. Unknown types keep that placeholder instead of failing the snapshot.
  case boundedTable = "__nativeListBoundedTable"
  case unsupported = "__nativeListUnsupported"
}

struct NativeListItem {
  let key: String
  let type: String
  let sectionKey: String?
  let revision: Int
  let data: [String: Any]
  let content: String

  let rendererKey: NativeListRendererKey

  var styledHeight: CGFloat? {
    (data.dictionary("style")?.dictionary("container")?["height"] as? Double).map { CGFloat($0) }
  }

  /// Selector presentations use their explicit-height geometry when either
  /// `style.container.height` or `row.height` is set (Web `hasExplicitRowHeight`).
  var hasExplicitHeight: Bool {
    data.dictionary("style")?.dictionary("container")?["height"] != nil || data["height"] != nil
  }

  var isSelectable: Bool {
    let disabled = data["disabled"] as? Bool ?? false
    return !disabled && Self.selectableTypes.contains(type)
  }

  var isRowPressEnabled: Bool {
    type != "buttonGroup" && !data.bool("disabled") &&
      !data.bool("pressDisabled") &&
      (type != "system" || data.string("variant") == "retry")
  }

  /// Content rows can present a native `contextMenu`; headers, actions, buttons, system rows
  /// and composite wallet groups cannot.
  var supportsContextMenu: Bool {
    isRowPressEnabled && (type == "market" || Self.selectableTypes.contains(type))
  }

  var isReorderable: Bool {
    guard !data.bool("disabled") else { return false }
    if type == "rail", data.bool("draggable") { return true }
    if type == "identity", data.bool("draggable") { return true }
    if type == "walletGroup", data.bool("draggable") { return true }
    return data.dictionaries("trailing").contains { $0.string("kind") == "drag" }
  }

  init(data: [String: Any]) throws {
    guard let key = data["key"] as? String, !key.isEmpty,
          let type = data["type"] as? String, !type.isEmpty else {
      throw NativeListModelError.invalidRow
    }
    let rendererKey = NativeListRendererKey(rawValue: type)
      .flatMap { $0 == .unsupported || $0 == .boundedTable ? nil : $0 } ?? .unsupported
    if rendererKey == .unsupported { Self.logUnsupported(type) }
    self.key = key
    self.type = type
    self.rendererKey = (type == "market" || type == "dataRow") && data["tableColumns"] is [[String: Any]]
      ? .boundedTable : rendererKey
    self.sectionKey = data["sectionKey"] as? String
    self.revision = data["revision"] as? Int ?? 0
    self.data = data
    let jsonData = try JSONSerialization.data(withJSONObject: data, options: [.sortedKeys])
    self.content = String(data: jsonData, encoding: .utf8) ?? ""
  }

  private static var loggedUnsupportedTypes = Set<String>()
  private static func logUnsupported(_ type: String) {
    guard loggedUnsupportedTypes.insert(type).inserted else { return }
    NSLog("[NativeList] Unsupported row type '%@' rendered as an empty placeholder row", type)
  }

  private static let selectableTypes: Set<String> = [
    "identity", "rail", "activity", "message", "dataRow", "mediaTile", "metricCard",
  ]
}

struct NativeListConfig {
  struct StructuralTransition {
    let id: String
    let duration: TimeInterval
    let anchorKey: String?
  }
  struct Disclosure {
    let expanded: Bool
    let expandedTrailingInset: CGFloat
  }
  let generation: Int
  /// Set by the React wrapper for each snapshot it hands over; see `NativeListPatchSequencer`.
  let sequence: Int?
  let structuralTransition: StructuralTransition?
  let disclosure: Disclosure?
  let layout: String
  let orientation: String
  let gridColumns: Int
  let stickyHeaders: Bool
  let contentPadding: CGFloat
  let contentPaddingHorizontal: CGFloat
  let contentPaddingTop: CGFloat
  let contentPaddingBottom: CGFloat
  let itemSpacing: CGFloat
  let selectionMode: String
  let rowPressToggles: Bool
  var selectedKeys: Set<String>
  let reorderable: Bool
  /// `handle` starts a reorder only from a long press on a trailing `drag` accessory.
  let reorderFromHandleOnly: Bool
  let pullToRefresh: Bool
  let refreshTriggerDistance: CGFloat?
  var refreshing: Bool
  let loadMore: Bool
  let endReachedThreshold: Double
  let sectionIndexEnabled: Bool
  let sectionIndexHapticsEnabled: Bool
  let sectionIndexCenteredInWindow: Bool
  let theme: [String: Any]?
  let listStyle: [String: Any]?
  let fixedFooter: NativeListItem?
  var items: [NativeListItem]

  static func parse(json: String) throws -> NativeListConfig {
    guard let bytes = json.data(using: .utf8),
          let root = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
          root["schemaVersion"] as? Int == 1,
          let generation = root["generation"] as? Int,
          let layoutData = root["layout"] as? [String: Any],
          let layout = layoutData["kind"] as? String,
          let rowData = root["rows"] as? [[String: Any]] else {
      throw NativeListModelError.invalidSnapshot
    }

    var items = try rowData.map(NativeListItem.init)
    let keys = Set(items.map(\.key))
    guard keys.count == items.count else { throw NativeListModelError.duplicateKey }
    if items.isEmpty, let emptyData = root["emptyState"] as? [String: Any] {
      items = [try NativeListItem(data: emptyData)]
    }

    let selection = root["selection"] as? [String: Any]
    let selectedKeys = Set(selection?["selectedKeys"] as? [String] ?? [])
    guard selectedKeys.isSubset(of: keys) else { throw NativeListModelError.unknownSelectionKey }
    let capabilities = root["capabilities"] as? [String: Any]
    let reorderActivation = capabilities?["reorderActivation"]
    if let reorderActivation, !["row", "handle"].contains(reorderActivation as? String ?? "") {
      throw NativeListModelError.invalidSnapshot
    }
    let sectionIndex = capabilities?["sectionIndex"] as? [String: Any]
    let footer = try (root["fixedFooter"] as? [String: Any]).map(NativeListItem.init)
    let transition = root["structuralTransition"] as? [String: Any]
    let structuralTransition = (transition?["id"] as? String).map { id in
      StructuralTransition(
        id: id,
        duration: min(2, max(0, (transition?["durationMs"] as? Double ?? 220) / 1000)),
        anchorKey: transition?["anchorKey"] as? String)
    }
    let disclosure: Disclosure?
    if let value = root["disclosure"] {
      guard let data = value as? [String: Any],
            let expandedNumber = data["expanded"] as? NSNumber,
            CFGetTypeID(expandedNumber) == CFBooleanGetTypeID() else {
        throw NativeListModelError.invalidSnapshot
      }
      let insetNumber = data["expandedTrailingInset"] as? NSNumber
      guard data["expandedTrailingInset"] == nil || insetNumber != nil,
            insetNumber.map({ CFGetTypeID($0) != CFBooleanGetTypeID() }) ?? true else {
        throw NativeListModelError.invalidSnapshot
      }
      let inset = insetNumber?.doubleValue ?? 0
      guard inset.isFinite, inset >= 0 else { throw NativeListModelError.invalidSnapshot }
      disclosure = Disclosure(expanded: expandedNumber.boolValue,
        expandedTrailingInset: CGFloat(inset))
    } else {
      disclosure = nil
    }

    let contentPadding = max(0, CGFloat(layoutData.double("contentPadding")))
    let contentPaddingHorizontal = layoutData["contentPaddingHorizontal"] == nil
      ? contentPadding
      : max(0, CGFloat(layoutData.double("contentPaddingHorizontal")))
    let contentPaddingTop = layoutData["contentPaddingTop"] == nil
      ? contentPadding
      : max(0, CGFloat(layoutData.double("contentPaddingTop")))
    let contentPaddingBottom = layoutData["contentPaddingBottom"] == nil
      ? contentPadding
      : max(0, CGFloat(layoutData.double("contentPaddingBottom")))

    return NativeListConfig(
      generation: generation,
      sequence: root["sequence"] as? Int,
      structuralTransition: structuralTransition,
      disclosure: disclosure,
      layout: layout,
      orientation: layoutData["orientation"] as? String ?? "vertical",
      gridColumns: min(7, max(1, layoutData["gridColumns"] as? Int ?? 1)),
      stickyHeaders: layoutData["stickyHeaders"] as? Bool ?? false,
      contentPadding: contentPadding,
      contentPaddingHorizontal: contentPaddingHorizontal,
      contentPaddingTop: contentPaddingTop,
      contentPaddingBottom: contentPaddingBottom,
      itemSpacing: max(0, layoutData["itemSpacing"] as? CGFloat ?? 0),
      selectionMode: selection?["mode"] as? String ?? "none",
      rowPressToggles: selection?["rowPressToggles"] as? Bool ?? false,
      selectedKeys: selectedKeys,
      reorderable: capabilities?["reorderable"] as? Bool ?? false,
      reorderFromHandleOnly: reorderActivation as? String == "handle",
      pullToRefresh: capabilities?["pullToRefresh"] as? Bool ?? false,
      refreshTriggerDistance: (capabilities?["refreshTriggerDistance"] as? Double)
        .flatMap { $0.isFinite && $0 > 0 ? CGFloat($0) : nil },
      refreshing: capabilities?["refreshing"] as? Bool ?? false,
      loadMore: capabilities?["loadMore"] as? Bool ?? false,
      endReachedThreshold: capabilities?["endReachedThreshold"] as? Double ?? 0.2,
      sectionIndexEnabled: sectionIndex?["enabled"] as? Bool ?? false,
      sectionIndexHapticsEnabled: sectionIndex?["hapticsEnabled"] as? Bool ?? true,
      sectionIndexCenteredInWindow: sectionIndex?["centeredInWindow"] as? Bool ?? false,
      theme: root["theme"] as? [String: Any],
      listStyle: root["listStyle"] as? [String: Any],
      fixedFooter: footer,
      items: items
    )
  }
}

enum NativeListModelError: Error {
  case invalidSnapshot
  case invalidRow
  case duplicateKey
  case unknownSelectionKey
}

struct NativeSelectionTarget {
  let scope: String
  let key: String?
}

extension Dictionary where Key == String, Value == Any {
  func string(_ key: String, default fallback: String = "") -> String {
    self[key] as? String ?? fallback
  }

  func bool(_ key: String, default fallback: Bool = false) -> Bool {
    self[key] as? Bool ?? fallback
  }

  func int(_ key: String, default fallback: Int = 0) -> Int {
    if let value = self[key] as? Int { return value }
    if let value = self[key] as? NSNumber { return value.intValue }
    return fallback
  }

  func double(_ key: String, default fallback: Double = 0) -> Double {
    if let value = self[key] as? Double { return value }
    if let value = self[key] as? NSNumber { return value.doubleValue }
    return fallback
  }

  func dictionary(_ key: String) -> [String: Any]? {
    self[key] as? [String: Any]
  }

  func dictionaries(_ key: String) -> [[String: Any]] {
    self[key] as? [[String: Any]] ?? []
  }
}

extension UIColor {
  convenience init(nativeListHex value: String, fallback: UIColor) {
    let value = value.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    var hex: UInt64 = 0
    guard Scanner(string: value).scanHexInt64(&hex) else {
      self.init(cgColor: fallback.cgColor)
      return
    }
    let red: CGFloat
    let green: CGFloat
    let blue: CGFloat
    let alpha: CGFloat
    switch value.count {
    case 8:
      red = CGFloat((hex >> 24) & 0xff) / 255
      green = CGFloat((hex >> 16) & 0xff) / 255
      blue = CGFloat((hex >> 8) & 0xff) / 255
      alpha = CGFloat(hex & 0xff) / 255
    case 6:
      red = CGFloat((hex >> 16) & 0xff) / 255
      green = CGFloat((hex >> 8) & 0xff) / 255
      blue = CGFloat(hex & 0xff) / 255
      alpha = 1
    default:
      self.init(cgColor: fallback.cgColor)
      return
    }
    self.init(red: red, green: green, blue: blue, alpha: alpha)
  }
}

func nativeListColor(
  _ theme: [String: Any]?,
  _ key: String,
  _ fallback: String
) -> UIColor {
  UIColor(
    nativeListHex: theme?[key] as? String ?? fallback,
    fallback: UIColor(nativeListHex: fallback, fallback: .black)
  )
}
