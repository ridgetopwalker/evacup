"""Shared stdlib-only geometry, quantization, hashing, and deterministic output helpers."""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .settings import Bounds

COORD_PRECISION = 7
_EPS = 1e-10

Point2D = tuple[float, float]
IntPoint2D = tuple[int, int]
Segment = tuple[Point2D, Point2D]


class InvalidGeometryError(ValueError):
    """Raised when polygon geometry is invalid or loses topology under quantization."""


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


def _pos_key(pt: Point2D) -> str:
    return f"{pt[0]:.10f},{pt[1]:.10f}"


def _signed_area(ring: Sequence[Point2D]) -> float:
    if len(ring) < 4:
        return 0.0
    x0, y0 = ring[0]
    area = 0.0
    for idx in range(1, len(ring)):
        ax, ay = ring[idx - 1]
        bx, by = ring[idx]
        area += (ax - x0) * (by - y0) - (bx - x0) * (ay - y0)
    return area / 2.0


def _point_on_segment(pt: Point2D, a: Point2D, b: Point2D) -> bool:
    px, py = pt
    ax, ay = a
    bx, by = b
    cross = (px - ax) * (by - ay) - (py - ay) * (bx - ax)
    if abs(cross) > _EPS * max(1.0, abs(bx - ax) + abs(by - ay)):
        return False
    return (
        min(ax, bx) - _EPS <= px <= max(ax, bx) + _EPS
        and min(ay, by) - _EPS <= py <= max(ay, by) + _EPS
    )


def _point_in_ring(pt: Point2D, ring: Sequence[Point2D]) -> bool:
    px, py = pt
    inside = False
    for idx in range(1, len(ring)):
        a = ring[idx - 1]
        b = ring[idx]
        if _point_on_segment(pt, a, b):
            return True
        ax, ay = a
        bx, by = b
        if (ay > py) != (by > py):
            x_intersect = ax + (py - ay) * (bx - ax) / (by - ay)
            if px <= x_intersect:
                inside = not inside
    return inside


def _point_in_ring_strict(pt: Point2D, ring: Sequence[Point2D]) -> bool:
    px, py = pt
    inside = False
    for idx in range(1, len(ring)):
        a = ring[idx - 1]
        b = ring[idx]
        if _point_on_segment(pt, a, b):
            return False
        ax, ay = a
        bx, by = b
        if (ay > py) != (by > py):
            x_intersect = ax + (py - ay) * (bx - ax) / (by - ay)
            if px < x_intersect:
                inside = not inside
    return inside


def _point_in_polygon_strict(pt: Point2D, rings: Sequence[Sequence[Point2D]]) -> bool:
    if not rings or not _point_in_ring_strict(pt, rings[0]):
        return False
    for hole in rings[1:]:
        if _point_in_ring(pt, hole):
            return False
    return True


# ---------------------------------------------------------------------------
# Exact integer topology validation on 1e-7 deg quantized rings (v3 §2 item 2)
# ---------------------------------------------------------------------------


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


def _int_orient(a: IntPoint2D, b: IntPoint2D, c: IntPoint2D) -> int:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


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

    if ((o1 > 0 and o2 < 0) or (o1 < 0 and o2 > 0)) and ((o3 > 0 and o4 < 0) or (o3 < 0 and o4 > 0)):
        return ("proper-cross", None)

    if a1 == b1 or a1 == b2:
        return ("endpoint-touch", a1)
    if a2 == b1 or a2 == b2:
        return ("endpoint-touch", a2)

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
        if len(contacts) > 1:
            raise InvalidGeometryError(
                f"{h_label} touches exterior ring at {len(contacts)} points after quantization; "
                "repair geometry with GEOS/Shapely make_valid"
            )
        for pt in hole[:-1]:
            status = _int_point_in_ring_status(pt, exterior)
            if status == "outside":
                raise InvalidGeometryError(f"{h_label} lies outside exterior ring")
        for idx in range(1, len(hole)):
            mid2 = (hole[idx - 1][0] + hole[idx][0], hole[idx - 1][1] + hole[idx][1])
            mid_status = _int_point_in_ring_status(mid2, doubled_ext)
            if mid_status != "inside":
                raise InvalidGeometryError(
                    f"{h_label} edge lies {mid_status} exterior ring after quantization; "
                    "repair geometry with GEOS/Shapely make_valid"
                )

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


def validate_quantized_area_geometry(
    geometry: Mapping[str, Any],
    *,
    precision: int = COORD_PRECISION,
) -> None:
    """Validate that a GeoJSON Polygon/MultiPolygon is valid at ``10^-precision`` deg."""
    geom_type = geometry.get("type")
    if geom_type == "Polygon":
        polys = [geometry["coordinates"]]
    elif geom_type == "MultiPolygon":
        polys = list(geometry["coordinates"])
    else:
        raise ValueError(f"Expected Polygon or MultiPolygon, got {geom_type!r}")
    scale = 10**precision
    for p_idx, poly in enumerate(polys):
        int_rings = [_to_int_ring(r, scale) for r in poly]
        _validate_quantized_polygon_rings(int_rings, context=f"{geom_type}[{p_idx}]")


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


def _split_pinched_ring(ring: Sequence[Point2D]) -> list[list[Point2D]]:
    """Decompose a traced closed cycle with repeated vertices into simple closed rings."""
    pts = list(ring[:-1])
    simple_rings: list[list[Point2D]] = []
    stack: list[Point2D] = []
    pos_index: dict[str, int] = {}
    for pt in pts:
        key = _pos_key(pt)
        if key in pos_index:
            idx = pos_index[key]
            sub = stack[idx:] + [pt]
            for removed in stack[idx + 1 :]:
                pos_index.pop(_pos_key(removed), None)
            stack = stack[: idx + 1]
            if len(sub) >= 4 and abs(_signed_area(sub)) > 1e-18:
                simple_rings.append(sub)
        else:
            pos_index[key] = len(stack)
            stack.append(pt)
    if len(stack) >= 3:
        outer = stack + [stack[0]]
        if len(outer) >= 4 and abs(_signed_area(outer)) > 1e-18:
            simple_rings.append(outer)
    return simple_rings


def _trace_rings(segments: Sequence[Segment]) -> list[list[Point2D]]:
    outgoing: dict[str, list[Segment]] = {}
    unused: set[Segment] = set()
    for seg in segments:
        key = _pos_key(seg[0])
        outgoing.setdefault(key, []).append(seg)
        unused.add(seg)

    for edges in outgoing.values():
        edges.sort()

    rings: list[list[Point2D]] = []
    ordered_segments = sorted(segments)
    for seed in ordered_segments:
        if seed not in unused:
            continue
        ring: list[Point2D] = [seed[0]]
        current = seed
        while True:
            a, b = current
            unused.remove(current)
            outgoing[_pos_key(a)].remove(current)
            if _pos_key(b) == _pos_key(ring[0]):
                ring.append(ring[0])
                break
            ring.append(b)
            back = math.atan2(a[1] - b[1], a[0] - b[0])
            candidates = outgoing.get(_pos_key(b), [])
            best_next: Segment | None = None
            smallest_turn = math.inf
            for cand in candidates:
                to = cand[1]
                direction = math.atan2(to[1] - b[1], to[0] - b[0])
                turn = (back - direction + 2.0 * math.pi) % (2.0 * math.pi)
                if turn < smallest_turn:
                    smallest_turn = turn
                    best_next = cand
            if best_next is None:
                raise InvalidGeometryError("Cannot reconstruct clipped polygon boundary")
            current = best_next
        rings.extend(_split_pinched_ring(ring))
    return rings


def _normalize_ring(raw_ring: Sequence[Sequence[float]]) -> list[Point2D]:
    pts: list[Point2D] = [(float(c[0]), float(c[1])) for c in raw_ring]
    if not pts:
        return []
    deduped: list[Point2D] = [pts[0]]
    for pt in pts[1:]:
        if _pos_key(pt) != _pos_key(deduped[-1]):
            deduped.append(pt)
    if deduped and _pos_key(deduped[0]) != _pos_key(deduped[-1]):
        deduped.append(deduped[0])
    return deduped


def _min_inward_ray_hit(
    origin: Point2D,
    normal: Point2D,
    oriented_rings: Sequence[Sequence[Point2D]],
) -> float | None:
    """Return smallest strictly positive distance from ``origin`` along ``normal`` to any ring edge."""
    ox, oy = origin
    nx, ny = normal
    best_t: float | None = None
    for ring in oriented_rings:
        for idx in range(1, len(ring)):
            px, py = ring[idx - 1]
            qx, qy = ring[idx]
            if ny == 0.0:
                # Horizontal inward ray y = oy, x = ox + t * nx
                if abs(py - qy) <= _EPS:
                    if abs(py - oy) <= _EPS:
                        for cand_x in (px, qx):
                            t = (cand_x - ox) * nx
                            if t > _EPS and (best_t is None or t < best_t):
                                best_t = t
                elif min(py, qy) - _EPS <= oy <= max(py, qy) + _EPS:
                    x_int = px + (oy - py) * (qx - px) / (qy - py)
                    t = (x_int - ox) * nx
                    if t > _EPS and (best_t is None or t < best_t):
                        best_t = t
            else:
                # Vertical inward ray x = ox, y = oy + t * ny
                if abs(px - qx) <= _EPS:
                    if abs(px - ox) <= _EPS:
                        for cand_y in (py, qy):
                            t = (cand_y - oy) * ny
                            if t > _EPS and (best_t is None or t < best_t):
                                best_t = t
                elif min(px, qx) - _EPS <= ox <= max(px, qx) + _EPS:
                    y_int = py + (ox - px) * (qy - py) / (qx - px)
                    t = (y_int - oy) * ny
                    if t > _EPS and (best_t is None or t < best_t):
                        best_t = t
    return best_t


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


def _clip_validated_polygon(
    rings: Sequence[list[Point2D]],
    bounds: Bounds,
) -> list[list[list[Point2D]]]:
    if not rings:
        return []

    oriented_rings: list[list[Point2D]] = []
    for idx, source_ring in enumerate(rings):
        area = _signed_area(source_ring)
        if abs(area) <= 1e-18:
            raise InvalidGeometryError("Validated polygon ring unexpectedly has zero area")
        ring = source_ring if ((area > 0.0) == (idx == 0)) else list(reversed(source_ring))
        oriented_rings.append(ring)

    if all(all(point_in_bounds(x, y, bounds) for x, y in ring) for ring in oriented_rings):
        return [oriented_rings]

    west, south, east, north = bounds
    # (axis, at, start, end, forward, inward_normal)
    sides = (
        (1, south, west, east, True, (0.0, 1.0)),
        (0, east, south, north, True, (-1.0, 0.0)),
        (1, north, west, east, False, (0.0, -1.0)),
        (0, west, south, north, False, (1.0, 0.0)),
    )
    markers: list[set[float]] = [{start, end} for _, _, start, end, _, _ in sides]
    boundary: list[Segment] = []

    for ring in oriented_rings:
        for i in range(1, len(ring)):
            clipped = clip_segment_to_bounds(ring[i - 1], ring[i], bounds)
            if clipped is None:
                continue
            a, b = clipped
            on_same_side = False
            for side_idx, (axis, at, _, _, _, _) in enumerate(sides):
                other = 1 - axis
                if abs(a[axis] - at) <= _EPS:
                    markers[side_idx].add(a[other])
                if abs(b[axis] - at) <= _EPS:
                    markers[side_idx].add(b[other])
                if abs(a[axis] - at) <= _EPS and abs(b[axis] - at) <= _EPS:
                    on_same_side = True
            if not on_same_side and _pos_key(a) != _pos_key(b):
                boundary.append(clipped)

    for side_idx, (axis, at, start, end, forward, normal) in enumerate(sides):
        positions = sorted(markers[side_idx])

        def _on_side(value: float, _axis: int = axis, _at: float = at) -> Point2D:
            return (_at, value) if _axis == 0 else (value, _at)

        box_span = (east - west) if axis == 0 else (north - south)
        for i in range(1, len(positions)):
            p_start = positions[i - 1]
            p_end = positions[i]
            if p_end - p_start < _EPS:
                continue
            mid = (p_start + p_end) / 2.0
            origin = _on_side(mid)
            t_min = _min_inward_ray_hit(origin, normal, oriented_rings)
            probe_t = 0.5 * min(t_min, box_span) if t_min is not None else 0.5 * box_span
            probe = (origin[0] + probe_t * normal[0], origin[1] + probe_t * normal[1])
            if _point_in_polygon_strict(probe, oriented_rings):
                if forward:
                    boundary.append((_on_side(p_start), _on_side(p_end)))
                else:
                    boundary.append((_on_side(p_end), _on_side(p_start)))

    if not boundary:
        return []

    output_rings = _trace_rings(boundary)
    polygons: list[list[list[Point2D]]] = [
        [ring] for ring in output_rings if _signed_area(ring) > 0.0
    ]
    for hole in output_rings:
        if _signed_area(hole) >= 0.0:
            continue
        # Edge midpoint of a valid hole lies strictly inside its containing exterior shell
        mid_pt = ((hole[0][0] + hole[1][0]) / 2.0, (hole[0][1] + hole[1][1]) / 2.0)
        best_poly: list[list[Point2D]] | None = None
        best_area = math.inf
        for poly in polygons:
            if _point_in_ring(mid_pt, poly[0]):
                shell_area = _signed_area(poly[0])
                if shell_area < best_area:
                    best_area = shell_area
                    best_poly = poly
        if best_poly is None:
            raise InvalidGeometryError("Clipped polygon has an unassigned hole")
        best_poly.append(hole)
    return polygons


def _canonicalize_quantized_ring(
    raw_ring: Sequence[Point2D],
    *,
    is_exterior: bool,
    precision: int,
) -> list[list[float]]:
    q_ring = [quantize_coord(x, y, precision) for x, y in raw_ring]
    deduped: list[list[float]] = [q_ring[0]]
    for pt in q_ring[1:]:
        if pt != deduped[-1]:
            deduped.append(pt)
    if deduped and deduped[0] != deduped[-1]:
        deduped.append(deduped[0])
    if len(deduped) < 4:
        raise InvalidGeometryError(
            "Clipped ring collapsed to fewer than 3 distinct vertices after 1e-7 deg quantization"
        )
    area = _signed_area([(p[0], p[1]) for p in deduped])
    if abs(area) <= 1e-18:
        raise InvalidGeometryError(
            "Clipped ring collapsed to zero area after 1e-7 deg quantization"
        )
    if (area > 0.0) != is_exterior:
        deduped = list(reversed(deduped))
    # Rotate ring to start at lexicographically smallest [lon, lat] for canonical determinism
    open_pts = deduped[:-1]
    min_idx = min(range(len(open_pts)), key=lambda i: (open_pts[i][0], open_pts[i][1]))
    rotated = open_pts[min_idx:] + open_pts[:min_idx]
    rotated.append(rotated[0])
    return rotated


def clip_area_to_bounds(
    geometry: Mapping[str, Any],
    bounds: Bounds,
    *,
    precision: int = COORD_PRECISION,
    use_shapely_repair: bool = False,
) -> dict[str, Any] | None:
    """Quantize to 1e-7 deg, validate/repair (v3 §2 item 2), clip to ``bounds``, and canonicalize.

    Returns ``None`` only when the geometry is genuinely disjoint from ``bounds``.
    Raises ``InvalidGeometryError`` if invalid geometry or quantization-induced topology
    changes would otherwise silently lose hazard coverage (unless ``use_shapely_repair=True``).
    """
    geom_type = geometry.get("type")
    if geom_type == "Polygon":
        source_polys = [geometry["coordinates"]]
    elif geom_type == "MultiPolygon":
        source_polys = list(geometry["coordinates"])
    else:
        raise ValueError(f"Expected Polygon or MultiPolygon, got {geom_type!r}")

    scale = 10**precision
    clipped_polys: list[list[list[list[float]]]] = []

    for poly_idx, raw_poly in enumerate(source_polys):
        if not _poly_bbox_intersects_bounds(raw_poly, bounds):
            continue

        # v3 §2 item 2: quantize to 1e-7 deg FIRST, then validate / make_valid
        poly_geom = {"type": "Polygon", "coordinates": raw_poly}
        valid_geom = make_valid_quantized_geometry(
            poly_geom,
            precision=precision,
            use_shapely=use_shapely_repair,
        )
        valid_polys = (
            [valid_geom["coordinates"]]
            if valid_geom["type"] == "Polygon"
            else list(valid_geom["coordinates"])
        )

        for v_poly in valid_polys:
            norm_rings = [_normalize_ring(r) for r in v_poly]
            for piece in _clip_validated_polygon(norm_rings, bounds):
                exterior = _canonicalize_quantized_ring(
                    piece[0], is_exterior=True, precision=precision
                )
                holes = [
                    _canonicalize_quantized_ring(hole, is_exterior=False, precision=precision)
                    for hole in piece[1:]
                ]
                holes.sort()
                q_rings = [exterior, *holes]
                int_rings = [_to_int_ring(r, scale) for r in q_rings]
                _validate_quantized_polygon_rings(
                    int_rings, context=f"clipped {geom_type}[{poly_idx}]"
                )
                clipped_polys.append(q_rings)

    if not clipped_polys:
        return None
    clipped_polys.sort()
    if len(clipped_polys) == 1:
        return {"type": "Polygon", "coordinates": clipped_polys[0]}
    return {"type": "MultiPolygon", "coordinates": clipped_polys}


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
    license_id: str | None = None,
    attribution: str | None = None,
    attribution_key: str | None = None,
    zone_semantics: str | None = None,
    archive_sha256: str | None = None,
    archive_bytes: int | None = None,
    input_mode: str | Mapping[str, Any] | None = None,
    extra_fields: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a deterministic ``sources.json`` input metadata entry."""
    if not attribution and not attribution_key:
        raise ValueError("Source entry requires either 'attribution' or 'attribution_key'")
    if (archive_sha256 is not None) != (archive_bytes is not None):
        raise ValueError("Source entry requires both archiveSha256 and archiveBytes when either is set")
    if archive_sha256 is not None:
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
    if archive_sha256 is not None:
        entry["archiveSha256"] = archive_sha256.lower()
    if archive_bytes is not None:
        entry["archiveBytes"] = archive_bytes
    if input_mode is not None:
        entry["inputMode"] = input_mode
    if extra_fields:
        for key in sorted(extra_fields):
            entry[key] = extra_fields[key]
    return entry
