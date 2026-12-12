/**
 * Converts source GeoJSON layers into pack data: evacuation zones, assembly
 * areas, the routing graph, overlays, and waterways. Each feature is clipped to
 * the pack bbox and checked for license separation, and every feature's fate
 * (included, excluded and why, or outside the bbox) is recorded for the audit
 * and the core pack checks.
 *
 * Terms: an "inundation zone" (Washington calls it a "modeled flooding area") is
 * the area a tsunami model expects to flood. A VES (vertical evacuation structure)
 * is a building or berm built to be climbed above tsunami waves.
 */
import {
  haversineDistance, isAreaFlags, isAreaGeometry, isLngLat, isPointMetadata, isRecord, isSafePointKind, isZoneSemantics,
  pointInPolygon, POINT_SOURCE_PROFILES, resolvePointSourceProfile,
} from "@evacup/core";
import type {
  AreaFlags, AreaGeometry, BBox, EdgeFlag, HazardType, LineGeometry, LngLat, RouteMode, RoutingEdge, RoutingGraph,
  RoutingNode, SafePoint, SafetyGeometry, SafetyGeometryCheck, SafetyInventoryLayer, WaterwayCollection, Zone,
  ZoneSemantics,
} from "@evacup/core";
import { areaTouchesBounds, clipArea, clipSegment, insideBounds, lineGeometry, mergeSegments, positionKey } from "./geometry.js";
import { assertIndependentFeature, featureId, hasDogamiReference, readFeatures, requiredText } from "./inputs.js";
import type { Feature, InputArtifact } from "./inputs.js";
import { isOdblDerivative, publishedLocalAttributionKey, waNoticePlaceholders } from "./licenses.js";

/** A route line or wave-arrival feature (area, line, or point) drawn on the map as context. */
export type Overlay = AreaFlags & {
  id: string;
  sourceId: string;
  geometry: SafetyGeometry | { type: "Point"; coordinates: LngLat };
  name?: string;
  minutes?: number;
  scenario?: string;
};

/**
 * Result of converting one input layer: the pack data, the inventory entry for
 * the core checks, geometry pairs (source vs output) for the clipping checks,
 * and a per-feature audit trail.
 */
export interface LayerConversion<T> {
  output: T;
  layer: SafetyInventoryLayer;
  checks: SafetyGeometryCheck[];
  audit: { id: string; intersects: boolean; status: string }[];
}

type Outcome = { intersects: boolean; reason?: string };
// What a per-feature converter returns: whether it touches the bbox, an exclusion
// reason if any, the converted value, and the geometry to check.
type Retained<T> = Outcome & { value?: T; geometry?: { source: SafetyGeometry; output: SafetyGeometry } };
const outside: Outcome = { intersects: false };
const boundaryOnly: Outcome = { intersects: true, reason: "Intersection has no polygon area" };

/**
 * Shared loop over a layer's features. Before conversion it enforces license
 * separation: DOGAMI features may not carry OSM references, OSM features may not
 * carry DOGAMI references, and no undeclared source may contain DOGAMI markers.
 * Any error is rethrown with the file and feature ID so the build log points at
 * the bad feature.
 */
function convertLayer<T>(
  input: InputArtifact,
  convert: (feature: Feature) => Retained<T>,
  features = readFeatures(input),
): LayerConversion<T[]> {
  const { id: sourceId, dataset, version } = input.source;
  const output: T[] = [];
  const outputFeatureIds: string[] = [];
  const inputFeatureIds: string[] = [];
  const exclusions: { featureId: string; reason: string }[] = [];
  const checks: SafetyGeometryCheck[] = [];
  const audit = features.map((feature) => {
    const { id } = feature;
    try {
      if (input.origin === "dogami") assertIndependentFeature(feature, "osm");
      else {
        if (isOdblDerivative(input)) assertIndependentFeature(feature, "dogami");
        if (hasDogamiMarker(feature)) throw new Error("DOGAMI data found without a DOGAMI source declaration");
      }
      const { intersects, value, geometry, reason } = convert(feature);
      // Features outside the bbox are not counted as inputs of this pack at all.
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

/**
 * Looks for DOGAMI in the feature ID, any property key, or the value of a
 * source, provider, agency, dataset, license or citation property.
 */
function hasDogamiMarker(feature: Feature): boolean {
  return hasDogamiReference(feature.id) || Object.entries(feature.properties).some(([key, value]) =>
    hasDogamiReference(key) || (/source|provider|agency|dataset|licen[cs]e|citation|reference/i.test(key)
      && hasDogamiReference(JSON.stringify(value) ?? "")));
}

const hazards = new Set<HazardType>(["tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano"]);

/**
 * Converts hazard zone polygons, clipped to the bbox. Zones default to hazard
 * "tsunami" (or "flood" in flood-zones.geojson). Zone semantics say what a
 * polygon means: Washington (WA DNR) layers must be "modeled-inundation", and one
 * layer may not mix semantics. A feature-level value applies to the whole layer.
 */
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
    // Touching the bbox only along an edge or a corner counts as intersecting but
    // yields no area, so it is recorded as an exclusion rather than silently dropped.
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

/**
 * Clipping check: at each fixed test point, being inside the clipped zone must
 * match being inside the original unclipped zone. A mismatch means the clipper
 * damaged the polygon, and the build stops.
 */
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

/** Assigns points to declared datasets and keeps the input feature order in the pack. */
export function convertSafePoints(input: InputArtifact, bounds: BBox, sources: ReadonlyMap<string, InputArtifact>) {
  const features = readFeatures(input);
  const grouped = new Map<InputArtifact, Feature[]>([[input, []]]);
  const usedReferences = new Set<string>();
  for (const feature of features) {
    const source = pointSource(input, feature, sources, usedReferences);
    const group = grouped.get(source) ?? [];
    group.push(feature);
    grouped.set(source, group);
  }
  for (const [reference, source] of sources) {
    if (!grouped.has(source)) throw new Error(`Unused point source dataset ${source.source.id}`);
    if (reference !== source.source.id && !usedReferences.has(reference)) {
      throw new Error(`Unused featureSourceIds reference ${reference} for point source ${source.source.id}`);
    }
  }
  const groups = [...grouped].map(([source, group]) => ({ input: source, ...convertPointLayer(source, bounds, group) }));
  const pointsById = new Map(groups.flatMap(({ output }) => output.map((point) => [point.id, point] as const)));
  return { output: features.flatMap(({ id }) => pointsById.get(id) ?? []), groups };
}

function pointSource(
  input: InputArtifact, { id, properties }: Feature, sources: ReadonlyMap<string, InputArtifact>, usedReferences: Set<string>,
): InputArtifact {
  if (properties.sourceId === undefined) return input;
  const reference = requiredText(properties.sourceId, input.path + " feature " + id + " sourceId");
  const declared = sources.get(reference);
  if (declared) {
    usedReferences.add(reference);
    return declared;
  }

  // Oregon and Washington prep also use sourceId for stable feature references.
  // Map those references back to the file dataset when its profile confirms them.
  if (reference === id) {
    const profile = input.origin === "dogami"
      ? POINT_SOURCE_PROFILES["dogami-or"]
      : resolvePointSourceProfile({ id }, input.source);
    if (profile && (profile.exactIds.includes(id) || profile.idPrefixes.some((prefix) => id.startsWith(prefix)))) return input;
  }
  throw new Error(input.path + " feature " + id + ": Undeclared point source ID " + reference);
}

/**
 * Converts assembly areas and other evacuation points (point features inside the bbox).
 *
 * Rules:
 * - "Official" means from DOGAMI, flagged `official: true`, or WA DNR tier 1
 *   (tier 1 is official agency data), excluding `computed-boundary-node` and
 *   `published-local-assembly-area` points. Official points are listed in the
 *   inventory so the core checks can confirm none was lost.
 * - A VES is used only if official data confirms it is built (`built: true`);
 *   otherwise it is excluded with a reason.
 * - Points may not store `wayId`, and DOGAMI points may not store `nodeId`
 *   (license separation).
 * - Published local assembly areas get an attribution key. When no attribution
 *   text exists yet, a "[TEST ONLY: ...]" placeholder is used (licenses.ts).
 */
function convertPointLayer(input: InputArtifact, bounds: BBox, features: Feature[]): LayerConversion<SafePoint[]> {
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
  }, features);
  return { ...result, layer: { ...result.layer, officialSafePoints } };
}

/** Reads a LineString or MultiLineString as a list of paths, each with at least two positions. */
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

/** Clips each consecutive pair of positions to the bbox; null marks a segment that is fully outside. */
function segments(path: readonly LngLat[], bounds: BBox) {
  return path.slice(1).map((end, index) => clipSegment([path[index], end], bounds));
}

/** Clips a line feature and rejoins the clipped pieces into continuous paths. */
function clipLines(geometry: unknown, bounds: BBox): Retained<LineGeometry> {
  const clippedLines = readPaths(geometry).map((path) => segments(path, bounds));
  const paths = clippedLines.flatMap(mergeSegments);
  if (paths.length) return { intersects: true, value: lineGeometry(paths) };
  return clippedLines.some((line) => line.some(Boolean))
    ? { intersects: true, reason: "Only touches the bbox at a point" } : outside;
}

/** Converts waterway lines (used by the flood assessment's distance-to-water check). */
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

/**
 * Converts route lines (routes.geojson) and wave-arrival features
 * (wave-arrival.geojson: areas or points with nonnegative `minutes`). Route lines
 * carry the area flags (far from an assembly area, no walk path, bridge-dependent,
 * tight timing).
 */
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

/**
 * Builds a function that reads ground elevation from a regular grid (the DEM,
 * digital elevation model, prepared as elevation.json).
 *
 * Grid layout: `origin` is the [lng, lat] of rows[0][0]; column x is at
 * origin lng + x * step[0], and row y at origin lat + y * step[1]. With a positive
 * step, row 0 is the southern edge.
 *
 * Values are bilinearly interpolated from the four surrounding cells. Positions
 * within 1e-9 cells of a grid line snap to it, so rounding error never reads past
 * the edge. Every routing node must be covered, and any needed cell that is
 * null (no data) fails the build rather than guessing.
 */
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
    // Bilinear weights. A zero weight skips the cell, so a node exactly on the last
    // row or column never reads past the grid.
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

// OSM `highway` values treated as roads (drivable by default).
const roadHighways = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
  "residential", "living_street", "service", "track", "road", "motorway_link", "trunk_link", "primary_link",
  "secondary_link", "tertiary_link"]);
// OSM `highway` values for paths, walkable by default.
const footHighways = new Set(["path", "footway", "pedestrian", "steps", "cycleway", "bridleway", "corridor"]);
// OSM access values that block a mode, and values that explicitly allow it.
const blocked = new Set(["no", "private", "use_sidepath"]);
const permitted = new Set(["yes", "designated", "permissive", "destination"]);
const isAffirmative = (value: unknown) => value === "yes" || value === "true" || value === true || value === "1";

/**
 * Decides walk and drive access from OSM tags. Walking defaults to allowed on
 * paths and on roads except motorways and trunk roads; driving defaults to
 * allowed on roads. A mode-specific tag (`foot`, or `motorcar` / `motor_vehicle`
 * / `vehicle`, most specific first) that explicitly allows a mode always wins.
 * Otherwise a blocking value on the mode tag or on the general `access` tag
 * removes the default.
 */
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

/**
 * Filters modes for one travel direction along the way. Walking follows only
 * `oneway:foot`; driving follows `oneway:motor_vehicle`, then `oneway`, and treats
 * roundabouts and motorways as one-way by default. "yes", "true", or "1" mean
 * one-way along the drawing direction, "-1" one-way against it, and anything
 * else (including "reversible") two-way.
 */
function directionalModes(modes: RouteMode[], tags: Record<string, unknown>, reverse: boolean): RouteMode[] {
  return modes.filter((mode) => {
    const direction = mode === "walk" ? tags["oneway:foot"]
      : tags["oneway:motor_vehicle"] ?? tags.oneway ?? (tags.junction === "roundabout" || tags.highway === "motorway" ? "yes" : undefined);
    return direction === "-1" ? reverse : !isAffirmative(direction) || !reverse;
  });
}

/**
 * Hazard flags for an edge, from OSM tags. "bridge" covers a bridge tag, or a
 * raised `layer` with no bridge tag and no tunnel. Bridge flags are kept as
 * evacuation-critical data (docs/RELEVANCE.md). Prepared data can mark a
 * closure explicitly with `closed=yes`, `closed=true` or `closed=1` (boolean
 * true also works). `access=no` is evaluated by travel mode, and construction
 * highways are outside the default supported road and path classes.
 * Broader closure semantics are a routing-policy decision parked for Sean.
 */
function edgeFlags(tags: Record<string, unknown>): EdgeFlag[] {
  const flags: EdgeFlag[] = [];
  const negative = ["no", "false", "0"];
  if ((tags.bridge !== undefined && !negative.includes(String(tags.bridge)))
    || (tags.bridge === undefined && Number(tags.layer) > 0
      && (tags.tunnel === undefined || negative.includes(String(tags.tunnel))))) {
    flags.push("bridge");
  }
  if (isAffirmative(tags.closed)) flags.push("closed");
  if ((tags.ford !== undefined && !negative.includes(String(tags.ford))) || isAffirmative(tags.water)) flags.push("water");
  if (["unpaved", "gravel", "dirt", "ground", "sand"].includes(String(tags.surface))) flags.push("unpaved");
  return flags;
}

/**
 * Builds the routing graph from way lines. Each clipped segment becomes up to two
 * directed edges (forward "/f" and reverse "/r") carrying the allowed modes.
 *
 * Node IDs:
 * - "osm-node:<id>" when the position is an original OSM node (OSM ways must
 *   supply `nodeIds`, so ways that share a node join up);
 * - "clip:<edge>/<end>" for a new end point created by bbox clipping;
 * - "coord:<lng,lat>" for synthetic ways without node IDs (joined by position).
 * Every node gets a ground elevation from the DEM sampler.
 */
export function convertGraph(
  input: InputArtifact, bounds: BBox, sampleElevation: (point: LngLat) => number,
): LayerConversion<RoutingGraph> & { skippedDegenerateSegments: number } {
  const nodes = new Map<string, RoutingNode>();
  let skippedDegenerateSegments = 0;
  const result = convertLayer<RoutingEdge[]>(input, (feature) => {
    // The graph also accepts synthetic ways and preserves their source IDs.
    if (!isOdblDerivative(input)) assertIndependentFeature(feature, "dogami");
    const { id, geometry, properties } = feature;
    const paths = readPaths(geometry);
    const clipped = paths.map((path) => segments(path, bounds));
    let intersects = false;
    let hasLine = false;
    let repeatedPositions = 0;
    for (const [part, path] of paths.entries()) {
      clipped[part].forEach((segment, index) => {
        if (!segment) return;
        intersects = true;
        if (positionKey(segment[0]) !== positionKey(segment[1])) hasLine = true;
        else if (positionKey(path[index]) === positionKey(path[index + 1])) repeatedPositions++;
      });
    }
    if (!intersects) return outside;
    const degenerateWay = { intersects: true, reason: "All intersecting routing segments are degenerate" };
    if (!hasLine && !repeatedPositions) return { intersects: true, reason: "Only touches the bbox at a point" };
    const tags = properties.tags ?? properties;
    if (!isRecord(tags)) throw new Error("Expected OSM tags object");
    const modes = travelModes(tags);
    if (modes.length) skippedDegenerateSegments += repeatedPositions;
    if (!hasLine) return degenerateWay;
    if (!modes.length) return { intersects: true, reason: "No supported walk or drive access in the source tags" };
    const flags = edgeFlags(tags);
    const name = tags.name === undefined ? undefined : requiredText(tags.name, "way name");
    const ref = tags.ref === undefined ? undefined : requiredText(tags.ref, "way ref");

    const rawIds = properties.nodeIds;
    if (input.origin === "osm" && rawIds === undefined) throw new Error("OSM ways require explicit nodeIds");
    // `nodeIds` mirrors the geometry: one list per path, one ID per position.
    const ids = rawIds === undefined ? undefined
      : isRecord(geometry) && geometry.type === "LineString" ? [rawIds] : rawIds;
    if (ids !== undefined && (!Array.isArray(ids) || ids.length !== paths.length
      || !ids.every((part, index) => Array.isArray(part) && part.length === paths[index].length))) {
      throw new Error("nodeIds must follow the geometry positions");
    }

    const edges: RoutingEdge[] = [];
    const sourceSegments = clipped.map((parts) => [...parts]);
    const outputPaths = clipped.flatMap((parts, part) => {
      const path = paths[part];
      const nodeIds = ids?.[part];
      return mergeSegments(parts.map((segment, index) => {
        if (!segment || positionKey(segment[0]) === positionKey(segment[1])) return segment;
        const edgeId = encodeURIComponent(id) + "/" + part + "/" + index;
        function getNodeId(point: LngLat, end: number): string {
          const originalIndex = index + end;
          const onSourceNode = positionKey(point) === positionKey(path[originalIndex]);
          return nodeIds === undefined ? "coord:" + positionKey(point)
            : onSourceNode ? "osm-node:" + featureId(nodeIds[originalIndex]) : "clip:" + edgeId + "/" + end;
        }
        const fromId = getNodeId(segment[0], 0);
        const toId = getNodeId(segment[1], 1);
        const from = nodes.get(fromId);
        const to = nodes.get(toId);
        const evidence: [LngLat, LngLat] = [from?.coordinates ?? segment[0], to?.coordinates ?? segment[1]];
        if (fromId === toId || evidence.some((point, end) => positionKey(point) !== positionKey(segment[end]))) {
          throw new Error("OSM node ID has conflicting coordinates");
        }
        const lengthM = haversineDistance(evidence[0], evidence[1]);
        if (lengthM <= 0) {
          skippedDegenerateSegments++;
          // Exclude this segment from both paths used by the fidelity check.
          sourceSegments[part][index] = null;
          return null;
        }
        if (!from) nodes.set(fromId, { id: fromId, coordinates: evidence[0], elevationM: sampleElevation(evidence[0]) });
        if (!to) nodes.set(toId, { id: toId, coordinates: evidence[1], elevationM: sampleElevation(evidence[1]) });
        const forward = directionalModes(modes, tags, false);
        const reverse = directionalModes(modes, tags, true);
        if (forward.length) edges.push({ id: edgeId + "/f", wayId: id, from: fromId, to: toId,
          coordinates: evidence, modes: forward, flags, name, ref, lengthM });
        if (reverse.length) edges.push({ id: edgeId + "/r", wayId: id, from: toId, to: fromId,
          coordinates: [evidence[1], evidence[0]], modes: reverse, flags, name, ref, lengthM });
        return evidence;
      }));
    });
    if (!edges.length) return degenerateWay;
    return { intersects: true, value: edges,
      geometry: { source: lineGeometry(sourceSegments.flatMap(mergeSegments)), output: lineGeometry(outputPaths) } };
  });
  return { ...result, output: { nodes: [...nodes.values()], edges: result.output.flat() }, skippedDegenerateSegments };
}

/**
 * Attaches each assembly area to its nearest graph node by straight-line distance.
 * Nodes are sorted by ID first so ties always resolve the same way. There is no
 * maximum distance, so a point far from every road still gets a node.
 * Linear scan: O(points × nodes).
 */
export function snapForSafety(graph: RoutingGraph, points: readonly SafePoint[]) {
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
    return { point: { ...point, nodeId: closest?.id }, distanceM: closest && distance };
  });
}
