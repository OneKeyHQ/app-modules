import AVFoundation

protocol QrTorchDevice: AnyObject {
  var position: AVCaptureDevice.Position { get }
  var hasTorch: Bool { get }
  var isTorchAvailable: Bool { get }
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

  static func set(_ enabled: Bool, on device: QrTorchDevice) {
    let mode: AVCaptureDevice.TorchMode = enabled ? .on : .off
    guard device.position == .back, device.hasTorch, device.torchMode != mode,
      device.isTorchModeSupported(mode), !enabled || device.isTorchAvailable,
      (try? device.lockForConfiguration()) != nil
    else { return }
    defer { device.unlockForConfiguration() }
    if !enabled || device.isTorchAvailable { device.torchMode = mode }
  }
}
