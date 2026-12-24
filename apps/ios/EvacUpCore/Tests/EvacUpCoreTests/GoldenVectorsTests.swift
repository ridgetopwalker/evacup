// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Shared Golden Test Vector Suite for EvacUpCore (Swift).
//
// Loads the EXACT same 5 JSON vector files used by packages/core/test/golden.test.ts:
//   - fixtures/vectors/geometry.v1.json (22 cases)
//   - fixtures/vectors/cap.v1.json      (15 cases)
//   - fixtures/vectors/rules.v1.json    (37 cases)
//   - fixtures/vectors/router.v1.json   (36 cases)
//   - fixtures/vectors/safety.v1.json   (10 cases)
// Total: 120 cross-platform golden cases, plus full rules-table row coverage check.

import XCTest
@testable import EvacUpCore

final class GoldenVectorsTests: XCTestCase {
    /// Resolves the repository's shared `fixtures/` directory relative to this test file:
    /// apps/ios/EvacUpCore/Tests/EvacUpCoreTests/GoldenVectorsTests.swift -> ../../../../../fixtures
    private static var fixturesURL: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // EvacUpCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // EvacUpCore
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // apps
            .deletingLastPathComponent() // repo root
            .appendingPathComponent("fixtures")
    }

    private func loadFixtureData(_ relativePath: String) throws -> Data {
        try Data(contentsOf: Self.fixturesURL.appendingPathComponent(relativePath))
    }

    private func loadFixtureText(_ relativePath: String) throws -> String {
        let data = try loadFixtureData(relativePath)
        guard let text = String(data: data, encoding: .utf8) else {
            throw NSError(domain: "GoldenVectorsTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "Non-UTF8 fixture: \(relativePath)"])
        }
        return text
    }

    // MARK: - 1. Geometry Golden Vectors (22 cases)

    private struct GeometryVectorFile: Decodable {
        let version: Int
        let area: String
        let cases: [GeometryCase]
    }
    private struct GeometryCase: Decodable {
        let id: String
        let input: GeometryInput
        let expected: GeometryExpected
    }
    private struct GeometryInput: Decodable {
        let point: LngLat?
        let geometry: AreaGeometry?
        let zoneSet: ZoneSet?
        let nearDistanceM: Double?
        let from: LngLat?
        let to: LngLat?
    }
    private struct GeometryExpected: Decodable {
        let inside: Bool?
        let zoneStatus: ZoneStatus?
        let bbox: [Double]?
        let hasBboxKey: Bool
        let boundaryM: Double?
        let hasBoundaryKey: Bool
        let distanceM: Double?
        let toleranceM: Double?

        private enum CodingKeys: String, CodingKey {
            case inside, zoneStatus, bbox, boundaryM, distanceM, toleranceM
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            inside = try c.decodeIfPresent(Bool.self, forKey: .inside)
            zoneStatus = try c.decodeIfPresent(ZoneStatus.self, forKey: .zoneStatus)
            hasBboxKey = c.contains(.bbox)
            bbox = try c.decodeIfPresent([Double].self, forKey: .bbox)
            hasBoundaryKey = c.contains(.boundaryM)
            boundaryM = try c.decodeIfPresent(Double.self, forKey: .boundaryM)
            distanceM = try c.decodeIfPresent(Double.self, forKey: .distanceM)
            toleranceM = try c.decodeIfPresent(Double.self, forKey: .toleranceM)
        }
    }

    func testPolygonBlocksAcrossDateLine() {
        let ring = (0..<97).map { i -> LngLat in
            let angle = 2 * Double.pi * Double(i) / 97
            return LngLat(GeoMath.wrapLongitude(180 + cos(angle)), sin(angle))
        }
        let geometry = AreaGeometry.polygon([ring])
        let index = PolygonIndex(geometry)
        for point in ring + [LngLat(180, 0), LngLat(-179.5, 0.5), LngLat(178, 0)] {
            XCTAssertEqual(index.contains(point), GeoMath.pointInPolygon(point, geometry))
            XCTAssertEqual(index.distanceToBoundary(point), GeoMath.distanceToPolygonBoundary(point, geometry))
        }
    }

    func testRetargetingAndCancellation() {
        let start = LngLat(-124, 46)
        let graph = RoutingGraph(nodes: [RoutingNode(id: "n", coordinates: start, elevationM: 1)])
        let a = SafePoint(id: "a", kind: .assemblyArea, coordinates: start, nodeId: "n")
        let b = SafePoint(id: "b", kind: .custom, coordinates: start)
        let router = EvacuationRouter(graph: graph, safePoints: [a, b])
        let request = RouteRequest(start: start, mode: .walk)
        XCTAssertEqual(router.retargeted(to: [b]).route(request),
                       EvacuationRouter(graph: graph, safePoints: [b]).route(request))
        guard case .ok(let route) = router.route(request) else { return XCTFail("Expected a route") }
        XCTAssertEqual(route.targetSafePointId, a.id)
        XCTAssertThrowsError(try EvacuationRouter(graph: graph, safePoints: [a], options: .init(),
                                                  checkCancellation: { throw CancellationError() }))
    }

    func testGeometryGoldenVectors() throws {
        let data = try loadFixtureData("vectors/geometry.v1.json")
        let file = try JSONDecoder().decode(GeometryVectorFile.self, from: data)
        XCTAssertEqual(file.version, 1)
        XCTAssertEqual(file.area, "geometry")
        XCTAssertFalse(file.cases.isEmpty)

        for entry in file.cases {
            let inp = entry.input
            let exp = entry.expected
            let near = inp.nearDistanceM ?? 0

            if let expectedStatus = exp.zoneStatus {
                let actualStatus: ZoneStatus
                if let zoneSet = inp.zoneSet {
                    actualStatus = GeoMath.classifyTsunamiZoneLocation(point: inp.point, zoneSet: zoneSet, nearDistanceM: near)
                } else {
                    actualStatus = GeoMath.classifyZoneLocation(point: inp.point, geometry: inp.geometry, nearDistanceM: near)
                }
                XCTAssertEqual(actualStatus, expectedStatus, "geometry case \(entry.id): zoneStatus")
            }

            if let pt = inp.point, let geom = inp.geometry {
                let index = PolygonIndex(geom)
                XCTAssertEqual(index.contains(pt), GeoMath.pointInPolygon(pt, geom), entry.id)
                XCTAssertEqual(index.distanceToBoundary(pt), GeoMath.distanceToPolygonBoundary(pt, geom), entry.id)
            }

            if let pt = inp.point, let geom = inp.geometry, let expectedInside = exp.inside {
                XCTAssertEqual(GeoMath.pointInPolygon(pt, geom), expectedInside, "geometry case \(entry.id): inside")
            }

            if let geom = inp.geometry, exp.hasBboxKey {
                XCTAssertEqual(GeoMath.boundingBox(geom)?.asArray, exp.bbox, "geometry case \(entry.id): bbox")
            }

            if let pt = inp.point, let geom = inp.geometry, exp.hasBoundaryKey {
                let dist = GeoMath.distanceToPolygonBoundary(pt, geom)
                if let expectedBoundary = exp.boundaryM {
                    let actual = try XCTUnwrap(dist, "geometry case \(entry.id): expected non-nil boundaryM")
                    XCTAssertLessThanOrEqual(abs(actual - expectedBoundary), exp.toleranceM ?? 0, "geometry case \(entry.id): boundaryM")
                } else {
                    XCTAssertNil(dist, "geometry case \(entry.id): expected nil boundaryM")
                }
            }

            if let from = inp.from, let to = inp.to, let expectedDist = exp.distanceM {
                let actual = GeoMath.haversineDistance(from, to)
                XCTAssertLessThanOrEqual(abs(actual - expectedDist), exp.toleranceM ?? 0, "geometry case \(entry.id): distanceM")
            }
        }
    }

    // MARK: - 2. CAP & NWS Alert Golden Vectors (15 cases)

    func testCapGoldenVectors() throws {
        let data = try loadFixtureData("vectors/cap.v1.json")
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cases = root["cases"] as? [[String: Any]] else {
            return XCTFail("Invalid cap.v1.json")
        }
        XCTAssertFalse(cases.isEmpty)

        let encoder = JSONEncoder()
        for entry in cases {
            let id = entry["id"] as? String ?? "<unknown>"
            guard let inp = entry["input"] as? [String: Any],
                  let exp = entry["expected"] as? [String: Any],
                  let format = inp["format"] as? String else {
                XCTFail("Malformed cap case \(id)")
                continue
            }

            if format == "active-alerts" {
                let paths = inp["fixtures"] as? [String] ?? []
                let now = inp["now"] as? String ?? ""
                let alerts: [CapAlert] = try paths.map { path in
                    let res = CapParser.parseCapXml(try loadFixtureText(path))
                    guard case .ok(let alert) = res else {
                        throw NSError(domain: "Cap", code: 1, userInfo: [NSLocalizedDescriptionKey: "Bad fixture \(path)"])
                    }
                    return alert
                }
                let active = CapParser.getActiveAlerts(alerts, now: now)
                let actualObj = try JSONSerialization.jsonObject(with: encoder.encode(["activeAlerts": active]))
                assertMatchesSubset(actual: actualObj, expected: exp, path: "cap:\(id)")
                continue
            }

            let result: CapParseResult
            if format == "cap-xml" {
                let xml: String
                if let fixture = inp["fixture"] as? String {
                    xml = try loadFixtureText(fixture)
                } else {
                    xml = inp["text"] as? String ?? ""
                }
                result = CapParser.parseCapXml(xml)
            } else {
                let featureObj: Any
                if let fixture = inp["fixture"] as? String {
                    let fData = try loadFixtureData(fixture)
                    let collection = try JSONSerialization.jsonObject(with: fData) as? [String: Any]
                    let features = collection?["features"] as? [Any] ?? []
                    let idx = inp["featureIndex"] as? Int ?? 0
                    featureObj = features[idx]
                } else {
                    featureObj = inp["feature"] ?? NSNull()
                }
                result = CapParser.parseNwsAlert(featureObj)
            }

            switch result {
            case .ok(let alert):
                XCTAssertEqual(exp["ok"] as? Bool, true, "cap case \(id): expected failure but succeeded")
                XCTAssertEqual(alert.contentHash.count, 16, "cap case \(id): contentHash length")
                let alertObj = try JSONSerialization.jsonObject(with: encoder.encode(alert))
                assertMatchesSubset(actual: ["ok": true, "alert": alertObj], expected: exp, path: "cap:\(id)")
            case .failure(let errors):
                XCTAssertEqual(exp["ok"] as? Bool, false, "cap case \(id): expected ok but failed: \(errors)")
                XCTAssertFalse(errors.isEmpty, "cap case \(id): errors must be non-empty")
            }
        }
    }

    // MARK: - 3. Rules Engine Golden Vectors (37 cases + full table coverage)

    private struct RulesVectorFile: Decodable {
        let version: Int
        let area: String
        let cases: [RulesCase]
    }
    private struct RulesCase: Decodable {
        let id: String
        let input: RulesCaseInput
        let expected: Decision
    }
    private enum RulesCaseInput: Decodable {
        case situation(Situation)
        case custom(table: RulesTable, situation: Situation)

        private struct CustomWrapper: Decodable {
            let table: RulesTable
            let situation: Situation
        }

        init(from decoder: Decoder) throws {
            if let custom = try? CustomWrapper(from: decoder) {
                self = .custom(table: custom.table, situation: custom.situation)
            } else {
                self = .situation(try Situation(from: decoder))
            }
        }
    }

    func testRulesGoldenVectors() throws {
        let data = try loadFixtureData("vectors/rules.v1.json")
        let file = try JSONDecoder().decode(RulesVectorFile.self, from: data)
        XCTAssertEqual(file.version, 1)
        XCTAssertEqual(file.area, "rules")

        var coveredRuleIds: Set<String> = []
        for entry in file.cases {
            let actual: Decision
            switch entry.input {
            case .situation(let sit):
                actual = RulesEngine.evaluate(table: RulesEngine.rulesV1, situation: sit)
                if let rid = actual.matchedRuleId { coveredRuleIds.insert(rid) }
            case .custom(let table, let sit):
                actual = RulesEngine.evaluate(table: table, situation: sit)
            }
            XCTAssertEqual(actual, entry.expected, "rules case \(entry.id)")
        }

        // Verify every single row of rules.v1.json is exercised by a golden case.
        let allRuleIds = Set(RulesEngine.rulesV1.rows.map(\.id))
        XCTAssertEqual(coveredRuleIds, allRuleIds, "Every rules.v1.json row must be covered by a golden vector")
    }

    // MARK: - 4. Router Golden Vectors (36 cases)

    private struct RouterVectorFile: Decodable {
        let version: Int
        let area: String
        let cases: [RouterCase]
    }
    private struct RouterCase: Decodable {
        let id: String
        let input: RouterInput
        let expected: RouterExpected
    }
    private struct RouterInput: Decodable {
        let pack: String?
        let graph: RoutingGraph?
        let safePoints: [SafePoint]?
        let options: RouterInputOptions?
        let request: RouteRequest
    }
    private struct RouterInputOptions: Decodable {
        let hazardZone: AreaGeometry?
    }
    private struct RouterExpected: Decodable {
        let status: String
        let targetSafePointId: String?
        let distanceM: Double?
        let toleranceM: Double?
        let etaSeconds: Double?
        let snapDistanceM: Double?
        let pathMustInclude: [String]?
        let pathMustExclude: [String]?
        let pathNodeIds: [String]?
        let coordinates: [LngLat]?
        let steps: [ExpectedStepV1]?
    }
    private struct ExpectedStepV1: Equatable, Decodable {
        let maneuver: RouteManeuver
        let coordinates: LngLat
        let distanceM: Double
        let instruction: String
        let edgeName: String?
    }

    func testRouterGoldenVectors() async throws {
        let data = try loadFixtureData("vectors/router.v1.json")
        let file = try JSONDecoder().decode(RouterVectorFile.self, from: data)
        XCTAssertEqual(file.version, 1)
        XCTAssertEqual(file.area, "router")

        var cachedPackRouters: [String: EvacuationRouter] = [:]

        for entry in file.cases {
            let router: EvacuationRouter
            if let packName = entry.input.pack {
                if let cached = cachedPackRouters[packName] {
                    router = cached
                } else {
                    let packURL = Self.fixturesURL.appendingPathComponent("packs").appendingPathComponent(packName)
                    let reader = PackReader(source: DirectoryPackSource(directoryURL: packURL))
                    let graph = try await reader.loadGraph()
                    let points = try await reader.loadSafePoints()
                    let built = EvacuationRouter(graph: graph, safePoints: points)
                    cachedPackRouters[packName] = built
                    router = built
                }
            } else {
                let graph = try XCTUnwrap(entry.input.graph)
                let points = try XCTUnwrap(entry.input.safePoints)
                router = EvacuationRouter(
                    graph: graph,
                    safePoints: points,
                    options: RouterOptions(hazardZone: entry.input.options?.hazardZone)
                )
            }

            let result = router.route(entry.input.request)
            let exp = entry.expected
            switch result {
            case .ok(let route):
                XCTAssertEqual(exp.status, "ok", "router case \(entry.id)")
                if let expSnap = exp.snapDistanceM {
                    XCTAssertEqual(route.snapDistanceM, expSnap, accuracy: 0.01, "router case \(entry.id): snapDistanceM")
                }
                XCTAssertEqual(route.targetSafePointId, exp.targetSafePointId, "router case \(entry.id): targetSafePointId")
                if let expDist = exp.distanceM {
                    XCTAssertLessThanOrEqual(abs(route.distanceM - expDist), exp.toleranceM ?? 0, "router case \(entry.id): distanceM")
                }
                if let expEta = exp.etaSeconds {
                    XCTAssertEqual(route.etaSeconds, expEta, accuracy: 1e-6, "router case \(entry.id): etaSeconds")
                }
                for nodeId in exp.pathMustInclude ?? [] {
                    XCTAssertTrue(route.pathNodeIds.contains(nodeId), "router case \(entry.id): pathMustInclude \(nodeId)")
                }
                for nodeId in exp.pathMustExclude ?? [] {
                    XCTAssertFalse(route.pathNodeIds.contains(nodeId), "router case \(entry.id): pathMustExclude \(nodeId)")
                }
                if let expPath = exp.pathNodeIds {
                    XCTAssertEqual(route.pathNodeIds, expPath, "router case \(entry.id): pathNodeIds")
                }
                if let expCoords = exp.coordinates {
                    XCTAssertEqual(route.coordinates, expCoords, "router case \(entry.id): coordinates")
                }
                if let expSteps = exp.steps {
                    let actualV1 = route.steps.map {
                        ExpectedStepV1(
                            maneuver: $0.maneuver,
                            coordinates: $0.coordinates,
                            distanceM: $0.distanceM,
                            instruction: $0.instruction,
                            edgeName: $0.edgeName
                        )
                    }
                    XCTAssertEqual(actualV1, expSteps, "router case \(entry.id): steps")
                }
            case .unreachable(let snapDistanceM):
                XCTAssertEqual(exp.status, "unreachable", "router case \(entry.id)")
                if let expSnap = exp.snapDistanceM {
                    XCTAssertEqual(try XCTUnwrap(snapDistanceM), expSnap, accuracy: 0.01, "router case \(entry.id): snapDistanceM")
                }
            }
        }
    }

    // MARK: - 5. Safety Invariant Golden Vectors (10 cases)

    private struct SafetyVectorFile: Decodable {
        let version: Int
        let area: String
        let cases: [SafetyCase]
    }
    private struct SafetyCase: Decodable {
        let id: String
        let input: SafetyInvariantInput
        let expected: SafetyExpected
    }
    private struct SafetyExpected: Equatable, Decodable {
        let ok: Bool
        let failureCodes: [SafetyInvariantFailureCode]
    }

    func testSafetyGoldenVectors() throws {
        let data = try loadFixtureData("vectors/safety.v1.json")
        let file = try JSONDecoder().decode(SafetyVectorFile.self, from: data)
        XCTAssertEqual(file.version, 1)
        XCTAssertEqual(file.area, "safety")

        for entry in file.cases {
            let res = SafetyInvariants.check(entry.input)
            let actual = SafetyExpected(ok: res.ok, failureCodes: res.failures.map(\.code))
            XCTAssertEqual(actual, entry.expected, "safety case \(entry.id)")
        }
    }

    // MARK: - Vitest toMatchObject-equivalent subset assertion

    private func assertMatchesSubset(actual: Any, expected: Any, path: String) {
        if let expDict = expected as? [String: Any] {
            guard let actDict = actual as? [String: Any] else {
                return XCTFail("\(path): expected object, got \(type(of: actual))")
            }
            for (k, v) in expDict {
                guard let actVal = actDict[k] else {
                    XCTFail("\(path).\(k): missing expected key")
                    continue
                }
                assertMatchesSubset(actual: actVal, expected: v, path: "\(path).\(k)")
            }
        } else if let expArr = expected as? [Any] {
            guard let actArr = actual as? [Any] else {
                return XCTFail("\(path): expected array, got \(type(of: actual))")
            }
            XCTAssertEqual(actArr.count, expArr.count, "\(path): array length mismatch")
            for (idx, (a, e)) in zip(actArr, expArr).enumerated() {
                assertMatchesSubset(actual: a, expected: e, path: "\(path)[\(idx)]")
            }
        } else if let expNum = expected as? NSNumber, let actNum = actual as? NSNumber {
            XCTAssertEqual(actNum.doubleValue, expNum.doubleValue, accuracy: 1e-9, "\(path): number mismatch")
        } else if let expStr = expected as? String, let actStr = actual as? String {
            XCTAssertEqual(actStr, expStr, "\(path): string mismatch")
        } else {
            XCTFail("\(path): type mismatch actual=\(actual) expected=\(expected)")
        }
    }
}
