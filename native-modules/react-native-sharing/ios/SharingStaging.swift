import Foundation
import UniformTypeIdentifiers

internal enum SharingError: LocalizedError {
  case unavailable, invalidSource, inProgress, cannotStage, cannotShare

  var errorDescription: String? {
    switch self {
    case .unavailable: return "Sharing unavailable"
    case .invalidSource: return "Unable to read local file"
    case .inProgress: return "Sharing in progress"
    case .cannotStage: return "Unable to stage share file"
    case .cannotShare: return "Unable to share file"
    }
  }
}

internal struct SharingStaging {
  static let directoryName = "onekey-sharing"
  static let retention: TimeInterval = 24 * 60 * 60
  let root: URL
  let now: () -> Date
  private let manager = FileManager.default

  init(root: URL, now: @escaping () -> Date = Date.init) {
    self.root = root.standardizedFileURL
    self.now = now
  }

  static func sourceURL(_ path: String) -> URL? {
    if path.hasPrefix("/") { return URL(fileURLWithPath: path) }
    guard path.hasPrefix("file://"), let url = URL(string: path), url.isFileURL,
          url.query == nil, url.fragment == nil, url.path.hasPrefix("/"),
          url.host == nil || url.host == "" || url.host == "localhost" else { return nil }
    return URL(fileURLWithPath: url.path)
  }

  static func standardRoot() throws -> URL {
    guard let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
      throw SharingError.cannotStage
    }
    return cache.resolvingSymlinksInPath().appendingPathComponent(directoryName, isDirectory: true)
  }

  static func allowedRoots() -> [URL] {
    let manager = FileManager.default
    return [.documentDirectory, .cachesDirectory, .applicationSupportDirectory].flatMap {
      manager.urls(for: $0, in: .userDomainMask)
    } + [URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)]
  }

  private var safeRoot: Bool { root.resolvingSymlinksInPath().standardizedFileURL.path == root.path }

  private func isOwnedDirectory(_ directory: URL) -> Bool {
    guard directory.deletingLastPathComponent().path == root.path,
          let uuid = UUID(uuidString: directory.lastPathComponent),
          uuid.uuidString == directory.lastPathComponent,
          directory.resolvingSymlinksInPath().standardizedFileURL.path == directory.path,
          let values = try? directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]) else {
      return false
    }
    return values.isDirectory == true && values.isSymbolicLink != true
  }

  func cleanupExpired(excluding activeDirectory: URL? = nil) {
    guard safeRoot, let directories = try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { return }
    let expirationTime = now().addingTimeInterval(-Self.retention)
    for directory in directories where isOwnedDirectory(directory) && directory.path != activeDirectory?.path {
      if let date = try? directory.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
         date <= expirationTime {
        discard(directory)
      }
    }
  }

  func discard(_ directory: URL) {
    guard safeRoot, isOwnedDirectory(directory), let items = try? manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return }
    // Never recurse into arbitrary child directories or follow links during cleanup.
    for item in items {
      guard let values = try? item.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey]) else { continue }
      if values.isDirectory != true || values.isSymbolicLink == true { try? manager.removeItem(at: item) }
    }
    if (try? manager.contentsOfDirectory(atPath: directory.path).isEmpty) == true {
      try? manager.removeItem(at: directory)
    }
  }

  static func stagedName(source: URL, mimeType: String?, uti: String?) -> String {
    let preferredExtension = uti.flatMap { UTType($0)?.preferredFilenameExtension }
      ?? mimeType.flatMap { UTType(mimeType: $0)?.preferredFilenameExtension }
    let name = source.lastPathComponent
    guard let preferredExtension, source.pathExtension.caseInsensitiveCompare(preferredExtension) != .orderedSame else {
      return name
    }
    return name + "." + preferredExtension
  }

  func stage(source: URL, allowedRoots: [URL], mimeType: String?, uti: String?) throws -> URL {
    let file = source.resolvingSymlinksInPath().standardizedFileURL
    guard allowedRoots.contains(where: { file.path.hasPrefix($0.resolvingSymlinksInPath().standardizedFileURL.path + "/") }),
          (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
          manager.isReadableFile(atPath: file.path) else { throw SharingError.invalidSource }
    guard safeRoot else { throw SharingError.cannotStage }
    try manager.createDirectory(at: root, withIntermediateDirectories: true)
    let directory = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try manager.createDirectory(at: directory, withIntermediateDirectories: false)
    let staged = directory.appendingPathComponent(Self.stagedName(source: source, mimeType: mimeType, uti: uti))
    do {
      // Preserve the original file's data protection rather than using the cache directory's default.
      let attributes = try manager.attributesOfItem(atPath: file.path)
      if let protection = attributes[.protectionKey] {
        try manager.setAttributes([.protectionKey: protection], ofItemAtPath: directory.path)
      }
      try manager.copyItem(at: file, to: staged)
      if let protection = attributes[.protectionKey] {
        try manager.setAttributes([.protectionKey: protection], ofItemAtPath: staged.path)
      }
      try manager.setAttributes([.modificationDate: now()], ofItemAtPath: directory.path)
      return staged
    } catch {
      discard(directory)
      throw SharingError.cannotStage
    }
  }
}
