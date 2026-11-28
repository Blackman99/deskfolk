// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RuntimeHelper",
  platforms: [.macOS(.v14)],
  products: [
    .executable(name: "real-bot-runtime-helper", targets: ["RuntimeHelper"]),
    .executable(name: "real-bot-pty", targets: ["PtyHelper"]),
    .executable(name: "real-bot-screen", targets: ["ScreenHelper"]),
    .library(name: "RemoteCredentials", type: .dynamic, targets: ["RemoteCredentials"]),
  ],
  targets: [
    .target(name: "RemoteCore"),
    .target(name: "RemoteCredentials", dependencies: ["RemoteCore"]),
    .executableTarget(name: "RuntimeHelper", dependencies: ["RemoteCore"]),
    // No RemoteCore: this one spawns a shell and holds nothing worth protecting.
    .executableTarget(name: "PtyHelper"),
    // No RemoteCore: captures and hardware-encodes the Mac's screen for remote screen video-v1.
    .executableTarget(name: "ScreenHelper"),
    .executableTarget(
      name: "RemoteCoreTests", dependencies: ["RemoteCore"], path: "Tests/RemoteCoreTests"),
  ],
  swiftLanguageModes: [.v5]
)
