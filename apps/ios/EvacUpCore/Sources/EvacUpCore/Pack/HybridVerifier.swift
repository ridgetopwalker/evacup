// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Hybrid Ed25519 + ML-DSA-65 verification. A key is valid only when every
// algorithm listed for it verifies. Missing ML-DSA support fails closed.

import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

public struct TrustedAlgorithmKey: Equatable, Sendable, Codable {
    public let alg: String
    public let publicKey: String
}

public struct TrustedHybridKey: Equatable, Sendable, Codable {
    public let keyId: String
    public let keys: [TrustedAlgorithmKey]
}

public protocol MlDsa65Verifying: Sendable {
    func verify(publicKey: Data, payload: Data, signature: Data) -> Bool
}

/// Fail-closed default used when the OS has no ML-DSA verifier.
public struct UnavailableMlDsa65Verifier: MlDsa65Verifying {
    public init() {}
    public func verify(publicKey: Data, payload: Data, signature: Data) -> Bool { false }
}

public struct HybridPackVerifier: Sendable {
    private let keys: [String: TrustedHybridKey]
    private let mlDsa: MlDsa65Verifying

    public init(trustedKeys: [TrustedHybridKey], mlDsa: MlDsa65Verifying = UnavailableMlDsa65Verifier()) {
        self.keys = Dictionary(uniqueKeysWithValues: trustedKeys.map { ($0.keyId, $0) })
        self.mlDsa = mlDsa
    }

    public func verify(payload: Data, manifest: PackManifest) -> Bool {
        guard let signatures = manifest.signatures, !signatures.isEmpty else { return false }
        let grouped = Dictionary(grouping: signatures, by: \.keyId)
        var anyValid = false
        for (keyId, group) in grouped {
            guard let trusted = keys[keyId], !trusted.keys.isEmpty else { continue }
            var allPassed = true
            for algorithm in trusted.keys {
                guard let match = group.first(where: { $0.alg == algorithm.alg }), !match.value.isEmpty else {
                    allPassed = false
                    break
                }
                let ok: Bool
                if algorithm.alg == "Ed25519" {
                    ok = verifyEd25519(spkiBase64: algorithm.publicKey, payload: payload, value: match.value)
                } else if algorithm.alg == "ML-DSA-65" {
                    guard let publicKey = Data(base64Encoded: algorithm.publicKey),
                          let signature = Data(base64Encoded: match.value) else {
                        ok = false
                        break
                    }
                    ok = mlDsa.verify(publicKey: publicKey, payload: payload, signature: signature)
                } else {
                    ok = false
                }
                if !ok {
                    allPassed = false
                    break
                }
            }
            if allPassed { anyValid = true }
        }
        return anyValid
    }

    private func verifyEd25519(spkiBase64: String, payload: Data, value: String) -> Bool {
        guard let spki = Data(base64Encoded: spkiBase64), spki.count == 44,
              let signature = Data(base64Encoded: value), signature.count == 64 else {
            return false
        }
        do {
            let key = try Curve25519.Signing.PublicKey(rawRepresentation: spki.suffix(32))
            return key.isValidSignature(signature, for: payload)
        } catch {
            return false
        }
    }
}
