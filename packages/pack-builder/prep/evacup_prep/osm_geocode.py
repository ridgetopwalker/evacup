"""Deterministic OSM geocoding for published local assembly areas (v3 §4.2).

Pure Python standard library at import time. The real-data PBF reader lazily
imports ``osmium`` (pyosmium) inside ``load_osm_elements()`` and
``resolve_search_bounds_from_pbf()``. Unit tests use the in-memory element model
or the explicitly test-only JSON fixture loader.
"""

from __future__ import annotations

import json
import math
from collections import defaultdict, deque
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from .common import point_in_bounds, quantize_coord
from .settings import Bounds

# Mean Earth radius in metres; the same value as core's earthRadiusM (geo/path.ts),
# so distances agree between the prep scripts and the app.
EARTH_RADIUS_M = 6_371_008.8
_RAD = math.pi / 180.0
_EPS = 1e-12

# Street-type abbreviations treated as equal when matching names ("Rd" == "Road").
STREET_SUFFIX_MAP: dict[str, str] = {
    "rd": "road",
    "road": "road",
    "dr": "drive",
    "drive": "drive",
    "st": "street",
    "street": "street",
    "ave": "avenue",
    "avenue": "avenue",
    "pl": "place",
    "place": "place",
    "ln": "lane",
    "lane": "lane",
}

VALID_GEOCODE_METHODS = frozenset({"osm-intersection", "osm-way-extent", "osm-feature-centroid"})


class GeocodeError(ValueError):
    """Raised when an entry cannot be uniquely and unambiguously geocoded from OSM."""


class OsmReadError(RuntimeError):
    """Raised when reading or parsing an OSM PBF file via pyosmium fails."""


# Minimal OSM element model: just IDs, coordinates, member lists, and tags. Both the
# PBF reader and the test fixture loader produce these.
@dataclass(frozen=True)
class OsmNode:
    id: int
    lon: float
    lat: float
    tags: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class OsmWay:
    id: int
    node_ids: tuple[int, ...]
    tags: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class OsmRelationMember:
    type: Literal["n", "w", "r"]
    ref: int
    role: str = ""


@dataclass(frozen=True)
class OsmRelation:
    id: int
    members: tuple[OsmRelationMember, ...]
    tags: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class OsmDataset:
    """In-memory subset of OSM elements indexed by integer OSM ID."""

    nodes: Mapping[int, OsmNode]
    ways: Mapping[int, OsmWay]
    relations: Mapping[int, OsmRelation] = field(default_factory=dict)

    def sorted_nodes(self) -> list[OsmNode]:
        return [self.nodes[k] for k in sorted(self.nodes)]

    def sorted_ways(self) -> list[OsmWay]:
        return [self.ways[k] for k in sorted(self.ways)]

    def sorted_relations(self) -> list[OsmRelation]:
        return [self.relations[k] for k in sorted(self.relations)]


# The candidate review always passes every value from candidate-checks.v1.json; these
# defaults apply only when a caller passes no params (for example tests). Numeric distances are in metres.
@dataclass(frozen=True)
class GeocodeParams:
    """Geocoding thresholds loaded from ``candidate-checks.v1.json``."""

    search_bounds_buffer_m: float = 2500.0
    search_bounds_max_cluster_span_m: float = 25000.0
    allow_alt_name_match: bool = False
    intersection_cluster_m: float = 25.0
    parking_near_m: float = 60.0
    snap_max_m: float = 30.0
    intersection_uncertainty_m: float = 10.0
    way_extent_lateral_uncertainty_m: float = 10.0


# The search bbox worked out from named places, with the places used (kept for the audit).
@dataclass(frozen=True)
class ResolvedSearchBounds:
    bounds: Bounds
    buffer_m: float
    matched_places: tuple[dict[str, Any], ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "bounds": [round(v, 7) for v in self.bounds],
            "bufferM": self.buffer_m,
            "matchedPlaces": [dict(item) for item in self.matched_places],
        }


@dataclass(frozen=True)
class GeocodeResult:
    """Deterministic result of geocoding one brochure entry against OSM."""

    geocode_method: str
    point: list[float]
    extent: dict[str, Any] | None
    osm_ids: tuple[str, ...]
    uncertainty_m: float
    matched_names: tuple[str, ...]
    snapped_way_ids: tuple[int, ...] = ()
    snapped_node_id: int | None = None
    snap_distance_m: float | None = None
    matched_feature_ids: tuple[str, ...] = ()
    matched_anchors: tuple[dict[str, Any], ...] = ()
    stretch_node_ids: tuple[int, ...] = ()
    stretch_way_ids: tuple[int, ...] = ()
    stretch_length_m: float | None = None
    parking_area_m2: float | None = None
    selected_parking_id: str | None = None
    clustered_node_ids: tuple[str, ...] = ()
    cluster_spread_m: float | None = None

    # Camel-case dictionary for the candidate-review audit JSON; optional fields appear only when set.
    def to_metadata(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "geocodeMethod": self.geocode_method,
            "matchedNames": list(self.matched_names),
            "osmIds": list(self.osm_ids),
            "point": list(self.point),
            "uncertaintyM": self.uncertainty_m,
        }
        if self.extent is not None:
            out["extent"] = self.extent
        if self.matched_anchors:
            out["matchedAnchors"] = [dict(a) for a in self.matched_anchors]
        if self.snapped_node_id is not None:
            out["snappedNodeId"] = f"n{self.snapped_node_id}"
        if self.snapped_way_ids:
            out["snappedWayIds"] = [f"w{wid}" for wid in self.snapped_way_ids]
        if self.snap_distance_m is not None:
            out["snapDistanceM"] = round(self.snap_distance_m, 2)
        if self.selected_parking_id is not None:
            out["selectedParkingId"] = self.selected_parking_id
        if self.clustered_node_ids:
            out["clusteredNodeIds"] = list(self.clustered_node_ids)
        if self.cluster_spread_m is not None:
            out["clusterSpreadM"] = round(self.cluster_spread_m, 2)
        return out


# ---------------------------------------------------------------------------
# Pure-stdlib geodesic and local-equirectangular geometry helpers
# ---------------------------------------------------------------------------


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance in metres using mean Earth radius matching core."""
    dlat = (lat2 - lat1) * _RAD * 0.5
    dlon = (lon2 - lon1) * _RAD * 0.5
    a = (
        math.sin(dlat) ** 2
        + math.cos(lat1 * _RAD) * math.cos(lat2 * _RAD) * math.sin(dlon) ** 2
    )
    a = min(1.0, max(0.0, a))
    return 2.0 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def to_local_xy_m(lon: float, lat: float, ref_lon: float, ref_lat: float) -> tuple[float, float]:
    """Deterministic local equirectangular projection in metres around ``(ref_lon, ref_lat)``."""
    cos_lat = math.cos(ref_lat * _RAD)
    mx = (lon - ref_lon) * _RAD * EARTH_RADIUS_M * cos_lat
    my = (lat - ref_lat) * _RAD * EARTH_RADIUS_M
    return (mx, my)


def from_local_xy_m(mx: float, my: float, ref_lon: float, ref_lat: float) -> tuple[float, float]:
    """Inverse local equirectangular projection around ``(ref_lon, ref_lat)``."""
    cos_lat = math.cos(ref_lat * _RAD)
    lat = ref_lat + my / (_RAD * EARTH_RADIUS_M)
    lon = ref_lon + (mx / (_RAD * EARTH_RADIUS_M * cos_lat) if abs(cos_lat) > _EPS else 0.0)
    return (lon, lat)


def _point_to_segment_dist_xy(
    px: float,
    py: float,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
) -> tuple[float, float, float]:
    """Return ``(distance, closest_x, closest_y)`` from point to segment in planar coords."""
    dx = x2 - x1
    dy = y2 - y1
    seg_len2 = dx * dx + dy * dy
    if seg_len2 <= _EPS:
        return (math.hypot(px - x1, py - y1), x1, y1)
    t = ((px - x1) * dx + (py - y1) * dy) / seg_len2
    t = min(1.0, max(0.0, t))
    cx = x1 + t * dx
    cy = y1 + t * dy
    return (math.hypot(px - cx, py - cy), cx, cy)


# True when two planar segments touch or cross, allowing a tiny tolerance (_EPS).
def _segments_intersect_xy(
    a1: tuple[float, float],
    a2: tuple[float, float],
    b1: tuple[float, float],
    b2: tuple[float, float],
) -> bool:
    if (
        max(a1[0], a2[0]) < min(b1[0], b2[0]) - _EPS
        or max(b1[0], b2[0]) < min(a1[0], a2[0]) - _EPS
        or max(a1[1], a2[1]) < min(b1[1], b2[1]) - _EPS
        or max(b1[1], b2[1]) < min(a1[1], a2[1]) - _EPS
    ):
        return False

    def _cross(o: tuple[float, float], p: tuple[float, float], q: tuple[float, float]) -> float:
        return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])

    def _on_seg(p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]) -> bool:
        return (
            min(p[0], r[0]) - _EPS <= q[0] <= max(p[0], r[0]) + _EPS
            and min(p[1], r[1]) - _EPS <= q[1] <= max(p[1], r[1]) + _EPS
        )

    o1 = _cross(a1, a2, b1)
    o2 = _cross(a1, a2, b2)
    o3 = _cross(b1, b2, a1)
    o4 = _cross(b1, b2, a2)

    if ((o1 > _EPS and o2 < -_EPS) or (o1 < -_EPS and o2 > _EPS)) and (
        (o3 > _EPS and o4 < -_EPS) or (o3 < -_EPS and o4 > _EPS)
    ):
        return True
    if abs(o1) <= _EPS and _on_seg(a1, b1, a2):
        return True
    if abs(o2) <= _EPS and _on_seg(a1, b2, a2):
        return True
    if abs(o3) <= _EPS and _on_seg(b1, a1, b2):
        return True
    if abs(o4) <= _EPS and _on_seg(b1, a2, b2):
        return True
    return False


def point_in_ring_xy(px: float, py: float, ring: Sequence[tuple[float, float]]) -> str:
    """Return ``'boundary'``, ``'inside'``, or ``'outside'`` in planar coordinates."""
    if len(ring) < 3:
        return "outside"
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        # Within 1e-9 m of an edge counts as on the boundary; otherwise standard ray casting.
        dist, _, _ = _point_to_segment_dist_xy(px, py, x1, y1, x2, y2)
        if dist <= 1e-9:
            return "boundary"
        if (y1 > py) != (y2 > py):
            x_int = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            if px < x_int:
                inside = not inside
    return "inside" if inside else "outside"


def point_in_polygon_lonlat(
    lon: float,
    lat: float,
    polygon_rings: Sequence[Sequence[tuple[float, float]]],
) -> bool:
    """Return True iff ``(lon, lat)`` lies inside or on boundary of ``polygon_rings``."""
    if not polygon_rings:
        return False
    # Project around the query point itself, so the point is (0, 0) in local metres.
    outer = [to_local_xy_m(x, y, lon, lat) for x, y in polygon_rings[0]]
    status = point_in_ring_xy(0.0, 0.0, outer)
    if status == "outside":
        return False
    if status == "boundary":
        return True
    for hole in polygon_rings[1:]:
        hole_xy = [to_local_xy_m(x, y, lon, lat) for x, y in hole]
        if point_in_ring_xy(0.0, 0.0, hole_xy) == "inside":
            return False
    return True


def ring_area_and_centroid_xy(
    ring: Sequence[tuple[float, float]],
) -> tuple[float, float, float]:
    """Return ``(signed_area, cx, cy)`` for a closed or open planar ring."""
    pts = list(ring)
    if len(pts) < 3:
        return (0.0, 0.0, 0.0)
    if pts[0] != pts[-1]:
        pts.append(pts[0])
    area2 = 0.0
    cx_acc = 0.0
    cy_acc = 0.0
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        # Shoelace terms; the centroid uses the standard polygon-centroid formula.
        cross = x0 * y1 - x1 * y0
        area2 += cross
        cx_acc += (x0 + x1) * cross
        cy_acc += (y0 + y1) * cross
    area = 0.5 * area2
    # Degenerate (zero-area) ring: fall back to the mean of its vertices.
    if abs(area) <= _EPS:
        mean_x = sum(p[0] for p in pts[:-1]) / max(1, len(pts) - 1)
        mean_y = sum(p[1] for p in pts[:-1]) / max(1, len(pts) - 1)
        return (0.0, mean_x, mean_y)
    return (area, cx_acc / (3.0 * area2), cy_acc / (3.0 * area2))


def polygon_area_and_centroid_lonlat(
    polygon_rings: Sequence[Sequence[tuple[float, float]]],
) -> tuple[float, tuple[float, float]]:
    """Return ``(area_m2, (centroid_lon, centroid_lat))`` for a polygon with optional holes."""
    if not polygon_rings or len(polygon_rings[0]) < 3:
        return (0.0, (0.0, 0.0))
    outer_raw = polygon_rings[0]
    # Project around the outer ring's mean vertex. Holes subtract their area and
    # area-weighted centroid.
    ref_lon = sum(p[0] for p in outer_raw) / len(outer_raw)
    ref_lat = sum(p[1] for p in outer_raw) / len(outer_raw)

    outer_xy = [to_local_xy_m(x, y, ref_lon, ref_lat) for x, y in outer_raw]
    o_area, o_cx, o_cy = ring_area_and_centroid_xy(outer_xy)
    net_area = abs(o_area)
    weighted_x = net_area * o_cx
    weighted_y = net_area * o_cy

    for hole in polygon_rings[1:]:
        h_xy = [to_local_xy_m(x, y, ref_lon, ref_lat) for x, y in hole]
        h_area, h_cx, h_cy = ring_area_and_centroid_xy(h_xy)
        h_abs = abs(h_area)
        net_area -= h_abs
        weighted_x -= h_abs * h_cx
        weighted_y -= h_abs * h_cy

    if net_area <= _EPS:
        return (0.0, (ref_lon, ref_lat))
    cx = weighted_x / net_area
    cy = weighted_y / net_area
    return (net_area, from_local_xy_m(cx, cy, ref_lon, ref_lat))


def _geometries_distance_m(
    geom_a: tuple[str, Any],
    geom_b: tuple[str, Any],
) -> float:
    """Return minimum distance in metres (0.0 if intersecting) between two simple geometries.

    Each geometry tuple is ``("point", (lon, lat))``, ``("line", [(lon, lat), ...])``,
    or ``("polygons", [[[ (lon, lat), ... ], ...], ...])`` (list of polygons with rings).
    """

    def _collect_pts(geom: tuple[str, Any]) -> list[tuple[float, float]]:
        kind, data = geom
        if kind == "point":
            return [data]
        if kind == "line":
            return list(data)
        pts: list[tuple[float, float]] = []
        for poly in data:
            for ring in poly:
                pts.extend(ring)
        return pts

    pts_a = _collect_pts(geom_a)
    pts_b = _collect_pts(geom_b)
    if not pts_a or not pts_b:
        return math.inf

    # Work in local metres around the mean of all vertices of both geometries.
    ref_lon = (sum(p[0] for p in pts_a) + sum(p[0] for p in pts_b)) / (len(pts_a) + len(pts_b))
    ref_lat = (sum(p[1] for p in pts_a) + sum(p[1] for p in pts_b)) / (len(pts_a) + len(pts_b))

    def _to_xy(geom: tuple[str, Any]) -> tuple[str, Any]:
        kind, data = geom
        if kind == "point":
            return ("point", to_local_xy_m(data[0], data[1], ref_lon, ref_lat))
        if kind == "line":
            return ("line", [to_local_xy_m(x, y, ref_lon, ref_lat) for x, y in data])
        return (
            "polygons",
            [
                [[to_local_xy_m(x, y, ref_lon, ref_lat) for x, y in ring] for ring in poly]
                for poly in data
            ],
        )

    xy_a = _to_xy(geom_a)
    xy_b = _to_xy(geom_b)

    def _point_in_polys_xy(pt: tuple[float, float], polys: Sequence[Sequence[Sequence[tuple[float, float]]]]) -> bool:
        for poly in polys:
            if not poly:
                continue
            status = point_in_ring_xy(pt[0], pt[1], poly[0])
            if status == "outside":
                continue
            if status == "boundary":
                return True
            if all(point_in_ring_xy(pt[0], pt[1], hole) != "inside" for hole in poly[1:]):
                return True
        return False

    def _extract_segments_and_pts(
        geom_xy: tuple[str, Any],
    ) -> tuple[list[tuple[tuple[float, float], tuple[float, float]]], list[tuple[float, float]]]:
        kind, data = geom_xy
        if kind == "point":
            return ([], [data])
        if kind == "line":
            segs = [(data[i], data[i + 1]) for i in range(len(data) - 1)]
            return (segs, list(data))
        segs = []
        pts = []
        for poly in data:
            for ring in poly:
                pts.extend(ring)
                for i in range(len(ring) - 1):
                    segs.append((ring[i], ring[i + 1]))
                if len(ring) >= 3 and ring[0] != ring[-1]:
                    segs.append((ring[-1], ring[0]))
        return (segs, pts)

    segs_a, verts_a = _extract_segments_and_pts(xy_a)
    segs_b, verts_b = _extract_segments_and_pts(xy_b)

    # Containment checks for polygons
    if xy_a[0] == "polygons":
        for pt in verts_b:
            if _point_in_polys_xy(pt, xy_a[1]):
                return 0.0
    if xy_b[0] == "polygons":
        for pt in verts_a:
            if _point_in_polys_xy(pt, xy_b[1]):
                return 0.0

    # Segment-segment intersection checks
    for sa1, sa2 in segs_a:
        for sb1, sb2 in segs_b:
            if _segments_intersect_xy(sa1, sa2, sb1, sb2):
                return 0.0

    # No overlap: the answer is the smallest vertex-to-segment or vertex-to-vertex
    # distance in either direction. This is a brute-force O(n * m) search.
    best = math.inf
    for pt in verts_a:
        for sb1, sb2 in segs_b:
            d, _, _ = _point_to_segment_dist_xy(pt[0], pt[1], sb1[0], sb1[1], sb2[0], sb2[1])
            if d < best:
                best = d
        for qb in verts_b:
            d = math.hypot(pt[0] - qb[0], pt[1] - qb[1])
            if d < best:
                best = d
    for pt in verts_b:
        for sa1, sa2 in segs_a:
            d, _, _ = _point_to_segment_dist_xy(pt[0], pt[1], sa1[0], sa1[1], sa2[0], sa2[1])
            if d < best:
                best = d
    return best


def _canonicalize_ring_coords(
    ring: Sequence[tuple[float, float]],
    *,
    is_exterior: bool,
) -> list[list[float]]:
    """Quantize, wind (CCW exterior / CW hole), and rotate ring to deterministic start."""
    q = [quantize_coord(x, y) for x, y in ring]
    deduped: list[list[float]] = [q[0]]
    for pt in q[1:]:
        if pt != deduped[-1]:
            deduped.append(pt)
    if deduped and deduped[0] != deduped[-1]:
        deduped.append(deduped[0])
    if len(deduped) < 4:
        return deduped
    area, _, _ = ring_area_and_centroid_xy([(p[0], p[1]) for p in deduped])
    if (area > 0) != is_exterior:
        deduped = list(reversed(deduped))
    open_pts = deduped[:-1]
    min_idx = min(range(len(open_pts)), key=lambda i: (open_pts[i][0], open_pts[i][1]))
    rotated = open_pts[min_idx:] + open_pts[:min_idx]
    rotated.append(rotated[0])
    return rotated


# ---------------------------------------------------------------------------
# Name & tag matching (v3 §4.2)
# ---------------------------------------------------------------------------


def normalize_feature_name(name: str) -> str:
    """Case-insensitive, whitespace-normalized name for non-street OSM features."""
    return " ".join(name.strip().lower().split())


def normalize_street_name(name: str) -> str:
    """Normalize a street name with case, whitespace, and suffix equivalence.

    Supports Road/Rd, Drive/Dr, Street/St, Avenue/Ave, Place/Pl, Lane/Ln.
    """
    tokens = [tok.rstrip(".") for tok in name.strip().lower().split() if tok.rstrip(".")]
    if not tokens:
        return ""
    # Normalize street type suffix on the last token (or penultimate if trailing cardinal direction)
    if len(tokens) >= 2 and tokens[-1] in STREET_SUFFIX_MAP:
        tokens[-1] = STREET_SUFFIX_MAP[tokens[-1]]
    elif (
        len(tokens) >= 3
        and tokens[-1] in {"n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"}
        and tokens[-2] in STREET_SUFFIX_MAP
    ):
        tokens[-2] = STREET_SUFFIX_MAP[tokens[-2]]
    return " ".join(tokens)


def extract_tag_names(tags: Mapping[str, str], *, allow_alt_name: bool = False) -> list[str]:
    """Return candidate OSM name values from ``tags`` (``name``, plus ``alt_name``/``old_name`` if allowed)."""
    names: list[str] = []
    primary = tags.get("name")
    if isinstance(primary, str) and primary.strip():
        names.append(primary.strip())
    if allow_alt_name:
        for key in ("alt_name", "old_name"):
            extra = tags.get(key)
            if isinstance(extra, str) and extra.strip():
                for part in extra.split(";"):
                    if part.strip():
                        names.append(part.strip())
    return names


def tags_match(tags: Mapping[str, str], required: Mapping[str, str]) -> bool:
    """Return True iff every ``key: value`` pair in ``required`` matches ``tags`` (``'*'`` = any non-empty)."""
    for key, expected in required.items():
        actual = tags.get(key)
        if not isinstance(actual, str) or not actual.strip():
            return False
        if expected != "*" and actual.strip().lower() != expected.strip().lower():
            return False
    return True


# True for any OSM way with a non-empty `highway` tag (roads, paths, and so on).
def is_highway_way(way: OsmWay) -> bool:
    val = way.tags.get("highway")
    return isinstance(val, str) and bool(val.strip())


def way_matches_street_name(
    way: OsmWay,
    target_name: str,
    *,
    allow_alt_name: bool = False,
) -> str | None:
    """If ``way`` is a ``highway=*`` way matching ``target_name``, return the matched raw name."""
    if not is_highway_way(way):
        return None
    norm_target = normalize_street_name(target_name)
    if not norm_target:
        return None
    for candidate in extract_tag_names(way.tags, allow_alt_name=allow_alt_name):
        if normalize_street_name(candidate) == norm_target:
            return candidate
    return None


# A way's (lon, lat) list, or None if any of its nodes is missing from the dataset.
def _way_coords(way: OsmWay, dataset: OsmDataset) -> list[tuple[float, float]] | None:
    coords: list[tuple[float, float]] = []
    for nid in way.node_ids:
        node = dataset.nodes.get(nid)
        if node is None:
            return None
        coords.append((node.lon, node.lat))
    return coords


# True when at least one of the way's nodes lies in the bounds. A way that crosses the
# bounds without a node inside does not count.
def _way_touches_bounds(way: OsmWay, dataset: OsmDataset, bounds: Bounds) -> bool:
    for nid in way.node_ids:
        node = dataset.nodes.get(nid)
        if node is not None and point_in_bounds(node.lon, node.lat, bounds):
            return True
    return False


def _assemble_way_rings(
    way_ids: Sequence[int],
    dataset: OsmDataset,
) -> list[list[tuple[float, float]]]:
    """Assemble OSM multipolygon member ways into closed coordinate rings deterministically."""
    closed_rings: list[list[tuple[float, float]]] = []
    open_chains: list[list[int]] = []

    # Ways with any missing node are skipped, so a ring that needs them is not built.
    for wid in way_ids:
        way = dataset.ways.get(wid)
        if way is None or len(way.node_ids) < 2:
            continue
        if any(nid not in dataset.nodes for nid in way.node_ids):
            continue
        if len(way.node_ids) >= 4 and way.node_ids[0] == way.node_ids[-1]:
            closed_rings.append([(dataset.nodes[nid].lon, dataset.nodes[nid].lat) for nid in way.node_ids])
        else:
            open_chains.append(list(way.node_ids))

    # Stitch open chains end-to-end
    # Greedy stitching: keep extending the current chain at either end with any remaining
    # chain that shares an end node (reversing it if needed) until it closes or nothing
    # fits. Chains that never close are dropped.
    remaining = list(open_chains)
    while remaining:
        current = remaining.pop(0)
        progressed = True
        while progressed and current[0] != current[-1]:
            progressed = False
            for idx, seg in enumerate(remaining):
                if seg[0] == current[-1]:
                    current.extend(seg[1:])
                    remaining.pop(idx)
                    progressed = True
                    break
                if seg[-1] == current[-1]:
                    current.extend(reversed(seg[:-1]))
                    remaining.pop(idx)
                    progressed = True
                    break
                if seg[-1] == current[0]:
                    current = seg[:-1] + current
                    remaining.pop(idx)
                    progressed = True
                    break
                if seg[0] == current[0]:
                    current = list(reversed(seg[1:])) + current
                    remaining.pop(idx)
                    progressed = True
                    break
        if len(current) >= 4 and current[0] == current[-1]:
            closed_rings.append([(dataset.nodes[nid].lon, dataset.nodes[nid].lat) for nid in current])

    return closed_rings


def extract_relation_polygons(
    relation: OsmRelation,
    dataset: OsmDataset,
) -> list[list[list[tuple[float, float]]]]:
    """Assemble multipolygon relation outer/inner rings into GeoJSON-like polygon list."""
    if relation.tags.get("type") != "multipolygon":
        return []
    outer_way_ids = [m.ref for m in relation.members if m.type == "w" and m.role in ("outer", "")]
    inner_way_ids = [m.ref for m in relation.members if m.type == "w" and m.role == "inner"]
    outer_rings = _assemble_way_rings(outer_way_ids, dataset)
    if not outer_rings:
        return []
    inner_rings = _assemble_way_rings(inner_way_ids, dataset)
    polygons: list[list[list[tuple[float, float]]]] = [[outer] for outer in outer_rings]
    # Each hole goes to the first outer ring containing its first point. With a single
    # outer ring, a hole is attached even if that test fails.
    for hole in inner_rings:
        test_pt = hole[0]
        assigned = False
        for poly in polygons:
            if point_in_polygon_lonlat(test_pt[0], test_pt[1], [poly[0]]):
                poly.append(hole)
                assigned = True
                break
        if not assigned and len(polygons) == 1:
            polygons[0].append(hole)
    return polygons


# ---------------------------------------------------------------------------
# Runtime search bounds resolution from named OSM places (no coordinates in doc)
# ---------------------------------------------------------------------------


def expand_bounds_by_meters(bounds: Bounds, buffer_m: float) -> Bounds:
    """Expand WGS84 bounds outward by ``buffer_m`` metres deterministically."""
    west, south, east, north = bounds
    mid_lat = 0.5 * (south + north)
    dlat = buffer_m / (_RAD * EARTH_RADIUS_M)
    # Longitude degrees shrink with latitude; the 0.01 floor avoids dividing by zero near the poles.
    cos_lat = max(0.01, math.cos(mid_lat * _RAD))
    dlon = buffer_m / (_RAD * EARTH_RADIUS_M * cos_lat)
    return (
        max(-180.0, round(west - dlon, 7)),
        max(-90.0, round(south - dlat, 7)),
        min(180.0, round(east + dlon, 7)),
        min(90.0, round(north + dlat, 7)),
    )


def resolve_search_bounds(
    dataset: OsmDataset,
    search_bounds_spec: Mapping[str, Any],
    *,
    params: GeocodeParams | None = None,
) -> ResolvedSearchBounds:
    """Derive a numeric search bounding box at runtime from named OSM place features.

    Handles statewide OSM datasets where a place name might occur in multiple distant
    regions by selecting the unique spatially compact cluster (within
    ``search_bounds_max_cluster_span_m``) containing all required places.
    """
    cfg = params or GeocodeParams()
    if search_bounds_spec.get("strategy") != "osm-places-bbox":
        raise GeocodeError(
            f"Unsupported searchBounds.strategy {search_bounds_spec.get('strategy')!r}"
        )
    place_specs = search_bounds_spec.get("places")
    if not isinstance(place_specs, Sequence) or not place_specs:
        raise GeocodeError("searchBounds.places must be a non-empty list")

    # Collect matching OSM place candidates per spec entry
    candidates_per_spec: list[tuple[Mapping[str, Any], list[dict[str, Any]]]] = []
    # Each place may match nodes and ways (by name or alias, and by tags, default
    # `place=*`). A way's position is the center of its bounding box.
    for spec in place_specs:
        req_name = str(spec["name"])
        aliases = [str(a) for a in spec.get("aliases", ())]
        target_norms = {normalize_feature_name(req_name), *(normalize_feature_name(a) for a in aliases)}
        req_tags = spec.get("tags") or {"place": "*"}

        matched: list[dict[str, Any]] = []
        for node in dataset.sorted_nodes():
            if not tags_match(node.tags, req_tags):
                continue
            for raw_name in extract_tag_names(node.tags, allow_alt_name=cfg.allow_alt_name_match):
                if normalize_feature_name(raw_name) in target_norms:
                    matched.append(
                        {
                            "id": f"n{node.id}",
                            "lon": node.lon,
                            "lat": node.lat,
                            "bbox": (node.lon, node.lat, node.lon, node.lat),
                            "name": raw_name,
                            "queryName": req_name,
                        }
                    )
                    break

        for way in dataset.sorted_ways():
            if not tags_match(way.tags, req_tags):
                continue
            for raw_name in extract_tag_names(way.tags, allow_alt_name=cfg.allow_alt_name_match):
                if normalize_feature_name(raw_name) in target_norms:
                    coords = _way_coords(way, dataset)
                    if coords:
                        lons = [c[0] for c in coords]
                        lats = [c[1] for c in coords]
                        matched.append(
                            {
                                "id": f"w{way.id}",
                                "lon": 0.5 * (min(lons) + max(lons)),
                                "lat": 0.5 * (min(lats) + max(lats)),
                                "bbox": (min(lons), min(lats), max(lons), max(lats)),
                                "name": raw_name,
                                "queryName": req_name,
                            }
                        )
                    break

        matched.sort(key=lambda item: item["id"])
        candidates_per_spec.append((spec, matched))

    required_groups = [
        (spec, cands)
        for spec, cands in candidates_per_spec
        if bool(spec.get("required", True))
    ]
    if not required_groups:
        required_groups = candidates_per_spec

    for spec, cands in required_groups:
        if not cands:
            raise GeocodeError(
                f"Required searchBounds place {spec['name']!r} not found in OSM dataset"
            )

    # Disambiguate required places into a spatially compact cluster
    max_span = cfg.search_bounds_max_cluster_span_m
    valid_combos: list[tuple[float, tuple[dict[str, Any], ...]]] = []

    # Depth-first search over one candidate per required place, pruning any choice
    # farther than max_span from one already chosen. Every complete combination
    # within max_span is recorded with its diameter (largest pairwise distance).
    def _search_combos(idx: int, chosen: list[dict[str, Any]]) -> None:
        if idx == len(required_groups):
            diameter = 0.0
            for i in range(len(chosen)):
                for j in range(i + 1, len(chosen)):
                    d = haversine_m(chosen[i]["lon"], chosen[i]["lat"], chosen[j]["lon"], chosen[j]["lat"])
                    if d > diameter:
                        diameter = d
            if diameter <= max_span:
                valid_combos.append((diameter, tuple(chosen)))
            return
        _, cands = required_groups[idx]
        for cand in cands:
            ok = True
            for prev in chosen:
                if haversine_m(prev["lon"], prev["lat"], cand["lon"], cand["lat"]) > max_span:
                    ok = False
                    break
            if ok:
                chosen.append(cand)
                _search_combos(idx + 1, chosen)
                chosen.pop()

    _search_combos(0, [])

    if not valid_combos:
        raise GeocodeError(
            "Required searchBounds places do not form a compact cluster within "
            f"{max_span:.0f} m"
        )
    # Check if there are multiple spatially distinct clusters (> max_span apart)
    # The most compact combination wins (ties broken by IDs). Any other valid
    # combination centred more than max_span away means the names occur in two
    # separate towns, which is an error rather than a guess.
    valid_combos.sort(key=lambda item: (round(item[0], 3), tuple(c["id"] for c in item[1])))
    best_combo = valid_combos[0][1]
    best_center_lon = sum(c["lon"] for c in best_combo) / len(best_combo)
    best_center_lat = sum(c["lat"] for c in best_combo) / len(best_combo)
    for _, combo in valid_combos[1:]:
        clon = sum(c["lon"] for c in combo) / len(combo)
        clat = sum(c["lat"] for c in combo) / len(combo)
        if haversine_m(best_center_lon, best_center_lat, clon, clat) > max_span:
            raise GeocodeError(
                "Ambiguous searchBounds: multiple spatially separated place clusters matched"
            )

    selected_places: list[dict[str, Any]] = list(best_combo)
    selected_ids = {c["id"] for c in selected_places}

    # Include any optional places that lie within max_span of the cluster center
    for spec, cands in candidates_per_spec:
        if bool(spec.get("required", True)):
            continue
        near = [
            c
            for c in cands
            if c["id"] not in selected_ids
            and haversine_m(best_center_lon, best_center_lat, c["lon"], c["lat"]) <= max_span
        ]
        if near:
            near.sort(
                key=lambda c: (
                    round(haversine_m(best_center_lon, best_center_lat, c["lon"], c["lat"]), 3),
                    c["id"],
                )
            )
            selected_places.append(near[0])
            selected_ids.add(near[0]["id"])

    selected_places.sort(key=lambda c: c["id"])
    # The search bounds are the selected places' boxes, expanded by the buffer.
    west = min(c["bbox"][0] for c in selected_places)
    south = min(c["bbox"][1] for c in selected_places)
    east = max(c["bbox"][2] for c in selected_places)
    north = max(c["bbox"][3] for c in selected_places)
    expanded = expand_bounds_by_meters((west, south, east, north), cfg.search_bounds_buffer_m)

    records = tuple(
        {
            "id": c["id"],
            "name": c["name"],
            "point": quantize_coord(c["lon"], c["lat"]),
            "queryName": c["queryName"],
        }
        for c in selected_places
    )
    return ResolvedSearchBounds(
        bounds=expanded,
        buffer_m=cfg.search_bounds_buffer_m,
        matched_places=records,
    )


# ---------------------------------------------------------------------------
# Geocoding methods (v3 §4.2)
# ---------------------------------------------------------------------------


def geocode_osm_intersection(
    dataset: OsmDataset,
    bounds: Bounds,
    query: Mapping[str, Any],
    *,
    params: GeocodeParams | None = None,
) -> GeocodeResult:
    """Geocode the intersection of two named ``highway=*`` ways inside ``bounds``."""
    cfg = params or GeocodeParams()
    way_names = query.get("wayNames")
    if not isinstance(way_names, Sequence) or isinstance(way_names, (str, bytes)) or len(way_names) != 2:
        raise GeocodeError("osm-intersection requires osmQuery.wayNames with exactly 2 street names")
    name_a, name_b = str(way_names[0]), str(way_names[1])

    ways_a: list[OsmWay] = []
    ways_b: list[OsmWay] = []
    matched_raw_names: set[str] = set()

    for way in dataset.sorted_ways():
        if not _way_touches_bounds(way, dataset, bounds):
            continue
        hit_a = way_matches_street_name(way, name_a, allow_alt_name=cfg.allow_alt_name_match)
        if hit_a is not None:
            ways_a.append(way)
            matched_raw_names.add(hit_a)
        hit_b = way_matches_street_name(way, name_b, allow_alt_name=cfg.allow_alt_name_match)
        if hit_b is not None:
            ways_b.append(way)
            matched_raw_names.add(hit_b)

    if not ways_a:
        raise GeocodeError(f"No highway=* way matched {name_a!r} inside search bounds")
    if not ways_b:
        raise GeocodeError(f"No highway=* way matched {name_b!r} inside search bounds")

    # An intersection is a node shared by a way of each street. Several shared nodes are
    # accepted only if they are all within intersection_cluster_m (for example a
    # divided road); the smallest node ID is then used.
    nodes_a = {nid for w in ways_a for nid in w.node_ids}
    nodes_b = {nid for w in ways_b for nid in w.node_ids}
    shared_ids = sorted(
        nid
        for nid in (nodes_a & nodes_b)
        if nid in dataset.nodes
        and point_in_bounds(dataset.nodes[nid].lon, dataset.nodes[nid].lat, bounds)
    )
    if not shared_ids:
        raise GeocodeError(
            f"Zero shared intersection nodes between {name_a!r} and {name_b!r} inside search bounds"
        )

    cluster_spread_m: float | None = None
    clustered_ids: tuple[str, ...] = ()
    if len(shared_ids) == 1:
        chosen_nid = shared_ids[0]
    else:
        max_spread = 0.0
        for i in range(len(shared_ids)):
            ni = dataset.nodes[shared_ids[i]]
            for j in range(i + 1, len(shared_ids)):
                nj = dataset.nodes[shared_ids[j]]
                d = haversine_m(ni.lon, ni.lat, nj.lon, nj.lat)
                if d > max_spread:
                    max_spread = d
        if max_spread > cfg.intersection_cluster_m:
            raise GeocodeError(
                f"Ambiguous intersection between {name_a!r} and {name_b!r}: "
                f"{len(shared_ids)} shared nodes spread {max_spread:.2f} m > "
                f"{cfg.intersection_cluster_m:.2f} m"
            )
        chosen_nid = shared_ids[0]  # smallest OSM node id
        cluster_spread_m = max_spread
        clustered_ids = tuple(f"n{nid}" for nid in shared_ids)

    chosen_node = dataset.nodes[chosen_nid]
    shared_set = set(shared_ids)
    touching_ways = sorted(
        {
            w.id
            for w in (*ways_a, *ways_b)
            if any(nid in shared_set for nid in w.node_ids)
        }
    )
    chosen_ways = sorted({w.id for w in (*ways_a, *ways_b) if chosen_nid in w.node_ids})
    osm_ids = tuple(sorted({*(f"n{nid}" for nid in shared_ids), *(f"w{wid}" for wid in touching_ways)}))

    return GeocodeResult(
        geocode_method="osm-intersection",
        point=quantize_coord(chosen_node.lon, chosen_node.lat),
        extent=None,
        osm_ids=osm_ids,
        uncertainty_m=round(cfg.intersection_uncertainty_m, 2),
        matched_names=tuple(sorted(matched_raw_names)),
        snapped_way_ids=tuple(chosen_ways),
        snapped_node_id=chosen_nid,
        snap_distance_m=0.0,
        matched_feature_ids=tuple(f"w{wid}" for wid in chosen_ways),
        clustered_node_ids=clustered_ids,
        cluster_spread_m=cluster_spread_m,
    )


def _chain_way_segments(
    ways: Sequence[OsmWay],
    dataset: OsmDataset,
    *,
    street_label: str,
) -> tuple[list[int], list[int]]:
    """Chain matched way segments into a single simple open chain of node IDs and per-segment way IDs.

    Deterministically starts from the degree-1 endpoint with the smaller OSM node ID.
    Raises ``GeocodeError`` on disconnected components, branching, or cycles.
    """
    adj: dict[int, list[tuple[int, int]]] = defaultdict(list)
    all_nodes: set[int] = set()
    edge_count = 0

    # Build an undirected node graph from every segment of the matched ways.
    for way in sorted(ways, key=lambda w: w.id):
        if len(way.node_ids) < 2:
            continue
        for i in range(len(way.node_ids) - 1):
            u = way.node_ids[i]
            v = way.node_ids[i + 1]
            if u == v:
                continue
            if u not in dataset.nodes or v not in dataset.nodes:
                raise GeocodeError(
                    f"Way w{way.id} for {street_label!r} references missing node coordinates"
                )
            adj[u].append((v, way.id))
            adj[v].append((u, way.id))
            all_nodes.add(u)
            all_nodes.add(v)
            edge_count += 1

    if edge_count == 0:
        raise GeocodeError(f"Matched ways for {street_label!r} have no valid segments")

    # Sort adjacency deterministically
    for nid in adj:
        adj[nid].sort()

    # Connected component check
    # Breadth-first search to count connected pieces; more than one means the name
    # matched separate roads.
    visited: set[int] = set()
    components = 0
    for start in sorted(all_nodes):
        if start in visited:
            continue
        components += 1
        queue: deque[int] = deque([start])
        visited.add(start)
        while queue:
            cur = queue.popleft()
            for nxt, _ in adj[cur]:
                if nxt not in visited:
                    visited.add(nxt)
                    queue.append(nxt)
    if components != 1:
        raise GeocodeError(
            f"Ambiguous street {street_label!r}: matched ways form {components} separate chains "
            "inside search bounds"
        )

    # Degree check: must be a single simple open path (no branching, no cycles)
    endpoints: list[int] = []
    for nid in sorted(all_nodes):
        deg = len(adj[nid])
        if deg > 2:
            raise GeocodeError(
                f"Matched ways for {street_label!r} branch at node n{nid} (degree {deg}); "
                "cannot form a single ordered chain"
            )
        if deg == 1:
            endpoints.append(nid)
    if len(endpoints) != 2:
        raise GeocodeError(
            f"Matched ways for {street_label!r} do not form a simple open chain "
            f"(found {len(endpoints)} degree-1 endpoints)"
        )

    start_node = min(endpoints)
    chain_nodes: list[int] = [start_node]
    chain_ways: list[int] = []
    prev_node: int | None = None
    cur_node = start_node

    # Walk from the start endpoint to the other end, always taking the neighbour we
    # did not just come from.
    while True:
        next_candidates = [(nxt, wid) for nxt, wid in adj[cur_node] if nxt != prev_node]
        if not next_candidates:
            break
        nxt_node, wid = next_candidates[0]
        chain_nodes.append(nxt_node)
        chain_ways.append(wid)
        prev_node = cur_node
        cur_node = nxt_node

    if len(chain_ways) != edge_count:
        raise GeocodeError(
            f"Matched ways for {street_label!r} could not be traversed as a single simple chain"
        )
    return chain_nodes, chain_ways


def geocode_osm_way_extent(
    dataset: OsmDataset,
    bounds: Bounds,
    query: Mapping[str, Any],
    *,
    params: GeocodeParams | None = None,
) -> GeocodeResult:
    """Geocode a named road stretch as a LineString extent + geodesic midpoint routing point."""
    cfg = params or GeocodeParams()
    way_name = str(query.get("wayName") or "").strip()
    if not way_name:
        raise GeocodeError("osm-way-extent requires a non-empty osmQuery.wayName")
    limit = query.get("limit") or {"kind": "full-way"}
    if not isinstance(limit, Mapping):
        raise GeocodeError("osm-way-extent osmQuery.limit must be a mapping")

    matched_ways: list[OsmWay] = []
    matched_raw_names: set[str] = set()
    for way in dataset.sorted_ways():
        if not _way_touches_bounds(way, dataset, bounds):
            continue
        hit = way_matches_street_name(way, way_name, allow_alt_name=cfg.allow_alt_name_match)
        if hit is not None:
            matched_ways.append(way)
            matched_raw_names.add(hit)

    if not matched_ways:
        raise GeocodeError(f"No highway=* way matched {way_name!r} inside search bounds")

    chain_nodes, chain_ways = _chain_way_segments(matched_ways, dataset, street_label=way_name)

    limit_kind = str(limit.get("kind") or "full-way")
    extra_osm_ids: set[str] = set()

    # "full-way": the whole matched road. "from-intersection-direction": only the part
    # on one side of a named cross street, in a compass direction.
    if limit_kind == "full-way":
        stretch_nodes = chain_nodes
        stretch_ways = chain_ways
    elif limit_kind == "from-intersection-direction":
        from_name = str(limit.get("fromWayName") or "").strip()
        direction = str(limit.get("direction") or "").strip().lower()
        if not from_name:
            raise GeocodeError("from-intersection-direction limit requires 'fromWayName'")
        if direction not in {"south", "north", "east", "west"}:
            raise GeocodeError(f"Unsupported stretch direction {direction!r}")

        from_ways: list[OsmWay] = []
        for way in dataset.sorted_ways():
            if not _way_touches_bounds(way, dataset, bounds):
                continue
            hit = way_matches_street_name(way, from_name, allow_alt_name=cfg.allow_alt_name_match)
            if hit is not None:
                from_ways.append(way)
                matched_raw_names.add(hit)

        if not from_ways:
            raise GeocodeError(
                f"Intersecting street {from_name!r} not found inside search bounds for {way_name!r}"
            )
        from_node_ids = {nid for w in from_ways for nid in w.node_ids}
        shared_indices = [idx for idx, nid in enumerate(chain_nodes) if nid in from_node_ids]
        if not shared_indices:
            raise GeocodeError(
                f"Intersection of {way_name!r} and {from_name!r} is missing inside search bounds"
            )
        if len(shared_indices) == 1:
            split_idx = shared_indices[0]
        else:
            shared_nids = [chain_nodes[idx] for idx in shared_indices]
            max_spread = 0.0
            for i in range(len(shared_nids)):
                ni = dataset.nodes[shared_nids[i]]
                for j in range(i + 1, len(shared_nids)):
                    nj = dataset.nodes[shared_nids[j]]
                    d = haversine_m(ni.lon, ni.lat, nj.lon, nj.lat)
                    if d > max_spread:
                        max_spread = d
            if max_spread > cfg.intersection_cluster_m:
                raise GeocodeError(
                    f"Intersection of {way_name!r} and {from_name!r} is ambiguous "
                    f"({len(shared_nids)} shared nodes spread {max_spread:.2f} m > "
                    f"{cfg.intersection_cluster_m:.2f} m)"
                )
            min_nid = min(shared_nids)
            split_idx = chain_nodes.index(min_nid)

        inter_nid = chain_nodes[split_idx]
        inter_node = dataset.nodes[inter_nid]
        extra_osm_ids.add(f"n{inter_nid}")
        for fw in from_ways:
            if inter_nid in fw.node_ids:
                extra_osm_ids.add(f"w{fw.id}")

        # The road splits at the intersection into up to two sides, each listed
        # starting at the intersection. The side whose far end lies furthest in the
        # requested direction is chosen.
        sides: list[tuple[list[int], list[int]]] = []
        if split_idx > 0:
            sides.append((list(reversed(chain_nodes[: split_idx + 1])), list(reversed(chain_ways[:split_idx]))))
        if split_idx < len(chain_nodes) - 1:
            sides.append((list(chain_nodes[split_idx:]), list(chain_ways[split_idx:])))
        if not sides:
            raise GeocodeError(f"Intersection node n{inter_nid} leaves no stretch on {way_name!r}")

        def _end_metric(nodes_seq: Sequence[int]) -> float:
            end_node = dataset.nodes[nodes_seq[-1]]
            if direction == "south":
                return end_node.lat
            if direction == "north":
                return -end_node.lat
            if direction == "west":
                return end_node.lon
            return -end_node.lon

        def _goes_in_direction(nodes_seq: Sequence[int]) -> bool:
            end_node = dataset.nodes[nodes_seq[-1]]
            if direction == "south":
                return end_node.lat < inter_node.lat
            if direction == "north":
                return end_node.lat > inter_node.lat
            if direction == "west":
                return end_node.lon < inter_node.lon
            return end_node.lon > inter_node.lon

        if len(sides) == 2:
            m0 = _end_metric(sides[0][0])
            m1 = _end_metric(sides[1][0])
            if abs(m0 - m1) <= _EPS:
                raise GeocodeError(
                    f"Ambiguous {direction} side of {way_name!r} from {from_name!r}: equal endpoint coordinate"
                )
            chosen_side = sides[0] if m0 < m1 else sides[1]
        else:
            chosen_side = sides[0]

        if not _goes_in_direction(chosen_side[0]):
            raise GeocodeError(
                f"No stretch of {way_name!r} extends {direction} of {from_name!r}"
            )
        stretch_nodes, stretch_ways = chosen_side
        # Canonical deterministic orientation: start from end node with smaller OSM node ID
        if stretch_nodes[0] > stretch_nodes[-1]:
            stretch_nodes = list(reversed(stretch_nodes))
            stretch_ways = list(reversed(stretch_ways))
    else:
        raise GeocodeError(f"Unsupported osm-way-extent limit kind {limit_kind!r}")

    # Compute geodesic midpoint along stretch
    seg_lengths: list[float] = []
    for i in range(len(stretch_nodes) - 1):
        n0 = dataset.nodes[stretch_nodes[i]]
        n1 = dataset.nodes[stretch_nodes[i + 1]]
        seg_lengths.append(haversine_m(n0.lon, n0.lat, n1.lon, n1.lat))
    total_len = sum(seg_lengths)
    if total_len <= _EPS:
        raise GeocodeError(f"Stretch for {way_name!r} has zero length")

    # The routing point is halfway along the stretch by length. Segment lengths are
    # great-circle distances; within the segment that holds the midpoint, the position
    # is interpolated linearly in lon/lat.
    half_len = 0.5 * total_len
    acc = 0.0
    mid_lon = dataset.nodes[stretch_nodes[0]].lon
    mid_lat = dataset.nodes[stretch_nodes[0]].lat
    mid_way_id = stretch_ways[0]
    for idx, slen in enumerate(seg_lengths):
        if acc + slen >= half_len or idx == len(seg_lengths) - 1:
            n0 = dataset.nodes[stretch_nodes[idx]]
            n1 = dataset.nodes[stretch_nodes[idx + 1]]
            frac = ((half_len - acc) / slen) if slen > _EPS else 0.0
            frac = min(1.0, max(0.0, frac))
            mid_lon = n0.lon + frac * (n1.lon - n0.lon)
            mid_lat = n0.lat + frac * (n1.lat - n0.lat)
            mid_way_id = stretch_ways[idx]
            break
        acc += slen

    extent_coords = [
        quantize_coord(dataset.nodes[nid].lon, dataset.nodes[nid].lat)
        for nid in stretch_nodes
    ]
    unique_stretch_ways = sorted(set(stretch_ways))
    osm_ids = tuple(sorted({*(f"w{wid}" for wid in unique_stretch_ways), *extra_osm_ids}))

    return GeocodeResult(
        geocode_method="osm-way-extent",
        point=quantize_coord(mid_lon, mid_lat),
        extent={"type": "LineString", "coordinates": extent_coords},
        osm_ids=osm_ids,
        uncertainty_m=round(cfg.way_extent_lateral_uncertainty_m, 2),
        matched_names=tuple(sorted(matched_raw_names)),
        snapped_way_ids=(mid_way_id,),
        snapped_node_id=None,
        snap_distance_m=0.0,
        matched_feature_ids=tuple(f"w{wid}" for wid in unique_stretch_ways),
        stretch_node_ids=tuple(stretch_nodes),
        stretch_way_ids=tuple(unique_stretch_ways),
        stretch_length_m=total_len,
    )


def _extract_anchor_features(
    dataset: OsmDataset,
    bounds: Bounds,
    anchor_specs: Sequence[Mapping[str, Any]],
    *,
    allow_alt_name: bool,
) -> list[tuple[dict[str, Any], tuple[str, Any]]]:
    """Find named anchor OSM features (nodes, ways, or multipolygon relations) inside ``bounds``."""
    found: list[tuple[dict[str, Any], tuple[str, Any]]] = []
    seen_ids: set[str] = set()

    # An anchor (for example a named school or park) can be a node, a way (closed
    # ways are treated as areas), or a multipolygon relation. Each element is added once.
    for spec in anchor_specs:
        target_name = str(spec["name"])
        target_norm = normalize_feature_name(target_name)
        req_tags = spec.get("tags") or {}

        for node in dataset.sorted_nodes():
            if not point_in_bounds(node.lon, node.lat, bounds):
                continue
            if not tags_match(node.tags, req_tags):
                continue
            for raw in extract_tag_names(node.tags, allow_alt_name=allow_alt_name):
                if normalize_feature_name(raw) == target_norm:
                    tid = f"n{node.id}"
                    if tid not in seen_ids:
                        seen_ids.add(tid)
                        found.append(
                            (
                                {"id": tid, "name": raw, "queryName": target_name},
                                ("point", (node.lon, node.lat)),
                            )
                        )
                    break

        for way in dataset.sorted_ways():
            if not _way_touches_bounds(way, dataset, bounds):
                continue
            if not tags_match(way.tags, req_tags):
                continue
            for raw in extract_tag_names(way.tags, allow_alt_name=allow_alt_name):
                if normalize_feature_name(raw) == target_norm:
                    coords = _way_coords(way, dataset)
                    if not coords:
                        continue
                    tid = f"w{way.id}"
                    if tid not in seen_ids:
                        seen_ids.add(tid)
                        is_closed = len(way.node_ids) >= 4 and way.node_ids[0] == way.node_ids[-1]
                        geom: tuple[str, Any] = ("polygons", [[coords]]) if is_closed else ("line", coords)
                        found.append(({"id": tid, "name": raw, "queryName": target_name}, geom))
                    break

        # Multipolygon relations matching the anchor name and tags (checked last). Unlike the
        # parking-lot search below, outer ways already matched in the way loop above are not
        # skipped, so a way and its relation can both be listed.
        for rel in dataset.sorted_relations():
            if not tags_match(rel.tags, req_tags):
                continue
            for raw in extract_tag_names(rel.tags, allow_alt_name=allow_alt_name):
                if normalize_feature_name(raw) == target_norm:
                    polys = extract_relation_polygons(rel, dataset)
                    if not polys:
                        continue
                    in_bounds = any(
                        point_in_bounds(pt[0], pt[1], bounds)
                        for poly in polys
                        for ring in poly
                        for pt in ring
                    )
                    if not in_bounds:
                        continue
                    tid = f"r{rel.id}"
                    if tid not in seen_ids:
                        seen_ids.add(tid)
                        found.append(
                            ({"id": tid, "name": raw, "queryName": target_name}, ("polygons", polys))
                        )
                    break

    found.sort(key=lambda item: item[0]["id"])
    return found


def geocode_osm_feature_centroid(
    dataset: OsmDataset,
    bounds: Bounds,
    query: Mapping[str, Any],
    *,
    params: GeocodeParams | None = None,
) -> GeocodeResult:
    """Geocode ``amenity=parking`` polygons near named anchor feature(s).

    Never falls back to the anchor feature centroid when zero parking polygons match.
    """
    cfg = params or GeocodeParams()
    target_tag = query.get("targetTag") or {"amenity": "parking"}
    anchor_specs = query.get("anchors")
    if not isinstance(anchor_specs, Sequence) or not anchor_specs:
        raise GeocodeError("osm-feature-centroid requires non-empty osmQuery.anchors")

    anchors = _extract_anchor_features(
        dataset,
        bounds,
        anchor_specs,
        allow_alt_name=cfg.allow_alt_name_match,
    )
    if not anchors:
        names = [str(a.get("name", "")) for a in anchor_specs]
        raise GeocodeError(
            f"No named anchor feature matched {names!r} inside search bounds"
        )

    # Collect candidate closed ways and multipolygon relations matching targetTag
    candidate_lots: list[tuple[str, int, int, list[list[list[tuple[float, float]]]], Mapping[str, str]]] = []
    # Track ways already represented by a matching multipolygon relation
    relation_outer_way_ids: set[int] = set()

    for rel in dataset.sorted_relations():
        if not tags_match(rel.tags, target_tag):
            continue
        polys = extract_relation_polygons(rel, dataset)
        if not polys:
            continue
        in_bounds = any(
            point_in_bounds(pt[0], pt[1], bounds)
            for poly in polys
            for ring in poly
            for pt in ring
        )
        if not in_bounds:
            continue
        for m in rel.members:
            if m.type == "w" and m.role in ("outer", ""):
                relation_outer_way_ids.add(m.ref)
        candidate_lots.append((f"r{rel.id}", rel.id, 1, polys, rel.tags))

    # Closed ways (first node == last node, at least 4 nodes) matching target_tag (default amenity=parking).
    for way in dataset.sorted_ways():
        if way.id in relation_outer_way_ids:
            continue
        if len(way.node_ids) < 4 or way.node_ids[0] != way.node_ids[-1]:
            continue
        if not tags_match(way.tags, target_tag):
            continue
        if not _way_touches_bounds(way, dataset, bounds):
            continue
        coords = _way_coords(way, dataset)
        if not coords:
            continue
        candidate_lots.append((f"w{way.id}", way.id, 0, [[coords]], way.tags))

    # Filter lots intersecting or within parkingNearM of any matched anchor
    matched_lots: list[dict[str, Any]] = []
    for typed_id, num_id, type_rank, polys, tags in candidate_lots:
        lot_geom = ("polygons", polys)
        min_dist = min(_geometries_distance_m(lot_geom, anchor_geom) for _, anchor_geom in anchors)
        if min_dist <= cfg.parking_near_m + 1e-6:
            # Compute area per polygon part and total lot area
            part_stats = [polygon_area_and_centroid_lonlat(poly) for poly in polys]
            total_area = sum(a for a, _ in part_stats)
            if total_area <= _EPS:
                continue
            # Representative centroid from the largest polygon part of this lot
            best_part_idx = max(range(len(part_stats)), key=lambda idx: part_stats[idx][0])
            centroid_lon, centroid_lat = part_stats[best_part_idx][1]
            matched_lots.append(
                {
                    "id": typed_id,
                    "num_id": num_id,
                    "type_rank": type_rank,
                    "polys": polys,
                    "area_m2": total_area,
                    "centroid": (centroid_lon, centroid_lat),
                    "tags": tags,
                }
            )

    if not matched_lots:
        anchor_desc = [a["name"] for a, _ in anchors]
        raise GeocodeError(
            f"Zero {dict(target_tag)} features matched within {cfg.parking_near_m:.1f} m of "
            f"anchor(s) {anchor_desc!r}; refusing to fall back to anchor centroid"
        )

    # Largest matched lot (ties: smallest numeric OSM id)
    matched_lots.sort(key=lambda item: (-round(item["area_m2"], 6), item["num_id"], item["type_rank"]))
    chosen_lot = matched_lots[0]
    cx, cy = chosen_lot["centroid"]

    # Snap centroid to nearest highway=* way node within snapMaxM that is not access=private|no
    # and lies inside or on the boundary of a matched parking lot so the routing point always
    # sits on a matched amenity=parking feature (otherwise retain the chosen lot centroid).
    # Note: the node must lie on any matched lot, not necessarily the chosen one.
    snap_candidates: list[tuple[float, int, int]] = []
    node_to_eligible_ways: dict[int, set[int]] = defaultdict(set)
    for way in dataset.sorted_ways():
        if not is_highway_way(way):
            continue
        access = (way.tags.get("access") or "").strip().lower()
        if access in {"private", "no"}:
            continue
        for nid in way.node_ids:
            node = dataset.nodes.get(nid)
            if node is None:
                continue
            d = haversine_m(cx, cy, node.lon, node.lat)
            if d > cfg.snap_max_m + 1e-9:
                continue
            on_matched_lot = any(
                point_in_polygon_lonlat(node.lon, node.lat, poly)
                for lot in matched_lots
                for poly in lot["polys"]
            )
            if not on_matched_lot:
                continue
            node_to_eligible_ways[nid].add(way.id)
            snap_candidates.append((d, nid, way.id))

    snapped_node_id: int | None = None
    snapped_way_ids: tuple[int, ...] = ()
    snap_distance_m: float | None = None
    if snap_candidates:
        snap_candidates.sort(key=lambda item: (round(item[0], 6), item[1], item[2]))
        best_dist, best_nid, _ = snap_candidates[0]
        snap_node = dataset.nodes[best_nid]
        routing_lon, routing_lat = snap_node.lon, snap_node.lat
        snapped_node_id = best_nid
        snapped_way_ids = tuple(sorted(node_to_eligible_ways[best_nid]))
        snap_distance_m = best_dist
    else:
        routing_lon, routing_lat = cx, cy

    routing_pt = quantize_coord(routing_lon, routing_lat)

    # uncertaintyM = max distance from routing point to chosen lot's boundary
    max_boundary_dist = 0.0
    for poly in chosen_lot["polys"]:
        for lon, lat in poly[0]:
            dx, dy = to_local_xy_m(lon, lat, routing_pt[0], routing_pt[1])
            d = math.hypot(dx, dy)
            if d > max_boundary_dist:
                max_boundary_dist = d

    # extent = all matched lots as a canonical MultiPolygon
    all_mp_coords: list[list[list[list[float]]]] = []
    for lot in matched_lots:
        for poly in lot["polys"]:
            ext_ring = _canonicalize_ring_coords(poly[0], is_exterior=True)
            holes = [_canonicalize_ring_coords(h, is_exterior=False) for h in poly[1:]]
            holes.sort()
            all_mp_coords.append([ext_ring, *holes])
    all_mp_coords.sort()

    total_parking_area_m2 = sum(lot["area_m2"] for lot in matched_lots)
    lot_ids = [lot["id"] for lot in matched_lots]
    all_osm_ids: set[str] = set(lot_ids)
    if snapped_node_id is not None:
        all_osm_ids.add(f"n{snapped_node_id}")
    for wid in snapped_way_ids:
        all_osm_ids.add(f"w{wid}")

    matched_names: set[str] = {a["name"] for a, _ in anchors}
    for lot in matched_lots:
        raw_name = lot["tags"].get("name")
        if isinstance(raw_name, str) and raw_name.strip():
            matched_names.add(raw_name.strip())

    return GeocodeResult(
        geocode_method="osm-feature-centroid",
        point=routing_pt,
        extent={"type": "MultiPolygon", "coordinates": all_mp_coords},
        osm_ids=tuple(sorted(all_osm_ids)),
        uncertainty_m=round(max_boundary_dist, 2),
        matched_names=tuple(sorted(matched_names)),
        snapped_way_ids=snapped_way_ids,
        snapped_node_id=snapped_node_id,
        snap_distance_m=snap_distance_m,
        matched_feature_ids=tuple(sorted(lot_ids)),
        matched_anchors=tuple(a for a, _ in anchors),
        parking_area_m2=total_parking_area_m2,
        selected_parking_id=chosen_lot["id"],
    )


def geocode_entry(
    dataset: OsmDataset,
    bounds: Bounds,
    entry: Mapping[str, Any],
    *,
    params: GeocodeParams | None = None,
) -> GeocodeResult:
    """Dispatch a brochure entry to its configured geocoding method."""
    method = str(entry.get("geocodeMethod") or "")
    query = entry.get("osmQuery")
    if not isinstance(query, Mapping):
        raise GeocodeError("Entry is missing osmQuery object")
    if method == "osm-intersection":
        return geocode_osm_intersection(dataset, bounds, query, params=params)
    if method == "osm-way-extent":
        return geocode_osm_way_extent(dataset, bounds, query, params=params)
    if method == "osm-feature-centroid":
        return geocode_osm_feature_centroid(dataset, bounds, query, params=params)
    raise GeocodeError(f"Unknown geocodeMethod {method!r}")


# ---------------------------------------------------------------------------
# Test-only JSON fixture loader vs lazy pyosmium PBF reader
# ---------------------------------------------------------------------------


def load_osm_fixture_json(source: Path | Mapping[str, Any]) -> OsmDataset:
    """TEST-ONLY loader for synthetic OSM JSON fixtures.

    Production CLI runs must read a sha256-pinned ``.osm.pbf`` via ``load_osm_elements()``.
    """
    data = json.loads(source.read_text(encoding="utf-8")) if isinstance(source, Path) else source
    nodes: dict[int, OsmNode] = {}
    for raw in data.get("nodes", ()):
        nid = int(raw["id"])
        tags = {str(k): str(v) for k, v in (raw.get("tags") or {}).items()}
        nodes[nid] = OsmNode(id=nid, lon=float(raw["lon"]), lat=float(raw["lat"]), tags=tags)
    ways: dict[int, OsmWay] = {}
    for raw in data.get("ways", ()):
        wid = int(raw["id"])
        nids = tuple(int(n) for n in raw.get("nodes", ()))
        tags = {str(k): str(v) for k, v in (raw.get("tags") or {}).items()}
        ways[wid] = OsmWay(id=wid, node_ids=nids, tags=tags)
    relations: dict[int, OsmRelation] = {}
    for raw in data.get("relations", ()):
        rid = int(raw["id"])
        members = tuple(
            OsmRelationMember(
                type=str(m["type"]),  # type: ignore[arg-type]
                ref=int(m["ref"]),
                role=str(m.get("role") or ""),
            )
            for m in raw.get("members", ())
        )
        tags = {str(k): str(v) for k, v in (raw.get("tags") or {}).items()}
        relations[rid] = OsmRelation(id=rid, members=members, tags=tags)
    return OsmDataset(nodes=nodes, ways=ways, relations=relations)


def default_published_local_tag_filter(elem_type: str, tags: Mapping[str, str]) -> bool:
    """Default OSM element filter retaining features needed for geocoding and §9 candidate review."""
    if not tags:
        return False
    if elem_type == "n":
        return any(k in tags for k in ("place", "name", "amenity", "leisure", "power", "natural"))
    if elem_type == "w":
        return (
            "highway" in tags
            or tags.get("amenity") == "parking"
            or "leisure" in tags
            or "place" in tags
            or tags.get("natural") in {"water", "wetland"}
            or "waterway" in tags
            or tags.get("power") == "line"
            or "name" in tags
        )
    if elem_type == "r":
        return (
            tags.get("type") == "multipolygon"
            and (
                tags.get("amenity") == "parking"
                or "leisure" in tags
                or tags.get("natural") in {"water", "wetland"}
                or "name" in tags
            )
        )
    return False


def _import_osmium() -> Any:
    try:
        import osmium  # type: ignore[import-not-found]
    except ImportError as exc:
        raise OsmReadError(
            "pyosmium ('osmium') is required to read local .osm.pbf files"
        ) from exc
    return osmium


def _require_pbf_file(pbf_path: Path) -> Path:
    path = Path(pbf_path)
    if not path.is_file():
        raise OsmReadError(f"OSM PBF file not found: {path}")
    return path


def read_pbf_header_metadata(pbf_path: Path) -> dict[str, Any]:
    """Read OSM PBF header provenance fields (extract timestamp, replication source, generator).

    Lazily imports ``osmium`` and closes the reader deterministically.
    """
    path = _require_pbf_file(pbf_path)
    osmium = _import_osmium()
    reader = None
    try:
        reader = osmium.io.Reader(str(path))
        header = reader.header()
        meta: dict[str, Any] = {}
        rep_ts = header.get("osmosis_replication_timestamp") or header.get("timestamp")
        if isinstance(rep_ts, str) and rep_ts.strip():
            meta["extractTimestamp"] = rep_ts.strip()
        rep_url = header.get("osmosis_replication_base_url")
        if isinstance(rep_url, str) and rep_url.strip():
            meta["replicationBaseUrl"] = rep_url.strip()
        rep_seq = header.get("osmosis_replication_sequence_number")
        if isinstance(rep_seq, str) and rep_seq.strip():
            meta["replicationSequenceNumber"] = rep_seq.strip()
        generator = header.get("generator")
        if isinstance(generator, str) and generator.strip():
            meta["generator"] = generator.strip()
        return meta
    except OsmReadError:
        raise
    except Exception as exc:
        raise OsmReadError(f"Failed to read OSM PBF header from {path}: {exc}") from exc
    finally:
        if reader is not None:
            reader.close()


def resolve_search_bounds_from_pbf(
    pbf_path: Path,
    search_bounds_spec: Mapping[str, Any],
    *,
    params: GeocodeParams | None = None,
) -> ResolvedSearchBounds:
    """Resolve ``searchBounds`` from a local ``.osm.pbf`` using lazily imported ``osmium``."""
    cfg = params or GeocodeParams()
    path = _require_pbf_file(pbf_path)
    place_specs = search_bounds_spec.get("places") or ()
    target_norms: set[str] = set()
    for spec in place_specs:
        target_norms.add(normalize_feature_name(str(spec["name"])))
        for alias in spec.get("aliases", ()):
            target_norms.add(normalize_feature_name(str(alias)))

    osmium = _import_osmium()

    matched_nodes: dict[int, OsmNode] = {}
    matched_ways: dict[int, OsmWay] = {}
    needed_way_node_ids: set[int] = set()

    class _PlacePass(osmium.SimpleHandler):  # type: ignore[misc]
        def node(self, n: Any) -> None:
            if "place" not in n.tags or not n.location.valid():
                return
            tags = {t.k: t.v for t in n.tags}
            for raw in extract_tag_names(tags, allow_alt_name=cfg.allow_alt_name_match):
                if normalize_feature_name(raw) in target_norms:
                    matched_nodes[int(n.id)] = OsmNode(
                        id=int(n.id),
                        lon=float(n.location.lon),
                        lat=float(n.location.lat),
                        tags=tags,
                    )
                    break

        def way(self, w: Any) -> None:
            if "place" not in w.tags:
                return
            tags = {t.k: t.v for t in w.tags}
            for raw in extract_tag_names(tags, allow_alt_name=cfg.allow_alt_name_match):
                if normalize_feature_name(raw) in target_norms:
                    nids = tuple(int(nd.ref) for nd in w.nodes)
                    matched_ways[int(w.id)] = OsmWay(id=int(w.id), node_ids=nids, tags=tags)
                    needed_way_node_ids.update(nids)
                    break

    try:
        _PlacePass().apply_file(str(path), locations=False)

        missing = needed_way_node_ids - set(matched_nodes)
        if missing:
            class _WayNodePass(osmium.SimpleHandler):  # type: ignore[misc]
                def node(self, n: Any) -> None:
                    nid = int(n.id)
                    if nid in missing and n.location.valid():
                        matched_nodes[nid] = OsmNode(
                            id=nid,
                            lon=float(n.location.lon),
                            lat=float(n.location.lat),
                            tags={t.k: t.v for t in n.tags},
                        )

            _WayNodePass().apply_file(str(path), locations=False)
    except OsmReadError:
        raise
    except Exception as exc:
        raise OsmReadError(f"Failed to resolve search bounds from OSM PBF {path}: {exc}") from exc

    place_ds = OsmDataset(nodes=matched_nodes, ways=matched_ways, relations={})
    return resolve_search_bounds(place_ds, search_bounds_spec, params=cfg)


def load_osm_elements(
    pbf_path: Path,
    bounds: Bounds,
    tag_filter: Callable[[str, Mapping[str, str]], bool] | None = None,
) -> OsmDataset:
    """Read OSM nodes, ways, and relations intersecting ``bounds`` from a local ``.osm.pbf``.

    Lazily imports ``osmium`` (pyosmium). Uses bounded multi-pass streaming with
    ``locations=False`` so large state PBF extracts stay low-memory without building
    a full-state node location table.
    """
    path = _require_pbf_file(pbf_path)
    osmium = _import_osmium()

    west, south, east, north = bounds
    effective_filter = tag_filter or default_published_local_tag_filter

    # Pass 1: collect all nodes inside bounds and candidate relations matching tag_filter
    in_bounds_nodes: dict[int, OsmNode] = {}
    candidate_relations: dict[int, OsmRelation] = {}
    relation_member_way_ids: set[int] = set()

    class _Pass1(osmium.SimpleHandler):  # type: ignore[misc]
        def node(self, n: Any) -> None:
            if not n.location.valid():
                return
            lon = float(n.location.lon)
            lat = float(n.location.lat)
            if west <= lon <= east and south <= lat <= north:
                tags = {t.k: t.v for t in n.tags} if len(n.tags) > 0 else {}
                kept_tags = tags if (tags and effective_filter("n", tags)) else {}
                in_bounds_nodes[int(n.id)] = OsmNode(
                    id=int(n.id),
                    lon=lon,
                    lat=lat,
                    tags=kept_tags,
                )

        def relation(self, r: Any) -> None:
            tags = {t.k: t.v for t in r.tags} if len(r.tags) > 0 else {}
            if not effective_filter("r", tags):
                return
            members = tuple(
                OsmRelationMember(
                    type=str(m.type),  # type: ignore[arg-type]
                    ref=int(m.ref),
                    role=str(m.role),
                )
                for m in r.members
                if str(m.type) in ("n", "w", "r")
            )
            if not members:
                return
            rel = OsmRelation(id=int(r.id), members=members, tags=tags)
            candidate_relations[rel.id] = rel
            for m in members:
                if m.type == "w":
                    relation_member_way_ids.add(m.ref)

    try:
        _Pass1().apply_file(str(path), locations=False)

        # Pass 2: collect matching ways touching bounds and relation member ways
        kept_ways: dict[int, OsmWay] = {}
        referenced_node_ids: set[int] = set()

        class _Pass2(osmium.SimpleHandler):  # type: ignore[misc]
            def way(self, w: Any) -> None:
                wid = int(w.id)
                nids = tuple(int(nd.ref) for nd in w.nodes)
                if not nids:
                    return
                touches = any(nid in in_bounds_nodes for nid in nids)
                is_rel_member = wid in relation_member_way_ids
                if not touches and not is_rel_member:
                    return
                tags = {t.k: t.v for t in w.tags} if len(w.tags) > 0 else {}
                if touches and effective_filter("w", tags):
                    kept_ways[wid] = OsmWay(id=wid, node_ids=nids, tags=tags)
                    referenced_node_ids.update(nids)
                elif is_rel_member and touches:
                    kept_ways[wid] = OsmWay(id=wid, node_ids=nids, tags=tags)
                    referenced_node_ids.update(nids)

        _Pass2().apply_file(str(path), locations=False)

        # Prune relations to those that actually touch bounds via at least one kept member
        kept_relations: dict[int, OsmRelation] = {}
        extra_rel_way_ids: set[int] = set()
        for rid, rel in candidate_relations.items():
            has_kept = any(
                (m.type == "w" and m.ref in kept_ways)
                or (m.type == "n" and m.ref in in_bounds_nodes)
                for m in rel.members
            )
            if has_kept:
                kept_relations[rid] = rel
                for m in rel.members:
                    if m.type == "w" and m.ref not in kept_ways:
                        extra_rel_way_ids.add(m.ref)
                    elif m.type == "n":
                        referenced_node_ids.add(m.ref)

        # Fetch any out-of-bounds sibling member ways for kept relations
        if extra_rel_way_ids:
            class _ExtraRelWaysPass(osmium.SimpleHandler):  # type: ignore[misc]
                def way(self, w: Any) -> None:
                    wid = int(w.id)
                    if wid in extra_rel_way_ids:
                        nids = tuple(int(nd.ref) for nd in w.nodes)
                        tags = {t.k: t.v for t in w.tags} if len(w.tags) > 0 else {}
                        kept_ways[wid] = OsmWay(id=wid, node_ids=nids, tags=tags)
                        referenced_node_ids.update(nids)

            _ExtraRelWaysPass().apply_file(str(path), locations=False)

        # Resolve any out-of-bounds endpoint nodes referenced by kept ways/relations
        missing_nodes = referenced_node_ids - set(in_bounds_nodes)
        if missing_nodes:
            class _MissingNodesPass(osmium.SimpleHandler):  # type: ignore[misc]
                def node(self, n: Any) -> None:
                    nid = int(n.id)
                    if nid in missing_nodes and n.location.valid():
                        in_bounds_nodes[nid] = OsmNode(
                            id=nid,
                            lon=float(n.location.lon),
                            lat=float(n.location.lat),
                            tags={},
                        )

            _MissingNodesPass().apply_file(str(path), locations=False)
    except OsmReadError:
        raise
    except Exception as exc:
        raise OsmReadError(f"Failed to read OSM elements from PBF {path}: {exc}") from exc

    # Keep all tagged in-bounds nodes plus all nodes referenced by kept ways/relations
    final_nodes: dict[int, OsmNode] = {
        nid: node
        for nid, node in in_bounds_nodes.items()
        if node.tags or nid in referenced_node_ids
    }
    return OsmDataset(nodes=final_nodes, ways=kept_ways, relations=kept_relations)
