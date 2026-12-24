// Copyright 2026 RidgetopWalker LLC. Licensed under the Apache License, Version 2.0.
//
// Core data types shared across EvacUp's geometry, alert parsing, rules engine,
// offline pack verification, and on-device evacuation router.
//
// Why these shapes mirror packages/core/src/types.ts 1:1:
// The iOS native Swift engine and the web TypeScript engine must accept the exact
// same offline pack JSON files, CAP/NWS alerts, rules tables, and golden test vectors.

import Foundation

/// A WGS84 geographic position stored in GeoJSON order: [longitude, latitude] in decimal degrees.
/// Storing longitude first avoids constant swapping when reading GeoJSON packs and polygons.
public struct LngLat: Equatable, Hashable, Sendable, Codable {
    public let lng: Double
    public let lat: Double

    public init(lng: Double, lat: Double) {
        self.lng = lng
        self.lat = lat
    }

    public init(_ lng: Double, _ lat: Double) {
        self.lng = lng
        self.lat = lat
    }

    public init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        let lng = try container.decode(Double.self)
        let lat = try container.decode(Double.self)
        // GeoJSON coordinates must have exactly 2 finite numbers (or ignore optional elevation if present,
        // but strict validation checks isLngLat before use).
        self.lng = lng
        self.lat = lat
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.unkeyedContainer()
        try container.encode(lng)
        try container.encode(lat)
    }
}

/// Axis-aligned bounding box in GeoJSON order: [west, south, east, north].
public struct BBox: Equatable, Hashable, Sendable, Codable {
    public let west: Double
    public let south: Double
    public let east: Double
    public let north: Double

    public init(west: Double, south: Double, east: Double, north: Double) {
        self.west = west
        self.south = south
        self.east = east
        self.north = north
    }

    public var asArray: [Double] { [west, south, east, north] }

    public init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        self.west = try container.decode(Double.self)
        self.south = try container.decode(Double.self)
        self.east = try container.decode(Double.self)
        self.north = try container.decode(Double.self)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.unkeyedContainer()
        try container.encode(west)
        try container.encode(south)
        try container.encode(east)
        try container.encode(north)
    }
}

/// A closed ring of positions (first and last vertex match) representing an exterior
/// boundary or an interior hole of a polygon.
public typealias LinearRing = [LngLat]

/// A GeoJSON Polygon or MultiPolygon used for tsunami hazard zones, alert areas,
/// and "outside hazard" high-ground polygons.
public enum AreaGeometry: Equatable, Hashable, Sendable, Codable {
    case polygon([LinearRing])
    case multiPolygon([[LinearRing]])

    private enum CodingKeys: String, CodingKey {
        case type
        case coordinates
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "Polygon":
            let rings = try container.decode([LinearRing].self, forKey: .coordinates)
            self = .polygon(rings)
        case "MultiPolygon":
            let polys = try container.decode([[LinearRing]].self, forKey: .coordinates)
            self = .multiPolygon(polys)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Expected Polygon or MultiPolygon, got \(type)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .polygon(let rings):
            try container.encode("Polygon", forKey: .type)
            try container.encode(rings, forKey: .coordinates)
        case .multiPolygon(let polys):
            try container.encode("MultiPolygon", forKey: .type)
            try container.encode(polys, forKey: .coordinates)
        }
    }

    /// Treats a single Polygon as a one-element MultiPolygon so callers can iterate uniformly.
    public var polygons: [[LinearRing]] {
        switch self {
        case .polygon(let rings): return [rings]
        case .multiPolygon(let polys): return polys
        }
    }
}

/// A GeoJSON LineString or MultiLineString used for mapped waterways (flash-flood assessment)
/// and safety geometry comparisons.
public enum LineGeometry: Equatable, Hashable, Sendable, Codable {
    case lineString([LngLat])
    case multiLineString([[LngLat]])

    private enum CodingKeys: String, CodingKey {
        case type
        case coordinates
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "LineString":
            let coords = try container.decode([LngLat].self, forKey: .coordinates)
            self = .lineString(coords)
        case "MultiLineString":
            let lines = try container.decode([[LngLat]].self, forKey: .coordinates)
            self = .multiLineString(lines)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "Expected LineString or MultiLineString, got \(type)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .lineString(let coords):
            try container.encode("LineString", forKey: .type)
            try container.encode(coords, forKey: .coordinates)
        case .multiLineString(let lines):
            try container.encode("MultiLineString", forKey: .type)
            try container.encode(lines, forKey: .coordinates)
        }
    }

    public var lines: [[LngLat]] {
        switch self {
        case .lineString(let line): return [line]
        case .multiLineString(let lines): return lines
        }
    }
}

// MARK: - Hazards & Zones

public enum HazardType: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case tsunami
    case earthquake
    case tornado
    case flood
    case hurricane
    case volcano
}

/// Where the user's position sits relative to a hazard polygon:
/// - inside: inside (or on the boundary of) a modeled inundation/evacuation zone
/// - near: outside the zone, but within the configured buffer distance of its edge
/// - outside: outside the zone and beyond the buffer distance
/// - unknown: location or zone geometry is missing or unusable
public enum ZoneStatus: String, Equatable, Hashable, Sendable, Codable {
    case inside
    case near
    case outside
    case unknown
}

/// Source of a tsunami event: local (e.g., Cascadia Subduction Zone earthquake right offshore,
/// waves in minutes) vs distant (e.g., Alaska/Japan, hours of travel time).
public enum TsunamiSource: String, Equatable, Hashable, Sendable, Codable {
    case local
    case distant
    case unknown
}

/// Agency-specific legal phrasing for tsunami zones.
/// Oregon DOGAMI publishes "evacuation-zone" maps; Washington DNR publishes "modeled-inundation" maps.
public enum ZoneSemantics: String, Equatable, Hashable, Sendable, Codable {
    case evacuationZone = "evacuation-zone"
    case modeledInundation = "modeled-inundation"
}

/// One hazard or "outside hazard" polygon stored in a pack's zones.json.
public struct HazardZone: Equatable, Hashable, Sendable, Codable {
    public let id: String
    public let name: String?
    public let hazard: HazardType
    public let sourceId: String
    /// When true, this polygon positively marks ground known to be outside modeled flooding
    /// (for example Oregon DOGAMI's "Outside Hazard Area"). It never counts as danger.
    public let outsideHazard: Bool?
    public let tsunamiSource: TsunamiSource?
    public let geometry: AreaGeometry

    public init(
        id: String,
        name: String? = nil,
        hazard: HazardType,
        sourceId: String,
        outsideHazard: Bool? = nil,
        tsunamiSource: TsunamiSource? = nil,
        geometry: AreaGeometry
    ) {
        self.id = id
        self.name = name
        self.hazard = hazard
        self.sourceId = sourceId
        self.outsideHazard = outsideHazard
        self.tsunamiSource = tsunamiSource
        self.geometry = geometry
    }
}

public struct ZoneSet: Equatable, Hashable, Sendable, Codable {
    public let zones: [HazardZone]

    public init(zones: [HazardZone]) {
        self.zones = zones
    }
}

public struct WaterwayFeature: Equatable, Hashable, Sendable, Codable {
    public let type: String
    public let geometry: LineGeometry

    public init(type: String = "Feature", geometry: LineGeometry) {
        self.type = type
        self.geometry = geometry
    }
}

public struct WaterwayCollection: Equatable, Hashable, Sendable, Codable {
    public let type: String
    public let features: [WaterwayFeature]

    public init(type: String = "FeatureCollection", features: [WaterwayFeature]) {
        self.type = type
        self.features = features
    }
}

// MARK: - CAP 1.2 & NWS Alerts

public enum CapStatus: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case actual = "Actual"
    case exercise = "Exercise"
    case system = "System"
    case test = "Test"
    case draft = "Draft"
}

public enum CapMsgType: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case alert = "Alert"
    case update = "Update"
    case cancel = "Cancel"
    case ack = "Ack"
    case error = "Error"
}

public enum CapScope: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case `public` = "Public"
    case restricted = "Restricted"
    case `private` = "Private"
}

public enum CapUrgency: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case immediate = "Immediate"
    case expected = "Expected"
    case future = "Future"
    case past = "Past"
    case unknown = "Unknown"
}

public enum CapSeverity: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case extreme = "Extreme"
    case severe = "Severe"
    case moderate = "Moderate"
    case minor = "Minor"
    case unknown = "Unknown"
}

public enum CapCertainty: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case observed = "Observed"
    case likely = "Likely"
    case possible = "Possible"
    case unlikely = "Unlikely"
    case unknown = "Unknown"
}

public enum CapCategory: String, Equatable, Hashable, Sendable, Codable, CaseIterable {
    case geo = "Geo"
    case met = "Met"
    case safety = "Safety"
    case security = "Security"
    case rescue = "Rescue"
    case fire = "Fire"
    case health = "Health"
    case env = "Env"
    case transport = "Transport"
    case infra = "Infra"
    case cbrne = "CBRNE"
    case other = "Other"
}

public struct CapReference: Equatable, Hashable, Sendable, Codable {
    public let sender: String
    public let identifier: String
    public let sent: String

    public init(sender: String, identifier: String, sent: String) {
        self.sender = sender
        self.identifier = identifier
        self.sent = sent
    }
}

public struct CapCircle: Equatable, Hashable, Sendable, Codable {
    public let center: LngLat
    public let radiusKm: Double

    public init(center: LngLat, radiusKm: Double) {
        self.center = center
        self.radiusKm = radiusKm
    }
}

public struct CapGeocode: Equatable, Hashable, Sendable, Codable {
    public let valueName: String
    public let value: String

    public init(valueName: String, value: String) {
        self.valueName = valueName
        self.value = value
    }
}

public struct CapArea: Equatable, Hashable, Sendable, Codable {
    public let areaDesc: String
    public let polygons: [AreaGeometry]
    public let circles: [CapCircle]
    public let geocodes: [CapGeocode]

    public init(areaDesc: String, polygons: [AreaGeometry], circles: [CapCircle], geocodes: [CapGeocode]) {
        self.areaDesc = areaDesc
        self.polygons = polygons
        self.circles = circles
        self.geocodes = geocodes
    }
}

public struct CapInfo: Equatable, Hashable, Sendable, Codable {
    public let event: String
    public let category: [CapCategory]
    public let urgency: CapUrgency
    public let severity: CapSeverity
    public let certainty: CapCertainty
    public let areas: [CapArea]
    public let language: String?
    public let headline: String?
    public let description: String?
    public let instruction: String?
    public let web: String?
    public let effective: String?
    public let onset: String?
    public let expires: String?

    public init(
        event: String,
        category: [CapCategory],
        urgency: CapUrgency,
        severity: CapSeverity,
        certainty: CapCertainty,
        areas: [CapArea],
        language: String? = nil,
        headline: String? = nil,
        description: String? = nil,
        instruction: String? = nil,
        web: String? = nil,
        effective: String? = nil,
        onset: String? = nil,
        expires: String? = nil
    ) {
        self.event = event
        self.category = category
        self.urgency = urgency
        self.severity = severity
        self.certainty = certainty
        self.areas = areas
        self.language = language
        self.headline = headline
        self.description = description
        self.instruction = instruction
        self.web = web
        self.effective = effective
        self.onset = onset
        self.expires = expires
    }
}

/// Normalized official alert produced from either CAP 1.2 XML (NTWC) or NWS GeoJSON.
public struct CapAlert: Equatable, Hashable, Sendable, Codable {
    public let id: String
    public let sender: String
    public let sent: String
    public let status: CapStatus
    public let msgType: CapMsgType
    public let scope: CapScope
    public let references: [CapReference]
    public let info: [CapInfo]
    /// True only when status == .actual. Keeps Exercise/Test drills strictly separate from live alerts.
    public let isLive: Bool
    /// 16-hex-character 64-bit FNV-1a fingerprint over normalized fields, used only for deduplication.
    public let contentHash: String

    public init(
        id: String,
        sender: String,
        sent: String,
        status: CapStatus,
        msgType: CapMsgType,
        scope: CapScope,
        references: [CapReference],
        info: [CapInfo],
        isLive: Bool,
        contentHash: String
    ) {
        self.id = id
        self.sender = sender
        self.sent = sent
        self.status = status
        self.msgType = msgType
        self.scope = scope
        self.references = references
        self.info = info
        self.isLive = isLive
        self.contentHash = contentHash
    }
}

public struct CapParseError: Equatable, Hashable, Sendable, Codable {
    public let message: String
    public let path: String?

    public init(message: String, path: String? = nil) {
        self.message = message
        self.path = path
    }
}

public enum CapParseResult: Equatable, Hashable, Sendable {
    case ok(CapAlert)
    case failure([CapParseError])

    public var isOk: Bool {
        if case .ok = self { return true }
        return false
    }

    public var alert: CapAlert? {
        if case .ok(let alert) = self { return alert }
        return nil
    }

    public var errors: [CapParseError] {
        if case .failure(let errors) = self { return errors }
        return []
    }
}

// MARK: - Rules Engine

public enum Freshness: String, Equatable, Hashable, Sendable, Codable {
    case fresh
    case stale
    case missing
}

public struct DataFreshness: Equatable, Hashable, Sendable, Codable {
    public let alerts: Freshness
    public let pack: Freshness

    public init(alerts: Freshness, pack: Freshness) {
        self.alerts = alerts
        self.pack = pack
    }
}

public enum SituationMode: String, Equatable, Hashable, Sendable, Codable {
    case live
    case simulation
}

public enum LowLyingAnswer: String, Equatable, Hashable, Sendable, Codable {
    case yes
    case no
}

/// Pack layers needed to assess whether a GPS position is low-lying during a flash flood.
public struct FloodPackData: Equatable, Hashable, Sendable, Codable {
    public let bounds: BBox?
    public let zones: ZoneSet?
    public let waterways: WaterwayCollection?
    public let graph: RoutingGraph?

    public init(bounds: BBox? = nil, zones: ZoneSet? = nil, waterways: WaterwayCollection? = nil, graph: RoutingGraph? = nil) {
        self.bounds = bounds
        self.zones = zones
        self.waterways = waterways
        self.graph = graph
    }
}

/// All inputs to the stay-or-go rules engine.
public struct Situation: Equatable, Hashable, Sendable, Codable {
    public let hazard: HazardType
    public let zoneStatus: ZoneStatus
    public let officialOrderPresent: Bool
    public let alerts: [CapAlert]
    public let feltStrongShaking: Bool
    public let minutesSinceFeltShaking: Double?
    public let dataFreshness: DataFreshness
    public let mode: SituationMode?
    public let tsunamiSource: TsunamiSource?
    public let timeWindowMinutes: Double?
    public let location: LngLat?
    public let floodPack: FloodPackData?
    public let lowLyingAnswer: LowLyingAnswer?

    public init(
        hazard: HazardType,
        zoneStatus: ZoneStatus,
        officialOrderPresent: Bool,
        alerts: [CapAlert],
        feltStrongShaking: Bool,
        minutesSinceFeltShaking: Double? = nil,
        dataFreshness: DataFreshness,
        mode: SituationMode? = nil,
        tsunamiSource: TsunamiSource? = nil,
        timeWindowMinutes: Double? = nil,
        location: LngLat? = nil,
        floodPack: FloodPackData? = nil,
        lowLyingAnswer: LowLyingAnswer? = nil
    ) {
        self.hazard = hazard
        self.zoneStatus = zoneStatus
        self.officialOrderPresent = officialOrderPresent
        self.alerts = alerts
        self.feltStrongShaking = feltStrongShaking
        self.minutesSinceFeltShaking = minutesSinceFeltShaking
        self.dataFreshness = dataFreshness
        self.mode = mode
        self.tsunamiSource = tsunamiSource
        self.timeWindowMinutes = timeWindowMinutes
        self.location = location
        self.floodPack = floodPack
        self.lowLyingAnswer = lowLyingAnswer
    }
}

public enum DecisionAction: String, Equatable, Hashable, Sendable, Codable {
    case goNow = "GO_NOW"
    case go = "GO"
    case stay = "STAY"
    case noData = "NO_DATA"
}

public enum DecisionMode: String, Equatable, Hashable, Sendable, Codable {
    case foot
    case drive
    case shelter
}

public struct Decision: Equatable, Hashable, Sendable, Codable {
    public let action: DecisionAction
    public let mode: DecisionMode?
    public let reasons: [String]
    public let firstActions: [String]?
    public let timeWindowMinutes: Double?
    public let avoidWater: Bool?
    public let citationIds: [String]
    public let matchedRuleId: String?

    public init(
        action: DecisionAction,
        mode: DecisionMode?,
        reasons: [String],
        firstActions: [String]? = nil,
        timeWindowMinutes: Double? = nil,
        avoidWater: Bool? = nil,
        citationIds: [String],
        matchedRuleId: String?
    ) {
        self.action = action
        self.mode = mode
        self.reasons = reasons
        self.firstActions = firstActions
        self.timeWindowMinutes = timeWindowMinutes
        self.avoidWater = avoidWater
        self.citationIds = citationIds
        self.matchedRuleId = matchedRuleId
    }
}

// MARK: - Routing & Live Progress

public enum TravelMode: String, Equatable, Hashable, Sendable, Codable {
    case walk
    case drive
}

public enum EdgeFlag: String, Equatable, Hashable, Sendable, Codable {
    case bridge
    case closed
    case unpaved
    case water
}

public struct RoutingNode: Equatable, Hashable, Sendable, Codable {
    public let id: String
    public let coordinates: LngLat
    /// Ground elevation in meters from a Digital Elevation Model (DEM), used for Tobler slope speed.
    public let elevationM: Double

    public init(id: String, coordinates: LngLat, elevationM: Double) {
        self.id = id
        self.coordinates = coordinates
        self.elevationM = elevationM
    }
}

public struct RoutingEdge: Equatable, Hashable, Sendable, Codable {
    public let id: String
    public let from: String
    public let to: String
    public let lengthM: Double
    public let modes: [TravelMode]
    public let flags: [EdgeFlag]
    public let name: String?
    public let ref: String?
    /// Optional polyline vertices from start to end for drawing curved roads and sampling hazard depth.
    public let coordinates: [LngLat]?

    public init(
        id: String,
        from: String,
        to: String,
        lengthM: Double,
        modes: [TravelMode],
        flags: [EdgeFlag],
        name: String? = nil,
        ref: String? = nil,
        coordinates: [LngLat]? = nil
    ) {
        self.id = id
        self.from = from
        self.to = to
        self.lengthM = lengthM
        self.modes = modes
        self.flags = flags
        self.name = name
        self.ref = ref
        self.coordinates = coordinates
    }
}

public struct RoutingGraph: Equatable, Hashable, Sendable, Codable {
    public let nodes: [RoutingNode]
    public let edges: [RoutingEdge]

    public init(nodes: [RoutingNode], edges: [RoutingEdge] = []) {
        self.nodes = nodes
        self.edges = edges
    }

    private enum CodingKeys: String, CodingKey { case nodes, edges }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.nodes = try c.decode([RoutingNode].self, forKey: .nodes)
        self.edges = try c.decodeIfPresent([RoutingEdge].self, forKey: .edges) ?? []
    }
}

/// Kind of evacuation point:
/// - assemblyArea: official pre-planned gathering area on high ground
/// - ves: Vertical Evacuation Structure (confirmed built tower/berm)
/// - highGround: designated high ground outside the tsunami zone
/// - computedBoundaryNode: fallback point auto-generated at the zone edge
/// - custom: user-saved custom evacuation point
public enum SafePointKind: String, Equatable, Hashable, Sendable, Codable {
    case assemblyArea = "assembly-area"
    case publishedLocalAssemblyArea = "published-local-assembly-area"
    case ves
    case highGround = "high-ground"
    case routeHighEnd = "route-high-end"
    case computedBoundaryNode = "computed-boundary-node"
    case custom
}

public struct SafePoint: Equatable, Hashable, Sendable, Codable {
    public let id: String
    public let name: String?
    public let kind: SafePointKind
    public let coordinates: LngLat
    public let nodeId: String?
    public let sourceId: String?

    public var displayName: String { name ?? id }

    public init(
        id: String,
        name: String? = nil,
        kind: SafePointKind,
        coordinates: LngLat,
        nodeId: String? = nil,
        sourceId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.coordinates = coordinates
        self.nodeId = nodeId
        self.sourceId = sourceId
    }
}

public enum RouteManeuver: String, Equatable, Hashable, Sendable, Codable {
    case start
    case turnLeft = "turn-left"
    case turnRight = "turn-right"
    case uTurn = "u-turn"
    case `continue` = "continue"
    case arrive
}

public struct RouteStep: Equatable, Hashable, Sendable, Codable {
    public let maneuver: RouteManeuver
    public let coordinates: LngLat
    public let coordinateIndex: Int?
    public let distanceM: Double
    public let instruction: String
    public let name: String?
    public let edgeName: String?
    public let ref: String?
    public let bearingBeforeDeg: Double?
    public let bearingAfterDeg: Double?

    public init(
        maneuver: RouteManeuver,
        coordinates: LngLat,
        coordinateIndex: Int? = nil,
        distanceM: Double,
        instruction: String,
        name: String? = nil,
        edgeName: String? = nil,
        ref: String? = nil,
        bearingBeforeDeg: Double? = nil,
        bearingAfterDeg: Double? = nil
    ) {
        self.maneuver = maneuver
        self.coordinates = coordinates
        self.coordinateIndex = coordinateIndex
        self.distanceM = distanceM
        self.instruction = instruction
        self.name = name
        self.edgeName = edgeName
        self.ref = ref
        self.bearingBeforeDeg = bearingBeforeDeg
        self.bearingAfterDeg = bearingAfterDeg
    }
}

public struct RouteRequest: Equatable, Hashable, Sendable, Codable {
    public let start: LngLat
    public let mode: TravelMode
    public let avoidWater: Bool?
    public let closedEdgeIds: [String]?
    public let walkSpeedMps: Double?

    public init(
        start: LngLat,
        mode: TravelMode,
        avoidWater: Bool? = nil,
        closedEdgeIds: [String]? = nil,
        walkSpeedMps: Double? = nil
    ) {
        self.start = start
        self.mode = mode
        self.avoidWater = avoidWater
        self.closedEdgeIds = closedEdgeIds
        self.walkSpeedMps = walkSpeedMps
    }
}

public struct ComputedRoute: Equatable, Hashable, Sendable, Codable {
    public let targetSafePointId: String
    public let pathNodeIds: [String]
    public let coordinates: [LngLat]
    public let distanceM: Double
    public let etaSeconds: Double
    public let snapDistanceM: Double
    public let steps: [RouteStep]

    public init(
        targetSafePointId: String,
        pathNodeIds: [String],
        coordinates: [LngLat],
        distanceM: Double,
        etaSeconds: Double,
        snapDistanceM: Double,
        steps: [RouteStep]
    ) {
        self.targetSafePointId = targetSafePointId
        self.pathNodeIds = pathNodeIds
        self.coordinates = coordinates
        self.distanceM = distanceM
        self.etaSeconds = etaSeconds
        self.snapDistanceM = snapDistanceM
        self.steps = steps
    }
}

public enum RouteResult: Equatable, Hashable, Sendable {
    case ok(ComputedRoute)
    case unreachable(snapDistanceM: Double?)
}

public enum RerouteFailureReason: String, Equatable, Hashable, Sendable {
    case invalidPosition = "invalid-position"
    case offGraph = "off-graph"
    case noRoute = "no-route"
}

public enum RerouteResult: Equatable, Hashable, Sendable {
    case ok(ComputedRoute)
    case unreachable(reason: RerouteFailureReason, snapDistanceM: Double?)
}

/// One live GPS fix fed into RouteProgressTracker. Never stored or transmitted.
public struct NavigationFix: Equatable, Hashable, Sendable {
    public let lat: Double
    public let lon: Double
    /// Horizontal accuracy radius in meters (from CLLocation.horizontalAccuracy).
    public let accuracyM: Double

    public init(lat: Double, lon: Double, accuracyM: Double) {
        self.lat = lat
        self.lon = lon
        self.accuracyM = accuracyM
    }
}

public struct RouteProgressOptions: Equatable, Hashable, Sendable {
    public let offRouteEnterM: Double
    public let offRouteExitM: Double
    public let offRouteEnterFixes: Int
    public let offRouteExitFixes: Int
    public let arrivalRadiusM: Double

    public init(
        offRouteEnterM: Double = 30,
        offRouteExitM: Double = 20,
        offRouteEnterFixes: Int = 3,
        offRouteExitFixes: Int = 2,
        arrivalRadiusM: Double = 25
    ) {
        self.offRouteEnterM = offRouteEnterM
        self.offRouteExitM = offRouteExitM
        self.offRouteEnterFixes = offRouteEnterFixes
        self.offRouteExitFixes = offRouteExitFixes
        self.arrivalRadiusM = arrivalRadiusM
    }
}

public struct RouteProgressSnapshot: Equatable, Hashable, Sendable {
    public let stepIndex: Int
    public let distanceToNextManeuverM: Double
    public let distanceRemainingM: Double
    public let timeRemainingSeconds: Double
    public let snappedPosition: LngLat
    public let alongRouteDistanceM: Double
    public let offRouteDistanceM: Double
    public let offRoute: Bool
    public let arrived: Bool
}
