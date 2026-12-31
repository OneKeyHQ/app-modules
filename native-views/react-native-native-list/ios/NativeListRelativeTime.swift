import UIKit

struct NativeListRelativeTime {
  let timestamp: Int64
  let field: String
  let units: [String]

  init?(column: [String: Any]) {
    guard let descriptor = column.dictionary("relativeTime"),
      let ms = descriptor["timestampMs"] as? NSNumber, CFGetTypeID(ms) != CFBooleanGetTypeID(),
      abs(ms.doubleValue) <= 8.64e15, ms.doubleValue.rounded() == ms.doubleValue,
      let units = descriptor["units"] as? [String], units.count == 6,
      units.allSatisfy({ (1...32).contains($0.utf16.count) }) else { return nil }
    switch descriptor.string("line") {
    case "primary": field = "text"
    case "secondary": field = "secondaryText"
    default: return nil
    }
    guard !column.string(field).isEmpty, column.dictionaries("\(field)Segments").isEmpty else { return nil }
    self.timestamp = ms.int64Value
    self.units = units
  }

  func text(at now: Int64, zone: TimeZone = .current) -> String {
    let milliseconds = abs(now - timestamp)
    let seconds = milliseconds / 1000
    if seconds < 60 { return "\(seconds)\(units[0])" }
    if seconds < 3600 { return "\(seconds / 60)\(units[1])" }
    if seconds < 86400 { return "\(seconds / 3600)\(units[2])" }
    // Calendar days use the two local offsets, including DST transitions.
    func local(_ ms: Int64) -> Int64 {
      let date = Date(timeIntervalSince1970: Double(ms) / 1000)
      return ms + Int64(zone.secondsFromGMT(for: date)) * 1000
    }
    let days = abs(local(now) - local(timestamp)) / 86_400_000
    if days < 30 { return "\(days)\(units[3])" }
    if days < 360 { return "\(days / 30)\(units[4])" }
    return "\(max(1, days / 365))\(units[5])"
  }
}

/// Main-thread only. Cells subscribe only for their displayed binding.
@MainActor
final class NativeListRelativeClock: NSObject {
  static let shared = NativeListRelativeClock()
  private let cells = NSHashTable<NativeListBoundedTableCell>.weakObjects()
  private var timer: Timer?
  var running: Bool { timer != nil }

  override private init() {
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(stop),
      name: UIApplication.willResignActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(start),
      name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  func setDisplayed(_ cell: NativeListBoundedTableCell, _ displayed: Bool) {
    if displayed {
      cells.add(cell)
      if running { cell.updateRelativeTime(at: Self.now) }
      else if UIApplication.shared.applicationState == .active { start() }
    } else {
      cells.remove(cell)
      if cells.count == 0 { stop() }
    }
  }

  static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

  @objc private func start() {
    guard timer == nil, cells.count > 0 else { return }
    let timer = Timer(timeInterval: 1, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
    self.timer = timer
    RunLoop.main.add(timer, forMode: .common)
    tick()
  }

  @objc private func stop() {
    timer?.invalidate()
    timer = nil
  }

  @objc private func tick() {
    let now = Self.now
    let displayed = cells.allObjects
    if displayed.isEmpty { stop() }
    for cell in displayed { cell.updateRelativeTime(at: now) }
  }
}
