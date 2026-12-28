import AVFoundation

protocol QrTorchDevice: AnyObject {
  var position: AVCaptureDevice.Position { get }
  var hasTorch: Bool { get }
  var isTorchAvailable: Bool { get }
  var isTorchActive: Bool { get }
  var torchMode: AVCaptureDevice.TorchMode { get set }
  func isTorchModeSupported(_ mode: AVCaptureDevice.TorchMode) -> Bool
  func lockForConfiguration() throws
  func unlockForConfiguration()
}

extension AVCaptureDevice: QrTorchDevice {}

/// Access only on the scanner's serial session queue.
enum QrTorch {
  static func supports(_ device: QrTorchDevice) -> Bool {
    device.position == .back && device.hasTorch && device.isTorchModeSupported(.on)
  }

  @discardableResult
  static func set(_ enabled: Bool, on device: QrTorchDevice) -> Bool {
    let mode: AVCaptureDevice.TorchMode = enabled ? .on : .off
    if device.torchMode == mode { return true }
    guard device.position == .back, device.hasTorch,
      device.isTorchModeSupported(mode), !enabled || device.isTorchAvailable,
      (try? device.lockForConfiguration()) != nil
    else { return false }
    defer { device.unlockForConfiguration() }
    if !enabled || device.isTorchAvailable { device.torchMode = mode }
    return device.torchMode == mode
  }

  static func shutdown(
    _ device: QrTorchDevice, retries: Int = 2,
    stillRequired: @escaping () -> Bool,
    schedule: @escaping (@escaping () -> Void) -> Void,
    report: @escaping (Bool) -> Void
  ) {
    let accepted = set(false, on: device)
    let active = device.isTorchActive
    report(active)
    guard retries > 0, !accepted || active else { return }
    schedule {
      guard stillRequired() else { return }
      shutdown(device, retries: retries - 1, stillRequired: stillRequired, schedule: schedule, report: report)
    }
  }
}
