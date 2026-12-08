"""Unit tests for region-neutral pack settings (no Seaside defaults)."""

from __future__ import annotations

import inspect
import json
import sys
import tempfile
import unittest
from pathlib import Path

from evacup_prep import (
    ENV_PACK_CONFIG,
    ENV_PACK_ROOT,
    ConfigError,
    common,
    load_settings,
    normalize_assembly_map,
    oregon,
    parse_bounds,
    settings,
    settings_from_dict,
    washington,
)


class TestSettings(unittest.TestCase):
    def test_load_settings_requires_config_env_or_path(self) -> None:
        with self.assertRaises(ConfigError):
            load_settings(env={})

    def test_no_seaside_defaults_anywhere_in_package(self) -> None:
        # Missing region or domain must fail rather than falling back to Seaside.
        with self.assertRaises(ConfigError):
            settings_from_dict({})
        with self.assertRaises(ConfigError):
            settings_from_dict({"region": "Synthetic Coast, OR"})
        with self.assertRaises(ConfigError):
            settings_from_dict({"domain": [-10.1, 20.0, -10.0, 20.1]})

        # Verify source modules contain no Seaside fallback literals.
        forbidden_tokens = (
            "seaside",
            "-123.98",
            "45.94",
            "46.05",
            "o-15-02.zip",
            "-123.925",
            "45.995",
        )
        for mod in (settings, common, oregon, washington):
            src = inspect.getsource(mod).lower()
            for token in forbidden_tokens:
                self.assertNotIn(token, src, f"Found forbidden literal {token!r} in {mod.__name__}")

    def test_load_settings_from_env_config_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg_path = root / "pack-config.json"
            cfg_data = {
                "region": "Synthetic Bay, Oregon",
                "state": "or",
                "domain": {"bounds": [-10.2, 20.0, -10.0, 20.2], "name": "synthetic-or"},
                "assemblyMap": ["North Cove", "South Spit"],
                "paths": {
                    "dogami_zones": "inputs/zones.geojson",
                    "dogami_assembly_areas": "inputs/points.geojson",
                },
            }
            cfg_path.write_text(json.dumps(cfg_data), encoding="utf-8")

            loaded = load_settings(
                env={
                    ENV_PACK_ROOT: str(root),
                    ENV_PACK_CONFIG: "pack-config.json",
                }
            )
            self.assertEqual(loaded.region, "Synthetic Bay, Oregon")
            self.assertEqual(loaded.state, "OR")
            self.assertEqual(loaded.bounds, (-10.2, 20.0, -10.0, 20.2))
            self.assertEqual(loaded.assembly_map, ("North Cove", "South Spit"))
            self.assertEqual(loaded.get_path("dogami_zones"), root / "inputs/zones.geojson")
            self.assertIsNone(loaded.get_path("o1502_routes_gdb"))
            self.assertIsNone(loaded.routes_archive_url)
            self.assertIsNone(loaded.topo_check_bounds)

            with self.assertRaises(ConfigError):
                loaded.require_path("o1502_routes_gdb")

    def test_assembly_map_normalization(self) -> None:
        self.assertEqual(normalize_assembly_map("*"), "*")
        self.assertEqual(normalize_assembly_map("Map A"), ("Map A",))
        self.assertEqual(normalize_assembly_map(["Map A", "Map B", "Map A"]), ("Map A", "Map B"))
        self.assertIsNone(normalize_assembly_map(None))
        for bad in ("", "   ", [], [""], ["*"], [123]):
            with self.assertRaises(ConfigError):
                normalize_assembly_map(bad)

    def test_parse_bounds_validation(self) -> None:
        self.assertEqual(parse_bounds([-10.5, 20.0, -10.0, 20.5]), (-10.5, 20.0, -10.0, 20.5))
        for bad in (
            [-10.0, 20.0, -10.0, 20.5],  # west == east
            [-10.0, 20.5, -10.5, 20.0],  # inverted
            [-181.0, 0.0, -170.0, 10.0],  # out of range
            [-10.0, 0.0, 175.0, 10.0],  # span >= 180
            [0.0, 0.0, 1.0],  # wrong length
        ):
            with self.assertRaises(ConfigError):
                parse_bounds(bad)

    def test_stdlib_only_imports(self) -> None:
        for gis_mod in ("gdal", "osgeo", "fiona", "rasterio", "shapely", "pyproj"):
            self.assertNotIn(gis_mod, sys.modules, f"{gis_mod} must not be imported eagerly")


if __name__ == "__main__":
    unittest.main()
