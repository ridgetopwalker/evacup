// swift-tools-version: 6.0
// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// EvacUpCore is the native Swift evacuation engine for iOS (and Linux CI tests).
// Per the project architecture decision, iOS runs pure Swift with no embedded JS
// runtime and must pass the exact same shared golden test vectors as packages/core.

import PackageDescription

let package = Package(
    name: "EvacUpCore",
    platforms: [
        .iOS("26.0"),
        .macOS("26.0")
    ],
    products: [
        .library(
            name: "EvacUpCore",
            targets: ["EvacUpCore"]
        )
    ],
    dependencies: [
        // swift-crypto 4 provides ML-DSA-65 on Linux and on Apple platforms whose
        // CryptoKit does not yet expose it. Ed25519 and SHA-256 stay on the same API.
        .package(url: "https://github.com/apple/swift-crypto.git", from: "4.2.0")
    ],
    targets: [
        .target(
            name: "EvacUpCore",
            dependencies: [
                .product(name: "Crypto", package: "swift-crypto")
            ],
            resources: [
                .copy("Resources/rules.v1.json"),
                .copy("Resources/trusted-pack-keys.json"),
                .copy("Resources/source-profiles.json")
            ]
        ),
        .testTarget(
            name: "EvacUpCoreTests",
            dependencies: ["EvacUpCore"],
            resources: [.copy("Fixtures")]
        )
    ]
)
