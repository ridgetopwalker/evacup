// swift-tools-version: 5.9
// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// EvacUpCore is the native Swift evacuation engine for iOS (and Linux CI tests).
// Per the project architecture decision, iOS runs pure Swift with no embedded JS
// runtime and must pass the exact same shared golden test vectors as packages/core.

import PackageDescription

let package = Package(
    name: "EvacUpCore",
    platforms: [
        .iOS(.v17),
        .macOS(.v14)
    ],
    products: [
        .library(
            name: "EvacUpCore",
            targets: ["EvacUpCore"]
        )
    ],
    dependencies: [
        // swift-crypto mirrors Apple's CryptoKit API on Linux so Ed25519 signature
        // verification and SHA-256 hashing run identically in Linux CI and on iPhone.
        .package(url: "https://github.com/apple/swift-crypto.git", from: "3.0.0")
    ],
    targets: [
        .target(
            name: "EvacUpCore",
            dependencies: [
                .product(name: "Crypto", package: "swift-crypto", condition: .when(platforms: [.linux]))
            ],
            resources: [
                // Bundled read-only copies of the shared rules table, trusted Ed25519
                // public keys, and Lawyer-approved agency source profiles.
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
