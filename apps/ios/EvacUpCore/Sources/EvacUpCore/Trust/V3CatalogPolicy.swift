// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Catalog rules for schemaVersion 3 packs.
//
// Online downloads bind the pack to the signed catalog and reject expired or
// rolled-back catalogs. Offline reloads of an already-installed pack keep
// publisher trust, but do not require the current global catalog.json to still
// list that pack at the originally accepted sequence or hash.

import Foundation

public enum V3CatalogPolicy {
    public static func minimumVersion(offline: Bool, stored: Int?) -> Int? {
        offline ? nil : stored
    }

    public static func authorize(
        trust: TrustVerifier,
        manifest: PackManifest,
        directory: [String: Any],
        revocations: [String: Any],
        root: [String: Any],
        catalog: [String: Any],
        manifestBytes: Data,
        zones: ZoneSet,
        points: [SafePoint],
        now: String,
        areaId: String,
        lineage: String?,
        offline: Bool,
        floodZones: ZoneSet? = nil
    ) throws {
        try trust.verifyRevocations(revocations, root: root)
        var catalogPackId: String?
        var catalogPublisherId: String?
        var catalogSequence: Int64?
        if !offline {
            let area = try trust.catalogArea(catalog, packId: manifest.packId, areaId: areaId, lineage: lineage)
            try trust.assertCatalogManifest(area, manifestBytes: manifestBytes)
            catalogPackId = area["packId"] as? String
            catalogPublisherId = area["publisherId"] as? String
            if let number = area["sequence"] as? NSNumber {
                catalogSequence = number.int64Value
            } else if let number = area["sequence"] as? Int64 {
                catalogSequence = number
            } else if let number = area["sequence"] as? Int {
                catalogSequence = Int64(number)
            }
        }
        try trust.authorizePack(
            manifest: manifest, directory: directory, revocations: revocations, root: root,
            zones: zones, points: points, now: now,
            catalogPackId: catalogPackId,
            catalogPublisherId: catalogPublisherId,
            catalogSequence: catalogSequence,
            floodZones: floodZones
        )
    }

    public static func acceptVersion(stored: Int?, next: Int) throws -> Int {
        if next < 1 {
            throw TrustError(code: "catalog-rollback", message: "Catalog version is invalid")
        }
        if let stored, next < stored {
            throw TrustError(code: "catalog-rollback", message: "Catalog version is older than the trusted minimum")
        }
        if let stored, next <= stored { return stored }
        return next
    }
}
