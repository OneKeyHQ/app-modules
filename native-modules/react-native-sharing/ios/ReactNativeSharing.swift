import NitroModules
import UIKit

class ReactNativeSharing: HybridReactNativeSharingSpec {
  override init() {
    super.init()
    OutboundSharing.cleanup()
  }

  func shareAsync(filePath: String, options: SharingOptions) throws -> Promise<Void> {
    return OutboundSharing.share(path: filePath, options: options)
  }

  func isAvailableAsync() throws -> Promise<Bool> {
    return OutboundSharing.isAvailable()
  }
}

internal enum OutboundSharing {
  private static let storage = DispatchQueue(label: "onekey.sharing.storage", qos: .userInitiated)
  // Only accessed on the main queue.
  private static var pendingID: UUID?
  // Only accessed on the storage queue.
  private static var activeDirectory: URL?

  private static func staging() throws -> SharingStaging {
    return SharingStaging(root: try SharingStaging.standardRoot())
  }

  static func cleanup() {
    storage.async { try? staging().cleanupExpired(excluding: activeDirectory) }
  }

  private static func presenter() -> UIViewController? {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive }
      .flatMap { $0.windows }
    return presenter(in: windows)
  }

  static func presenter(in windows: [UIWindow]) -> UIViewController? {
    // Focus can belong to an app-owned overlay window above the normal level.
    let window = windows.first { $0.isKeyWindow && !$0.isHidden && $0.alpha > 0 }
    var controller = window?.rootViewController
    while let presented = controller?.presentedViewController, !presented.isBeingDismissed {
      controller = presented
    }
    guard let controller, controller.viewIfLoaded?.window === window,
          !controller.isBeingDismissed, !controller.isBeingPresented,
          controller.presentedViewController == nil else { return nil }
    return controller
  }

  static func isAvailable() -> Promise<Bool> {
    let promise = Promise<Bool>()
    DispatchQueue.main.async { promise.resolve(withResult: presenter() != nil && pendingID == nil) }
    return promise
  }

  private static func finish(id: UUID, promise: Promise<Void>, error: SharingError? = nil, retain: Bool) {
    guard pendingID == id else { return }
    pendingID = nil
    storage.async {
      if !retain, let directory = activeDirectory { try? staging().discard(directory) }
      activeDirectory = nil
      if let error { promise.reject(withError: error) } else { promise.resolve() }
    }
  }

  static func popoverRect(bounds: CGRect, x: Double?, y: Double?, width: Double?, height: Double?) -> CGRect {
    let center = CGRect(x: bounds.midX, y: bounds.midY, width: 1, height: 1)
    let values = [x ?? bounds.midX, y ?? bounds.midY, width ?? 1, height ?? 1]
    guard values.allSatisfy({ $0.isFinite }), values[2] > 0, values[3] > 0 else { return center }
    let rect = CGRect(x: values[0], y: values[1], width: values[2], height: values[3]).intersection(bounds)
    return rect.isNull || rect.isEmpty ? center : rect
  }

  static func share(path: String, options: SharingOptions) -> Promise<Void> {
    let promise = Promise<Void>()
    DispatchQueue.main.async {
      guard pendingID == nil else { promise.reject(withError: SharingError.inProgress); return }
      guard let owner = presenter() else { promise.reject(withError: SharingError.unavailable); return }
      let id = UUID()
      pendingID = id
      storage.async { [weak owner] in
        do {
          let store = try staging()
          store.cleanupExpired(excluding: activeDirectory)
          guard let source = SharingStaging.sourceURL(path) else { throw SharingError.invalidSource }
          let file = try store.stage(source: source, allowedRoots: SharingStaging.allowedRoots(), mimeType: options.mimeType, uti: options.UTI)
          activeDirectory = file.deletingLastPathComponent()
          DispatchQueue.main.async { [weak owner] in
            guard let owner, presenter() === owner else {
              finish(id: id, promise: promise, error: .unavailable, retain: false)
              return
            }
            let activity = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            activity.title = options.dialogTitle
            if owner.traitCollection.horizontalSizeClass == .regular {
              activity.modalPresentationStyle = .popover
              activity.popoverPresentationController?.sourceView = owner.view
              let anchor = options.anchor
              activity.popoverPresentationController?.sourceRect = popoverRect(
                bounds: owner.view.bounds, x: anchor?.x, y: anchor?.y,
                width: anchor?.width, height: anchor?.height
              )
            }
            activity.completionWithItemsHandler = { _, _, _, error in
              DispatchQueue.main.async {
                finish(id: id, promise: promise, error: error == nil ? nil : .cannotShare, retain: true)
              }
            }
            var didPresent = false
            owner.present(activity, animated: true) {
              didPresent = true
            }
            // Popovers can take multiple main-queue turns to attach to the presenter.
            // A successful presentation or visible sheet must never be rejected here.
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
              guard pendingID == id, !didPresent, activity.viewIfLoaded?.window == nil else { return }
              // UIKit was asked to present; a recipient may already own the staged copy.
              finish(id: id, promise: promise, error: .unavailable, retain: true)
            }
          }
        } catch {
          DispatchQueue.main.async { finish(id: id, promise: promise, error: .cannotShare, retain: false) }
        }
      }
    }
    return promise
  }
}
