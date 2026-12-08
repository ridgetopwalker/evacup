"""Shared stdlib-only geometry, quantization, hashing, and deterministic output helpers."""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Iterable, Mapping, Sequence
from fractions import Fraction
from pathlib import Path
from typing import Any

from .settings import Bounds, ConfigError

# Every prepared coordinate is rounded to 7 decimal places (1e-7 degrees, about 1 cm),
# so repeated runs give identical bytes and hashes.
COORD_PRECISION = 7
_EPS = 1e-10
_SHAPEFILE_SIDECAR_SUFFIXES: tuple[str, ...] = (".shp", ".shx", ".dbf", ".prj", ".cpg")

# Three number systems are used for geometry:
# - floats for ordinary clipping of lines;
# - integers on the 1e-7 degree grid (degrees x 10^7) to validate polygon topology exactly;
# - Fractions (exact rationals) to clip polygons without rounding error.
# Exact arithmetic matters because an evacuation zone that silently loses an edge or
# a hole after rounding would show the wrong area as in or out of the zone.
Point2D = tuple[float, float]
IntPoint2D = tuple[int, int]
FracPoint2D = tuple[Fraction, Fraction]
Segment = tuple[Point2D, Point2D]
FracSegment = tuple[FracPoint2D, FracPoint2D]


class InvalidGeometryError(ValueError):
    """Raised when polygon geometry is invalid or loses topology under quantization."""


# Turns -0.0 into 0.0 so it serializes as "0.0", never "-0.0".
def _clean_zero(value: float) -> float:
    return 0.0 if value == 0.0 else value


def quantize_coord(lon: float, lat: float, precision: int = COORD_PRECISION) -> list[float]:
    """Quantize a WGS84 ``(lon, lat)`` coordinate to ``10^-precision`` degrees."""
    return [
        _clean_zero(round(float(lon), precision)),
        _clean_zero(round(float(lat), precision)),
    ]


def quantize_coords(coords: Any, precision: int = COORD_PRECISION) -> Any:
    """Recursively quantize GeoJSON coordinate arrays to 2D ``[lon, lat]``."""
    if isinstance(coords, (list, tuple)):
        if coords and isinstance(coords[0], (int, float)) and not isinstance(coords[0], bool):
            return quantize_coord(coords[0], coords[1], precision)
        return [quantize_coords(item, precision) for item in coords]
    return coords


def quantize_geometry(geometry: Mapping[str, Any], precision: int = COORD_PRECISION) -> dict[str, Any]:
    """Return a clean GeoJSON geometry dict with 2D coordinates quantized to 1e-7 deg."""
    geom_type = geometry.get("type")
    if not isinstance(geom_type, str):
        raise ValueError("Geometry must have a string 'type'")
    return {
        "type": geom_type,
        "coordinates": quantize_coords(geometry["coordinates"], precision),
    }


def make_source_id(prefix: str, object_id: Any) -> str:
    """Build a deterministic stable sourceId ``<prefix>-<OBJECTID>``."""
    if object_id is None or isinstance(object_id, bool):
        raise ValueError(f"Missing OBJECTID for prefix {prefix!r}")
    if isinstance(object_id, int):
        oid_str = str(object_id)
    elif isinstance(object_id, float) and object_id.is_integer():
        oid_str = str(int(object_id))
    else:
        oid_str = str(object_id).strip()
    if not oid_str:
        raise ValueError(f"Empty OBJECTID for prefix {prefix!r}")
    return f"{prefix}-{oid_str}"


def extract_object_id(feature: Mapping[str, Any]) -> str:
    """Extract a stable OBJECTID string from feature properties or top-level id."""
    props = feature.get("properties") or {}
    raw = props.get("OBJECTID")
    if raw is None:
        raw = props.get("objectid")
    if raw is None:
        raw = feature.get("id")
    if raw is None or isinstance(raw, bool):
        raise ValueError("Feature is missing OBJECTID and id")
    if isinstance(raw, int):
        return str(raw)
    if isinstance(raw, float) and raw.is_integer():
        return str(int(raw))
    text = str(raw).strip()
    if not text:
        raise ValueError("Feature OBJECTID/id is empty")
    return text


def point_in_bounds(lon: float, lat: float, bounds: Bounds) -> bool:
    """Return True iff ``(lon, lat)`` lies inside or on the boundary of ``bounds``."""
    west, south, east, north = bounds
    return west <= lon <= east and south <= lat <= north


# Text key for a float position (10 decimals), used to match segment end points.
def _pos_key(pt: Point2D) -> str:
    return f"{pt[0]:.10f},{pt[1]:.10f}"


# Converts via the float's shortest decimal text, so 0.1 becomes exactly 1/10
# (not the nearest binary value).
def _float_to_fraction(val: float) -> Fraction:
    return Fraction(str(float(val)))


def _bounds_to_fractions(bounds: Bounds) -> tuple[Fraction, Fraction, Fraction, Fraction]:
    return (
        _float_to_fraction(bounds[0]),
        _float_to_fraction(bounds[1]),
        _float_to_fraction(bounds[2]),
        _float_to_fraction(bounds[3]),
    )


# Snaps a ring to the 1/scale grid as exact Fractions, drops repeated consecutive
# points, and closes the ring if needed.
def _to_frac_ring(raw_ring: Sequence[Sequence[float]], scale: int) -> list[FracPoint2D]:
    pts = [
        (
            Fraction(int(round(float(c[0]) * scale)), scale),
            Fraction(int(round(float(c[1]) * scale)), scale),
        )
        for c in raw_ring
    ]
    if not pts:
        return []
    deduped: list[FracPoint2D] = [pts[0]]
    for pt in pts[1:]:
        if pt != deduped[-1]:
            deduped.append(pt)
    if deduped and deduped[0] != deduped[-1]:
        deduped.append(deduped[0])
    return deduped


# Orientation test (cross product): > 0 when a, b, c turn left (counterclockwise),
# < 0 when they turn right, 0 when collinear.
def _frac_orient(a: FracPoint2D, b: FracPoint2D, c: FracPoint2D) -> Fraction:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


# Twice the signed shoelace area: positive for counterclockwise rings.
def _frac_signed_area2(ring: Sequence[FracPoint2D]) -> Fraction:
    if len(ring) < 4:
        return Fraction(0)
    x0, y0 = ring[0]
    area2 = Fraction(0)
    for idx in range(1, len(ring)):
        ax, ay = ring[idx - 1]
        bx, by = ring[idx]
        area2 += (ax - x0) * (by - y0) - (bx - x0) * (ay - y0)
    return area2


# True when pt lies on the closed segment a-b (collinear and within its box).
def _frac_point_on_segment(pt: FracPoint2D, a: FracPoint2D, b: FracPoint2D) -> bool:
    if _frac_orient(a, b, pt) != 0:
        return False
    return (
        min(a[0], b[0]) <= pt[0] <= max(a[0], b[0])
        and min(a[1], b[1]) <= pt[1] <= max(a[1], b[1])
    )


def _frac_point_in_ring_status(pt: FracPoint2D, ring: Sequence[FracPoint2D]) -> str:
    """Return ``'boundary'``, ``'inside'``, or ``'outside'`` using exact rational arithmetic."""
    px, py = pt
    inside = False
    for idx in range(1, len(ring)):
        a = ring[idx - 1]
        b = ring[idx]
        if _frac_point_on_segment(pt, a, b):
            return "boundary"
        ax, ay = a
        bx, by = b
        # Ray casting: count edges that cross the horizontal ray going right from pt.
        # The half-open test (> on both ends) counts a vertex on the ray once.
        if (ay > py) != (by > py):
            lhs = (px - ax) * (by - ay)
            rhs = (py - ay) * (bx - ax)
            if (by > ay and lhs < rhs) or (ay > by and lhs > rhs):
                inside = not inside
    return "inside" if inside else "outside"


def _frac_point_in_polygon_strict(pt: FracPoint2D, rings: Sequence[Sequence[FracPoint2D]]) -> bool:
    """Return True iff exact rational point ``pt`` lies strictly inside ``rings[0]`` and outside all holes."""
    if not rings or _frac_point_in_ring_status(pt, rings[0]) != "inside":
        return False
    for hole in rings[1:]:
        if _frac_point_in_ring_status(pt, hole) != "outside":
            return False
    return True


# ---------------------------------------------------------------------------
# Exact integer topology validation on 1e-7 deg quantized rings (v3 §2 item 2)
# ---------------------------------------------------------------------------


# Integer-grid version of _to_frac_ring: coordinates times scale, rounded.
def _to_int_ring(ring: Sequence[Sequence[float]], scale: int) -> list[IntPoint2D]:
    pts = [(int(round(float(c[0]) * scale)), int(round(float(c[1]) * scale))) for c in ring]
    if not pts:
        return []
    deduped: list[IntPoint2D] = [pts[0]]
    for pt in pts[1:]:
        if pt != deduped[-1]:
            deduped.append(pt)
    if deduped and deduped[0] != deduped[-1]:
        deduped.append(deduped[0])
    return deduped


# Integer orientation test; same sign meaning as _frac_orient.
def _int_orient(a: IntPoint2D, b: IntPoint2D, c: IntPoint2D) -> int:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


# Twice the signed area of an integer ring (counterclockwise positive).
def _int_signed_area2(ring: Sequence[IntPoint2D]) -> int:
    if len(ring) < 4:
        return 0
    x0, y0 = ring[0]
    area2 = 0
    for idx in range(1, len(ring)):
        ax, ay = ring[idx - 1]
        bx, by = ring[idx]
        area2 += (ax - x0) * (by - y0) - (bx - x0) * (ay - y0)
    return area2


# True when the integer point lies on the closed segment a-b.
def _int_point_on_segment(pt: IntPoint2D, a: IntPoint2D, b: IntPoint2D) -> bool:
    if _int_orient(a, b, pt) != 0:
        return False
    return min(a[0], b[0]) <= pt[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= pt[1] <= max(a[1], b[1])


def _int_segments_relation(
    a1: IntPoint2D,
    a2: IntPoint2D,
    b1: IntPoint2D,
    b2: IntPoint2D,
) -> tuple[str, IntPoint2D | None]:
    """Classify relationship between closed segments ``a1-a2`` and ``b1-b2`` exactly."""
    # Quick reject: the segments' bounding boxes do not overlap.
    if (
        max(a1[0], a2[0]) < min(b1[0], b2[0])
        or max(b1[0], b2[0]) < min(a1[0], a2[0])
        or max(a1[1], a2[1]) < min(b1[1], b2[1])
        or max(b1[1], b2[1]) < min(a1[1], a2[1])
    ):
        return ("disjoint", None)

    o1 = _int_orient(a1, a2, b1)
    o2 = _int_orient(a1, a2, b2)
    o3 = _int_orient(b1, b2, a1)
    o4 = _int_orient(b1, b2, a2)

    # Both of b's ends are on a's line: compare the projections on one axis.
    if o1 == 0 and o2 == 0:
        axis = 0 if a1[0] != a2[0] else 1
        lo_a, hi_a = (a1[axis], a2[axis]) if a1[axis] <= a2[axis] else (a2[axis], a1[axis])
        lo_b, hi_b = (b1[axis], b2[axis]) if b1[axis] <= b2[axis] else (b2[axis], b1[axis])
        ov_lo = max(lo_a, lo_b)
        ov_hi = min(hi_a, hi_b)
        if ov_lo < ov_hi:
            return ("collinear-overlap", None)
        if ov_lo == ov_hi:
            touch = a1 if a1[axis] == ov_lo else a2
            return ("endpoint-touch", touch)
        return ("disjoint", None)

    # Each segment's ends are strictly on opposite sides of the other: an X crossing.
    if ((o1 > 0 and o2 < 0) or (o1 < 0 and o2 > 0)) and ((o3 > 0 and o4 < 0) or (o3 < 0 and o4 > 0)):
        return ("proper-cross", None)

    if a1 == b1 or a1 == b2:
        return ("endpoint-touch", a1)
    if a2 == b1 or a2 == b2:
        return ("endpoint-touch", a2)

    # One segment's end lies inside the other ("T" contact).
    if o1 == 0 and _int_point_on_segment(b1, a1, a2):
        return ("t-touch", b1)
    if o2 == 0 and _int_point_on_segment(b2, a1, a2):
        return ("t-touch", b2)
    if o3 == 0 and _int_point_on_segment(a1, b1, b2):
        return ("t-touch", a1)
    if o4 == 0 and _int_point_on_segment(a2, b1, b2):
        return ("t-touch", a2)

    return ("disjoint", None)


def _int_point_in_ring_status(pt: IntPoint2D, ring: Sequence[IntPoint2D]) -> str:
    """Return ``'boundary'``, ``'inside'``, or ``'outside'`` using exact integer arithmetic."""
    px, py = pt
    inside = False
    for idx in range(1, len(ring)):
        a = ring[idx - 1]
        b = ring[idx]
        if _int_point_on_segment(pt, a, b):
            return "boundary"
        ax, ay = a
        bx, by = b
        # Same half-open ray-casting rule as the Fraction version.
        if (ay > py) != (by > py):
            lhs = (px - ax) * (by - ay)
            rhs = (py - ay) * (bx - ax)
            if (by > ay and lhs < rhs) or (ay > by and lhs > rhs):
                inside = not inside
    return "inside" if inside else "outside"


def _ring_segments_indexed(ring: Sequence[IntPoint2D]) -> list[tuple[int, int, int, int, int, IntPoint2D, IntPoint2D]]:
    """Build x-sorted segment tuples ``(min_x, max_x, min_y, max_y, idx, a, b)``."""
    segs: list[tuple[int, int, int, int, int, IntPoint2D, IntPoint2D]] = []
    for idx in range(len(ring) - 1):
        a = ring[idx]
        b = ring[idx + 1]
        segs.append(
            (
                a[0] if a[0] <= b[0] else b[0],
                a[0] if a[0] >= b[0] else b[0],
                a[1] if a[1] <= b[1] else b[1],
                a[1] if a[1] >= b[1] else b[1],
                idx,
                a,
                b,
            )
        )
    segs.sort(key=lambda item: (item[0], item[2], item[4]))
    return segs


def _validate_simple_int_ring(ring: Sequence[IntPoint2D], *, label: str) -> None:
    """Validate that a closed integer-grid ring is simple and has nonzero area."""
    if len(ring) < 4:
        raise InvalidGeometryError(
            f"{label} collapsed to fewer than 3 distinct vertices after quantization; "
            "repair geometry with GEOS/Shapely make_valid rather than dropping hazard coverage"
        )
    n = len(ring) - 1
    if len(set(ring[:n])) != n:
        raise InvalidGeometryError(
            f"{label} is self-touching (repeated vertex); "
            "repair geometry with GEOS/Shapely make_valid rather than dropping hazard coverage"
        )

    # Check consecutive edges for 180-degree spikes (collinear backtracking)
    # A vertex where the ring doubles straight back on itself (collinear and
    # reversing direction) is a zero-width spike.
    for i in range(n):
        prev_pt = ring[(i - 1) % n]
        curr_pt = ring[i]
        next_pt = ring[(i + 1) % n]
        if _int_orient(prev_pt, curr_pt, next_pt) == 0:
            dot = (curr_pt[0] - prev_pt[0]) * (next_pt[0] - curr_pt[0]) + (
                curr_pt[1] - prev_pt[1]
            ) * (next_pt[1] - curr_pt[1])
            if dot < 0:
                raise InvalidGeometryError(
                    f"{label} contains a self-overlapping spike; "
                    "repair geometry with GEOS/Shapely make_valid"
                )

    # Sweep-line check for non-adjacent segment intersections (catches bow-ties, figure-8s, etc.)
    segs = _ring_segments_indexed(ring)
    # Segments are sorted by min x, so the inner loop can stop at the first one that
    # starts right of this segment's max x. Neighbouring edges (diff 1, or first and
    # last) always share a vertex and are skipped.
    for pos, (min_x_a, max_x_a, min_y_a, max_y_a, idx_a, a1, a2) in enumerate(segs):
        for min_x_b, _max_x_b, min_y_b, max_y_b, idx_b, b1, b2 in segs[pos + 1 :]:
            if min_x_b > max_x_a:
                break
            if max_y_b < min_y_a or min_y_b > max_y_a:
                continue
            diff = abs(idx_a - idx_b)
            if diff == 1 or diff == n - 1:
                continue
            rel, _ = _int_segments_relation(a1, a2, b1, b2)
            if rel != "disjoint":
                raise InvalidGeometryError(
                    f"{label} has self-intersection ({rel}); "
                    "repair geometry with GEOS/Shapely make_valid rather than dropping hazard coverage"
                )

    if _int_signed_area2(ring) == 0:
        raise InvalidGeometryError(
            f"{label} collapsed to zero area after quantization; "
            "repair geometry with GEOS/Shapely make_valid rather than dropping hazard coverage"
        )


def _check_ring_pair_topology(
    ring_a: Sequence[IntPoint2D],
    ring_b: Sequence[IntPoint2D],
    *,
    context: str,
) -> set[IntPoint2D]:
    """Verify two simple rings do not cross or share edges, returning distinct contact points."""
    segs_a = _ring_segments_indexed(ring_a)
    segs_b = _ring_segments_indexed(ring_b)
    contacts: set[IntPoint2D] = set()
    j_start = 0
    for min_x_a, max_x_a, min_y_a, max_y_a, _idx_a, a1, a2 in segs_a:
        # Advance past leading b segments that end left of this a segment; later a segments
        # start at the same x or further right, so skipped b segments can never match.
        while j_start < len(segs_b) and segs_b[j_start][1] < min_x_a:
            j_start += 1
        for min_x_b, _max_x_b, min_y_b, max_y_b, _idx_b, b1, b2 in segs_b[j_start:]:
            if min_x_b > max_x_a:
                break
            if max_y_b < min_y_a or min_y_b > max_y_a:
                continue
            rel, touch_pt = _int_segments_relation(a1, a2, b1, b2)
            if rel in ("proper-cross", "collinear-overlap"):
                raise InvalidGeometryError(
                    f"{context} ({rel}); repair geometry with GEOS/Shapely make_valid"
                )
            if rel in ("endpoint-touch", "t-touch") and touch_pt is not None:
                contacts.add(touch_pt)
    return contacts


def _validate_quantized_polygon_rings(
    int_rings: Sequence[Sequence[IntPoint2D]],
    *,
    context: str,
) -> None:
    """Validate OGC Simple Features polygon topology on quantized integer rings."""
    if not int_rings:
        raise InvalidGeometryError(f"{context}: polygon has no rings")
    exterior = int_rings[0]
    _validate_simple_int_ring(exterior, label=f"{context} exterior ring")
    # Doubling the ring's coordinates lets edge midpoints ((p + q) on the doubled
    # grid) be tested with integers instead of halves.
    doubled_ext = [(p[0] * 2, p[1] * 2) for p in exterior]

    holes = int_rings[1:]
    for h_idx, hole in enumerate(holes):
        h_label = f"{context} hole #{h_idx}"
        _validate_simple_int_ring(hole, label=h_label)
        contacts = _check_ring_pair_topology(
            exterior,
            hole,
            context=f"{h_label} crosses or shares an edge with exterior ring",
        )
        # One touching point between a hole and the exterior is allowed; two or more
        # would cut the polygon into pieces.
        if len(contacts) > 1:
            raise InvalidGeometryError(
                f"{h_label} touches exterior ring at {len(contacts)} points after quantization; "
                "repair geometry with GEOS/Shapely make_valid"
            )
        for pt in hole[:-1]:
            status = _int_point_in_ring_status(pt, exterior)
            if status == "outside":
                raise InvalidGeometryError(f"{h_label} lies outside exterior ring")
        # Vertices may touch the exterior, but every edge midpoint must be strictly
        # inside, so no hole edge runs along or outside the exterior.
        for idx in range(1, len(hole)):
            mid2 = (hole[idx - 1][0] + hole[idx][0], hole[idx - 1][1] + hole[idx][1])
            mid_status = _int_point_in_ring_status(mid2, doubled_ext)
            if mid_status != "inside":
                raise InvalidGeometryError(
                    f"{h_label} edge lies {mid_status} exterior ring after quantization; "
                    "repair geometry with GEOS/Shapely make_valid"
                )

    # Each pair of holes may touch at one point at most, and neither may sit inside
    # the other (tested with the midpoint of its first edge).
    for i in range(len(holes)):
        h1 = holes[i]
        doubled_h1 = [(p[0] * 2, p[1] * 2) for p in h1]
        for j in range(i + 1, len(holes)):
            h2 = holes[j]
            contacts = _check_ring_pair_topology(
                h1,
                h2,
                context=f"{context} hole #{i} and hole #{j} overlap or share an edge",
            )
            if len(contacts) > 1:
                raise InvalidGeometryError(
                    f"{context} hole #{i} and hole #{j} touch at {len(contacts)} points; "
                    "repair geometry with GEOS/Shapely make_valid"
                )
            mid2_h2 = (h2[0][0] + h2[1][0], h2[0][1] + h2[1][1])
            if _int_point_in_ring_status(mid2_h2, doubled_h1) == "inside":
                raise InvalidGeometryError(f"{context} hole #{j} is nested inside hole #{i}")
            doubled_h2 = [(p[0] * 2, p[1] * 2) for p in h2]
            mid2_h1 = (h1[0][0] + h1[1][0], h1[0][1] + h1[1][1])
            if _int_point_in_ring_status(mid2_h1, doubled_h2) == "inside":
                raise InvalidGeometryError(f"{context} hole #{i} is nested inside hole #{j}")


def _int_point_in_polygon_interior(
    pt: IntPoint2D,
    poly_rings: Sequence[Sequence[IntPoint2D]],
) -> bool:
    """Return True iff exact integer point ``pt`` lies strictly inside the filled polygon."""
    if not poly_rings or _int_point_in_ring_status(pt, poly_rings[0]) != "inside":
        return False
    for hole in poly_rings[1:]:
        if _int_point_in_ring_status(pt, hole) != "outside":
            return False
    return True


def _ring_has_subsegment_in_polygon_interior(
    ring_src: Sequence[IntPoint2D],
    poly_dst: Sequence[Sequence[IntPoint2D]],
    contacts_on_src: set[IntPoint2D],
) -> bool:
    """Return True iff any open sub-segment of ``ring_src`` enters the filled interior of ``poly_dst``."""
    doubled_dst = [[(p[0] * 2, p[1] * 2) for p in r] for r in poly_dst]
    # Split each edge at contact points, then test each piece's midpoint, so a
    # shared touching point does not count as overlap.
    for idx in range(1, len(ring_src)):
        u = ring_src[idx - 1]
        v = ring_src[idx]
        inner_pts = [
            c for c in contacts_on_src if c != u and c != v and _int_point_on_segment(c, u, v)
        ]
        if inner_pts:
            inner_pts.sort(key=lambda p: (p[0] - u[0]) ** 2 + (p[1] - u[1]) ** 2)
        chain = [u, *inner_pts, v]
        for k in range(1, len(chain)):
            p0 = chain[k - 1]
            p1 = chain[k]
            mid2 = (p0[0] + p1[0], p0[1] + p1[1])
            if _int_point_in_polygon_interior(mid2, doubled_dst):
                return True
    return False


# Bounding box (min x, min y, max x, max y) of an integer ring.
def _int_ring_bbox(ring: Sequence[IntPoint2D]) -> tuple[int, int, int, int]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (min(xs), min(ys), max(xs), max(ys))


def _validate_quantized_multipolygon_components(
    all_int_polys: Sequence[Sequence[Sequence[IntPoint2D]]],
    *,
    context: str,
) -> None:
    """Validate OGC Simple Features relationships across all component polygons of a MultiPolygon."""
    if len(all_int_polys) < 2:
        return
    bboxes = [_int_ring_bbox(poly[0]) for poly in all_int_polys]
    # Compare every pair of components whose boxes overlap: no crossing or shared
    # edges, and neither outer ring may enter the other's filled interior.
    for i in range(len(all_int_polys)):
        min_x_i, min_y_i, max_x_i, max_y_i = bboxes[i]
        poly_i = all_int_polys[i]
        for j in range(i + 1, len(all_int_polys)):
            min_x_j, min_y_j, max_x_j, max_y_j = bboxes[j]
            if max_x_i < min_x_j or max_x_j < min_x_i or max_y_i < min_y_j or max_y_j < min_y_i:
                continue
            poly_j = all_int_polys[j]
            contacts: set[IntPoint2D] = set()
            for r_a in poly_i:
                for r_b in poly_j:
                    contacts.update(
                        _check_ring_pair_topology(
                            r_a,
                            r_b,
                            context=(
                                f"{context} components [{i}] and [{j}] overlap or share a boundary edge"
                            ),
                        )
                    )
            if _ring_has_subsegment_in_polygon_interior(poly_j[0], poly_i, contacts):
                raise InvalidGeometryError(
                    f"{context} component [{j}] overlaps or is nested inside component [{i}]; "
                    "repair geometry with GEOS/Shapely make_valid"
                )
            if _ring_has_subsegment_in_polygon_interior(poly_i[0], poly_j, contacts):
                raise InvalidGeometryError(
                    f"{context} component [{i}] overlaps or is nested inside component [{j}]; "
                    "repair geometry with GEOS/Shapely make_valid"
                )


def validate_quantized_area_geometry(
    geometry: Mapping[str, Any],
    *,
    precision: int = COORD_PRECISION,
) -> None:
    """Validate that a GeoJSON Polygon/MultiPolygon is valid as a whole at ``10^-precision`` deg."""
    geom_type = geometry.get("type")
    if geom_type == "Polygon":
        polys = [geometry["coordinates"]]
    elif geom_type == "MultiPolygon":
        polys = list(geometry["coordinates"])
    else:
        raise ValueError(f"Expected Polygon or MultiPolygon, got {geom_type!r}")
    scale = 10**precision
    all_int_polys: list[list[list[IntPoint2D]]] = []
    for p_idx, poly in enumerate(polys):
        int_rings = [_to_int_ring(r, scale) for r in poly]
        _validate_quantized_polygon_rings(int_rings, context=f"{geom_type}[{p_idx}]")
        all_int_polys.append(int_rings)
    if geom_type == "MultiPolygon":
        _validate_quantized_multipolygon_components(all_int_polys, context="MultiPolygon")


def _extract_polygonal_coords(geom: Any) -> list[Any]:
    """Extract Polygon coordinate arrays from a Shapely Polygon/MultiPolygon/GeometryCollection."""
    gtype = geom.geom_type
    if gtype == "Polygon":
        if geom.is_empty:
            return []
        from shapely.geometry import mapping  # type: ignore[import-not-found]

        return [mapping(geom)["coordinates"]]
    if gtype == "MultiPolygon":
        from shapely.geometry import mapping  # type: ignore[import-not-found]

        return [mapping(part)["coordinates"] for part in geom.geoms if not part.is_empty]
    if gtype == "GeometryCollection":
        parts: list[Any] = []
        for sub in geom.geoms:
            parts.extend(_extract_polygonal_coords(sub))
        return parts
    return []


def make_valid_quantized_geometry(
    geometry: Mapping[str, Any],
    *,
    precision: int = COORD_PRECISION,
    use_shapely: bool = False,
) -> dict[str, Any]:
    """Quantize a Polygon/MultiPolygon to ``1e-7 deg`` first, then validate or repair (v3 §2 item 2).

    - When ``use_shapely=False`` (default stdlib path): validates exact quantized topology and
      raises ``InvalidGeometryError`` on self-intersections, bow-ties, zero-area collapses, or
      holes rounding onto exterior edges rather than silently dropping hazard coverage.
    - When ``use_shapely=True`` (real GIS runs): lazily imports Shapely/GEOS ``make_valid``
      to repair quantized geometry, retains all polygonal lobes, re-quantizes, and validates.
    """
    quantized = quantize_geometry(geometry, precision=precision)
    if not use_shapely:
        validate_quantized_area_geometry(quantized, precision=precision)
        return quantized

    from shapely.geometry import shape  # type: ignore[import-not-found]
    from shapely.validation import make_valid  # type: ignore[import-not-found]

    repaired = make_valid(shape(quantized))
    polys = _extract_polygonal_coords(repaired)
    if not polys:
        raise InvalidGeometryError("GEOS make_valid produced no polygonal geometry after quantization")
    out: dict[str, Any] = (
        {"type": "Polygon", "coordinates": quantize_coords(polys[0], precision)}
        if len(polys) == 1
        else {"type": "MultiPolygon", "coordinates": quantize_coords(polys, precision)}
    )
    validate_quantized_area_geometry(out, precision=precision)
    return out


# ---------------------------------------------------------------------------
# Line & Polygon clipping
# ---------------------------------------------------------------------------


def clip_segment_to_bounds(a: Point2D, b: Point2D, bounds: Bounds) -> Segment | None:
    """Clip a 2D line segment to ``bounds`` using Liang-Barsky."""
    west, south, east, north = bounds
    start = 0.0
    end = 1.0
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    for direction, distance in (
        (-dx, a[0] - west),
        (dx, east - a[0]),
        (-dy, a[1] - south),
        (dy, north - a[1]),
    ):
        if direction == 0.0:
            if distance < 0.0:
                return None
        else:
            t = distance / direction
            if direction < 0.0:
                start = max(start, t)
            else:
                end = min(end, t)
            if start > end:
                return None

    def _pt(t: float) -> Point2D:
        if t == 0.0:
            return a
        if t == 1.0:
            return b
        x = a[0] + t * dx
        y = a[1] + t * dy
        if abs(x - west) < _EPS:
            x = west
        elif abs(x - east) < _EPS:
            x = east
        if abs(y - south) < _EPS:
            y = south
        elif abs(y - north) < _EPS:
            y = north
        return (x, y)

    return (_pt(start), _pt(end))


# Joins consecutive clipped segments into paths; None (outside) ends the current
# path, and zero-length segments are skipped.
def _merge_segments(segments: Sequence[Segment | None]) -> list[list[Point2D]]:
    paths: list[list[Point2D]] = []
    current: list[Point2D] | None = None
    for seg in segments:
        if seg is None:
            current = None
            continue
        if _pos_key(seg[0]) == _pos_key(seg[1]):
            continue
        if current is not None and _pos_key(current[-1]) == _pos_key(seg[0]):
            current.append(seg[1])
        else:
            current = [seg[0], seg[1]]
            paths.append(current)
    return paths


def clip_lines_to_bounds(
    geometry: Mapping[str, Any],
    bounds: Bounds,
    *,
    precision: int = COORD_PRECISION,
) -> dict[str, Any] | None:
    """Clip a GeoJSON LineString or MultiLineString to ``bounds`` and quantize."""
    geom_type = geometry.get("type")
    if geom_type == "LineString":
        raw_lines = [geometry["coordinates"]]
    elif geom_type == "MultiLineString":
        raw_lines = list(geometry["coordinates"])
    else:
        raise ValueError(f"Expected LineString or MultiLineString, got {geom_type!r}")

    clipped_paths: list[list[list[float]]] = []
    for line in raw_lines:
        pts: list[Point2D] = [(float(c[0]), float(c[1])) for c in line]
        if len(pts) < 2:
            continue
        segs = [clip_segment_to_bounds(pts[i - 1], pts[i], bounds) for i in range(1, len(pts))]
        for merged in _merge_segments(segs):
            q_line = [quantize_coord(x, y, precision) for x, y in merged]
            deduped: list[list[float]] = [q_line[0]]
            for pt in q_line[1:]:
                if pt != deduped[-1]:
                    deduped.append(pt)
            if len(deduped) >= 2:
                clipped_paths.append(deduped)

    if not clipped_paths:
        return None
    if len(clipped_paths) == 1:
        return {"type": "LineString", "coordinates": clipped_paths[0]}
    return {"type": "MultiLineString", "coordinates": clipped_paths}


def _frac_clip_segment_to_bounds(
    a: FracPoint2D,
    b: FracPoint2D,
    bounds: tuple[Fraction, Fraction, Fraction, Fraction],
) -> FracSegment | None:
    """Clip a 2D rational segment to ``bounds`` using exact Liang-Barsky arithmetic."""
    west, south, east, north = bounds
    start = Fraction(0)
    end = Fraction(1)
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    for direction, distance in (
        (-dx, a[0] - west),
        (dx, east - a[0]),
        (-dy, a[1] - south),
        (dy, north - a[1]),
    ):
        if direction == 0:
            if distance < 0:
                return None
        else:
            t = distance / direction
            if direction < 0:
                if t > start:
                    start = t
            else:
                if t < end:
                    end = t
            if start > end:
                return None

    def _pt(t: Fraction) -> FracPoint2D:
        if t == 0:
            return a
        if t == 1:
            return b
        return (a[0] + t * dx, a[1] + t * dy)

    return (_pt(start), _pt(end))


# Walks the cycle with a stack; when a vertex repeats, the loop since its first
# visit is cut off as its own ring. Zero-area loops are dropped.
def _frac_split_pinched_ring(ring: Sequence[FracPoint2D]) -> list[list[FracPoint2D]]:
    """Decompose a traced closed cycle with repeated vertices into simple closed rings."""
    pts = list(ring[:-1])
    simple_rings: list[list[FracPoint2D]] = []
    stack: list[FracPoint2D] = []
    pos_index: dict[FracPoint2D, int] = {}
    for pt in pts:
        if pt in pos_index:
            idx = pos_index[pt]
            sub = stack[idx:] + [pt]
            for removed in stack[idx + 1 :]:
                pos_index.pop(removed, None)
            stack = stack[: idx + 1]
            if len(sub) >= 4 and _frac_signed_area2(sub) != 0:
                simple_rings.append(sub)
        else:
            pos_index[pt] = len(stack)
            stack.append(pt)
    if len(stack) >= 3:
        outer = stack + [stack[0]]
        if len(outer) >= 4 and _frac_signed_area2(outer) != 0:
            simple_rings.append(outer)
    return simple_rings


def _frac_turn_sector_and_vec(
    a: FracPoint2D,
    b: FracPoint2D,
    to: FracPoint2D,
) -> tuple[int, Fraction, Fraction]:
    """Compute exact sector and rotated coordinates for clockwise turn ``(back - dir) % 2pi``."""
    bx = a[0] - b[0]
    by = a[1] - b[1]
    dx = to[0] - b[0]
    dy = to[1] - b[1]
    # u: dot product with the backward direction; w: cross product. Sectors in
    # clockwise order from "straight back": 0 = straight back, 1 = turning clockwise
    # up to straight ahead, 2 = straight ahead, 3 = the rest of the way round.
    u = dx * bx + dy * by
    w = by * dx - bx * dy
    if w == 0:
        sector = 0 if u > 0 else 2
    elif w > 0:
        sector = 1
    else:
        sector = 3
    return (sector, u, w)


def _frac_turn_is_smaller(
    lhs: tuple[int, Fraction, Fraction],
    rhs: tuple[int, Fraction, Fraction],
) -> bool:
    """Return True iff clockwise turn ``lhs`` is strictly smaller than ``rhs``."""
    sec_l, u_l, w_l = lhs
    sec_r, u_r, w_r = rhs
    if sec_l != sec_r:
        return sec_l < sec_r
    if sec_l in (0, 2):
        return False
    return (u_l * w_r - w_l * u_r) > 0


# Joins directed boundary segments into closed rings with exact arithmetic. At a
# junction it takes the smallest clockwise turn from the reverse direction (the
# sharpest left turn), so touching pieces separate. Segments are visited in sorted
# order so the output never depends on input order. Rings that pinch at a repeated
# vertex are split into simple rings.
def _frac_trace_rings(segments: Sequence[FracSegment]) -> list[list[FracPoint2D]]:
    outgoing: dict[FracPoint2D, list[FracSegment]] = {}
    unused: set[FracSegment] = set()
    for seg in segments:
        outgoing.setdefault(seg[0], []).append(seg)
        unused.add(seg)

    for edges in outgoing.values():
        edges.sort()

    rings: list[list[FracPoint2D]] = []
    ordered_segments = sorted(segments)
    for seed in ordered_segments:
        if seed not in unused:
            continue
        ring: list[FracPoint2D] = [seed[0]]
        current = seed
        while True:
            a, b = current
            unused.remove(current)
            outgoing[a].remove(current)
            if b == ring[0]:
                ring.append(ring[0])
                break
            ring.append(b)
            candidates = outgoing.get(b, [])
            best_next: FracSegment | None = None
            best_turn: tuple[int, Fraction, Fraction] | None = None
            for cand in candidates:
                turn_info = _frac_turn_sector_and_vec(a, b, cand[1])
                if best_turn is None or _frac_turn_is_smaller(turn_info, best_turn):
                    best_turn = turn_info
                    best_next = cand
            if best_next is None:
                raise InvalidGeometryError("Cannot reconstruct clipped polygon boundary")
            current = best_next
        rings.extend(_frac_split_pinched_ring(ring))
    return rings


def _frac_min_inward_ray_hit(
    origin: FracPoint2D,
    normal: tuple[int, int],
    oriented_rings: Sequence[Sequence[FracPoint2D]],
) -> Fraction | None:
    """Return exact smallest strictly positive distance from ``origin`` along ``normal`` to any ring edge."""
    ox, oy = origin
    nx, ny = normal
    best_t: Fraction | None = None
    for ring in oriented_rings:
        for idx in range(1, len(ring)):
            px, py = ring[idx - 1]
            qx, qy = ring[idx]
            # Horizontal ray: intersect with edges that span the ray's y. Edges lying
            # on the ray count at their end points.
            if ny == 0:
                if py == qy:
                    if py == oy:
                        for cand_x in (px, qx):
                            t = (cand_x - ox) * nx
                            if t > 0 and (best_t is None or t < best_t):
                                best_t = t
                elif min(py, qy) <= oy <= max(py, qy):
                    x_int = px + (oy - py) * (qx - px) / (qy - py)
                    t = (x_int - ox) * nx
                    if t > 0 and (best_t is None or t < best_t):
                        best_t = t
            else:
                if px == qx:
                    if px == ox:
                        for cand_y in (py, qy):
                            t = (cand_y - oy) * ny
                            if t > 0 and (best_t is None or t < best_t):
                                best_t = t
                elif min(px, qx) <= ox <= max(px, qx):
                    y_int = py + (ox - px) * (qy - py) / (qx - px)
                    t = (y_int - oy) * ny
                    if t > 0 and (best_t is None or t < best_t):
                        best_t = t
    return best_t


# Cheap pre-check: does the polygon's bounding box come within `margin` degrees of the bounds?
def _poly_bbox_intersects_bounds(
    raw_poly: Sequence[Sequence[Sequence[float]]],
    bounds: Bounds,
    *,
    margin: float = 1e-6,
) -> bool:
    west, south, east, north = bounds
    min_x = math.inf
    min_y = math.inf
    max_x = -math.inf
    max_y = -math.inf
    for ring in raw_poly:
        for pt in ring:
            x = float(pt[0])
            y = float(pt[1])
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
    if not math.isfinite(min_x):
        return False
    return not (
        max_x < west - margin
        or min_x > east + margin
        or max_y < south - margin
        or min_y > north + margin
    )


# Clips one validated polygon (exact Fractions) to the bounds; may return several pieces.
#
# Similar in approach to the pack builder's clipPolygon (geometry.ts), but exact and
# not checked line by line against it (rim edges may be handled differently):
# 1. Orient the exterior counterclockwise and holes clockwise (inside on the left).
# 2. Clip every edge; edges lying along a bounds side are dropped here, because the side
#    is rebuilt in step 3.
# 3. Split each side at every point where the polygon meets it. For each interval, step
#    a short way inward from its midpoint (half of the smaller of the distance to the
#    nearest ring edge along the inward normal and the box span, or half the box span
#    if no edge is hit) and keep the interval if that probe point is strictly inside
#    the polygon.
# 4. Trace rings. Counterclockwise rings are outer rings; each clockwise ring is a hole
#    of the smallest outer ring that contains its first edge's midpoint.
def _clip_validated_polygon(
    rings: Sequence[list[FracPoint2D]],
    bounds: tuple[Fraction, Fraction, Fraction, Fraction],
) -> list[list[list[FracPoint2D]]]:
    if not rings:
        return []

    oriented_rings: list[list[FracPoint2D]] = []
    for idx, source_ring in enumerate(rings):
        area2 = _frac_signed_area2(source_ring)
        if area2 == 0:
            raise InvalidGeometryError("Validated polygon ring unexpectedly has zero area")
        ring = source_ring if ((area2 > 0) == (idx == 0)) else list(reversed(source_ring))
        oriented_rings.append(ring)

    west, south, east, north = bounds
    if all(
        all(west <= x <= east and south <= y <= north for x, y in ring)
        for ring in oriented_rings
    ):
        return [oriented_rings]

    # (axis, at, start, end, forward, inward_normal)
    # The four sides in counterclockwise order, each with the normal pointing into the box.
    sides = (
        (1, south, west, east, True, (0, 1)),
        (0, east, south, north, True, (-1, 0)),
        (1, north, west, east, False, (0, -1)),
        (0, west, south, north, False, (1, 0)),
    )
    markers: list[set[Fraction]] = [{start, end} for _, _, start, end, _, _ in sides]
    boundary: list[FracSegment] = []

    for ring in oriented_rings:
        for i in range(1, len(ring)):
            clipped = _frac_clip_segment_to_bounds(ring[i - 1], ring[i], bounds)
            if clipped is None:
                continue
            a, b = clipped
            on_same_side = False
            for side_idx, (axis, at, _, _, _, _) in enumerate(sides):
                other = 1 - axis
                if a[axis] == at:
                    markers[side_idx].add(a[other])
                if b[axis] == at:
                    markers[side_idx].add(b[other])
                if a[axis] == at and b[axis] == at:
                    on_same_side = True
            if not on_same_side and a != b:
                boundary.append(clipped)

    for side_idx, (axis, at, start, end, forward, normal) in enumerate(sides):
        positions = sorted(markers[side_idx])

        def _on_side(value: Fraction, _axis: int = axis, _at: Fraction = at) -> FracPoint2D:
            return (_at, value) if _axis == 0 else (value, _at)

        box_span = (east - west) if axis == 0 else (north - south)
        for i in range(1, len(positions)):
            p_start = positions[i - 1]
            p_end = positions[i]
            if p_end <= p_start:
                continue
            mid = (p_start + p_end) / 2
            origin = _on_side(mid)
            t_min = _frac_min_inward_ray_hit(origin, normal, oriented_rings)
            probe_t = min(t_min, box_span) / 2 if t_min is not None else box_span / 2
            probe = (origin[0] + probe_t * normal[0], origin[1] + probe_t * normal[1])
            if _frac_point_in_polygon_strict(probe, oriented_rings):
                if forward:
                    boundary.append((_on_side(p_start), _on_side(p_end)))
                else:
                    boundary.append((_on_side(p_end), _on_side(p_start)))

    if not boundary:
        return []

    output_rings = _frac_trace_rings(boundary)
    polygons: list[list[list[FracPoint2D]]] = [
        [ring] for ring in output_rings if _frac_signed_area2(ring) > 0
    ]
    for hole in output_rings:
        if _frac_signed_area2(hole) >= 0:
            continue
        # Edge midpoint of a valid hole lies strictly inside its containing exterior shell
        mid_pt = ((hole[0][0] + hole[1][0]) / 2, (hole[0][1] + hole[1][1]) / 2)
        best_poly: list[list[FracPoint2D]] | None = None
        best_area2: Fraction | None = None
        for poly in polygons:
            if _frac_point_in_ring_status(mid_pt, poly[0]) != "outside":
                shell_area2 = _frac_signed_area2(poly[0])
                if best_area2 is None or shell_area2 < best_area2:
                    best_area2 = shell_area2
                    best_poly = poly
        if best_poly is None:
            raise InvalidGeometryError("Clipped polygon has an unassigned hole")
        best_poly.append(hole)
    return polygons


# Rounds a clipped ring back onto the 1e-7 degree grid, fails if it collapses, orients
# it (exterior counterclockwise, hole clockwise), and starts it at its smallest
# [lon, lat] point so equal rings always serialize identically.
def _canonicalize_quantized_ring(
    raw_ring: Sequence[FracPoint2D],
    *,
    is_exterior: bool,
    precision: int,
) -> list[list[float]]:
    scale = 10**precision
    int_pts = [(int(round(x * scale)), int(round(y * scale))) for x, y in raw_ring]
    deduped_int: list[IntPoint2D] = [int_pts[0]]
    for pt in int_pts[1:]:
        if pt != deduped_int[-1]:
            deduped_int.append(pt)
    if deduped_int and deduped_int[0] != deduped_int[-1]:
        deduped_int.append(deduped_int[0])
    if len(deduped_int) < 4:
        raise InvalidGeometryError(
            "Clipped ring collapsed to fewer than 3 distinct vertices after 1e-7 deg quantization"
        )
    area2 = _int_signed_area2(deduped_int)
    if area2 == 0:
        raise InvalidGeometryError(
            "Clipped ring collapsed to zero area after 1e-7 deg quantization"
        )
    if (area2 > 0) != is_exterior:
        deduped_int = list(reversed(deduped_int))
    # Rotate ring to start at lexicographically smallest [lon, lat] for canonical determinism
    open_pts = deduped_int[:-1]
    min_idx = min(range(len(open_pts)), key=lambda i: (open_pts[i][0], open_pts[i][1]))
    rotated_int = open_pts[min_idx:] + open_pts[:min_idx]
    rotated_int.append(rotated_int[0])
    return [
        [_clean_zero(round(ix / scale, precision)), _clean_zero(round(iy / scale, precision))]
        for ix, iy in rotated_int
    ]


# Canonical form of a whole area geometry: canonical rings, with holes and polygons sorted.
def _canonicalize_area_geometry(
    geometry: Mapping[str, Any],
    *,
    precision: int,
) -> dict[str, Any]:
    scale = 10**precision
    geom_type = geometry["type"]
    polys = [geometry["coordinates"]] if geom_type == "Polygon" else list(geometry["coordinates"])
    canon_polys: list[list[list[list[float]]]] = []
    for poly in polys:
        frac_rings = [_to_frac_ring(r, scale) for r in poly]
        exterior = _canonicalize_quantized_ring(frac_rings[0], is_exterior=True, precision=precision)
        holes = [
            _canonicalize_quantized_ring(hole, is_exterior=False, precision=precision)
            for hole in frac_rings[1:]
        ]
        holes.sort()
        canon_polys.append([exterior, *holes])
    canon_polys.sort()
    if len(canon_polys) == 1:
        return {"type": "Polygon", "coordinates": canon_polys[0]}
    return {"type": "MultiPolygon", "coordinates": canon_polys}


def clip_area_to_bounds(
    geometry: Mapping[str, Any],
    bounds: Bounds,
    *,
    precision: int = COORD_PRECISION,
    use_shapely_repair: bool = False,
) -> dict[str, Any] | None:
    """Quantize to 1e-7 deg, validate/repair the WHOLE geometry (v3 §2 item 2), clip to ``bounds``, and canonicalize.

    Returns ``None`` only when the geometry is genuinely disjoint from ``bounds``.
    Raises ``InvalidGeometryError`` if invalid geometry (including MultiPolygon component overlap,
    shared edges, or nesting) or quantization-induced topology changes would otherwise silently
    lose hazard coverage (unless repaired via ``use_shapely_repair=True``).
    """
    geom_type = geometry.get("type")
    if geom_type == "Polygon":
        source_polys = [geometry["coordinates"]]
    elif geom_type == "MultiPolygon":
        source_polys = list(geometry["coordinates"])
    else:
        raise ValueError(f"Expected Polygon or MultiPolygon, got {geom_type!r}")

    # Note: None is also returned further down when the geometry only touches the bounds
    # and nothing with area remains after clipping.
    if not any(_poly_bbox_intersects_bounds(raw_poly, bounds) for raw_poly in source_polys):
        return None

    # v3 §2 item 2: quantize to 1e-7 deg FIRST, then validate / make_valid on the WHOLE geometry
    valid_geom = make_valid_quantized_geometry(
        geometry,
        precision=precision,
        use_shapely=use_shapely_repair,
    )
    valid_polys = (
        [valid_geom["coordinates"]]
        if valid_geom["type"] == "Polygon"
        else list(valid_geom["coordinates"])
    )

    scale = 10**precision
    frac_bounds = _bounds_to_fractions(bounds)
    clipped_polys: list[list[list[list[float]]]] = []

    for v_poly in valid_polys:
        if not _poly_bbox_intersects_bounds(v_poly, bounds):
            continue
        frac_rings = [_to_frac_ring(r, scale) for r in v_poly]
        for piece in _clip_validated_polygon(frac_rings, frac_bounds):
            exterior = _canonicalize_quantized_ring(
                piece[0], is_exterior=True, precision=precision
            )
            holes = [
                _canonicalize_quantized_ring(hole, is_exterior=False, precision=precision)
                for hole in piece[1:]
            ]
            holes.sort()
            clipped_polys.append([exterior, *holes])

    if not clipped_polys:
        return None
    clipped_polys.sort()
    result: dict[str, Any] = (
        {"type": "Polygon", "coordinates": clipped_polys[0]}
        if len(clipped_polys) == 1
        else {"type": "MultiPolygon", "coordinates": clipped_polys}
    )

    # Validate the COMPLETE clipped result (including cross-component MultiPolygon relationships)
    try:
        validate_quantized_area_geometry(result, precision=precision)
    except InvalidGeometryError:
        if not use_shapely_repair:
            raise
        repaired = make_valid_quantized_geometry(result, precision=precision, use_shapely=True)
        result = _canonicalize_area_geometry(repaired, precision=precision)
        validate_quantized_area_geometry(result, precision=precision)

    return result


def sort_features(features: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Return features sorted deterministically by ascending lexicographic string ``id``."""
    return [dict(f) for f in sorted(features, key=lambda feat: str(feat["id"]))]


def canonical_json_bytes(data: Any) -> bytes:
    """Serialize ``data`` deterministically as compact UTF-8 JSON with sorted keys and trailing newline."""
    text = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n"
    return text.encode("utf-8")


def sha256_bytes(data: bytes) -> str:
    """Return lowercase hexadecimal SHA-256 digest of ``data``."""
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> tuple[str, int]:
    """Stream-hash ``path`` and return ``(sha256_hex, byte_length)``."""
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        # Read in 64 KiB chunks so large archives never have to fit in memory.
        while chunk := stream.read(65536):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def is_valid_sha256_hex(value: Any) -> bool:
    """Return True iff ``value`` is a 64-character hexadecimal SHA-256 digest string."""
    return (
        isinstance(value, str)
        and len(value) == 64
        and all(ch in "0123456789abcdefABCDEF" for ch in value)
    )


def write_geojson(path: Path, features: Iterable[Mapping[str, Any]]) -> tuple[bytes, str]:
    """Sort features by id, write canonical GeoJSON FeatureCollection, and return ``(bytes, sha256)``."""
    collection = {
        "type": "FeatureCollection",
        "features": sort_features(features),
    }
    raw = canonical_json_bytes(collection)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    return raw, sha256_bytes(raw)


def write_sources_json(path: Path, document: Mapping[str, Any]) -> tuple[bytes, str]:
    """Write a canonical deterministic ``sources.json`` document and return ``(bytes, sha256)``."""
    raw = canonical_json_bytes(document)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    return raw, sha256_bytes(raw)


def is_gdb_directory_path(path: Path) -> bool:
    """Return True if ``path`` is a directory or has a ``.gdb`` suffix."""
    return path.is_dir() or path.suffix.lower() == ".gdb"


def is_shapefile_path(path: Path) -> bool:
    """Return True if ``path`` refers to an Esri Shapefile (``.shp``)."""
    return path.suffix.lower() == ".shp"


def relative_input_path(src_path: Path, root: Path) -> str:
    """Return a deterministic relative POSIX path under ``root`` (or basename if outside)."""
    try:
        return src_path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return src_path.name


def resolve_archive_pin(
    meta: Mapping[str, Any],
    *,
    root: Path,
    label: str,
    src_path: Path,
) -> dict[str, Any]:
    """Resolve and verify the upstream archive pin named by ``meta['archivePath']``.

    Never substitutes an extracted file's digest as ``archiveSha256``. Hashes the artifact
    actually named by ``archivePath`` if it exists as a regular file on disk, and verifies
    any explicitly configured ``archiveSha256``/``archiveBytes`` against it. For directory
    (``.gdb``) and multi-file (``.shp``) inputs or archives not stored locally, complete
    ``archivePath`` + ``archiveSha256`` + ``archiveBytes`` metadata is required.
    """
    enriched = dict(meta)
    archive_path_str = str(enriched["archivePath"]).strip()
    archive_candidate = Path(archive_path_str).expanduser()
    if not archive_candidate.is_absolute():
        archive_candidate = root / archive_candidate

    if archive_candidate.is_dir() or archive_candidate.suffix.lower() == ".gdb":
        raise ConfigError(
            f"sources.{label}.archivePath ({archive_path_str!r}) must name a pinned archive file "
            "(e.g. .zip), not a directory or .gdb"
        )
    if is_shapefile_path(src_path) and archive_candidate.suffix.lower() == ".shp":
        raise ConfigError(
            f"sources.{label}.archivePath ({archive_path_str!r}) must name the enclosing archive "
            f"(e.g. .zip) for multi-file shapefile {src_path.name!r}, not the .shp component alone"
        )

    raw_sha = enriched.get("archiveSha256")
    raw_bytes = enriched.get("archiveBytes")
    # A configured pin must have both the hash and the size. When the archive is on disk
    # it is hashed and must match; when it is not, the configured pin is required.
    if (raw_sha is not None) != (raw_bytes is not None):
        raise ConfigError(
            f"sources.{label} requires both 'archiveSha256' and 'archiveBytes' when either is set"
        )
    if raw_sha is not None:
        if not is_valid_sha256_hex(raw_sha):
            raise ConfigError(f"sources.{label}.archiveSha256 must be a 64-character hex SHA-256")
        if isinstance(raw_bytes, bool) or not isinstance(raw_bytes, int) or raw_bytes < 0:
            raise ConfigError(f"sources.{label}.archiveBytes must be a non-negative integer")

    if archive_candidate.is_file():
        actual_sha, actual_bytes = sha256_file(archive_candidate)
        if raw_sha is not None:
            if actual_sha != str(raw_sha).lower() or actual_bytes != raw_bytes:
                raise ConfigError(
                    f"sources.{label} archive pin mismatch for {archive_path_str!r}: "
                    f"configured ({str(raw_sha).lower()}, {raw_bytes} B) != "
                    f"on-disk ({actual_sha}, {actual_bytes} B)"
                )
        enriched["archiveSha256"] = actual_sha
        enriched["archiveBytes"] = actual_bytes
    else:
        if raw_sha is None:
            raise ConfigError(
                f"sources.{label} requires explicit 'archiveSha256' and 'archiveBytes' for "
                f"archivePath {archive_path_str!r} because that archive file is not present on "
                f"disk (extracted input {src_path.name!r} is never hashed as the archive pin)"
            )
        enriched["archiveSha256"] = str(raw_sha).lower()
        enriched["archiveBytes"] = int(raw_bytes)

    return enriched


def build_extracted_input_pin(
    src_path: Path,
    *,
    root: Path,
    archive_path: str,
    archive_sha256: str,
    archive_bytes: int,
    gdb_layer: str | None = None,
    gdb_layers: Sequence[str] | None = None,
    driver: str | None = None,
) -> dict[str, Any]:
    """Build a separate extracted/read-input provenance pin associated with its upstream archive."""
    pin: dict[str, Any] = {
        "fromArchivePath": archive_path,
        "fromArchiveSha256": archive_sha256,
        "fromArchiveBytes": archive_bytes,
        "path": relative_input_path(src_path, root),
    }
    if is_gdb_directory_path(src_path):
        pin["format"] = "filegdb"
        if driver:
            pin["driver"] = driver
        if gdb_layer:
            pin["gdbLayer"] = gdb_layer
        if gdb_layers:
            pin["gdbLayers"] = list(gdb_layers)
        return pin

    if is_shapefile_path(src_path):
        pin["format"] = "shapefile"
        if driver:
            pin["driver"] = driver
        components: list[dict[str, Any]] = []
        found_suffixes: set[str] = set()
        if src_path.parent.is_dir():
            stem_lower = src_path.stem.lower()
            # Hash every sidecar file with the same name stem (.shp, .shx, .dbf, .prj,
            # .cpg), case-insensitively, in a fixed order.
            for candidate in sorted(src_path.parent.iterdir(), key=lambda p: p.name.lower()):
                if not candidate.is_file():
                    continue
                suf = candidate.suffix.lower()
                if candidate.stem.lower() == stem_lower and suf in _SHAPEFILE_SIDECAR_SUFFIXES:
                    digest, size = sha256_file(candidate)
                    components.append({"name": candidate.name, "sha256": digest, "bytes": size})
                    found_suffixes.add(suf)
        if ".shp" not in found_suffixes or ".dbf" not in found_suffixes:
            raise ConfigError(
                f"Multi-file shapefile {src_path.name!r} requires both .shp and .dbf component "
                "files on disk for complete extracted-input provenance"
            )
        components.sort(key=lambda item: item["name"])
        pin["componentFiles"] = components
        return pin

    if not src_path.is_file():
        raise ConfigError(f"Input dataset path not found: {src_path}")

    in_sha, in_bytes = sha256_file(src_path)
    pin["sha256"] = in_sha
    pin["bytes"] = in_bytes
    if driver:
        pin["driver"] = driver
    if gdb_layer:
        pin["layer"] = gdb_layer
    return pin


def build_source_entry(
    *,
    source_id: str,
    dataset: str,
    version: str,
    origin: str,
    sha256: str,
    byte_length: int,
    retrieved_at: str,
    pinned_url: str,
    archive_path: str,
    disclaimer_set: str,
    archive_sha256: str,
    archive_bytes: int,
    license_id: str | None = None,
    attribution: str | None = None,
    attribution_key: str | None = None,
    zone_semantics: str | None = None,
    input_mode: str | Mapping[str, Any] | None = None,
    extracted_input: Mapping[str, Any] | None = None,
    extra_fields: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a deterministic ``sources.json`` input metadata entry with required archive pin."""
    if not attribution and not attribution_key:
        raise ValueError("Source entry requires either 'attribution' or 'attribution_key'")
    if not is_valid_sha256_hex(archive_sha256):
        raise ValueError(f"Invalid archiveSha256 hex digest: {archive_sha256!r}")
    if isinstance(archive_bytes, bool) or not isinstance(archive_bytes, int) or archive_bytes < 0:
        raise ValueError(f"Invalid archiveBytes: {archive_bytes!r}")

    entry: dict[str, Any] = {
        "id": source_id,
        "dataset": dataset,
        "version": version,
        "origin": origin,
        "disclaimerSet": disclaimer_set,
        "retrievedAt": retrieved_at,
        "pinnedUrl": pinned_url,
        "archivePath": archive_path,
        "archiveSha256": archive_sha256.lower(),
        "archiveBytes": archive_bytes,
        "sha256": sha256,
        "bytes": byte_length,
    }
    if license_id is not None:
        entry["license"] = license_id
    if attribution is not None:
        entry["attribution"] = attribution
    if attribution_key is not None:
        entry["attributionKey"] = attribution_key
    if zone_semantics is not None:
        entry["zoneSemantics"] = zone_semantics
    if input_mode is not None:
        entry["inputMode"] = input_mode
    if extracted_input is not None:
        entry["extractedInput"] = dict(extracted_input)
    if extra_fields:
        for key in sorted(extra_fields):
            entry[key] = extra_fields[key]
    return entry
