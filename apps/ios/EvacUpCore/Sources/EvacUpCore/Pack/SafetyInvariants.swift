// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Pack build safety invariant checks ("T2" in docs/PACK-BUILDER.md).
//
// Verifies that an offline evacuation pack preserved every piece of evacuation-critical
// (Class S) source data:
// - Conservation: every intersecting input feature appears in outputs OR is explicitly
//   excluded with a written reason.
// - Geometry fidelity: retained lines and polygons stay within 2 m of clipped source
//   and agree at fixed zone test points.
// - Safe-point reachability: official points are reachable by road/path from evacuation
//   start nodes (or carry a reason), and VES points are confirmed as built.
// - Budget: total download size (manifest + files) fits within PACK_BUDGET_BYTES, and
//   optional trimming only shrinks or drops Class H (helpful) files, never Class S.

import Foundation

public struct SafetyExclusion: Equatable, Sendable, Codable {
    public let featureId: String
    public let reason: String
}

public struct OfficialSafePointRecord: Equatable, Sendable, Codable {
    public let safePointId: String
    public let featureId: String
    public let unreachableReason: String?
    public let builtVes: Bool?
}

public struct SafetyInventoryLayer: Equatable, Sendable, Codable {
    public let sourceId: String
    public let dataset: String
    public let version: String
    public let inputFeatureIds: [String]
    public let outputFeatureIds: [String]
    public let exclusions: [SafetyExclusion]
    public let geometryFeatureIds: [String]?
    public let officialSafePoints: [OfficialSafePointRecord]?
}

public struct SafetyInventory: Equatable, Sendable, Codable {
    public let layers: [SafetyInventoryLayer]
}

/// Union of AreaGeometry (Polygon/MultiPolygon) and LineGeometry (LineString/MultiLineString)
/// for safety geometry fidelity checks.
public enum SafetyGeometry: Equatable, Sendable, Codable {
    case area(AreaGeometry)
    case line(LineGeometry)

    private enum CodingKeys: String, CodingKey { case type }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "Polygon", "MultiPolygon":
            self = .area(try AreaGeometry(from: decoder))
        case "LineString", "MultiLineString":
            self = .line(try LineGeometry(from: decoder))
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Unsupported SafetyGeometry type: \(type)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        switch self {
        case .area(let a): try a.encode(to: encoder)
        case .line(let l): try l.encode(to: encoder)
        }
    }
}

public struct SafetyGeometryCheck: Equatable, Sendable, Codable {
    public let sourceId: String
    public let featureId: String
    public let source: SafetyGeometry
    public let output: SafetyGeometry?
}

public struct SafetyPackFile: Equatable, Sendable, Codable {
    public let path: String
    public let bytes: Int
    public let sha256: String
    public let fileClass: String

    private enum CodingKeys: String, CodingKey {
        case path, bytes, sha256
        case fileClass = "class"
    }
}

public struct SafetyPackSize: Equatable, Sendable, Codable {
    public let manifestBytes: Int
    public let files: [SafetyPackFile]
}

public struct SafetyInvariantInput: Equatable, Sendable, Codable {
    public let inventory: SafetyInventory
    public let geometryChecks: [SafetyGeometryCheck]
    public let zoneTestPoints: [LngLat]
    public let safePoints: [SafePoint]
    public let graph: RoutingGraph
    public let evacuationStartNodeIds: [String]
    public let pack: SafetyPackSize
    public let trimmedPack: SafetyPackSize?
}

public enum SafetyInvariantFailureCode: String, Equatable, Sendable, Codable {
    case conservation
    case geometryFidelity = "geometry-fidelity"
    case zoneClassification = "zone-classification"
    case safePointReachability = "safe-point-reachability"
    case unbuiltVes = "unbuilt-ves"
    case budgetInput = "budget-input"
    case safetyFileChanged = "safety-file-changed"
    case budgetExceeded = "budget-exceeded"
}

public struct SafetyInvariantFailure: Equatable, Sendable, Codable {
    public let code: SafetyInvariantFailureCode
    public let message: String
    public let sourceId: String?
    public let featureId: String?
    public let path: String?

    public init(
        code: SafetyInvariantFailureCode,
        message: String,
        sourceId: String? = nil,
        featureId: String? = nil,
        path: String? = nil
    ) {
        self.code = code
        self.message = message
        self.sourceId = sourceId
        self.featureId = featureId
        self.path = path
    }
}

public struct SafetyInvariantResult: Equatable, Sendable {
    public let ok: Bool
    public let failures: [SafetyInvariantFailure]
}

public enum SafetyInvariants {
    /// Maximum pack download size in bytes, manifest and signature included.
    public static let packBudgetBytes: Int = 27_640_539
    /// Maximum allowed vertex shift (meters) between clipped source and retained output geometry.
    public static let geometryToleranceM: Double = 2.0

    private static let sha256Regex = try! NSRegularExpression(pattern: #"^[a-fA-F0-9]{64}$"#)

    private static func isValidSha256(_ value: String) -> Bool {
        let range = NSRange(value.startIndex..., in: value)
        return sha256Regex.firstMatch(in: value, range: range) != nil
    }

    private static func checkConservation(
        _ layer: SafetyInventoryLayer,
        failures: inout [SafetyInvariantFailure]
    ) {
        let inputSet = Set(layer.inputFeatureIds)
        let outputSet = Set(layer.outputFeatureIds)
        let excludedSet = Set(layer.exclusions.map(\.featureId))

        func fail(_ message: String, featureId: String? = nil) {
            failures.append(SafetyInvariantFailure(
                code: .conservation,
                message: message,
                sourceId: layer.sourceId,
                featureId: featureId
            ))
        }

        if !Validation.isNonEmpty(layer.sourceId) || !Validation.isNonEmpty(layer.dataset) || !Validation.isNonEmpty(layer.version) {
            fail("Missing source metadata")
        }
        if inputSet.count != layer.inputFeatureIds.count
            || outputSet.count != layer.outputFeatureIds.count
            || excludedSet.count != layer.exclusions.count {
            fail("Duplicate feature IDs in the inventory")
        }
        for ex in layer.exclusions {
            if !inputSet.contains(ex.featureId) || outputSet.contains(ex.featureId) || !Validation.isNonEmpty(ex.reason) {
                fail("An exclusion must name an intersecting input absent from the output and give a reason", featureId: ex.featureId)
            }
        }
        for fid in inputSet {
            if !Validation.isNonEmpty(fid) || (!outputSet.contains(fid) && !excludedSet.contains(fid)) {
                fail("Intersecting input is missing from the output or has an empty ID", featureId: fid)
            }
        }
        for fid in outputSet where !inputSet.contains(fid) {
            fail("Output feature has no matching input", featureId: fid)
        }
    }

    private static func geometryPaths(_ geometry: SafetyGeometry) -> [[[LngLat]]]? {
        switch geometry {
        case .area(let area):
            guard Validation.isAreaGeometry(area) else { return nil }
            return area.polygons
        case .line(let line):
            guard Validation.isLineGeometry(line) else { return nil }
            return [line.lines]
        }
    }

    private static func pathsWithinTolerance(_ source: [LngLat], _ output: [LngLat]) -> Bool {
        if source == output { return true }
        return source.allSatisfy({ GeoMath.distanceToLineString($0, output) <= geometryToleranceM })
            && output.allSatisfy({ GeoMath.distanceToLineString($0, source) <= geometryToleranceM })
    }

    private static func checkGeometry(
        _ input: SafetyInvariantInput,
        failures: inout [SafetyInvariantFailure]
    ) {
        var outputIds: [String: Set<String>] = [:]
        var checkedIds: [String: Set<String>] = [:]
        for layer in input.inventory.layers {
            outputIds[layer.sourceId] = Set(layer.outputFeatureIds)
            checkedIds[layer.sourceId] = []
        }
        let validTestPoints = !input.zoneTestPoints.isEmpty && input.zoneTestPoints.allSatisfy({ Validation.isLngLat($0) })

        for check in input.geometryChecks {
            let sourcePaths = geometryPaths(check.source)
            let outputPaths = check.output.flatMap(geometryPaths)
            let sourceIsArea: Bool
            if case .area(let a) = check.source { sourceIsArea = Validation.isAreaGeometry(a) } else { sourceIsArea = false }
            let outputIsArea: Bool
            if case .area(let a) = check.output { outputIsArea = Validation.isAreaGeometry(a) } else { outputIsArea = false }

            var faithful = (outputIds[check.sourceId]?.contains(check.featureId) == true)
                && sourcePaths != nil && outputPaths != nil
                && sourceIsArea == outputIsArea
            if faithful, let sp = sourcePaths, let op = outputPaths {
                faithful = sp.count == op.count && zip(sp, op).allSatisfy { partS, partO in
                    partS.count == partO.count && zip(partS, partO).allSatisfy { pathsWithinTolerance($0, $1) }
                }
            }
            if !faithful {
                failures.append(SafetyInvariantFailure(
                    code: .geometryFidelity,
                    message: "Retained geometry must preserve its parts within 2 m of the clipped source",
                    sourceId: check.sourceId,
                    featureId: check.featureId
                ))
            }
            checkedIds[check.sourceId, default: []].insert(check.featureId)

            if case .area(let srcArea) = check.source, case .area(let outArea) = check.output,
               sourceIsArea, outputIsArea {
                let agrees = validTestPoints && input.zoneTestPoints.allSatisfy { pt in
                    GeoMath.pointInPolygon(pt, srcArea) == GeoMath.pointInPolygon(pt, outArea)
                }
                if !agrees {
                    failures.append(SafetyInvariantFailure(
                        code: .zoneClassification,
                        message: "Source and output must agree at the fixed zone test points",
                        sourceId: check.sourceId,
                        featureId: check.featureId
                    ))
                }
            }
        }

        for layer in input.inventory.layers {
            for fid in layer.geometryFeatureIds ?? [] {
                if checkedIds[layer.sourceId]?.contains(fid) != true {
                    failures.append(SafetyInvariantFailure(
                        code: .geometryFidelity,
                        message: "Missing geometry comparison",
                        sourceId: layer.sourceId,
                        featureId: fid
                    ))
                }
            }
        }
    }

    private static func reachableNodes(
        _ input: SafetyInvariantInput,
        failures: inout [SafetyInvariantFailure]
    ) -> Set<String> {
        let validNodes = Set(input.graph.nodes.filter { Validation.isLngLat($0.coordinates) && $0.elevationM.isFinite }.map(\.id))
        let starts = input.evacuationStartNodeIds.filter { validNodes.contains($0) }
        if starts.count != input.evacuationStartNodeIds.count {
            failures.append(SafetyInvariantFailure(
                code: .safePointReachability,
                message: "An evacuation start node is missing or invalid"
            ))
        }
        let validEdges = input.graph.edges.filter {
            validNodes.contains($0.from) && validNodes.contains($0.to)
                && $0.lengthM.isFinite && $0.lengthM > 0
                && !$0.flags.contains(.closed)
        }

        var reachable: Set<String> = []
        for mode in [TravelMode.walk, TravelMode.drive] {
            var outgoing: [String: [String]] = [:]
            for edge in validEdges where edge.modes.contains(mode) {
                outgoing[edge.from, default: []].append(edge.to)
            }
            var visited = Set(starts)
            var queue = Array(visited)
            var head = 0
            while head < queue.count {
                let node = queue[head]
                head += 1
                for to in outgoing[node] ?? [] {
                    if to != node { reachable.insert(to) }
                    if visited.insert(to).inserted {
                        queue.append(to)
                    }
                }
            }
        }
        return reachable
    }

    private static func checkSafePoints(
        _ input: SafetyInvariantInput,
        failures: inout [SafetyInvariantFailure]
    ) {
        let reachable = reachableNodes(input, failures: &failures)
        let pointsById = Dictionary(uniqueKeysWithValues: input.safePoints.map { ($0.id, $0) })
        var officialIds: Set<String> = []
        var builtVes: [String: String] = [:]

        for layer in input.inventory.layers {
            let sourceIds = Set(layer.inputFeatureIds)
            let outputIds = Set(layer.outputFeatureIds)
            for record in layer.officialSafePoints ?? [] {
                let point = pointsById[record.safePointId]
                let present = (point?.sourceId == layer.sourceId)
                if !sourceIds.contains(record.featureId)
                    || !Validation.isNonEmpty(record.safePointId)
                    || officialIds.contains(record.safePointId)
                    || present != outputIds.contains(record.featureId) {
                    failures.append(SafetyInvariantFailure(
                        code: .safePointReachability,
                        message: "Official safe point does not match its source or output inventory",
                        sourceId: layer.sourceId,
                        featureId: record.featureId
                    ))
                } else if record.builtVes == true && present {
                    builtVes[record.safePointId] = layer.sourceId
                }
                officialIds.insert(record.safePointId)

                let isReachable = present
                    && point != nil
                    && Validation.isLngLat(point!.coordinates)
                    && point!.nodeId != nil
                    && reachable.contains(point!.nodeId!)
                if !isReachable && !Validation.isNonEmpty(record.unreachableReason) {
                    failures.append(SafetyInvariantFailure(
                        code: .safePointReachability,
                        message: "Official safe point needs a route from an evacuation start or an unreachable reason",
                        sourceId: layer.sourceId,
                        featureId: record.featureId
                    ))
                }
            }
        }

        for point in input.safePoints where point.kind == .ves {
            if builtVes[point.id] != point.sourceId {
                failures.append(SafetyInvariantFailure(
                    code: .unbuiltVes,
                    message: "VES safe point needs an official source record confirming it is built",
                    sourceId: point.sourceId,
                    featureId: point.id
                ))
            }
        }
    }

    private static func measurePack(
        _ pack: SafetyPackSize,
        failures: inout [SafetyInvariantFailure]
    ) -> Int {
        var paths: Set<String> = []
        var bytes = pack.manifestBytes
        for file in pack.files {
            if !Validation.isNonEmpty(file.path)
                || file.path == "manifest.json"
                || paths.contains(file.path)
                || (file.fileClass != "S" && file.fileClass != "H")
                || !isValidSha256(file.sha256)
                || file.bytes < 0 {
                failures.append(SafetyInvariantFailure(
                    code: .budgetInput,
                    message: "Invalid or duplicate pack file",
                    path: file.path
                ))
            }
            paths.insert(file.path)
            bytes += file.bytes
        }
        return bytes
    }

    private static func checkBudget(
        _ input: SafetyInvariantInput,
        failures: inout [SafetyInvariantFailure]
    ) {
        var bytes = measurePack(input.pack, failures: &failures)
        if let trimmed = input.trimmedPack {
            bytes = measurePack(trimmed, failures: &failures)
            let original = Dictionary(uniqueKeysWithValues: input.pack.files.map { ($0.path, $0) })
            let trimmedMap = Dictionary(uniqueKeysWithValues: trimmed.files.map { ($0.path, $0) })
            for file in input.pack.files where file.fileClass == "S" {
                let next = trimmedMap[file.path]
                if next?.fileClass != "S"
                    || next?.bytes != file.bytes
                    || next?.sha256.lowercased() != file.sha256.lowercased() {
                    failures.append(SafetyInvariantFailure(
                        code: .safetyFileChanged,
                        message: "Trimming changed a class-S file",
                        path: file.path
                    ))
                }
            }
            for file in trimmed.files {
                guard let before = original[file.path] else {
                    failures.append(SafetyInvariantFailure(
                        code: .budgetInput,
                        message: "Trimming added, reclassified, or grew a file",
                        path: file.path
                    ))
                    continue
                }
                if before.fileClass == "H" && (file.fileClass != "H" || file.bytes > before.bytes) {
                    failures.append(SafetyInvariantFailure(
                        code: .budgetInput,
                        message: "Trimming added, reclassified, or grew a file",
                        path: file.path
                    ))
                }
            }
        }
        if bytes > packBudgetBytes {
            failures.append(SafetyInvariantFailure(
                code: .budgetExceeded,
                message: "Pack exceeds the \(packBudgetBytes)-byte download budget"
            ))
        }
    }

    /// Runs all T2 pack safety invariants and collects every failure.
    public static func check(_ input: SafetyInvariantInput) -> SafetyInvariantResult {
        var failures: [SafetyInvariantFailure] = []
        var sources: Set<String> = []
        for layer in input.inventory.layers {
            if !sources.insert(layer.sourceId).inserted {
                failures.append(SafetyInvariantFailure(
                    code: .conservation,
                    message: "Duplicate safety source layer",
                    sourceId: layer.sourceId
                ))
            }
            checkConservation(layer, failures: &failures)
        }
        checkGeometry(input, failures: &failures)
        checkSafePoints(input, failures: &failures)
        checkBudget(input, failures: &failures)
        return SafetyInvariantResult(ok: failures.isEmpty, failures: failures)
    }
}
