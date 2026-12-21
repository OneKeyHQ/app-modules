// swift-tools-version: 5.9
import PackageDescription

#if os(Linux)
let digestTargets: [Target] = [
    .systemLibrary(name: "COpenSSL", pkgConfig: "libcrypto", providers: [.apt(["libssl-dev"])]),
]
let digestDependencies: [Target.Dependency] = ["COpenSSL"]
#else
let digestTargets: [Target] = []
let digestDependencies: [Target.Dependency] = []
#endif

let package = Package(
    name: "BundleStorageSchemaPolicy",
    platforms: [.macOS(.v12)],
    targets: [
        .target(
            name: "BundleStorageSchemaPolicy",
            path: "ios",
            exclude: [
                "ReactNativeBundleUpdate.swift", "BundleDiffReconstruction.swift", "BundleBsPatch.swift", "BundleVerificationRun.swift",
                "BundleDiffZipExtractor.h", "BundleDiffZipExtractor.mm", "tests",
            ],
            sources: ["BundleStorageSchemaPolicy.swift"]
        ),
        .target(
            name: "BundleDiffReconstruction",
            dependencies: digestDependencies,
            path: "ios",
            exclude: [
                "ReactNativeBundleUpdate.swift", "BundleStorageSchemaPolicy.swift",
                "BundleDiffZipExtractor.h", "BundleDiffZipExtractor.mm", "tests",
            ],
            sources: ["BundleBsPatch.swift", "BundleDiffReconstruction.swift", "BundleVerificationRun.swift"],
            linkerSettings: [.linkedLibrary("z")]
        ),
        .testTarget(
            name: "BundleStorageSchemaPolicyTests",
            dependencies: ["BundleStorageSchemaPolicy", "BundleDiffReconstruction"],
            path: "tests/swift"
        ),
    ] + digestTargets
)
