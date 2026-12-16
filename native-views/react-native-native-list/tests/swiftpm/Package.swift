// swift-tools-version:5.9
import PackageDescription

// Compile the symlink to the shipping helper, matching other native SwiftPM tests.
// SwiftPM runs the same helpers on Linux without linking the UIKit app host.
let package = Package(
  name: "NativeListScrollAlignment",
  platforms: [.macOS(.v12)],
  targets: [
    .target(name: "NativeListScrollAlignment"),
    .testTarget(
      name: "NativeListScrollAlignmentTests",
      dependencies: ["NativeListScrollAlignment"]
    ),
  ]
)
