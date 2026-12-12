# An assembly area is a designated gathering place after evacuation. A tsunami
# hazard zone here is an inundation zone, the area a model projects will flood.
# A digital elevation model (DEM) is a grid of terrain heights. Samples here are
# in metres relative to the North American Vertical Datum of 1988 (NAVD88).
# In OpenStreetMap (OSM), a node is a point, a way is an ordered list of nodes,
# and a relation groups features, for example to form an area with holes.
"""Objective candidate-review checks for published local assembly areas (v3 §9 + A1/A2).

Pure Python standard library at import time. Real GeoTIFF DEM access lazily
imports ``rasterio`` (and ``pyproj`` only if the raster CRS is not WGS84).
Unit tests inject in-memory ``CallableDemAccessor`` or ``GridDemAccessor`` stubs.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from .common import quantize_coord, sha256_file
from .osm_geocode import (
    GeocodeParams,
    GeocodeResult,
    OsmDataset,
    OsmWay,
    _geometries_distance_m,
    _point_to_segment_dist_xy,
    extract_relation_polygons,
    from_local_xy_m,
    haversine_m,
    is_highway_way,
    point_in_polygon_lonlat,
    to_local_xy_m,
)

DEFAULT_CANDIDATE_CHECKS_PATH = (
    Path(__file__).resolve().parent.parent / "params" / "candidate-checks.v1.json"
)

_EPS = 1e-12
_BROCHURE_PRIVATE_NOTE = (
    "If it is on private property, you will need the permission of the owner."
)
_FOOT_ONLY_HIGHWAYS = frozenset(
    {"footway", "path", "steps", "pedestrian", "cycleway", "bridleway"}
)


class DemReadError(RuntimeError):
    """Raised when opening or sampling a local DEM GeoTIFF via rasterio fails."""


class DemAccessor(Protocol):
    """Protocol for bilinear NAVD88 metre DEM sampling (out-of-raster / nodata -> None)."""

    # Sample at WGS84 longitude and latitude in degrees.
    def sample(self, lon: float, lat: float) -> float | None: ...


@dataclass(frozen=True)
class CallableDemAccessor:
    """In-memory DEM stub backed by a pure Python function (for unit tests)."""

    fn: Callable[[float, float], float | None]

    def sample(self, lon: float, lat: float) -> float | None:
        """Treat a non-finite test elevation as missing terrain data."""
        val = self.fn(lon, lat)
        if val is None:
            return None
        f = float(val)
        return f if math.isfinite(f) else None


@dataclass(frozen=True)
class GridDemAccessor:
    """Pure-stdlib bilinear WGS84 grid DEM accessor (for deterministic synthetic tests)."""

    origin_lon: float
    origin_lat_top: float
    step_lon: float
    step_lat: float
    rows: tuple[tuple[float | None, ...], ...]

    def sample(self, lon: float, lat: float) -> float | None:
        """Interpolate around pixel centers without extrapolating at grid edges."""
        nrows = len(self.rows)
        if nrows == 0:
            return None
        ncols = len(self.rows[0])
        if ncols == 0:
            return None
        # Pixel-center convention: center of (r, c) is (origin_lon + (c + 0.5) * step_lon, origin_lat_top - (r + 0.5) * step_lat)
        fc = (lon - self.origin_lon) / self.step_lon - 0.5
        fr = (self.origin_lat_top - lat) / self.step_lat - 0.5
        if fc < 0.0 or fr < 0.0 or fc > ncols - 1 or fr > nrows - 1:
            return None
        c0 = min(int(math.floor(fc)), ncols - 1)
        r0 = min(int(math.floor(fr)), nrows - 1)
        dc = fc - c0
        dr = fr - r0
        # Reuse the same cell on an aligned axis so an unused neighbor cannot mask it.
        c1 = c0 if abs(dc) <= 1e-12 else min(c0 + 1, ncols - 1)
        r1 = r0 if abs(dr) <= 1e-12 else min(r0 + 1, nrows - 1)

        v00 = self.rows[r0][c0]
        v10 = self.rows[r0][c1]
        v01 = self.rows[r1][c0]
        v11 = self.rows[r1][c1]
        if any(v is None or not math.isfinite(float(v)) for v in (v00, v10, v01, v11)):
            return None
        top = float(v00) * (1.0 - dc) + float(v10) * dc  # type: ignore[arg-type]
        bot = float(v01) * (1.0 - dc) + float(v11) * dc  # type: ignore[arg-type]
        return top * (1.0 - dr) + bot * dr


class RasterioDemAccessor:
    """Lazy ``rasterio`` bilinear DEM sampler in NAVD88 metres.

    Out-of-raster queries, nodata pixels, or non-finite values always return ``None``
    (never 0).
    """

    def __init__(self, tif_path: Path) -> None:
        """Defer opening the local terrain raster until the first sample."""
        self._path = Path(tif_path)
        self._src: Any = None
        self._transformer: Any = None
        self._nodata: float | None = None

    def _ensure_open(self) -> Any:
        """Cache the reader only after its coordinate transform is ready."""
        if self._src is not None:
            return self._src
        if not self._path.is_file():
            raise DemReadError(f"DEM GeoTIFF file not found: {self._path}")
        try:
            import rasterio  # type: ignore[import-not-found]
        except ImportError as exc:
            raise DemReadError(
                "rasterio is required to read local GeoTIFF DEM files"
            ) from exc

        try:
            src = rasterio.open(str(self._path))
        except Exception as exc:
            raise DemReadError(f"Failed to open DEM GeoTIFF {self._path}: {exc}") from exc

        try:
            self._nodata = float(src.nodata) if src.nodata is not None else None
            if src.crs is not None:
                crs_epsg = src.crs.to_epsg()
                if crs_epsg != 4326:
                    try:
                        from pyproj import Transformer  # type: ignore[import-not-found]
                    except ImportError as exc:
                        raise DemReadError(
                            "pyproj is required to transform non-EPSG:4326 DEM coordinates"
                        ) from exc
                    # Keep the caller's longitude-first order across coordinate systems.
                    self._transformer = Transformer.from_crs(
                        "EPSG:4326", src.crs, always_xy=True
                    )
        except DemReadError:
            src.close()
            raise
        except Exception as exc:
            src.close()
            raise DemReadError(
                f"Failed to initialize CRS/metadata for DEM GeoTIFF {self._path}: {exc}"
            ) from exc

        self._src = src
        return src

    def close(self) -> None:
        """Release the raster handle so a later sample can reopen it."""
        if self._src is not None:
            self._src.close()
            self._src = None

    def __enter__(self) -> RasterioDemAccessor:
        """Enter the sampling context without opening the raster."""
        return self

    def __exit__(self, *_exc: object) -> None:
        """Release the raster even if candidate evaluation raises."""
        self.close()

    def _is_nodata(self, value: float) -> bool:
        """Compare against the raster's finite missing-data sentinel with an absolute tolerance."""
        if not math.isfinite(value):
            return True
        if self._nodata is not None and math.isfinite(self._nodata):
            if math.isclose(value, self._nodata, rel_tol=0.0, abs_tol=1e-6):
                return True
        return False

    def sample(self, lon: float, lat: float) -> float | None:
        """Interpolate elevation in metres at a WGS84 longitude and latitude."""
        src = self._ensure_open()
        x, y = (self._transformer.transform(lon, lat) if self._transformer is not None else (lon, lat))
        inv = ~src.transform
        col_f, row_f = inv * (x, y)
        # Rasterio pixel centers sit at (col + 0.5, row + 0.5)
        fc = col_f - 0.5
        fr = row_f - 0.5
        if fc < 0.0 or fr < 0.0 or fc > src.width - 1 or fr > src.height - 1:
            return None

        c0 = int(math.floor(fc))
        r0 = int(math.floor(fr))
        dc = fc - c0
        dr = fr - r0
        c1 = c0 if abs(dc) <= 1e-12 else min(c0 + 1, src.width - 1)
        r1 = r0 if abs(dr) <= 1e-12 else min(r0 + 1, src.height - 1)

        try:
            from rasterio.windows import Window  # type: ignore[import-not-found]
        except ImportError as exc:
            raise DemReadError(
                "rasterio.windows is required to read local GeoTIFF DEM files"
            ) from exc

        # Read only the intersecting pixel neighborhood for each query.
        try:
            win = Window(c0, r0, c1 - c0 + 1, r1 - r0 + 1)
            arr = src.read(1, window=win)
            v00 = float(arr[0, 0])
            v10 = float(arr[0, c1 - c0])
            v01 = float(arr[r1 - r0, 0])
            v11 = float(arr[r1 - r0, c1 - c0])
        except Exception as exc:
            raise DemReadError(f"Failed to sample DEM GeoTIFF {self._path}: {exc}") from exc
        # Interpolation needs every contributing corner to have terrain data.
        if any(self._is_nodata(v) for v in (v00, v10, v01, v11)):
            return None
        top = v00 * (1.0 - dc) + v10 * dc
        bot = v01 * (1.0 - dc) + v11 * dc
        val = top * (1.0 - dr) + bot * dr
        return val if math.isfinite(val) else None


# See docs/PUBLISHED-LOCAL-POINTS.md, Candidate Review Checks. The parameter
# file records each proposed value, unit, and rule citation.
@dataclass(frozen=True)
class CandidateCheckParams:
    """Loaded thresholds from ``params/candidate-checks.v1.json``."""

    params_id: str
    params_sha256: str
    geocode: GeocodeParams
    below_asl_m: float = 15.0
    extent_sample_m: float = 10.0
    slope_radius_m: float = 50.0
    max_slope_pct: float = 30.0
    water_buffer_m: float = 100.0
    power_line_buffer_m: float = 15.0
    min_area_per_evacuee_m2: float = 1.0
    parking_access_search_m: float = 30.0
    min_parking_access_ways: int = 2
    in_extent_elevation_margin_m: float = 3.0


def load_candidate_check_params(path: Path | None = None) -> CandidateCheckParams:
    """Load and validate ``K.candidateChecks`` thresholds from JSON."""
    params_path = path or DEFAULT_CANDIDATE_CHECKS_PATH
    raw = json.loads(params_path.read_text(encoding="utf-8"))
    # Record the parameter file's digest so the review can identify its thresholds.
    digest, _ = sha256_file(params_path)
    checks = raw.get("candidateChecks")
    if not isinstance(checks, Mapping):
        raise ValueError(f"Missing 'candidateChecks' object in {params_path}")

    def _get(key: str) -> Any:
        """Require an explicit value for every threshold used by the review."""
        entry = checks.get(key)
        if not isinstance(entry, Mapping) or "value" not in entry:
            raise ValueError(f"Missing parameter {key!r} in {params_path}")
        return entry["value"]

    geocode_params = GeocodeParams(
        search_bounds_buffer_m=float(_get("searchBoundsBufferM")),
        search_bounds_max_cluster_span_m=float(_get("searchBoundsMaxClusterSpanM")),
        allow_alt_name_match=bool(_get("allowAltNameMatch")),
        intersection_cluster_m=float(_get("intersectionClusterM")),
        parking_near_m=float(_get("parkingNearM")),
        snap_max_m=float(_get("snapMaxM")),
        intersection_uncertainty_m=float(_get("intersectionUncertaintyM")),
        way_extent_lateral_uncertainty_m=float(_get("wayExtentLateralUncertaintyM")),
    )
    return CandidateCheckParams(
        params_id=str(raw.get("paramsId") or params_path.name),
        params_sha256=digest,
        geocode=geocode_params,
        below_asl_m=float(_get("belowAslM")),
        extent_sample_m=float(_get("extentSampleM")),
        slope_radius_m=float(_get("slopeRadiusM")),
        max_slope_pct=float(_get("maxSlopePct")),
        water_buffer_m=float(_get("waterBufferM")),
        power_line_buffer_m=float(_get("powerLineBufferM")),
        min_area_per_evacuee_m2=float(_get("minAreaPerEvacueeM2")),
        parking_access_search_m=float(_get("parkingAccessSearchM")),
        min_parking_access_ways=int(_get("minParkingAccessWays")),
        in_extent_elevation_margin_m=float(_get("inExtentElevationMarginM")),
    )


# ---------------------------------------------------------------------------
# Polygon extraction & exact distance / overlap helpers
# ---------------------------------------------------------------------------

PolygonRings = list[list[tuple[float, float]]]


def extract_polygons_from_geojson(collection: Mapping[str, Any] | None) -> list[PolygonRings]:
    """Extract all Polygon ring sets from a GeoJSON FeatureCollection, Feature, or Geometry."""
    if collection is None:
        return []
    gtype = collection.get("type")
    # Unwrap the supported container types before collecting individual polygons.
    if gtype == "FeatureCollection":
        polys: list[PolygonRings] = []
        for feat in collection.get("features") or ():
            polys.extend(extract_polygons_from_geojson(feat))
        return polys
    if gtype == "Feature":
        geom = collection.get("geometry")
        return extract_polygons_from_geojson(geom) if isinstance(geom, Mapping) else []
    # Keep longitude and latitude in that order and preserve ring order.
    # Edge calculations expect each ring to repeat its first point at the end.
    if gtype == "Polygon":
        coords = collection.get("coordinates") or ()
        rings = [
            [(float(pt[0]), float(pt[1])) for pt in ring]
            for ring in coords
            if isinstance(ring, Sequence) and len(ring) >= 3
        ]
        return [rings] if rings else []
    if gtype == "MultiPolygon":
        coords = collection.get("coordinates") or ()
        out: list[PolygonRings] = []
        # Keep each component's rings together so holes stay with their exterior.
        for poly in coords:
            if not isinstance(poly, Sequence):
                continue
            rings = [
                [(float(pt[0]), float(pt[1])) for pt in ring]
                for ring in poly
                if isinstance(ring, Sequence) and len(ring) >= 3
            ]
            if rings:
                out.append(rings)
        return out
    return []


_ALLOWED_WGS84_CRS_NAMES = frozenset(
    {
        "CRS84",
        "OGC:CRS84",
        "URN:OGC:DEF:CRS:OGC:1.3:CRS84",
        "EPSG:4326",
        "URN:OGC:DEF:CRS:EPSG::4326",
        "URN:OGC:DEF:CRS:EPSG:6.3:4326",
        "HTTP://WWW.OPENGIS.NET/DEF/CRS/OGC/1.3/CRS84",
        "HTTP://WWW.OPENGIS.NET/DEF/CRS/EPSG/0/4326",
    }
)


def _check_single_crs_member(crs: Any) -> str | None:
    """Recognize the coordinate system declarations used for WGS84 GeoJSON."""
    if crs is None:
        return None
    if isinstance(crs, str):
        norm = crs.strip().upper()
        if norm in _ALLOWED_WGS84_CRS_NAMES:
            return None
        return f"unsupported GeoJSON CRS {crs!r}; expected WGS84 (CRS84 / EPSG:4326)"
    if isinstance(crs, Mapping):
        props = crs.get("properties")
        if isinstance(props, Mapping):
            name = props.get("name")
            if isinstance(name, str) and name.strip().upper() in _ALLOWED_WGS84_CRS_NAMES:
                return None
            code = props.get("code")
            if code == 4326 or str(code).strip() == "4326":
                return None
        return f"unsupported GeoJSON CRS {crs!r}; expected WGS84 (CRS84 / EPSG:4326)"
    return f"unsupported GeoJSON CRS {crs!r}; expected WGS84 (CRS84 / EPSG:4326)"


def validate_geojson_wgs84_crs(collection: Mapping[str, Any] | None) -> str | None:
    """Return the first incompatible declared coordinate system, if any.

    GeoJSON without a declaration uses WGS84 longitude and latitude in degrees.
    """
    if collection is None:
        return None
    if "crs" in collection:
        err = _check_single_crs_member(collection.get("crs"))
        if err is not None:
            return err
    # Check nested declarations as well as the collection header.
    gtype = collection.get("type")
    if gtype == "FeatureCollection":
        for feat in collection.get("features") or ():
            if isinstance(feat, Mapping):
                err = validate_geojson_wgs84_crs(feat)
                if err is not None:
                    return err
    elif gtype == "Feature":
        geom = collection.get("geometry")
        if isinstance(geom, Mapping):
            return validate_geojson_wgs84_crs(geom)
    return None


def validate_wgs84_polygons(polygons: Sequence[PolygonRings]) -> str | None:
    """Report the first non-finite or out-of-range longitude or latitude."""
    for poly in polygons:
        for ring in poly:
            for lon, lat in ring:
                if not (math.isfinite(lon) and math.isfinite(lat)):
                    return f"non-finite hazard polygon coordinate ({lon!r}, {lat!r})"
                if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
                    return (
                        f"hazard polygon coordinate ({lon}, {lat}) is outside WGS84 lon/lat range "
                        "([-180, 180], [-90, 90])"
                    )
    return None


def _segments_intersect(
    a: tuple[float, float],
    b: tuple[float, float],
    c: tuple[float, float],
    d: tuple[float, float],
) -> bool:
    """Count touching and collinear overlap for the bounds coverage check."""
    def orient(p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]) -> float:
        """Use the signed cross product to tell which side of the line contains r."""
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    def on_seg(p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]) -> bool:
        """Check the span once the caller has established collinearity."""
        return (
            min(p[0], r[0]) - _EPS <= q[0] <= max(p[0], r[0]) + _EPS
            and min(p[1], r[1]) - _EPS <= q[1] <= max(p[1], r[1]) + _EPS
        )

    o1 = orient(a, b, c)
    o2 = orient(a, b, d)
    o3 = orient(c, d, a)
    o4 = orient(c, d, b)
    if (o1 > _EPS and o2 < -_EPS or o1 < -_EPS and o2 > _EPS) and (
        o3 > _EPS and o4 < -_EPS or o3 < -_EPS and o4 > _EPS
    ):
        return True
    if abs(o1) <= _EPS and on_seg(a, c, b):
        return True
    if abs(o2) <= _EPS and on_seg(a, d, b):
        return True
    if abs(o3) <= _EPS and on_seg(c, a, d):
        return True
    if abs(o4) <= _EPS and on_seg(c, b, d):
        return True
    return False


def polygons_intersect_bounds(
    polygons: Sequence[PolygonRings],
    bounds: Sequence[float],
) -> bool:
    """Return True if any polygon overlaps or touches the box.

    A vertex in the box, a box corner in a polygon, or edge contact counts.
    Bounds are [west, south, east, north] in degrees.
    """
    west, south, east, north = (
        float(bounds[0]),
        float(bounds[1]),
        float(bounds[2]),
        float(bounds[3]),
    )
    box_corners = [
        (west, south),
        (east, south),
        (east, north),
        (west, north),
    ]
    box_edges = [
        (box_corners[0], box_corners[1]),
        (box_corners[1], box_corners[2]),
        (box_corners[2], box_corners[3]),
        (box_corners[3], box_corners[0]),
    ]
    # Reject by bounding box first. Overlap can then come from containment in
    # either direction or edge crossings with no vertices inside the other shape.
    for poly in polygons:
        if not poly:
            continue
        xs = [pt[0] for ring in poly for pt in ring]
        ys = [pt[1] for ring in poly for pt in ring]
        if not xs or not ys:
            continue
        if max(xs) < west or min(xs) > east or max(ys) < south or min(ys) > north:
            continue
        for ring in poly:
            for lon, lat in ring:
                if west <= lon <= east and south <= lat <= north:
                    return True
        for cx, cy in box_corners:
            if point_in_polygon_lonlat(cx, cy, poly):
                return True
        for ring in poly:
            n = len(ring)
            for i in range(n - 1):
                p1 = ring[i]
                p2 = ring[i + 1]
                for b1, b2 in box_edges:
                    if _segments_intersect(p1, p2, b1, b2):
                        return True
    return False


def _point_in_any_polygon(lon: float, lat: float, polygons: Sequence[PolygonRings]) -> bool:
    """Test membership across modeled scenarios, respecting polygon holes."""
    for poly in polygons:
        if point_in_polygon_lonlat(lon, lat, poly):
            return True
    return False


def signed_distance_to_hz_edge(
    lon: float,
    lat: float,
    polygons: Sequence[PolygonRings],
) -> tuple[bool | None, float | None, tuple[float, float] | None]:
    """Return ``(inside, signed_distance_m, nearest_edge_lonlat)`` in local equirectangular metres.

    Positive distance means outside the hazard polygons; negative means inside.
    Fails closed: returns ``(None, None, None)`` when no usable hazard polygons are loaded,
    never ``False``.
    """
    if not polygons:
        return (None, None, None)

    inside = _point_in_any_polygon(lon, lat, polygons)
    best_dist = math.inf
    best_xy: tuple[float, float] | None = None

    # Include hole edges in the search and break equal-distance ties by local
    # coordinates so input ring order does not decide which edge gets sampled.
    for poly in polygons:
        for ring in poly:
            if len(ring) < 2:
                continue
            xy_ring = [to_local_xy_m(x, y, lon, lat) for x, y in ring]
            n = len(xy_ring)
            for i in range(n - 1):
                x1, y1 = xy_ring[i]
                x2, y2 = xy_ring[i + 1]
                d, cx, cy = _point_to_segment_dist_xy(0.0, 0.0, x1, y1, x2, y2)
                if d < best_dist - 1e-12 or (
                    abs(d - best_dist) <= 1e-12
                    and (best_xy is None or (cx, cy) < best_xy)
                ):
                    best_dist = d
                    best_xy = (cx, cy)

    if best_xy is None or not math.isfinite(best_dist):
        return (None, None, None)
    nearest_lonlat = from_local_xy_m(best_xy[0], best_xy[1], lon, lat)
    signed = 0.0 if best_dist <= 1e-9 else (-best_dist if inside else best_dist)
    return (inside, signed, nearest_lonlat)


def _segment_ring_cross_params(
    a: tuple[float, float],
    b: tuple[float, float],
    ring: Sequence[tuple[float, float]],
) -> list[float]:
    """Return sorted ``t`` parameters in ``(0, 1)`` where segment ``a->b`` crosses ``ring`` edges."""
    ts: list[float] = []
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    for i in range(len(ring) - 1):
        c = ring[i]
        d = ring[i + 1]
        ex = d[0] - c[0]
        ey = d[1] - c[1]
        denom = dx * ey - dy * ex
        # Parallel edges have no isolated crossing to use as a cut.
        if abs(denom) <= _EPS:
            continue
        t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / denom
        u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / denom
        if -1e-10 <= t <= 1.0 + 1e-10 and -1e-10 <= u <= 1.0 + 1e-10:
            tc = min(1.0, max(0.0, t))
            if 1e-9 < tc < 1.0 - 1e-9:
                ts.append(tc)
    return ts


def _linestring_fraction_outside_hz(
    coords: Sequence[Sequence[float]],
    polygons: Sequence[PolygonRings],
) -> float | None:
    """Compute exact fraction of a LineString's geodesic length lying outside ``polygons``."""
    if not polygons or len(coords) < 2:
        return None
    total_len = 0.0
    outside_len = 0.0
    for i in range(len(coords) - 1):
        a = (float(coords[i][0]), float(coords[i][1]))
        b = (float(coords[i + 1][0]), float(coords[i + 1][1]))
        seg_len = haversine_m(a[0], a[1], b[0], b[1])
        if seg_len <= _EPS:
            continue
        total_len += seg_len
        # Cut at scenario and hole boundaries so one midpoint can classify each interval.
        cuts = [0.0, 1.0]
        for poly in polygons:
            for ring in poly:
                cuts.extend(_segment_ring_cross_params(a, b, ring))
        cuts.sort()
        # A shared vertex or coincident scenario edge can contribute the same cut.
        deduped: list[float] = [cuts[0]]
        for t in cuts[1:]:
            if t - deduped[-1] > 1e-9:
                deduped.append(t)
        for j in range(len(deduped) - 1):
            t0 = deduped[j]
            t1 = deduped[j + 1]
            tm = 0.5 * (t0 + t1)
            mx = a[0] + tm * (b[0] - a[0])
            my = a[1] + tm * (b[1] - a[1])
            if not _point_in_any_polygon(mx, my, polygons):
                outside_len += seg_len * (t1 - t0)
    if total_len <= _EPS:
        return None
    return round(min(1.0, max(0.0, outside_len / total_len)), 4)


def _multipolygon_fraction_outside_hz(
    extent_mp_coords: Sequence[Sequence[Sequence[Sequence[float]]]],
    polygons: Sequence[PolygonRings],
    sample_step_m: float,
) -> float | None:
    """Deterministically estimate fraction of parking MultiPolygon area outside ``polygons``."""
    if not polygons or not extent_mp_coords:
        return None
    total_inside_lot = 0
    outside_hz = 0
    for poly_coords in extent_mp_coords:
        poly_rings: PolygonRings = [
            [(float(pt[0]), float(pt[1])) for pt in ring] for ring in poly_coords
        ]
        if not poly_rings or not poly_rings[0]:
            continue
        lons = [p[0] for p in poly_rings[0]]
        lats = [p[1] for p in poly_rings[0]]
        west, east = min(lons), max(lons)
        south, north = min(lats), max(lats)
        mid_lat = 0.5 * (south + north)
        mid_lon = 0.5 * (west + east)
        w_m = haversine_m(west, mid_lat, east, mid_lat)
        h_m = haversine_m(mid_lon, south, mid_lon, north)
        # Bound the work per lot while keeping a minimum grid resolution. Sample
        # cell centers without randomness and count only centers in the lot.
        nx = min(40, max(6, int(math.ceil(w_m / max(1.0, sample_step_m * 0.5)))))
        ny = min(40, max(6, int(math.ceil(h_m / max(1.0, sample_step_m * 0.5)))))
        for ix in range(nx):
            fx = (ix + 0.5) / nx
            lon = west + fx * (east - west)
            for iy in range(ny):
                fy = (iy + 0.5) / ny
                lat = south + fy * (north - south)
                if point_in_polygon_lonlat(lon, lat, poly_rings):
                    total_inside_lot += 1
                    if not _point_in_any_polygon(lon, lat, polygons):
                        outside_hz += 1
    # An empty sample cannot estimate coverage, even if a lot was supplied.
    if total_inside_lot == 0:
        return None
    return round(outside_hz / total_inside_lot, 4)


def _sample_points_along_extent(
    extent: Mapping[str, Any] | None,
    step_m: float,
) -> list[tuple[float, float]]:
    """Generate deterministic sample points spaced every ``step_m`` along an extent geometry."""
    if extent is None:
        return []
    gtype = extent.get("type")
    samples: list[tuple[float, float]] = []

    def _sample_path(path: Sequence[Sequence[float]]) -> None:
        """Keep endpoints and subdivide long segments by the requested metre spacing."""
        if not path:
            return
        for i in range(len(path) - 1):
            a = (float(path[i][0]), float(path[i][1]))
            b = (float(path[i + 1][0]), float(path[i + 1][1]))
            samples.append(a)
            dist = haversine_m(a[0], a[1], b[0], b[1])
            if dist > step_m and step_m > 0:
                n_sub = int(math.ceil(dist / step_m))
                for k in range(1, n_sub):
                    frac = k / n_sub
                    samples.append((a[0] + frac * (b[0] - a[0]), a[1] + frac * (b[1] - a[1])))
        samples.append((float(path[-1][0]), float(path[-1][1])))

    # For lots, sample the exterior perimeter for the reported elevation range.
    if gtype == "LineString":
        _sample_path(extent.get("coordinates") or ())
    elif gtype == "Polygon":
        rings = extent.get("coordinates") or ()
        if rings:
            _sample_path(rings[0])
    elif gtype == "MultiPolygon":
        for poly in extent.get("coordinates") or ():
            if poly:
                _sample_path(poly[0])
    return samples


def _geocode_to_simple_geom(geocode: GeocodeResult) -> tuple[str, Any]:
    """Adapt the mapped extent or point to the geometry distance helpers."""
    if geocode.extent is None:
        return ("point", (float(geocode.point[0]), float(geocode.point[1])))
    etype = geocode.extent.get("type")
    if etype == "LineString":
        return (
            "line",
            [(float(p[0]), float(p[1])) for p in geocode.extent["coordinates"]],
        )
    if etype == "MultiPolygon":
        return (
            "polygons",
            [
                [[(float(p[0]), float(p[1])) for p in ring] for ring in poly]
                for poly in geocode.extent["coordinates"]
            ],
        )
    if etype == "Polygon":
        return (
            "polygons",
            [[[(float(p[0]), float(p[1])) for p in ring] for ring in geocode.extent["coordinates"]]],
        )
    return ("point", (float(geocode.point[0]), float(geocode.point[1])))


# ---------------------------------------------------------------------------
# Individual §9 checks
# ---------------------------------------------------------------------------


def _way_allows_foot(way: OsmWay) -> bool:
    """Infer walking access from road class and mode-specific OSM tags."""
    highway = (way.tags.get("highway") or "").strip().lower()
    if highway in {"motorway", "motorway_link"}:
        return False
    foot = (way.tags.get("foot") or "").strip().lower()
    if foot in {"no", "private"}:
        return False
    # A specific walking permission can override a general access restriction.
    access = (way.tags.get("access") or "").strip().lower()
    if access in {"no", "private"} and foot not in {"yes", "designated", "permissive"}:
        return False
    return True


def _way_allows_vehicle(way: OsmWay) -> bool:
    """Return True if the highway way physically accommodates vehicles (not access=no or motor_vehicle=no).

    Private roads (``access=private``) retain physical vehicle access with owner permission
    and are flagged under ``accessRights`` rather than rejected as unreachable under A1.
    """
    highway = (way.tags.get("highway") or "").strip().lower()
    mv = (way.tags.get("motor_vehicle") or way.tags.get("vehicle") or "").strip().lower()
    access = (way.tags.get("access") or "").strip().lower()
    if highway in _FOOT_ONLY_HIGHWAYS:
        return mv in {"yes", "permissive", "destination", "private"}
    if mv == "no":
        return False
    if access == "no" and mv not in {"yes", "permissive", "destination", "private"}:
        return False
    return True


def _feature_explicitly_forbids_all_access(tags: Mapping[str, str]) -> bool:
    """Return True iff feature tags explicitly prohibit both foot and vehicle access."""
    access = (tags.get("access") or "").strip().lower()
    foot = (tags.get("foot") or "").strip().lower()
    mv = (tags.get("motor_vehicle") or tags.get("vehicle") or "").strip().lower()
    if foot == "no" and mv == "no":
        return True
    if (
        access == "no"
        and foot not in {"yes", "designated", "permissive"}
        and mv not in {"yes", "permissive", "destination", "private"}
    ):
        return True
    return False


def _compute_max_slope_pct_within_radius(
    lon: float,
    lat: float,
    dem: DemAccessor,
    radius_m: float,
) -> float | None:
    """Compute maximum DEM slope (%) within ``radius_m`` using deterministic central differences."""
    # Use 10 m central differences on each axis. Set the center limit 5 m
    # inside the search radius, or at the origin for radii below 5 m.
    h = 5.0
    step = 10.0
    max_center_r = max(0.0, radius_m - h)
    grid_max = int(math.floor(max_center_r / step))
    max_slope: float | None = None

    for ix in range(-grid_max, grid_max + 1):
        cx = ix * step
        for iy in range(-grid_max, grid_max + 1):
            cy = iy * step
            if math.hypot(cx, cy) > max_center_r + 1e-6:
                continue
            lon_px, lat_px = from_local_xy_m(cx + h, cy, lon, lat)
            lon_mx, lat_mx = from_local_xy_m(cx - h, cy, lon, lat)
            lon_py, lat_py = from_local_xy_m(cx, cy + h, lon, lat)
            lon_my, lat_my = from_local_xy_m(cx, cy - h, lon, lat)
            z_px = dem.sample(lon_px, lat_px)
            z_mx = dem.sample(lon_mx, lat_mx)
            z_py = dem.sample(lon_py, lat_py)
            z_my = dem.sample(lon_my, lat_my)
            # Skip an incomplete stencil because both grades need a pair of heights.
            if z_px is None or z_mx is None or z_py is None or z_my is None:
                continue
            dz_dx = (z_px - z_mx) / (2.0 * h)
            dz_dy = (z_py - z_my) / (2.0 * h)
            slope_pct = math.hypot(dz_dx, dz_dy) * 100.0
            if max_slope is None or slope_pct > max_slope:
                max_slope = slope_pct

    return round(max_slope, 2) if max_slope is not None else None


def _extract_osm_geom_for_way(way: OsmWay, dataset: OsmDataset) -> tuple[str, Any] | None:
    """Build measurement geometry only if all referenced nodes are present.

    Treat closed ways with at least four nodes, counting the repeated endpoint,
    as filled polygons. The distance to a point inside one of these polygons is 0 m.
    """
    coords: list[tuple[float, float]] = []
    for nid in way.node_ids:
        node = dataset.nodes.get(nid)
        if node is None:
            return None
        coords.append((node.lon, node.lat))
    if not coords:
        return None
    if len(way.node_ids) >= 4 and way.node_ids[0] == way.node_ids[-1]:
        return ("polygons", [[coords]])
    if len(coords) == 1:
        return ("point", coords[0])
    return ("line", coords)


def _compute_highest_out_of_extent_proposal(
    geocode: GeocodeResult,
    osm_dataset: OsmDataset,
    combined_hz: Sequence[PolygonRings],
    dem: DemAccessor,
) -> dict[str, Any]:
    """Rubric §5.3 proposal-only report: highest out-of-extent node on a way-extent stretch."""
    if not combined_hz:
        return {
            "citation": "evac-point-rubric.md §5.3",
            "elevationM": None,
            "needsV3Amendment": True,
            "nodeId": None,
            "note": "hazard data unknown; cannot determine out-of-extent stretch node",
            "point": None,
            "proposalOnly": True,
        }
    # Consider only mapped stretch nodes outside the modeled flooding areas with
    # known elevations. Use the smallest node ID to resolve elevation ties.
    best: tuple[float, int, tuple[float, float]] | None = None
    for nid in geocode.stretch_node_ids:
        node = osm_dataset.nodes.get(nid)
        if node is None:
            continue
        if _point_in_any_polygon(node.lon, node.lat, combined_hz):
            continue
        elev = dem.sample(node.lon, node.lat)
        if elev is None:
            continue
        if best is None or elev > best[0] + 1e-9 or (abs(elev - best[0]) <= 1e-9 and nid < best[1]):
            best = (elev, nid, (node.lon, node.lat))

    if best is None:
        return {
            "citation": "evac-point-rubric.md §5.3",
            "elevationM": None,
            "needsV3Amendment": True,
            "nodeId": None,
            "note": "no out-of-extent stretch node with known DEM elevation",
            "point": None,
            "proposalOnly": True,
        }
    return {
        "citation": "evac-point-rubric.md §5.3",
        "elevationM": round(best[0], 2),
        "needsV3Amendment": True,
        "nodeId": f"n{best[1]}",
        "point": quantize_coord(best[2][0], best[2][1]),
        "proposalOnly": True,
    }


def build_rejected_geocode_review(error_message: str) -> dict[str, Any]:
    """Build a ``CandidateReview`` object for an entry that failed unique geocoding."""
    return {
        "checks": {
            "accessRights": {"status": "not-evaluated"},
            "capacity": {"perEvacueeFlag": "pending-cells", "status": "not-evaluated"},
            "elevationMargin": {"status": "not-evaluated"},
            "emergencyAccess": {"status": "not-evaluated"},
            "groundHazards": {"status": "not-evaluated"},
            "outsideHazard": {"status": "not-evaluated"},
            "ves": "not-applicable",
            "walkAccess": {"status": "pending-graph"},
        },
        "reasons": [f"not-geocoded-uniquely: {error_message}"],
        "verdict": "reject",
    }


def evaluate_candidate_review(
    geocode: GeocodeResult,
    *,
    hz_l29_polygons: Sequence[PolygonRings],
    dem: DemAccessor,
    osm_dataset: OsmDataset,
    hz_l28_polygons: Sequence[PolygonRings] | None = None,
    params: CandidateCheckParams | None = None,
) -> tuple[dict[str, Any], bool | None, dict[str, Any] | None]:
    """Run all v3 §9 candidate review checks with Amendments A1 and A2.

    Returns ``(candidate_review_dict, inside_modeled_hazard, proposal_node_or_none)``.
    ``inside_modeled_hazard`` is ``None`` (fail-closed unknown) when no usable hazard
    polygons are loaded. The returned ``candidate_review_dict`` matches ``@evacup/core``'s
    ``CandidateReview`` schema.
    """
    cfg = params or load_candidate_check_params()
    lon, lat = float(geocode.point[0]), float(geocode.point[1])
    target_geom = _geocode_to_simple_geom(geocode)
    point_geom: tuple[str, Any] = ("point", (lon, lat))

    flags: set[str] = set()
    unknowns: set[str] = set()
    reject_reasons: set[str] = set()

    # 1. outsideHazard (never excludes a point per A1/A2; fails closed when no L29 polygons load)
    l29_crs_err = validate_wgs84_polygons(hz_l29_polygons) if hz_l29_polygons else None
    l28_crs_err = validate_wgs84_polygons(hz_l28_polygons) if hz_l28_polygons else None
    usable_l29 = hz_l29_polygons if (hz_l29_polygons and l29_crs_err is None) else ()
    usable_l28 = (
        hz_l28_polygons
        if (hz_l28_polygons is not None and hz_l28_polygons and l28_crs_err is None)
        else (() if hz_l28_polygons is not None else None)
    )

    # L29 is the required local Cascadia model. L28 is the optional distant
    # Alaska model and only contributes to the combined result alongside L29.
    combined_hz: list[PolygonRings] = list(usable_l29)
    if usable_l29 and usable_l28:
        combined_hz.extend(usable_l28)

    inside_l29, signed_l29, _ = signed_distance_to_hz_edge(lon, lat, usable_l29)
    if not usable_l29:
        inside_hz, signed_dist, nearest_edge = (None, None, None)
    else:
        inside_hz, signed_dist, nearest_edge = signed_distance_to_hz_edge(lon, lat, combined_hz)

    # Distinguish an omitted distant scenario from a supplied but unusable one.
    l28_record: Any
    if hz_l28_polygons is None:
        l28_record = "not-provided"
    elif not usable_l28:
        l28_record = {
            "inside": None,
            "signedDistanceToEdgeM": None,
            "status": "unknown",
        }
        unknowns.add(
            "l28-hazard-data-unknown: L28 input contained no usable WGS84 modeled flooding area polygons"
        )
    else:
        inside_l28, signed_l28, _ = signed_distance_to_hz_edge(lon, lat, usable_l28)
        l28_record = {
            "inside": inside_l28,
            "signedDistanceToEdgeM": round(signed_l28, 2) if signed_l28 is not None else None,
        }

    # A point can lie outside flooding while the named road stretch or lot
    # still overlaps it. Review the mapped extent separately where available.
    extent_frac_outside: float | None = None
    if geocode.extent is not None and usable_l29 and combined_hz:
        etype = geocode.extent.get("type")
        if etype == "LineString":
            extent_frac_outside = _linestring_fraction_outside_hz(
                geocode.extent["coordinates"], combined_hz
            )
        elif etype == "MultiPolygon":
            extent_frac_outside = _multipolygon_fraction_outside_hz(
                geocode.extent["coordinates"], combined_hz, cfg.extent_sample_m
            )
        elif etype == "Polygon":
            extent_frac_outside = _multipolygon_fraction_outside_hz(
                [geocode.extent["coordinates"]], combined_hz, cfg.extent_sample_m
            )

    edge_ambiguous: bool | None
    if not usable_l29 or not combined_hz or inside_hz is None:
        edge_ambiguous = None
        outside_status = "unknown"
        unknowns.add(
            "hazard-data-unknown: no usable WGS84 L29 modeled flooding area polygons loaded (treated as unknown, not outside hazard)"
        )
    else:
        # Compare horizontal geocoding uncertainty with the edge distance before rounding.
        edge_ambiguous = (
            signed_dist is not None and abs(signed_dist) < geocode.uncertainty_m
        )
        outside_status = "pass"
        if inside_hz:
            outside_status = "flag"
            flags.add(
                "inside-modeled-hazard: point lies inside modeled flooding area (per-person A1/A2 eligibility applies)"
            )
        if edge_ambiguous:
            outside_status = "flag"
            flags.add(
                f"edge-ambiguous: |distance {signed_dist:.2f} m| < uncertainty {geocode.uncertainty_m:.2f} m"
            )
        if not inside_hz and extent_frac_outside is not None and extent_frac_outside < 1.0:
            outside_status = "flag"
            flags.add(
                f"extent-partially-inside-hazard: {extent_frac_outside * 100:.1f}% of extent outside modeled flooding area"
            )

    outside_hazard_check: dict[str, Any] = {
        "edgeAmbiguous": edge_ambiguous,
        "extentFractionOutsideHz": extent_frac_outside,
        "insideL29": inside_l29,
        "insideModeledHazard": inside_hz,
        "l28": l28_record,
        "nearestEdgePoint": quantize_coord(nearest_edge[0], nearest_edge[1]) if nearest_edge else None,
        "signedDistanceToEdgeM": round(signed_dist, 2) if signed_dist is not None else None,
        "signedDistanceToL29EdgeM": round(signed_l29, 2) if signed_l29 is not None else None,
        "status": outside_status,
        "uncertaintyM": geocode.uncertainty_m,
    }

    # 2. elevationMargin
    point_elev = dem.sample(lon, lat)
    extent_samples = _sample_points_along_extent(geocode.extent, cfg.extent_sample_m)
    extent_elevs: list[float] = []
    extent_unknown_count = 0
    # Keep missing samples visible in the audit without pulling the range toward zero.
    for slon, slat in extent_samples:
        ev = dem.sample(slon, slat)
        if ev is None:
            extent_unknown_count += 1
        else:
            extent_elevs.append(ev)

    edge_elev = dem.sample(nearest_edge[0], nearest_edge[1]) if nearest_edge is not None else None
    diff_above_edge = (
        round(point_elev - edge_elev, 2)
        if (point_elev is not None and edge_elev is not None)
        else None
    )
    below_15m = (point_elev < cfg.below_asl_m) if point_elev is not None else None

    # A2.1 requires a known point elevation to qualify on elevation. Report unknown
    # edge elevation when the point meets the threshold (15 m by default) and the
    # nearest edge's DEM sample returns None, including for nodata, an out-of-raster
    # location, or a non-finite interpolated value.
    if point_elev is None:
        elev_status = "unknown"
        unknowns.add("elevation-unknown: DEM returned nodata/out-of-raster at point (never qualifies on elevation per A2.1)")
    elif below_15m:
        elev_status = "flag"
        flags.add(f"below-15m-asl: point elevation {point_elev:.2f} m < {cfg.below_asl_m:.1f} m NAVD88")
    elif nearest_edge is not None and edge_elev is None:
        elev_status = "unknown"
        unknowns.add("hz-edge-elevation-unknown: DEM returned nodata at nearest hazard edge point")
    else:
        elev_status = "pass"

    elevation_margin_check: dict[str, Any] = {
        "below15mASL": below_15m,
        "belowAslThresholdM": cfg.below_asl_m,
        "diffAboveHzEdgeM": diff_above_edge,
        "extentMaxM": round(max(extent_elevs), 2) if extent_elevs else None,
        "extentMinM": round(min(extent_elevs), 2) if extent_elevs else None,
        "extentSampleCount": len(extent_samples),
        "extentSampleM": cfg.extent_sample_m,
        "extentUnknownSamples": extent_unknown_count,
        "nearestHzEdgeElevM": round(edge_elev, 2) if edge_elev is not None else None,
        "pointElevM": round(point_elev, 2) if point_elev is not None else None,
        "status": elev_status,
    }

    # 3. walkAccess (reachability/t pending B2 graph; evaluate snapped ways, or for
    # feature-centroid points without a snapped road node, highway ways touching/near the lot)
    snapped_ways = [
        osm_dataset.ways[wid]
        for wid in geocode.snapped_way_ids
        if wid in osm_dataset.ways
    ]
    extent_nearby_highways: list[OsmWay] = []
    # Keep the nearby roads for the emergency access count even when there is
    # a snapped road for the foot and vehicle access check.
    if geocode.geocode_method == "osm-feature-centroid":
        for way in osm_dataset.sorted_ways():
            if not is_highway_way(way):
                continue
            wgeom = _extract_osm_geom_for_way(way, osm_dataset)
            if wgeom is None:
                continue
            if _geometries_distance_m(target_geom, wgeom) <= cfg.parking_access_search_m + 1e-6:
                extent_nearby_highways.append(way)

    access_ways: list[OsmWay]
    access_source: str
    snapped_allows_foot: bool | None
    snapped_allows_vehicle: bool | None

    # Prefer roads at the resolved node. Proximity is the fallback for lots.
    if snapped_ways:
        access_ways = snapped_ways
        access_source = "snapped-way"
        snapped_allows_foot = any(_way_allows_foot(w) for w in access_ways)
        snapped_allows_vehicle = any(_way_allows_vehicle(w) for w in access_ways)
    elif extent_nearby_highways:
        access_ways = extent_nearby_highways
        access_source = "extent-nearby-way"
        snapped_allows_foot = any(_way_allows_foot(w) for w in access_ways)
        snapped_allows_vehicle = any(_way_allows_vehicle(w) for w in access_ways)
    else:
        access_ways = []
        # Without road evidence, require an explicit prohibition on both modes.
        # Missing road or feature tags leave access unknown.
        matched_feature_tags: list[Mapping[str, str]] = []
        for fid in geocode.matched_feature_ids:
            if fid.startswith("w") and int(fid[1:]) in osm_dataset.ways:
                matched_feature_tags.append(osm_dataset.ways[int(fid[1:])].tags)
            elif fid.startswith("r") and int(fid[1:]) in osm_dataset.relations:
                matched_feature_tags.append(osm_dataset.relations[int(fid[1:])].tags)
        if matched_feature_tags and all(
            _feature_explicitly_forbids_all_access(t) for t in matched_feature_tags
        ):
            access_source = "feature-tags"
            snapped_allows_foot = False
            snapped_allows_vehicle = False
        else:
            access_source = "unknown"
            snapped_allows_foot = None
            snapped_allows_vehicle = None
            unknowns.add(
                f"walk-access-unknown: no highway way snapped or within {cfg.parking_access_search_m:.0f} m "
                "of feature; foot/vehicle access cannot be confirmed from OSM"
            )

    # A1 permits rejection on access only when both travel modes are ruled out.
    # Routing graph coverage and walking times are assessed downstream.
    if snapped_allows_foot is False and snapped_allows_vehicle is False:
        reject_reasons.add(
            "no-walk-or-vehicle-access: access permits neither foot nor vehicle travel (Amendment A1)"
        )
    elif snapped_allows_foot is False:
        flags.add(
            "foot-access-restricted: access way(s) restrict foot travel (vehicle access present)"
        )

    walk_access_check: dict[str, Any] = {
        "accessSource": access_source,
        "accessWayIds": [f"w{w.id}" for w in access_ways],
        "snappedWayAllowsFoot": snapped_allows_foot,
        "snappedWayAllowsVehicle": snapped_allows_vehicle,
        "snappedWayIds": [f"w{w.id}" for w in snapped_ways],
        "status": "pending-graph",
        "walkTime08MpsSec": None,
        "walkTime11MpsSec": None,
    }

    # 4. groundHazards
    max_slope_pct = _compute_max_slope_pct_within_radius(lon, lat, dem, cfg.slope_radius_m)
    slope_flag: bool | None
    # Unknown terrain remains an audit reason even if another ground hazard flags the check.
    if max_slope_pct is None:
        slope_flag = None
        unknowns.add("slope-unknown: insufficient DEM coverage within 50 m for slope estimate")
    else:
        slope_flag = max_slope_pct > cfg.max_slope_pct
        if slope_flag:
            flags.add(
                f"steep-slope: max slope {max_slope_pct:.2f}% within {cfg.slope_radius_m:.0f} m > {cfg.max_slope_pct:.0f}%"
            )

    # Check both the routing point and the wider gathering footprint against
    # mapped features. The nearest distance can be useful beyond the flag threshold.
    water_ids: list[str] = []
    nearest_water_m: float | None = None
    power_ids: list[str] = []
    nearest_power_m: float | None = None

    def _consider_water(tid: str, feat_geom: tuple[str, Any]) -> None:
        """Track both the closest water and the feature IDs that trigger a flag."""
        nonlocal nearest_water_m
        d = min(
            _geometries_distance_m(point_geom, feat_geom),
            _geometries_distance_m(target_geom, feat_geom),
        )
        if nearest_water_m is None or d < nearest_water_m:
            nearest_water_m = d
        if d <= cfg.water_buffer_m + 1e-6:
            water_ids.append(tid)

    def _consider_power(tid: str, feat_geom: tuple[str, Any]) -> None:
        """Track both the closest power line and the feature IDs that trigger a flag."""
        nonlocal nearest_power_m
        d = min(
            _geometries_distance_m(point_geom, feat_geom),
            _geometries_distance_m(target_geom, feat_geom),
        )
        if nearest_power_m is None or d < nearest_power_m:
            nearest_power_m = d
        if d <= cfg.power_line_buffer_m + 1e-6:
            power_ids.append(tid)

    for node in osm_dataset.sorted_nodes():
        nat = (node.tags.get("natural") or "").strip().lower()
        if nat in {"water", "wetland"} or "waterway" in node.tags:
            _consider_water(f"n{node.id}", ("point", (node.lon, node.lat)))
        if (node.tags.get("power") or "").strip().lower() == "line":
            _consider_power(f"n{node.id}", ("point", (node.lon, node.lat)))

    # Resolve each relevant way once even if it matches both hazard categories.
    for way in osm_dataset.sorted_ways():
        nat = (way.tags.get("natural") or "").strip().lower()
        is_water = nat in {"water", "wetland"} or "waterway" in way.tags
        is_power = (way.tags.get("power") or "").strip().lower() == "line"
        if not is_water and not is_power:
            continue
        wgeom = _extract_osm_geom_for_way(way, osm_dataset)
        if wgeom is None:
            continue
        if is_water:
            _consider_water(f"w{way.id}", wgeom)
        if is_power:
            _consider_power(f"w{way.id}", wgeom)

    # Water bodies can be mapped as relations whose member ways form an area.
    for rel in osm_dataset.sorted_relations():
        nat = (rel.tags.get("natural") or "").strip().lower()
        if nat in {"water", "wetland"}:
            polys = extract_relation_polygons(rel, osm_dataset)
            if polys:
                _consider_water(f"r{rel.id}", ("polygons", polys))

    # Sort the IDs so the audit text and arrays have reproducible ordering.
    water_ids.sort()
    power_ids.sort()
    water_flag = bool(water_ids)
    power_flag = bool(power_ids)
    if water_flag:
        flags.add(
            f"water-or-wetland-nearby: {len(water_ids)} feature(s) within {cfg.water_buffer_m:.0f} m ({', '.join(water_ids)})"
        )
    if power_flag:
        flags.add(
            f"power-line-nearby: {len(power_ids)} feature(s) within {cfg.power_line_buffer_m:.0f} m ({', '.join(power_ids)})"
        )

    ground_status = "pass"
    if slope_flag or water_flag or power_flag:
        ground_status = "flag"
    elif slope_flag is None:
        ground_status = "unknown"

    ground_hazards_check: dict[str, Any] = {
        "maxSlopePct": max_slope_pct,
        "maxSlopeThresholdPct": cfg.max_slope_pct,
        "nearbyPowerLineIds": power_ids,
        "nearbyWaterIds": water_ids,
        "nearestPowerLineM": round(nearest_power_m, 2) if nearest_power_m is not None else None,
        "nearestWaterM": round(nearest_water_m, 2) if nearest_water_m is not None else None,
        "powerLineBufferM": cfg.power_line_buffer_m,
        "powerLineFlag": power_flag,
        "slopeFlag": slope_flag,
        "slopeRadiusM": cfg.slope_radius_m,
        "status": ground_status,
        "waterBufferM": cfg.water_buffer_m,
        "waterFlag": water_flag,
    }

    # 5. capacity
    # Keep the measured lot area in square metres or road length in metres.
    # Per-person capacity needs population cells and is deferred to B2.
    capacity_check: dict[str, Any] = {
        "areaM2": round(geocode.parking_area_m2, 2) if geocode.parking_area_m2 is not None else None,
        "minAreaPerEvacueeM2": cfg.min_area_per_evacuee_m2,
        "perEvacueeFlag": "pending-cells",
        "roadLengthM": round(geocode.stretch_length_m, 2) if geocode.stretch_length_m is not None else None,
    }

    # 6. accessRights
    flagged_access_items: list[dict[str, str]] = []
    inspected_access_ids: set[str] = set()

    def _inspect_access(tid: str, tags: Mapping[str, str]) -> None:
        """Record a restricted feature once even if several checks reference it."""
        if tid in inspected_access_ids:
            return
        inspected_access_ids.add(tid)
        val = (tags.get("access") or "").strip().lower()
        if val in {"private", "no", "customers"}:
            note = "permission may be needed" if val == "customers" else "restricted access"
            flagged_access_items.append({"access": val, "id": tid, "note": note})

    # Permission flags cover the matched gathering site and mapped approaches.
    for fid in geocode.matched_feature_ids:
        if fid.startswith("w") and int(fid[1:]) in osm_dataset.ways:
            _inspect_access(fid, osm_dataset.ways[int(fid[1:])].tags)
        elif fid.startswith("r") and int(fid[1:]) in osm_dataset.relations:
            _inspect_access(fid, osm_dataset.relations[int(fid[1:])].tags)
    for wid in geocode.snapped_way_ids:
        if wid in osm_dataset.ways:
            _inspect_access(f"w{wid}", osm_dataset.ways[wid].tags)
    # Nearby roads alone raise a permission flag only if every candidate road is restricted.
    if access_source == "extent-nearby-way" and access_ways and all(
        (w.tags.get("access") or "").strip().lower() in {"private", "no", "customers"}
        for w in access_ways
    ):
        for way in access_ways:
            _inspect_access(f"w{way.id}", way.tags)
    for wid in geocode.stretch_way_ids:
        if wid in osm_dataset.ways:
            _inspect_access(f"w{wid}", osm_dataset.ways[wid].tags)

    flagged_access_items.sort(key=lambda item: item["id"])
    access_flagged = bool(flagged_access_items)
    for item in flagged_access_items:
        if item["access"] == "customers":
            flags.add(f"access-customers: {item['id']} tagged access=customers (permission may be needed)")
        else:
            flags.add(f"access-{item['access']}: {item['id']} tagged access={item['access']}")

    access_rights_check: dict[str, Any] = {
        "brochureNote": _BROCHURE_PRIVATE_NOTE,
        "flag": access_flagged,
        "flaggedFeatures": flagged_access_items,
        "status": "flag" if access_flagged else "pass",
    }

    # 7. emergencyAccess
    emergency_access_check: dict[str, Any]
    if geocode.geocode_method == "osm-way-extent":
        stretch_way_set = set(geocode.stretch_way_ids)
        stretch_node_set = set(geocode.stretch_node_ids)
        end_nodes = (
            (geocode.stretch_node_ids[0], geocode.stretch_node_ids[-1])
            if len(geocode.stretch_node_ids) >= 2
            else ()
        )
        dead_end_node_ids: list[str] = []
        # Check both ends for a connecting highway and stop searching each end as
        # soon as one connection is found. A continuation of the same way counts.
        for end_nid in end_nodes:
            connected_other_highway = False
            for way in osm_dataset.sorted_ways():
                if not is_highway_way(way):
                    continue
                if end_nid not in way.node_ids:
                    continue
                if way.id not in stretch_way_set:
                    connected_other_highway = True
                    break
                # Same way continues beyond the stretch endpoint if any neighbor in way is outside stretch_node_set
                for idx, nid in enumerate(way.node_ids):
                    if nid != end_nid:
                        continue
                    if idx > 0 and way.node_ids[idx - 1] not in stretch_node_set:
                        connected_other_highway = True
                        break
                    if idx + 1 < len(way.node_ids) and way.node_ids[idx + 1] not in stretch_node_set:
                        connected_other_highway = True
                        break
                if connected_other_highway:
                    break
            if not connected_other_highway:
                dead_end_node_ids.append(f"n{end_nid}")
        dead_end_node_ids.sort()
        is_dead_end = bool(dead_end_node_ids)
        if is_dead_end:
            flags.add(
                f"road-extent-dead-end: stretch end node(s) {', '.join(dead_end_node_ids)} not connected to another highway way"
            )
        emergency_access_check = {
            "deadEnd": is_dead_end,
            "deadEndNodeIds": dead_end_node_ids,
            "gatheringOnRoadway": True,
            "status": "flag" if is_dead_end else "pass",
        }
    elif geocode.geocode_method == "osm-feature-centroid":
        # Count distinct nearby mapped ways as the lot's access proxy.
        nearby_highways = sorted(f"w{way.id}" for way in extent_nearby_highways)
        hw_count = len(nearby_highways)
        low_access_flag = hw_count < cfg.min_parking_access_ways
        if low_access_flag:
            flags.add(
                f"limited-parking-access: {hw_count} distinct highway way(s) within {cfg.parking_access_search_m:.0f} m (threshold >= {cfg.min_parking_access_ways})"
            )
        emergency_access_check = {
            "distinctHighwayWaysWithin30m": hw_count,
            "gatheringOnRoadway": False,
            "highwayWayIds": nearby_highways,
            "minParkingAccessWays": cfg.min_parking_access_ways,
            "searchRadiusM": cfg.parking_access_search_m,
            "status": "flag" if low_access_flag else "pass",
        }
    else:
        emergency_access_check = {
            "distinctHighwayWaysAtIntersection": len(snapped_ways),
            "gatheringOnRoadway": False,
            "highwayWayIds": [f"w{w.id}" for w in snapped_ways],
            "status": "pass",
        }

    # Verdict (v3 §9 + Amendment A1)
    # Under A1, a rejection takes precedence. Flags and unknowns require review.
    # Work deferred to the graph or population cells does not affect this verdict.
    if reject_reasons:
        verdict = "reject"
    elif flags or unknowns:
        verdict = "doubtful"
    else:
        verdict = "accept"

    # Keep audit reasons independent of set iteration order.
    reasons = sorted(reject_reasons | flags | unknowns)

    review: dict[str, Any] = {
        "checks": {
            "accessRights": access_rights_check,
            "capacity": capacity_check,
            "elevationMargin": elevation_margin_check,
            "emergencyAccess": emergency_access_check,
            "groundHazards": ground_hazards_check,
            "outsideHazard": outside_hazard_check,
            "ves": "not-applicable",
            "walkAccess": walk_access_check,
        },
        "reasons": reasons,
        "verdict": verdict,
    }

    # Return the alternative stretch node as a separate proposal and retain
    # the original routing point.
    proposal_node: dict[str, Any] | None = None
    if geocode.geocode_method == "osm-way-extent":
        proposal_node = _compute_highest_out_of_extent_proposal(
            geocode, osm_dataset, combined_hz, dem
        )

    return review, inside_hz, proposal_node
