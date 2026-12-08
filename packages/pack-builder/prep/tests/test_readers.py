"""Unit tests for the lazy pyosmium PBF reader and rasterio DEM accessor using sys.modules stubs."""

from __future__ import annotations

import json
import math
import sys
import tempfile
import types
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from unittest import mock

from evacup_prep.candidate_review import DemReadError, RasterioDemAccessor
from evacup_prep.common import sha256_file
from evacup_prep.osm_geocode import (
    OsmReadError,
    geocode_osm_feature_centroid,
    load_osm_elements,
    read_pbf_header_metadata,
    resolve_search_bounds_from_pbf,
)
from evacup_prep.published_local import (
    OSM_ATTRIBUTION,
    OSM_COPYRIGHT_URL,
    OSM_LICENSE,
    run_published_local_cli,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
OCEAN_PARK_DOC_PATH = (
    REPO_ROOT / "pack-inputs" / "published-local-points" / "wa" / "wadnr-brochure-oceanpark-2014.json"
)
FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "published_local"
SYNTHETIC_OSM_PATH = FIXTURE_DIR / "synthetic_osm_ocean_park.json"
SYNTHETIC_HZ_PATH = FIXTURE_DIR / "synthetic_hz_l29.geojson"


# ---------------------------------------------------------------------------
# Pure-Python stubs mimicking pyosmium and rasterio (+ pyproj) interfaces
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _StubTag:
    k: str
    v: str


class _StubTagList:
    def __init__(self, tags: dict[str, str]) -> None:
        self._dict = dict(tags)
        self._items = [_StubTag(k, v) for k, v in tags.items()]

    def __len__(self) -> int:
        return len(self._items)

    def __iter__(self):
        return iter(self._items)

    def __contains__(self, key: object) -> bool:
        return key in self._dict


class _StubLocation:
    def __init__(self, lon: float | None, lat: float | None) -> None:
        self._lon = lon
        self._lat = lat

    def valid(self) -> bool:
        return self._lon is not None and self._lat is not None

    @property
    def lon(self) -> float:
        assert self._lon is not None
        return self._lon

    @property
    def lat(self) -> float:
        assert self._lat is not None
        return self._lat


class _StubNode:
    def __init__(self, nid: int, lon: float | None, lat: float | None, tags: dict[str, str] | None = None) -> None:
        self.id = nid
        self.location = _StubLocation(lon, lat)
        self.tags = _StubTagList(tags or {})


@dataclass(frozen=True)
class _StubWayNodeRef:
    ref: int


class _StubWay:
    def __init__(self, wid: int, node_ids: list[int], tags: dict[str, str] | None = None) -> None:
        self.id = wid
        self.nodes = [_StubWayNodeRef(nid) for nid in node_ids]
        self.tags = _StubTagList(tags or {})


@dataclass(frozen=True)
class _StubRelationMember:
    type: str
    ref: int
    role: str = ""


class _StubRelation:
    def __init__(
        self,
        rid: int,
        members: list[_StubRelationMember],
        tags: dict[str, str] | None = None,
    ) -> None:
        self.id = rid
        self.members = list(members)
        self.tags = _StubTagList(tags or {})


def _make_stub_osmium_module(
    *,
    nodes: list[_StubNode],
    ways: list[_StubWay],
    relations: list[_StubRelation],
    header_fields: dict[str, str] | None = None,
    apply_error: Exception | None = None,
    reader_error: Exception | None = None,
    closed_tracker: list[bool] | None = None,
) -> types.ModuleType:
    mod = types.ModuleType("osmium")

    class SimpleHandler:
        def apply_file(self, filename: str, locations: bool = False) -> None:
            if apply_error is not None:
                raise apply_error
            if not Path(filename).is_file():
                raise OSError(f"No such file: {filename}")
            if hasattr(self, "node"):
                for n in nodes:
                    self.node(n)
            if hasattr(self, "way"):
                for w in ways:
                    self.way(w)
            if hasattr(self, "relation"):
                for r in relations:
                    self.relation(r)

    class _Header:
        def __init__(self, data: dict[str, str]) -> None:
            self._data = dict(data)

        def get(self, key: str, default: str | None = None) -> str | None:
            return self._data.get(key, default)

    class _Reader:
        def __init__(self, filename: str) -> None:
            if reader_error is not None:
                raise reader_error
            if not Path(filename).is_file():
                raise OSError(f"No such file: {filename}")
            self._closed = False

        def header(self) -> _Header:
            return _Header(header_fields or {})

        def close(self) -> None:
            self._closed = True
            if closed_tracker is not None:
                closed_tracker.append(True)

    io_mod = types.ModuleType("osmium.io")
    io_mod.Reader = _Reader  # type: ignore[attr-defined]
    mod.SimpleHandler = SimpleHandler  # type: ignore[attr-defined]
    mod.io = io_mod  # type: ignore[attr-defined]
    return mod


class _StubAffine:
    """Minimal north-up affine transform supporting ``~transform`` and ``inv * (x, y)``."""

    def __init__(self, origin_x: float, origin_y_top: float, step_x: float, step_y: float) -> None:
        self.origin_x = origin_x
        self.origin_y_top = origin_y_top
        self.step_x = step_x
        self.step_y = step_y

    def __invert__(self) -> _StubInverseAffine:
        return _StubInverseAffine(self.origin_x, self.origin_y_top, self.step_x, self.step_y)


class _StubInverseAffine:
    def __init__(self, origin_x: float, origin_y_top: float, step_x: float, step_y: float) -> None:
        self.origin_x = origin_x
        self.origin_y_top = origin_y_top
        self.step_x = step_x
        self.step_y = step_y

    def __mul__(self, xy: tuple[float, float]) -> tuple[float, float]:
        x, y = xy
        col_f = (x - self.origin_x) / self.step_x
        row_f = (self.origin_y_top - y) / self.step_y
        return (col_f, row_f)


class _StubArray2D:
    """Minimal 2D array supporting ``arr[r, c]`` indexing (stdlib only, no numpy)."""

    def __init__(self, rows: list[list[float]]) -> None:
        self._rows = rows

    def __getitem__(self, key: tuple[int, int]) -> float:
        r, c = key
        return self._rows[r][c]


@dataclass(frozen=True)
class _StubWindow:
    col_off: int
    row_off: int
    width: int
    height: int


class _StubCrs:
    def __init__(self, epsg: int) -> None:
        self._epsg = epsg

    def to_epsg(self) -> int:
        return self._epsg


def _make_stub_rasterio_modules(
    *,
    grid: list[list[float]],
    origin_x: float,
    origin_y_top: float,
    step_x: float,
    step_y: float,
    nodata: float | None = -9999.0,
    epsg: int = 4326,
    open_error: Exception | None = None,
    read_error: Exception | None = None,
    closed_tracker: list[bool] | None = None,
) -> tuple[types.ModuleType, types.ModuleType]:
    rasterio_mod = types.ModuleType("rasterio")
    windows_mod = types.ModuleType("rasterio.windows")
    windows_mod.Window = _StubWindow  # type: ignore[attr-defined]

    class _Dataset:
        def __init__(self) -> None:
            self.height = len(grid)
            self.width = len(grid[0]) if grid else 0
            self.nodata = nodata
            self.crs = _StubCrs(epsg)
            self.transform = _StubAffine(origin_x, origin_y_top, step_x, step_y)
            self.closed = False

        def read(self, band: int, window: _StubWindow) -> _StubArray2D:
            assert band == 1
            if read_error is not None:
                raise read_error
            sub = [
                grid[window.row_off + r][window.col_off : window.col_off + window.width]
                for r in range(window.height)
            ]
            return _StubArray2D(sub)

        def close(self) -> None:
            self.closed = True
            if closed_tracker is not None:
                closed_tracker.append(True)

    def _open(path: str) -> _Dataset:
        if open_error is not None:
            raise open_error
        if not Path(path).is_file():
            raise OSError(f"File not found: {path}")
        return _Dataset()

    rasterio_mod.open = _open  # type: ignore[attr-defined]
    rasterio_mod.windows = windows_mod  # type: ignore[attr-defined]
    return rasterio_mod, windows_mod


_WATCHED_GIS_MODULES = ("osmium", "osmium.io", "rasterio", "rasterio.windows", "pyproj")


class TestProductionReaders(unittest.TestCase):
    def setUp(self) -> None:
        self._initial_gis_modules = {
            mod_name: sys.modules.get(mod_name) for mod_name in _WATCHED_GIS_MODULES
        }

    def tearDown(self) -> None:
        for mod_name in _WATCHED_GIS_MODULES:
            self.assertIs(sys.modules.get(mod_name), self._initial_gis_modules[mod_name])

    # -----------------------------------------------------------------------
    # Stubbed pyosmium reader tests
    # -----------------------------------------------------------------------

    def test_load_osm_elements_bbox_tags_ways_and_multipolygon_relations(self) -> None:
        # Bounds: [-10.01, -0.01, -9.99, 0.01]
        nodes = [
            # In-bounds tagged place node (kept)
            _StubNode(1, -10.0, 0.0, {"place": "village", "name": "Ocean Park"}),
            # In-bounds node with irrelevant tag only (tags stripped; dropped unless referenced by way)
            _StubNode(2, -10.002, 0.002, {"created_by": "editor"}),
            # Invalid location node (skipped)
            _StubNode(3, None, None, {"place": "hamlet", "name": "Ghost"}),
            # Out-of-bounds tagged node (excluded)
            _StubNode(4, -11.0, 1.0, {"place": "town", "name": "Far Away"}),
            # Highway way crossing bounds: n10 inside, n11 outside -> n11 resolved in _MissingNodesPass!
            _StubNode(10, -10.0, 0.005),
            _StubNode(11, -9.95, 0.005),
            # Untagged building way inside bounds (dropped by default tag filter)
            _StubNode(12, -10.001, 0.001),
            _StubNode(13, -10.001, 0.002),
            # Multipolygon parking relation: outer way w200 touches bounds, sibling outer way w201 outside bounds
            _StubNode(20, -10.005, 0.004),
            _StubNode(21, -9.995, 0.004),
            _StubNode(22, -9.985, 0.004),  # outside east bound
            _StubNode(23, -9.985, 0.006),  # outside east bound
            _StubNode(24, -10.005, 0.006),
            # Out-of-bounds parking relation (pruned)
            _StubNode(30, -12.0, 2.0),
            _StubNode(31, -12.001, 2.0),
        ]
        ways = [
            _StubWay(100, [10, 11], {"highway": "residential", "name": "Douglas Drive"}),
            _StubWay(101, [12, 13], {"building": "yes"}),
            _StubWay(200, [20, 21, 22], {}),  # untagged member of kept multipolygon relation
            _StubWay(201, [22, 23, 24, 20], {}),  # sibling member way resolved in _ExtraRelWaysPass
            _StubWay(300, [30, 31], {}),  # out-of-bounds relation member
        ]
        relations = [
            _StubRelation(
                500,
                [
                    _StubRelationMember("w", 200, "outer"),
                    _StubRelationMember("w", 201, "outer"),
                ],
                {"type": "multipolygon", "amenity": "parking", "name": "West Lot"},
            ),
            _StubRelation(
                501,
                [_StubRelationMember("w", 300, "outer")],
                {"type": "multipolygon", "amenity": "parking", "name": "Distant Lot"},
            ),
            _StubRelation(
                502,
                [_StubRelationMember("w", 100, "")],
                {"type": "route", "route": "bus"},  # filtered out by default_published_local_tag_filter
            ),
        ]
        stub_osmium = _make_stub_osmium_module(nodes=nodes, ways=ways, relations=relations)

        with tempfile.TemporaryDirectory() as tmp:
            pbf_path = Path(tmp) / "test.osm.pbf"
            pbf_path.write_bytes(b"stub-pbf")
            with mock.patch.dict(sys.modules, {"osmium": stub_osmium, "osmium.io": stub_osmium.io}):
                ds = load_osm_elements(pbf_path, (-10.01, -0.01, -9.99, 0.01))

        # Nodes: n1 (tagged in-bounds), n10/n11 (highway crossing bounds), n20..n24 (kept relation)
        self.assertIn(1, ds.nodes)
        self.assertNotIn(2, ds.nodes)  # untagged / filtered out and unreferenced
        self.assertNotIn(3, ds.nodes)  # invalid location
        self.assertNotIn(4, ds.nodes)  # out of bounds
        self.assertIn(10, ds.nodes)
        self.assertIn(11, ds.nodes)  # out-of-bounds endpoint resolved!
        self.assertAlmostEqual(ds.nodes[11].lon, -9.95, places=6)
        for nid in (20, 21, 22, 23, 24):
            self.assertIn(nid, ds.nodes)

        # Ways: w100 (highway), w200 & w201 (relation members); w101 (building) & w300 dropped
        self.assertEqual(set(ds.ways.keys()), {100, 200, 201})
        # Relations: only r500 kept (r501 out-of-bounds pruned, r502 non-multipolygon filtered)
        self.assertEqual(set(ds.relations.keys()), {500})

        # Custom tag_filter respected (keep only building=yes)
        with tempfile.TemporaryDirectory() as tmp:
            pbf_path = Path(tmp) / "test.osm.pbf"
            pbf_path.write_bytes(b"stub-pbf")
            with mock.patch.dict(sys.modules, {"osmium": stub_osmium, "osmium.io": stub_osmium.io}):
                ds_custom = load_osm_elements(
                    pbf_path,
                    (-10.01, -0.01, -9.99, 0.01),
                    tag_filter=lambda etype, tags: etype == "w" and tags.get("building") == "yes",
                )
        self.assertEqual(set(ds_custom.ways.keys()), {101})
        self.assertEqual(set(ds_custom.nodes.keys()), {12, 13})
        self.assertEqual(ds_custom.relations, {})

    def test_resolve_search_bounds_and_header_metadata_from_pbf(self) -> None:
        nodes = [
            _StubNode(1, -10.0, 0.0, {"place": "village", "name": "Ocean Park"}),
            # Place mapped as a closed way -> nodes 10..13 resolved in pass 2
            _StubNode(10, -10.002, 0.018),
            _StubNode(11, -9.998, 0.018),
            _StubNode(12, -9.998, 0.022),
            _StubNode(13, -10.002, 0.022),
        ]
        ways = [
            _StubWay(50, [10, 11, 12, 13, 10], {"place": "hamlet", "name": "Oysterville"}),
        ]
        closed_tracker: list[bool] = []
        stub_osmium = _make_stub_osmium_module(
            nodes=nodes,
            ways=ways,
            relations=[],
            header_fields={
                "osmosis_replication_timestamp": "2026-12-05T21:21:42Z",
                "osmosis_replication_base_url": "https://download.geofabrik.de/north-america/us/washington-updates",
                "osmosis_replication_sequence_number": "4567",
                "generator": "osmium/1.16.0",
            },
            closed_tracker=closed_tracker,
        )
        spec = {
            "strategy": "osm-places-bbox",
            "places": [
                {"name": "Ocean Park", "tags": {"place": "*"}, "required": True},
                {"name": "Oysterville", "tags": {"place": "*"}, "required": True},
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            pbf_path = Path(tmp) / "wa.osm.pbf"
            pbf_path.write_bytes(b"stub-pbf")
            with mock.patch.dict(sys.modules, {"osmium": stub_osmium, "osmium.io": stub_osmium.io}):
                resolved = resolve_search_bounds_from_pbf(pbf_path, spec)
                header = read_pbf_header_metadata(pbf_path)

        self.assertEqual([p["id"] for p in resolved.matched_places], ["n1", "w50"])
        self.assertEqual(header["extractTimestamp"], "2026-12-05T21:21:42Z")
        self.assertEqual(
            header["replicationBaseUrl"],
            "https://download.geofabrik.de/north-america/us/washington-updates",
        )
        self.assertEqual(header["replicationSequenceNumber"], "4567")
        self.assertEqual(header["generator"], "osmium/1.16.0")
        self.assertEqual(closed_tracker, [True])

    def test_osm_reader_errors_surfaced_clearly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing_path = Path(tmp) / "missing.osm.pbf"
            existing_path = Path(tmp) / "corrupt.osm.pbf"
            existing_path.write_bytes(b"corrupt")

            # Missing file -> OsmReadError
            with self.assertRaises(OsmReadError) as ctx_missing:
                load_osm_elements(missing_path, (-10.1, -0.1, -9.9, 0.1))
            self.assertIn("not found", str(ctx_missing.exception).lower())

            # Missing osmium dependency -> OsmReadError
            with mock.patch.dict(sys.modules, {"osmium": None}):
                with self.assertRaises(OsmReadError) as ctx_imp:
                    load_osm_elements(existing_path, (-10.1, -0.1, -9.9, 0.1))
                self.assertIn("osmium", str(ctx_imp.exception).lower())

            # Corrupt PBF during apply_file / Reader -> OsmReadError
            bad_osmium = _make_stub_osmium_module(
                nodes=[],
                ways=[],
                relations=[],
                apply_error=RuntimeError("truncated PBF blob"),
                reader_error=RuntimeError("invalid PBF header"),
            )
            with mock.patch.dict(sys.modules, {"osmium": bad_osmium, "osmium.io": bad_osmium.io}):
                with self.assertRaises(OsmReadError) as ctx_corrupt:
                    load_osm_elements(existing_path, (-10.1, -0.1, -9.9, 0.1))
                self.assertIn("truncated PBF blob", str(ctx_corrupt.exception))
                with self.assertRaises(OsmReadError) as ctx_hdr:
                    read_pbf_header_metadata(existing_path)
                self.assertIn("invalid PBF header", str(ctx_hdr.exception))

    # -----------------------------------------------------------------------
    # Stubbed rasterio (+ pyproj) DEM accessor tests
    # -----------------------------------------------------------------------

    def test_rasterio_dem_accessor_bilinear_nodata_and_out_of_raster(self) -> None:
        # 2x3 raster covering x in [0.0, 3.0], y in [0.0, 2.0] with step 1.0:
        # Pixel centers at x = 0.5, 1.5, 2.5 and y = 1.5 (row 0), 0.5 (row 1).
        # Row 0: [10.0, 20.0, -9999.0]
        # Row 1: [30.0, 40.0,  math.nan]
        grid = [
            [10.0, 20.0, -9999.0],
            [30.0, 40.0, math.nan],
        ]
        closed_tracker: list[bool] = []
        rio_mod, win_mod = _make_stub_rasterio_modules(
            grid=grid,
            origin_x=0.0,
            origin_y_top=2.0,
            step_x=1.0,
            step_y=1.0,
            nodata=-9999.0,
            epsg=4326,
            closed_tracker=closed_tracker,
        )

        with tempfile.TemporaryDirectory() as tmp:
            tif_path = Path(tmp) / "dem.tif"
            tif_path.write_bytes(b"stub-tif")
            with mock.patch.dict(sys.modules, {"rasterio": rio_mod, "rasterio.windows": win_mod}):
                with RasterioDemAccessor(tif_path) as dem:
                    # Exact pixel centers
                    self.assertAlmostEqual(dem.sample(0.5, 1.5) or -1.0, 10.0, places=6)
                    self.assertAlmostEqual(dem.sample(1.5, 1.5) or -1.0, 20.0, places=6)
                    self.assertAlmostEqual(dem.sample(0.5, 0.5) or -1.0, 30.0, places=6)
                    self.assertAlmostEqual(dem.sample(1.5, 0.5) or -1.0, 40.0, places=6)

                    # Exact bilinear midpoint of [[10, 20], [30, 40]] -> 25.0
                    self.assertAlmostEqual(dem.sample(1.0, 1.0) or -1.0, 25.0, places=6)
                    # Quarter interpolation: x=0.75 (dc=0.25), y=1.5 (dr=0) -> 10*0.75 + 20*0.25 = 12.5
                    self.assertAlmostEqual(dem.sample(0.75, 1.5) or -1.0, 12.5, places=6)

                    # Nodata (-9999.0) or NaN in 2x2 neighborhood -> None (NEVER 0!)
                    self.assertIsNone(dem.sample(2.0, 1.0))
                    self.assertIsNone(dem.sample(2.5, 1.5))
                    self.assertIsNone(dem.sample(2.5, 0.5))

                    # Out-of-raster on all 4 sides -> None (NEVER 0!)
                    self.assertIsNone(dem.sample(0.49, 1.0))  # west of col 0 center
                    self.assertIsNone(dem.sample(2.51, 1.0))  # east of last col center
                    self.assertIsNone(dem.sample(1.0, 1.51))  # north of row 0 center
                    self.assertIsNone(dem.sample(1.0, 0.49))  # south of last row center
                    self.assertIsNone(dem.sample(-100.0, 50.0))

        self.assertEqual(closed_tracker, [True])

    def test_rasterio_dem_accessor_non_wgs84_uses_pyproj_transformer(self) -> None:
        # Projected raster in EPSG:32610 with pixel centers at x=100.5, 101.5 and y=201.5, 200.5
        grid = [[12.0, 16.0], [20.0, 24.0]]
        rio_mod, win_mod = _make_stub_rasterio_modules(
            grid=grid,
            origin_x=100.0,
            origin_y_top=202.0,
            step_x=1.0,
            step_y=1.0,
            nodata=-9999.0,
            epsg=32610,
        )
        transform_calls: list[tuple[str, int, bool]] = []
        pyproj_mod = types.ModuleType("pyproj")

        class _StubTransformer:
            @staticmethod
            def from_crs(src_crs: str, dst_crs: Any, always_xy: bool = False) -> _StubTransformer:
                transform_calls.append((src_crs, dst_crs.to_epsg(), always_xy))
                return _StubTransformer()

            def transform(self, lon: float, lat: float) -> tuple[float, float]:
                # Deterministic linear map: (-10.0, 0.0) -> (101.0, 201.0)
                return (101.0 + (lon + 10.0), 201.0 + lat)

        pyproj_mod.Transformer = _StubTransformer  # type: ignore[attr-defined]

        with tempfile.TemporaryDirectory() as tmp:
            tif_path = Path(tmp) / "projected.tif"
            tif_path.write_bytes(b"stub-tif")
            with mock.patch.dict(
                sys.modules,
                {"rasterio": rio_mod, "rasterio.windows": win_mod, "pyproj": pyproj_mod},
            ):
                with RasterioDemAccessor(tif_path) as dem:
                    # (-10.0, 0.0) transforms to (101.0, 201.0) = exact center of [[12, 16], [20, 24]] = 18.0
                    val = dem.sample(-10.0, 0.0)
                    self.assertAlmostEqual(val or -1.0, 18.0, places=6)

        self.assertEqual(transform_calls, [("EPSG:4326", 32610, True)])

    def test_rasterio_dem_reader_errors_surfaced_clearly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing_tif = Path(tmp) / "missing.tif"
            existing_tif = Path(tmp) / "broken.tif"
            existing_tif.write_bytes(b"not-a-geotiff")

            # Missing DEM file -> DemReadError
            with self.assertRaises(DemReadError) as ctx_missing:
                RasterioDemAccessor(missing_tif).sample(-10.0, 0.0)
            self.assertIn("not found", str(ctx_missing.exception).lower())

            # Missing rasterio dependency -> DemReadError
            with mock.patch.dict(sys.modules, {"rasterio": None}):
                with self.assertRaises(DemReadError) as ctx_imp:
                    RasterioDemAccessor(existing_tif).sample(-10.0, 0.0)
                self.assertIn("rasterio", str(ctx_imp.exception).lower())

            # Open failure -> DemReadError
            rio_open_err, win_mod = _make_stub_rasterio_modules(
                grid=[[10.0]],
                origin_x=0.0,
                origin_y_top=1.0,
                step_x=1.0,
                step_y=1.0,
                open_error=RuntimeError("corrupt GeoTIFF header"),
            )
            with mock.patch.dict(sys.modules, {"rasterio": rio_open_err, "rasterio.windows": win_mod}):
                with self.assertRaises(DemReadError) as ctx_open:
                    RasterioDemAccessor(existing_tif).sample(0.5, 0.5)
                self.assertIn("corrupt GeoTIFF header", str(ctx_open.exception))

            # Read window failure -> DemReadError
            rio_read_err, win_mod2 = _make_stub_rasterio_modules(
                grid=[[10.0, 20.0], [30.0, 40.0]],
                origin_x=0.0,
                origin_y_top=2.0,
                step_x=1.0,
                step_y=1.0,
                read_error=OSError("I/O error reading tile"),
            )
            with mock.patch.dict(sys.modules, {"rasterio": rio_read_err, "rasterio.windows": win_mod2}):
                with RasterioDemAccessor(existing_tif) as dem:
                    with self.assertRaises(DemReadError) as ctx_read:
                        dem.sample(1.0, 1.0)
                self.assertIn("I/O error reading tile", str(ctx_read.exception))

    # -----------------------------------------------------------------------
    # End-to-end production CLI path through BOTH stubbed readers (no overrides)
    # -----------------------------------------------------------------------

    def test_end_to_end_cli_through_stubbed_osmium_and_rasterio_readers(self) -> None:
        raw_osm = json.loads(SYNTHETIC_OSM_PATH.read_text(encoding="utf-8"))
        stub_nodes = [
            _StubNode(int(n["id"]), float(n["lon"]), float(n["lat"]), dict(n.get("tags") or {}))
            for n in raw_osm["nodes"]
        ]
        stub_ways = [
            _StubWay(int(w["id"]), [int(x) for x in w["nodes"]], dict(w.get("tags") or {}))
            for w in raw_osm["ways"]
        ]
        stub_osmium = _make_stub_osmium_module(
            nodes=stub_nodes,
            ways=stub_ways,
            relations=[],
            header_fields={
                "osmosis_replication_timestamp": "2026-12-06T01:02:03Z",
                "osmosis_replication_base_url": "https://download.geofabrik.de/north-america/us/washington-updates",
                "generator": "osmium/1.16.0",
            },
        )
        # Flat 20.0 m raster covering [-10.05.. -9.95] x [-0.05.. 0.05]
        rio_mod, win_mod = _make_stub_rasterio_modules(
            grid=[[20.0, 20.0], [20.0, 20.0]],
            origin_x=-10.1,
            origin_y_top=0.1,
            step_x=0.1,
            step_y=0.1,
            nodata=-9999.0,
            epsg=4326,
        )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "washington-latest.osm.pbf"
            fake_pbf.write_bytes(b"real-reader-stub-pbf")
            fake_dem = root / "oceanpark-dem.tif"
            fake_dem.write_bytes(b"real-reader-stub-dem")

            pbf_sha, pbf_bytes = sha256_file(fake_pbf)
            hz_sha, hz_bytes = sha256_file(SYNTHETIC_HZ_PATH)
            dem_sha, dem_bytes = sha256_file(fake_dem)
            doc_sha, doc_bytes = sha256_file(OCEAN_PARK_DOC_PATH)
            pins_path = root / "pins.json"
            pins_path.write_text(
                json.dumps(
                    {
                        "pbf": {
                            "sha256": pbf_sha,
                            "bytes": pbf_bytes,
                            "source": "https://download.geofabrik.de/north-america/us/washington-latest.osm.pbf",
                        },
                        "hz": {"sha256": hz_sha, "bytes": hz_bytes},
                        "dem": {"sha256": dem_sha, "bytes": dem_bytes},
                        "doc": {"sha256": doc_sha, "bytes": doc_bytes},
                    }
                ),
                encoding="utf-8",
            )
            out_dir = root / "out-e2e"

            with mock.patch.dict(
                sys.modules,
                {
                    "osmium": stub_osmium,
                    "osmium.io": stub_osmium.io,
                    "rasterio": rio_mod,
                    "rasterio.windows": win_mod,
                },
            ):
                summary = run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_dir,
                    distribution="local",
                    pins_path=pins_path,
                )

            self.assertEqual(summary["summary"]["geocodedCount"], 4)
            self.assertEqual(summary["summary"]["notGeocodedCount"], 0)

            sources = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(sources["osm"]["attribution"], OSM_ATTRIBUTION)
            self.assertEqual(sources["osm"]["license"], OSM_LICENSE)
            self.assertEqual(sources["osm"]["licenseUrl"], OSM_COPYRIGHT_URL)
            self.assertEqual(
                sources["osm"]["extractSource"],
                "https://download.geofabrik.de/north-america/us/washington-latest.osm.pbf",
            )
            # Timestamp pulled directly from stubbed PBF header!
            self.assertEqual(sources["osm"]["extractTimestamp"], "2026-12-06T01:02:03Z")
            self.assertEqual(sources["osm"]["generator"], "osmium/1.16.0")

            fc = json.loads((out_dir / "published-local-points.geojson").read_text(encoding="utf-8"))
            self.assertEqual(len(fc["features"]), 4)
            for feat in fc["features"]:
                em = feat["properties"]["candidateReview"]["checks"]["elevationMargin"]
                self.assertEqual(em["pointElevM"], 20.0)


if __name__ == "__main__":
    unittest.main()
