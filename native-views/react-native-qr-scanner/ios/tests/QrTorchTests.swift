import AVFoundation
import XCTest

@testable import QrScanner

final class QrTorchTests: XCTestCase {
  private final class Device: QrTorchDevice {
    var position = AVCaptureDevice.Position.back
    var hasTorch = true
    var isTorchAvailable = true
    var isTorchActive: Bool { torchMode == .on }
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

  func testShutdownReportsActualActivityUntilTheLockIsAvailable() {
    let device = Device()
    device.torchMode = .on
    device.failLock = true
    var reports: [Bool] = []
    var retries: [() -> Void] = []
    QrTorch.shutdown(device, stillRequired: { true }, schedule: { retries.append($0) }) {
      reports.append($0)
    }
    XCTAssertEqual(reports, [true])
    device.failLock = false
    retries.first?()
    XCTAssertEqual(reports, [true, false])
    XCTAssertEqual(retries.count, 1)
    XCTAssertEqual(device.torchMode, .off)
  }

  func testShutdownIsBoundedAndCannotDisableAResumedCapture() {
    for resumed in [false, true] {
      let device = Device()
      device.torchMode = .on
      device.failLock = true
      var retries: [() -> Void] = []
      var current = true
      QrTorch.shutdown(device, stillRequired: { current }, schedule: { retries.append($0) }) {
        XCTAssertTrue($0)
      }
      if resumed {
        current = false
        device.failLock = false
      }
      for index in 0..<3 where index < retries.count { retries[index]() }
      XCTAssertEqual(retries.count, resumed ? 1 : 2)
      XCTAssertEqual(device.torchMode, .on)
    }
  }
}
