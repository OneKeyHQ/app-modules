import Foundation
import UIKit
import XCTest
@testable import ReactNativeSharing

final class SharingStagingTests: XCTestCase {
  func testFileURIAndTypeExtensions() throws {
    let url = try XCTUnwrap(SharingStaging.sourceURL("file:///tmp/test%20file.zip"))
    XCTAssertEqual(url.path, "/tmp/test file.zip")
    XCTAssertNil(SharingStaging.sourceURL("https://example.org/file"))
    XCTAssertNil(SharingStaging.sourceURL("file://otherhost/tmp/file"))
    XCTAssertEqual(SharingStaging.stagedName(source: url, mimeType: "image/png", uti: "public.zip-archive"), "test file.zip")
    let other = URL(fileURLWithPath: "/tmp/data.bin")
    XCTAssertEqual(SharingStaging.stagedName(source: other, mimeType: "image/png", uti: "public.comma-separated-values-text"), "data.bin.csv")
    XCTAssertEqual(SharingStaging.stagedName(source: other, mimeType: "application/json", uti: nil), "data.bin.json")
    XCTAssertEqual(SharingStaging.stagedName(source: other, mimeType: "image/png", uti: nil), "data.bin.png")
  }

  @MainActor
  func testFocusedOverlayWindowProvidesPresenter() {
    let frame = CGRect(x: 0, y: 0, width: 320, height: 480)
    let appWindow = TestSharingWindow(frame: frame)
    let overlayWindow = TestSharingWindow(frame: frame)
    let appRoot = UIViewController()
    let overlayRoot = UIViewController()
    appWindow.rootViewController = appRoot
    overlayWindow.rootViewController = overlayRoot
    overlayWindow.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.normal.rawValue + 10)
    appWindow.isHidden = false
    overlayWindow.isHidden = false
    defer {
      appWindow.isHidden = true
      overlayWindow.isHidden = true
    }

    // Focus ownership changes without the app's normal-level window closing.
    appWindow.simulatedKey = true
    XCTAssertTrue(OutboundSharing.presenter(in: [appWindow, overlayWindow]) === appRoot)
    appWindow.simulatedKey = false
    overlayWindow.simulatedKey = true
    XCTAssertTrue(OutboundSharing.presenter(in: [appWindow, overlayWindow]) === overlayRoot)

    overlayWindow.isHidden = true
    XCTAssertNil(OutboundSharing.presenter(in: [appWindow, overlayWindow]))
    overlayWindow.isHidden = false
    overlayWindow.alpha = 0
    XCTAssertNil(OutboundSharing.presenter(in: [appWindow, overlayWindow]))
  }

  func testPopoverAnchorDefaultsAndClampsToPresenterBounds() {
    let bounds = CGRect(x: 0, y: 0, width: 100, height: 200)
    XCTAssertEqual(OutboundSharing.popoverRect(bounds: bounds, x: nil, y: nil, width: nil, height: nil),
                   CGRect(x: 50, y: 100, width: 1, height: 1))
    XCTAssertEqual(OutboundSharing.popoverRect(bounds: bounds, x: 90, y: 190, width: 30, height: 30),
                   CGRect(x: 90, y: 190, width: 10, height: 10))
    XCTAssertEqual(OutboundSharing.popoverRect(bounds: bounds, x: 15, y: 25, width: -2, height: 3),
                   CGRect(x: 50, y: 100, width: 1, height: 1))
  }

  func testCopyRetainsProtectionAndExpiresExceptActiveItem() throws {
    let manager = FileManager.default
    let folder = manager.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
    defer { try? manager.removeItem(at: folder) }
    let sourceRoot = folder.appendingPathComponent("files")
    try manager.createDirectory(at: sourceRoot, withIntermediateDirectories: true)
    let source = sourceRoot.appendingPathComponent("sample.zip")
    try Data("synthetic".utf8).write(to: source, options: .completeFileProtection)
    let cache = folder.appendingPathComponent("cache", isDirectory: true)
    var now = Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down))
    let store = SharingStaging(root: cache) { now }
    let first = try store.stage(source: source, allowedRoots: [sourceRoot], mimeType: "application/zip", uti: "public.zip-archive")
    let second = try store.stage(source: source, allowedRoots: [sourceRoot], mimeType: nil, uti: nil)
    XCTAssertNotEqual(first, second)
    if let originalProtection = try manager.attributesOfItem(atPath: source.path)[.protectionKey] {
      let stagedProtection = try manager.attributesOfItem(atPath: first.path)[.protectionKey]
      XCTAssertEqual(stagedProtection.map { String(describing: $0) }, String(describing: originalProtection))
    }
    try manager.removeItem(at: source)
    XCTAssertEqual(try String(contentsOf: first, encoding: .utf8), "synthetic")
    now.addTimeInterval(SharingStaging.retention - 1)
    store.cleanupExpired()
    XCTAssertTrue(manager.fileExists(atPath: first.path))
    now.addTimeInterval(1)
    store.cleanupExpired(excluding: first.deletingLastPathComponent())
    XCTAssertTrue(manager.fileExists(atPath: first.path))
    XCTAssertFalse(manager.fileExists(atPath: second.path))
    store.cleanupExpired()
    XCTAssertFalse(manager.fileExists(atPath: first.path))
  }

  func testInRootSymlinkPreservesCallerBasenameAndCopiesTarget() throws {
    let manager = FileManager.default
    let folder = manager.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
    defer { try? manager.removeItem(at: folder) }
    let sourceRoot = folder.appendingPathComponent("source")
    try manager.createDirectory(at: sourceRoot, withIntermediateDirectories: true)
    let target = sourceRoot.appendingPathComponent("blob-123")
    try Data("synthetic".utf8).write(to: target)
    let link = sourceRoot.appendingPathComponent("backup.zip")
    try manager.createSymbolicLink(at: link, withDestinationURL: target)
    let store = SharingStaging(root: folder.appendingPathComponent("cache"))

    let staged = try store.stage(source: link, allowedRoots: [sourceRoot], mimeType: nil, uti: nil)
    XCTAssertEqual(staged.lastPathComponent, "backup.zip")
    XCTAssertEqual(try String(contentsOf: staged, encoding: .utf8), "synthetic")
    XCTAssertEqual(try staged.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink, false)

    let typed = try store.stage(source: link, allowedRoots: [sourceRoot], mimeType: "application/zip", uti: "public.comma-separated-values-text")
    XCTAssertEqual(typed.lastPathComponent, "backup.zip.csv")
    XCTAssertEqual(try link.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink, true)
    XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "synthetic")
  }

  func testRejectsOutsideFileAndSymlinkEscape() throws {
    let manager = FileManager.default
    let folder = manager.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
    defer { try? manager.removeItem(at: folder) }
    let sourceRoot = folder.appendingPathComponent("source")
    try manager.createDirectory(at: sourceRoot, withIntermediateDirectories: true)
    let outside = folder.appendingPathComponent("outside.zip")
    try Data("synthetic".utf8).write(to: outside)
    let link = sourceRoot.appendingPathComponent("link.zip")
    try manager.createSymbolicLink(at: link, withDestinationURL: outside)
    let store = SharingStaging(root: folder.appendingPathComponent("cache"))
    for source in [outside, link, sourceRoot] {
      XCTAssertThrowsError(try store.stage(source: source, allowedRoots: [sourceRoot], mimeType: nil, uti: nil))
    }
    XCTAssertTrue(manager.fileExists(atPath: outside.path))
  }
}

private final class TestSharingWindow: UIWindow {
  var simulatedKey = false
  override var isKeyWindow: Bool { simulatedKey }
}
