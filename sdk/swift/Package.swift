// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "EmperorDB",
    products: [.library(name: "EmperorDB", targets: ["EmperorDB"])],
    targets: [
        .systemLibrary(name: "CEmperorDB"),
        .target(name: "EmperorDB", dependencies: ["CEmperorDB"]),
        .executableTarget(name: "Check", dependencies: ["EmperorDB"])
    ]
)
