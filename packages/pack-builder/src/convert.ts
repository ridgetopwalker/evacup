import {
  haversineDistance, isAreaFlags, isAreaGeometry, isLngLat, isPointMetadata, isRecord, isSafePointKind, isZoneSemantics,
  pointInPolygon,
} from "@evacup/core";
import type {
  AreaFlags, AreaGeometry, BBox, EdgeFlag, HazardType, LineGeometry, LngLat, RouteMode, RoutingEdge, RoutingGraph,
  RoutingNode, SafePoint, SafetyGeometry, SafetyGeometryCheck, SafetyInventoryLayer, WaterwayCollection, Zone,
  ZoneSemantics,
} from "@evacup/core";
import { areaTouchesBounds, clipArea, clipSegment, insideBounds, lineGeometry, mergeSegments, positionKey } from "./geometry.js";
import { assertIndependentFeature, featureId, readFeatures, requiredText } from "./inputs.js";
import type { Feature, InputArtifact } from "./inputs.js";
import { publishedLocalAttributionKey, waNoticePlaceholders } from "./licenses.js";

export type Overlay = AreaFlags & {
  id: string;
  sourceId: string;
  geometry: SafetyGeometry | { type: "Point"; coordinates: LngLat };
  name?: string;
  minutes?: number;
  scenario?: string;
};

export interface LayerConversion<T> {
  output: T;
  layer: SafetyInventoryLayer;
  checks: SafetyGeometryCheck[];
  audit: { id: string; intersects: boolean; status: string }[];
}

type Outcome = { intersects: boolean; reason?: string };
type Retained<T> = Outcome & { value?: T; geometry?: { source: SafetyGeometry; output: SafetyGeometry } };
const outside: Outcome = { intersects: false };
const boundaryOnly: Outcome = { intersects: true, reason: "Intersection has no polygon area" };

function convertLayer<T>(
  input: InputArtifact,
  convert: (feature: Feature) => Retained<T>,
): LayerConversion<T[]> {
  const { id: sourceId, dataset, version } = input.source;
  const output: T[] = [];
  const outputFeatureIds: string[] = [];
  const inputFeatureIds: string[] = [];
  const exclusions: { featureId: string; reason: string }[] = [];
  const checks: SafetyGeometryCheck[] = [];
  const audit = readFeatures(input).map((feature) => {
    const { id } = feature;
    try {
      if (input.origin === "dogami") assertIndependentFeature(feature, "osm");
      else {
        if (input.origin === "osm") assertIndependentFeature(feature, "dogami");
        if (hasDogamiMarker(feature)) throw new Error("DOGAMI data found without a DOGAMI source declaration");
      }
      const { intersects, value, geometry, reason } = convert(feature);
      if (!intersects) return { id, intersects, status: "outside bbox" };
      inputFeatureIds.push(id);
      if (reason) {
        exclusions.push({ featureId: id, reason });
        return { id, intersects, status: reason };
      }
      if (value !== undefined) {
        output.push(value);
        outputFeatureIds.push(id);
      }
      if (geometry) checks.push({ sourceId, featureId: id, ...geometry });
      return { id, intersects, status: value === undefined ? "missing" : "included" };
    } catch (error) {
      throw new Error(input.path + " feature " + id + ": " + (error instanceof Error ? error.message : "invalid feature"));
    }
  });
  return {
    output, checks, audit,
    layer: { sourceId, dataset, version, inputFeatureIds, outputFeatureIds, exclusions,
      geometryFeatureIds: checks.map(({ featureId }) => featureId) },
  };
}

function hasDogamiMarker(feature: Feature): boolean {
  const dogamiReference = /\bdogami\b|^dogami|department of geology and mineral industries|\botgc[-_. ]?1/i;
  return dogamiReference.test(feature.id) || Object.entries(feature.properties).some(([key, value]) =>
    dogamiReference.test(key) || (/source|provider|agency|dataset|licen[cs]e/i.test(key)
      && dogamiReference.test(JSON.stringify(value))));
}

const hazards = new Set<HazardType>(["tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano"]);

export function convertZones(
  input: InputArtifact, bounds: BBox,
): LayerConversion<Zone[]> & { zoneSemantics?: ZoneSemantics } {
  const washington = input.source.disclaimerSet === "wadnr-wa";
  let zoneSemantics = input.source.zoneSemantics ?? (washington ? "modeled-inundation" : undefined);
  if (washington && zoneSemantics !== "modeled-inundation") {
    throw new Error(input.path + " requires modeled-inundation zoneSemantics for Washington");
  }
  const result = convertLayer<Zone>(input, ({ id, geometry, properties }) => {
    if (!isAreaGeometry(geometry)) throw new Error("Expected Polygon or MultiPolygon");
    const declared = properties.zoneSemantics;
    if (declared !== undefined) {
      if (!isZoneSemantics(declared) || (zoneSemantics !== undefined && declared !== zoneSemantics)) {
        throw new Error("Invalid or mixed zoneSemantics in one layer");
      }
      zoneSemantics = declared;
    }
    const clipped = clipArea(geometry, bounds);
    if (!clipped) return areaTouchesBounds(geometry, bounds) ? boundaryOnly : outside;
    const floodZones = input.path === "flood-zones.geojson";
    const hazard = (properties.hazard ?? (floodZones ? "flood" : "tsunami")) as HazardType;
    const tsunamiSource = properties.tsunamiSource;
    const outsideHazard = properties.outsideHazard;
    if (!hazards.has(hazard) || (floodZones && hazard !== "flood")
      || (tsunamiSource !== undefined && tsunamiSource !== "local" && tsunamiSource !== "distant")
      || (outsideHazard !== undefined && typeof outsideHazard !== "boolean")) {
      throw new Error("Invalid zone hazard, tsunamiSource or outsideHazard");
    }
    return {
      intersects: true,
      value: { id, sourceId: input.source.id, hazard, tsunamiSource, outsideHazard, geometry: clipped },
      geometry: { source: clipped, output: clipped },
    };
  });
  return zoneSemantics === undefined ? result
    : { ...result, zoneSemantics, output: result.output.map((zone) => ({ ...zone, zoneSemantics })) };
}

export function verifyZoneClassification(
  input: InputArtifact, zones: readonly Zone[], testPoints: readonly LngLat[],
): void {
  const source = new Map(readFeatures(input).map(({ id, geometry }) => [id, geometry as AreaGeometry]));
  const output = new Map(zones.map(({ id, geometry }) => [id, geometry]));
  for (const [id, geometry] of source) {
    const clipped = output.get(id);
    if (testPoints.some((point) => pointInPolygon(point, geometry) !== (clipped !== undefined && pointInPolygon(point, clipped)))) {
      throw new Error("zone-classification: " + id + " differs from its unclipped source at a fixed test point");
    }
  }
}

export function convertSafePoints(input: InputArtifact, bounds: BBox): LayerConversion<SafePoint[]> {
  const officialSafePoints: NonNullable<SafetyInventoryLayer["officialSafePoints"]>[number][] = [];
  const result = convertLayer<SafePoint>(input, ({ id, geometry, properties }) => {
    if (!isRecord(geometry) || geometry.type !== "Point" || !isLngLat(geometry.coordinates)) {
      throw new Error("Expected Point with WGS84 coordinates");
    }
    if (!insideBounds(geometry.coordinates, bounds)) return outside;
    const kind = properties.kind ?? "assembly-area";
    if (!isSafePointKind(kind)) throw new Error("Invalid point kind");
    if (!isPointMetadata(properties)) throw new Error("Invalid point metadata");
    if ((input.origin === "dogami" && properties.nodeId !== undefined) || properties.wayId !== undefined) {
      throw new Error("Stored OSM cross-reference on assembly or route point");
    }
    const publishedLocal = kind === "published-local-assembly-area";
    const { tier, insideModeledHazard, score, candidateReview } = properties;
    const attributionKey = properties.attributionKey ?? (publishedLocal ? input.source.attributionKey : undefined)
      ?? (publishedLocal && properties.attribution === undefined ? publishedLocalAttributionKey : undefined);
    const attribution = properties.attribution ?? (attributionKey === publishedLocalAttributionKey
      ? waNoticePlaceholders[publishedLocalAttributionKey]
      : attributionKey === undefined ? undefined : `[TEST ONLY: ${attributionKey}]`);
    const official = kind !== "computed-boundary-node" && !publishedLocal
      && (input.origin === "dogami" || properties.official === true || (input.origin === "wadnr" && tier === 1));
    const builtVes = official && kind === "ves" && properties.built === true;
    if (kind === "ves" && !builtVes) {
      const reason = "Vertical evacuation structure lacks official confirmation that it is built";
      if (official) officialSafePoints.push({ featureId: id, safePointId: id, unreachableReason: reason });
      return { intersects: true, reason };
    }
    if (official) officialSafePoints.push({ featureId: id, safePointId: id, builtVes: builtVes || undefined });
    const name = properties.name === undefined ? undefined : requiredText(properties.name, "point name");
    return {
      intersects: true,
      value: { id, sourceId: input.source.id, coordinates: geometry.coordinates, kind, name,
        tier, insideModeledHazard, attribution, attributionKey, score, candidateReview },
    };
  });
  return { ...result, layer: { ...result.layer, officialSafePoints } };
}

function readPaths(geometry: unknown): readonly (readonly LngLat[])[] {
  if (!isRecord(geometry) || (geometry.type !== "LineString" && geometry.type !== "MultiLineString")) {
    throw new Error("Expected LineString or MultiLineString");
  }
  const paths = geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
  if (!Array.isArray(paths) || paths.length === 0
    || !paths.every((line) => Array.isArray(line) && line.length >= 2 && line.every(isLngLat))) {
    throw new Error("Invalid WGS84 line coordinates");
  }
  return paths;
}

function segments(path: readonly LngLat[], bounds: BBox) {
  return path.slice(1).map((end, index) => clipSegment([path[index], end], bounds));
}

function clipLines(geometry: unknown, bounds: BBox): Retained<LineGeometry> {
  const clippedLines = readPaths(geometry).map((path) => segments(path, bounds));
  const paths = clippedLines.flatMap(mergeSegments);
  if (paths.length) return { intersects: true, value: lineGeometry(paths) };
  return clippedLines.some((line) => line.some(Boolean))
    ? { intersects: true, reason: "Only touches the bbox at a point" } : outside;
}

export function convertWaterways(input: InputArtifact, bounds: BBox) {
  return convertLayer<WaterwayCollection["features"][number]>(input, ({ id, geometry }) => {
    const { value: clipped, ...outcome } = clipLines(geometry, bounds);
    if (!clipped) return outcome;
    return {
      ...outcome, value: { type: "Feature", id, geometry: clipped, properties: null },
      geometry: { source: clipped, output: clipped },
    };
  });
}

export function convertOverlay(input: InputArtifact, bounds: BBox): LayerConversion<Overlay[]> {
  return convertLayer(input, ({ id, geometry, properties }) => {
    const wave = input.path === "wave-arrival.geojson";
    let clipped: Overlay["geometry"] | null;
    if (wave && isAreaGeometry(geometry)) {
      clipped = clipArea(geometry, bounds);
      if (!clipped && areaTouchesBounds(geometry, bounds)) return boundaryOnly;
    } else if (wave && isRecord(geometry) && geometry.type === "Point" && isLngLat(geometry.coordinates)) {
      clipped = insideBounds(geometry.coordinates, bounds) ? { type: "Point", coordinates: geometry.coordinates } : null;
    } else {
      const { value, ...outcome } = clipLines(geometry, bounds);
      if (!value) return outcome;
      clipped = value;
    }
    if (!clipped) return outside;
    const minutes = properties.minutes;
    if (wave && (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0)) {
      throw new Error("Expected nonnegative wave-arrival minutes");
    }
    const name = properties.name === undefined ? undefined : requiredText(properties.name, "overlay name");
    const scenario = properties.scenario === undefined ? undefined : requiredText(properties.scenario, "overlay scenario");
    let routeFlags: AreaFlags = {};
    if (!wave) {
      if (!isAreaFlags(properties)) throw new Error("Invalid route flags");
      const { farFromAssemblyPoint, noWalkPath, bridgeDependent, tightTiming } = properties;
      routeFlags = { farFromAssemblyPoint, noWalkPath, bridgeDependent, tightTiming };
    }
    return {
      intersects: true, value: { id, sourceId: input.source.id, geometry: clipped, name, scenario,
        minutes: typeof minutes === "number" && wave ? minutes : undefined, ...routeFlags },
      geometry: clipped.type === "Point" ? undefined : { source: clipped, output: clipped },
    };
  });
}

export function elevationSampler(input: InputArtifact): (point: LngLat) => number {
  const grid = input.data;
  if (!isRecord(grid) || !isLngLat(grid.origin) || !Array.isArray(grid.step) || grid.step.length !== 2
    || !grid.step.every((step) => typeof step === "number" && Number.isFinite(step) && step > 0)
    || !Array.isArray(grid.rows) || grid.rows.length < 2 || !Array.isArray(grid.rows[0]) || grid.rows[0].length < 2) {
    throw new Error("Expected an elevation grid with a WGS84 origin, positive step and at least two rows and columns");
  }
  const { origin, step, rows } = grid;
  const width = rows[0].length;
  if (!rows.every((row) => Array.isArray(row) && row.length === width && row.every((value) =>
    value === null || (typeof value === "number" && Number.isFinite(value))))) throw new Error("Invalid elevation grid row");
  return ([lng, lat]) => {
    const x = (lng - origin[0]) / step[0];
    const y = (lat - origin[1]) / step[1];
    const maxX = width - 1;
    const maxY = rows.length - 1;
    function index(value: number, max: number) {
      const nearest = Math.round(value);
      return Math.abs(value - nearest) < 1e-9 ? nearest : Math.min(max, value);
    }
    if (x < -1e-9 || x > maxX + 1e-9 || y < -1e-9 || y > maxY + 1e-9) {
      throw new Error("Elevation grid does not cover a routing node");
    }
    const ix = index(x, maxX);
    const iy = index(y, maxY);
    const x0 = Math.floor(ix);
    const y0 = Math.floor(iy);
    const dx = ix - x0;
    const dy = iy - y0;
    let elevation = 0;
    for (const [row, vertical] of [[y0, 1 - dy], [y0 + 1, dy]]) {
      for (const [column, horizontal] of [[x0, 1 - dx], [x0 + 1, dx]]) {
        const weight = vertical * horizontal;
        if (!weight) continue;
        const value = rows[row][column];
        if (value === null) throw new Error("Missing elevation at a routing node");
        elevation += value * weight;
      }
    }
    if (!Number.isFinite(elevation)) throw new Error("Invalid interpolated elevation at a routing node");
    return elevation;
  };
}

const roadHighways = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
  "residential", "living_street", "service", "track", "road", "motorway_link", "trunk_link", "primary_link",
  "secondary_link", "tertiary_link"]);
const footHighways = new Set(["path", "footway", "pedestrian", "steps", "cycleway", "bridleway", "corridor"]);
const blocked = new Set(["no", "private", "use_sidepath"]);
const permitted = new Set(["yes", "designated", "permissive", "destination"]);
const isAffirmative = (value: unknown) => value === "yes" || value === "true" || value === true || value === "1";

function travelModes(tags: Record<string, unknown>): RouteMode[] {
  const highway = typeof tags.highway === "string" ? tags.highway : "";
  const road = roadHighways.has(highway);
  const walk = footHighways.has(highway) || (road && !/^(motorway|trunk)/.test(highway));
  const access = (value: unknown, defaultAllowed: boolean) => permitted.has(String(value))
    || (defaultAllowed && !blocked.has(String(value)) && !blocked.has(String(tags.access)));
  const modes: RouteMode[] = [];
  if (access(tags.foot, walk)) modes.push("walk");
  if (access(tags.motorcar ?? tags.motor_vehicle ?? tags.vehicle, road)) modes.push("drive");
  return modes;
}

function directionalModes(modes: RouteMode[], tags: Record<string, unknown>, reverse: boolean): RouteMode[] {
  return modes.filter((mode) => {
    const direction = mode === "walk" ? tags["oneway:foot"]
      : tags["oneway:motor_vehicle"] ?? tags.oneway ?? (tags.junction === "roundabout" || tags.highway === "motorway" ? "yes" : undefined);
    return direction === "-1" ? reverse : !isAffirmative(direction) || !reverse;
  });
}

function edgeFlags(tags: Record<string, unknown>): EdgeFlag[] {
  const flags: EdgeFlag[] = [];
  const negative = ["no", "false", "0"];
  if ((tags.bridge !== undefined && !negative.includes(String(tags.bridge)))
    || (tags.bridge === undefined && Number(tags.layer) > 0
      && (tags.tunnel === undefined || negative.includes(String(tags.tunnel))))) {
    flags.push("bridge");
  }
  if (isAffirmative(tags.closed)) flags.push("closed");
  if (isAffirmative(tags.ford) || isAffirmative(tags.water)) flags.push("water");
  if (["unpaved", "gravel", "dirt", "ground", "sand"].includes(String(tags.surface))) flags.push("unpaved");
  return flags;
}

export function convertGraph(
  input: InputArtifact, bounds: BBox, sampleElevation: (point: LngLat) => number,
): LayerConversion<RoutingGraph> {
  const nodes = new Map<string, RoutingNode>();
  const result = convertLayer<RoutingEdge[]>(input, (feature) => {
    // The graph also accepts synthetic ways and preserves their source IDs.
    if (input.origin !== "osm") assertIndependentFeature(feature, "dogami");
    const { id, geometry, properties } = feature;
    const paths = readPaths(geometry);
    const clipped = paths.map((path) => segments(path, bounds));
    if (!clipped.some((parts) => parts.some(Boolean))) return outside;
    const sourcePaths = clipped.flatMap(mergeSegments);
    if (!sourcePaths.length) return { intersects: true, reason: "Only touches the bbox at a point" };
    const tags = properties.tags ?? properties;
    if (!isRecord(tags)) throw new Error("Expected OSM tags object");
    const modes = travelModes(tags);
    if (!modes.length) return { intersects: true, reason: "No supported walk or drive access in the source tags" };
    const flags = edgeFlags(tags);
    const name = tags.name === undefined ? undefined : requiredText(tags.name, "way name");
    const ref = tags.ref === undefined ? undefined : requiredText(tags.ref, "way ref");

    const rawIds = properties.nodeIds;
    if (input.origin === "osm" && rawIds === undefined) throw new Error("OSM ways require explicit nodeIds");
    const ids = rawIds === undefined ? undefined
      : isRecord(geometry) && geometry.type === "LineString" ? [rawIds] : rawIds;
    if (ids !== undefined && (!Array.isArray(ids) || ids.length !== paths.length
      || !ids.every((part, index) => Array.isArray(part) && part.length === paths[index].length))) {
      throw new Error("nodeIds must follow the geometry positions");
    }

    const edges: RoutingEdge[] = [];
    const outputPaths = clipped.flatMap((parts, part) => {
      const path = paths[part];
      const nodeIds = ids?.[part];
      return mergeSegments(parts.map((segment, index) => {
        if (!segment || positionKey(segment[0]) === positionKey(segment[1])) return null;
        const edgeId = encodeURIComponent(id) + "/" + part + "/" + index;
        function getNode(point: LngLat, end: number): RoutingNode {
          const originalIndex = index + end;
          const onSourceNode = positionKey(point) === positionKey(path[originalIndex]);
          const nodeId = nodeIds === undefined ? "coord:" + positionKey(point)
            : onSourceNode ? "osm-node:" + featureId(nodeIds[originalIndex]) : "clip:" + edgeId + "/" + end;
          const existing = nodes.get(nodeId);
          if (existing) {
            if (positionKey(existing.coordinates) !== positionKey(point)) throw new Error("OSM node ID has conflicting coordinates");
            return existing;
          }
          const node = { id: nodeId, coordinates: point, elevationM: sampleElevation(point) };
          nodes.set(nodeId, node);
          return node;
        }
        const from = getNode(segment[0], 0);
        const to = getNode(segment[1], 1);
        const lengthM = haversineDistance(from.coordinates, to.coordinates);
        if (from === to || lengthM <= 0) throw new Error("Routing segment has zero length");
        const forward = directionalModes(modes, tags, false);
        const reverse = directionalModes(modes, tags, true);
        const evidence: [LngLat, LngLat] = [from.coordinates, to.coordinates];
        if (forward.length) edges.push({ id: edgeId + "/f", wayId: id, from: from.id, to: to.id,
          coordinates: evidence, modes: forward, flags, name, ref, lengthM });
        if (reverse.length) edges.push({ id: edgeId + "/r", wayId: id, from: to.id, to: from.id,
          coordinates: [evidence[1], evidence[0]], modes: reverse, flags, name, ref, lengthM });
        return evidence;
      }));
    });
    return { intersects: true, value: edges.length ? edges : undefined,
      geometry: { source: lineGeometry(sourcePaths), output: lineGeometry(outputPaths) } };
  });
  return { ...result, output: { nodes: [...nodes.values()], edges: result.output.flat() } };
}

export function snapForSafety(graph: RoutingGraph, points: readonly SafePoint[]): SafePoint[] {
  const nodes = [...graph.nodes].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return points.map((point) => {
    let closest: RoutingNode | undefined;
    let distance = Infinity;
    for (const node of nodes) {
      const next = haversineDistance(point.coordinates, node.coordinates);
      if (next < distance) {
        closest = node;
        distance = next;
      }
    }
    return { ...point, nodeId: closest?.id };
  });
}
