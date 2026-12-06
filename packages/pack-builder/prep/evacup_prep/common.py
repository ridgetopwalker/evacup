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
Segment = tuple[Point2D, Point2D]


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


def _point_in_polygon_rings(pt: Point2D, rings: Sequence[Sequence[Point2D]]) -> bool:
    if not rings or not _point_in_ring(pt, rings[0]):
        return False
    for hole in rings[1:]:
        if _point_in_ring(pt, hole):
            # Boundary of hole counts as on boundary, interior of hole is outside.
            on_edge = any(_point_on_segment(pt, hole[i - 1], hole[i]) for i in range(1, len(hole)))
            if not on_edge:
                return False
    return True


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
            # Collapse consecutive identical quantized vertices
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


def _trace_rings(segments: Sequence[Segment]) -> list[list[Point2D]]:
    outgoing: dict[str, list[Segment]] = {}
    unused: set[Segment] = set()
    for seg in segments:
        key = _pos_key(seg[0])
        outgoing.setdefault(key, []).append(seg)
        unused.add(seg)

    # Sort outgoing lists deterministically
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
                raise ValueError("Cannot reconstruct clipped polygon boundary")
            current = best_next
        if len(ring) >= 4 and abs(_signed_area(ring)) > 1e-18:
            rings.append(ring)
    return rings


def _normalize_ring(raw_ring: Sequence[Sequence[float]]) -> list[Point2D]:
    pts: list[Point2D] = [(float(c[0]), float(c[1])) for c in raw_ring]
    if not pts:
        return []
    if _pos_key(pts[0]) != _pos_key(pts[-1]):
        pts.append(pts[0])
    return pts


def _clip_single_polygon(
    raw_rings: Sequence[Sequence[Sequence[float]]],
    bounds: Bounds,
) -> list[list[list[Point2D]]]:
    rings = [_normalize_ring(r) for r in raw_rings]
    rings = [r for r in rings if len(r) >= 4]
    if not rings:
        return []

    if all(all(point_in_bounds(x, y, bounds) for x, y in ring) for ring in rings):
        if abs(_signed_area(rings[0])) <= 1e-18:
            return []
        return [rings]

    west, south, east, north = bounds
    # (axis, at, start, end, forward) matching pack-builder/src/geometry.ts
    sides = (
        (1, south, west, east, True),
        (0, east, south, north, True),
        (1, north, west, east, False),
        (0, west, south, north, False),
    )
    markers: list[set[float]] = [{start, end} for _, _, start, end, _ in sides]
    on_rim: list[list[Segment]] = [[] for _ in sides]
    boundary: list[Segment] = []

    oriented_rings: list[list[Point2D]] = []
    for idx, source_ring in enumerate(rings):
        area = _signed_area(source_ring)
        if abs(area) <= 1e-18:
            continue
        ring = source_ring if ((area > 0.0) == (idx == 0)) else list(reversed(source_ring))
        oriented_rings.append(ring)
        for i in range(1, len(ring)):
            clipped = clip_segment_to_bounds(ring[i - 1], ring[i], bounds)
            if clipped is None:
                continue
            a, b = clipped
            on_side = False
            for side_idx, (axis, at, _, _, forward) in enumerate(sides):
                other = 1 - axis
                if a[axis] == at:
                    markers[side_idx].add(a[other])
                if b[axis] == at:
                    markers[side_idx].add(b[other])
                if a[axis] == at and b[axis] == at and _pos_key(a) != _pos_key(b):
                    on_side = True
                    on_rim[side_idx].append(clipped)
                    if (b[other] > a[other]) == forward:
                        boundary.append(clipped)
            if not on_side and _pos_key(a) != _pos_key(b):
                boundary.append(clipped)

    if not oriented_rings:
        return []

    for side_idx, (axis, at, _, _, forward) in enumerate(sides):
        positions = sorted(markers[side_idx])

        def _on_side(value: float, _axis: int = axis, _at: float = at) -> Point2D:
            return (_at, value) if _axis == 0 else (value, _at)

        other = 1 - axis
        for i in range(1, len(positions)):
            p_start = positions[i - 1]
            p_end = positions[i]
            if p_end - p_start < _EPS:
                continue
            mid = (p_start + p_end) / 2.0
            if any(
                min(seg[0][other], seg[1][other]) <= mid <= max(seg[0][other], seg[1][other])
                for seg in on_rim[side_idx]
            ):
                continue
            if _point_in_polygon_rings(_on_side(mid), oriented_rings):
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
        assigned = False
        for poly in polygons:
            if _point_in_ring(hole[0], poly[0]):
                poly.append(hole)
                assigned = True
                break
        if not assigned:
            raise ValueError("Clipped polygon has an unassigned hole")
    return polygons


def clip_area_to_bounds(
    geometry: Mapping[str, Any],
    bounds: Bounds,
    *,
    precision: int = COORD_PRECISION,
) -> dict[str, Any] | None:
    """Clip a GeoJSON Polygon or MultiPolygon to ``bounds`` and quantize to 1e-7 deg.

    Returns ``None`` if the geometry has zero-area intersection with ``bounds``.
    """
    geom_type = geometry.get("type")
    if geom_type == "Polygon":
        source_polys = [geometry["coordinates"]]
    elif geom_type == "MultiPolygon":
        source_polys = list(geometry["coordinates"])
    else:
        raise ValueError(f"Expected Polygon or MultiPolygon, got {geom_type!r}")

    clipped_polys: list[list[list[list[float]]]] = []
    for raw_poly in source_polys:
        for piece in _clip_single_polygon(raw_poly, bounds):
            q_rings: list[list[list[float]]] = []
            for ring in piece:
                q_ring = [quantize_coord(x, y, precision) for x, y in ring]
                deduped = [q_ring[0]]
                for pt in q_ring[1:]:
                    if pt != deduped[-1]:
                        deduped.append(pt)
                if deduped and deduped[0] != deduped[-1]:
                    deduped.append(deduped[0])
                if len(deduped) >= 4 and abs(_signed_area([(p[0], p[1]) for p in deduped])) > 0.0:
                    q_rings.append(deduped)
            if q_rings:
                clipped_polys.append(q_rings)

    if not clipped_polys:
        return None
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
    archive_sha256: str | None = None,
    archive_bytes: int | None = None,
    input_mode: str | Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a deterministic ``sources.json`` input metadata entry."""
    if not attribution and not attribution_key:
        raise ValueError("Source entry requires either 'attribution' or 'attribution_key'")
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
    if archive_sha256 is not None:
        entry["archiveSha256"] = archive_sha256
    if archive_bytes is not None:
        entry["archiveBytes"] = archive_bytes
    if input_mode is not None:
        entry["inputMode"] = input_mode
    return entry
