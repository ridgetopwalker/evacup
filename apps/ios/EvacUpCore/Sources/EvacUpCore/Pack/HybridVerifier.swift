// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Hybrid Ed25519 + ML-DSA-65 verification. A key is valid only when every
// algorithm listed for it verifies. Missing or malformed ML-DSA fails closed.

import Foundation
import Crypto

public struct TrustedAlgorithmKey: Equatable, Sendable, Codable {
    public let alg: String
    public let publicKey: String

    public init(alg: String, publicKey: String) {
        self.alg = alg
        self.publicKey = publicKey
    }
}

public struct TrustedHybridKey: Equatable, Sendable, Codable {
    public let keyId: String
    public let keys: [TrustedAlgorithmKey]

    public init(keyId: String, keys: [TrustedAlgorithmKey]) {
        self.keyId = keyId
        self.keys = keys
    }
}

public protocol MlDsa65Verifying: Sendable {
    func verify(publicKey: Data, payload: Data, signature: Data) -> Bool
}

/// ML-DSA-65 verifier backed by swift-crypto's FIPS 204 implementation.
public struct CryptoMlDsa65Verifier: MlDsa65Verifying {
    public init() {}

    public func verify(publicKey: Data, payload: Data, signature: Data) -> Bool {
        guard publicKey.count == 1952, signature.count == 3309 else { return false }
        do {
            let key = try MLDSA65.PublicKey(rawRepresentation: publicKey)
            return key.isValidSignature(signature, for: payload)
        } catch {
            return false
        }
    }
}

public struct HybridPackVerifier: Sendable {
    private let keys: [String: TrustedHybridKey]
    private let duplicateKeyIds: Bool
    private let mlDsa: MlDsa65Verifying

    public init(trustedKeys: [TrustedHybridKey], mlDsa: MlDsa65Verifying = CryptoMlDsa65Verifier()) {
        var map: [String: TrustedHybridKey] = [:]
        var duplicate = false
        for key in trustedKeys {
            if map[key.keyId] != nil {
                duplicate = true
            } else {
                map[key.keyId] = key
            }
        }
        self.keys = map
        self.duplicateKeyIds = duplicate
        self.mlDsa = mlDsa
    }

    public func verify(payload: Data, manifest: PackManifest) -> Bool {
        guard let signatures = manifest.signatures, !signatures.isEmpty else { return false }
        return verify(payload: payload, signatures: signatures)
    }

    public func verify(payload: Data, signatures: [PackMultiSignature]) -> Bool {
        if duplicateKeyIds { return false }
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
                        allPassed = false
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
