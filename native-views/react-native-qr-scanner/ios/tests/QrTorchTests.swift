import AVFoundation
import XCTest

@testable import QrScanner

final class QrTorchTests: XCTestCase {
  private final class Device: QrTorchDevice {
    var position = AVCaptureDevice.Position.back
    var hasTorch = true
    var isTorchAvailable = true
    var torchMode = AVCaptureDevice.TorchMode.off
    var failLock = false
    var locked = false
    func isTorchModeSupported(_ mode: AVCaptureDevice.TorchMode) -> Bool { hasTorch }
    func lockForConfiguration() throws {
      if failLock { throw NSError(domain: "QrTorchTests", code: 1) }
      locked = true
    }
    func unlockForConfiguration() { locked = false }
  }

  func testTurnsOffEvenWhenAvailabilityChanges() {
    let device = Device()
    QrTorch.set(true, on: device)
    XCTAssertEqual(device.torchMode, .on)
    XCTAssertFalse(device.locked)
    device.isTorchAvailable = false
    QrTorch.set(false, on: device)
    XCTAssertEqual(device.torchMode, .off)
    XCTAssertFalse(device.locked)
    QrTorch.set(true, on: device)
    XCTAssertEqual(device.torchMode, .off)
  }

  func testFrontMissingTorchAndFailedLockKeepTorchOff() {
    let device = Device()
    device.position = .front
    XCTAssertFalse(QrTorch.supports(device))
    QrTorch.set(true, on: device)
    XCTAssertEqual(device.torchMode, .off)
    device.position = .back
    device.hasTorch = false
    XCTAssertFalse(QrTorch.supports(device))
    QrTorch.set(true, on: device)
    XCTAssertEqual(device.torchMode, .off)
    device.hasTorch = true
    device.failLock = true
    QrTorch.set(true, on: device)
    XCTAssertEqual(device.torchMode, .off)
  }
}
