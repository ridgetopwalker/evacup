"""Unit tests for published-local source validation, public gate, pins, determinism, wording, and opt-in real data."""

from __future__ import annotations

import copy
import io
import json
import os
import random
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from evacup_prep.__main__ import main as cli_main
from evacup_prep.candidate_review import CallableDemAccessor, DEFAULT_CANDIDATE_CHECKS_PATH
from evacup_prep.common import sha256_file
from evacup_prep.osm_geocode import (
    OsmDataset,
    load_osm_fixture_json,
    point_in_polygon_lonlat,
)
from evacup_prep.published_local import (
    DistributionGateError,
    PinMismatchError,
    SourceDocumentError,
    assert_clean_wording,
    load_source_document,
    run_published_local_cli,
    validate_source_document,
)
from evacup_prep.settings import ENV_REAL_PUBLISHED_LOCAL_CONFIG

REPO_ROOT = Path(__file__).resolve().parents[4]
OCEAN_PARK_DOC_PATH = (
    REPO_ROOT / "pack-inputs" / "published-local-points" / "wa" / "wadnr-brochure-oceanpark-2014.json"
)
FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "published_local"
SYNTHETIC_OSM_PATH = FIXTURE_DIR / "synthetic_osm_ocean_park.json"
SYNTHETIC_HZ_PATH = FIXTURE_DIR / "synthetic_hz_l29.geojson"


class TestPublishedLocal(unittest.TestCase):
    def test_ocean_park_source_document_validates_and_has_no_coordinates(self) -> None:
        doc = load_source_document(OCEAN_PARK_DOC_PATH)
        self.assertEqual(doc["docId"], "wadnr-brochure-oceanpark-2014")
        self.assertEqual(doc["state"], "WA")
        self.assertEqual(
            doc["pdfSha256"],
            "2fb3ad967e3fd1b283eb631b942a718e804ff5dfe2a8de4a6248260ee3bcf00b",
        )
        self.assertEqual(doc["attributionKey"], "published-local.attribution.wadnr-oceanpark-2014")
        self.assertEqual(len(doc["entries"]), 4)

        by_id = {e["sourceId"]: e for e in doc["entries"]}
        self.assertEqual(
            set(by_id.keys()),
            {
                "wadnr-brochure-oceanpark-2014-surfside-inn-golf",
                "wadnr-brochure-oceanpark-2014-douglas-dr",
                "wadnr-brochure-oceanpark-2014-oysterville-stackpole",
                "wadnr-brochure-oceanpark-2014-u-st-bay-ave",
            },
        )
        self.assertEqual(
            by_id["wadnr-brochure-oceanpark-2014-surfside-inn-golf"]["brochureLabel"],
            "Surfside Inn and Golf Course parking areas",
        )
        self.assertEqual(
            by_id["wadnr-brochure-oceanpark-2014-douglas-dr"]["brochureLabel"],
            "Douglas Drive along both sides of the street",
        )
        self.assertEqual(
            by_id["wadnr-brochure-oceanpark-2014-oysterville-stackpole"]["brochureLabel"],
            "the intersection of Oysterville and Stackpole Roads",
        )
        self.assertEqual(
            by_id["wadnr-brochure-oceanpark-2014-u-st-bay-ave"]["brochureLabel"],
            "U Street south of Bay Avenue along both sides of the street",
        )
        for entry in doc["entries"]:
            self.assertFalse(entry["lawyerCleared"])
            self.assertIsNone(entry["score"])
            self.assertEqual(entry["brochurePage"], 1)
            self.assertEqual(entry["verificationStatus"], "owner-confirmed-current")
            self.assertEqual(entry["confirmedBy"], "Sean McClain")
            self.assertEqual(entry["confirmedAt"], "2026-12-05T14:47-08:00")
            self.assertFalse(entry["checkedAgainstBrochureMap"]["value"])

    def test_source_validator_rejects_coordinates_bad_sha_duplicates_unknown_method_and_bad_score(self) -> None:
        base = json.loads(OCEAN_PARK_DOC_PATH.read_text(encoding="utf-8"))

        # Coordinates / lat / lon rejected anywhere in document
        for bad_field in ("coordinates", "lat", "lon", "lng", "bounds", "bbox"):
            mut = copy.deepcopy(base)
            mut["entries"][0][bad_field] = [0.0, 0.0] if bad_field in ("coordinates", "bounds", "bbox") else 46.5
            with self.assertRaises(SourceDocumentError):
                validate_source_document(mut)

        # Nested coordinate inside searchBounds rejected
        mut_sb = copy.deepcopy(base)
        mut_sb["searchBounds"]["lat"] = 46.5
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_sb)

        # Bad pdfSha256 rejected
        mut_sha = copy.deepcopy(base)
        mut_sha["pdfSha256"] = "not-a-sha256"
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_sha)

        # Duplicate sourceId rejected
        mut_dup = copy.deepcopy(base)
        mut_dup["entries"][1]["sourceId"] = mut_dup["entries"][0]["sourceId"]
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_dup)

        # Unknown geocodeMethod rejected
        mut_method = copy.deepcopy(base)
        mut_method["entries"][0]["geocodeMethod"] = "manual-pin"
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_method)

        # Missing required top-level field rejected
        mut_missing = copy.deepcopy(base)
        del mut_missing["attributionKey"]
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_missing)

        # Prose attributionKey rejected (must be placeholder key)
        mut_prose = copy.deepcopy(base)
        mut_prose["attributionKey"] = "Washington DNR Ocean Park Brochure"
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_prose)

        # Invalid score rejected; valid PointScore accepted
        mut_bad_score = copy.deepcopy(base)
        mut_bad_score["entries"][0]["score"] = {"rubricId": "r1", "value": 50}
        with self.assertRaises(SourceDocumentError):
            validate_source_document(mut_bad_score)

        mut_good_score = copy.deepcopy(base)
        mut_good_score["entries"][0]["score"] = {
            "rubricId": "evacup-evac-point",
            "rubricVersion": "0.1",
            "value": 42.5,
            "components": {"E": 2, "S": 3},
        }
        validated = validate_source_document(mut_good_score)
        self.assertEqual(validated["entries"][0]["score"]["value"], 42.5)

    def test_public_distribution_gate_exits_nonzero_and_writes_nothing_while_local_and_preview_succeed(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"synthetic-pbf-bytes")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"synthetic-dem-bytes")

            # Public build via runner raises DistributionGateError before writing anything
            out_public = root / "out-public"
            with self.assertRaises(DistributionGateError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_public,
                    distribution="public",
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_public.exists())

            # Public build via CLI main() exits non-zero and writes nothing
            out_public_cli = root / "out-public-cli"
            err_buf = io.StringIO()
            out_buf = io.StringIO()
            with redirect_stderr(err_buf), redirect_stdout(out_buf):
                rc = cli_main(
                    [
                        "published-local",
                        "--doc",
                        str(OCEAN_PARK_DOC_PATH),
                        "--pbf",
                        str(fake_pbf),
                        "--hz",
                        str(SYNTHETIC_HZ_PATH),
                        "--dem",
                        str(fake_dem),
                        "--out",
                        str(out_public_cli),
                        "--distribution",
                        "public",
                    ]
                )
            self.assertNotEqual(rc, 0)
            self.assertIn("lawyerCleared=false", err_buf.getvalue())
            self.assertFalse(out_public_cli.exists())

            # local and preview succeed and write all 4 artifacts
            for dist in ("local", "preview"):
                out_dir = root / f"out-{dist}"
                summary = run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_dir,
                    distribution=dist,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
                self.assertEqual(summary["summary"]["geocodedCount"], 4)
                self.assertEqual(summary["summary"]["notGeocodedCount"], 0)
                for fname in (
                    "published-local-points.geojson",
                    "candidate-review.json",
                    "candidate-review.md",
                    "sources.json",
                ):
                    self.assertTrue((out_dir / fname).is_file(), f"Missing {fname}")

                fc = json.loads((out_dir / "published-local-points.geojson").read_text(encoding="utf-8"))
                self.assertEqual(len(fc["features"]), 4)
                for feat in fc["features"]:
                    props = feat["properties"]
                    self.assertEqual(props["kind"], "published-local-assembly-area")
                    self.assertEqual(props["tier"], 2)
                    self.assertEqual(props["attributionKey"], "published-local.attribution.wadnr-oceanpark-2014")
                    self.assertFalse(props["lawyerCleared"])
                    self.assertTrue(props["proposal"])
                    self.assertIsNone(props["score"])

    def test_pins_verification_blocks_mismatch_before_output(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf-content-v1")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem-content-v1")

            pbf_sha, _ = sha256_file(fake_pbf)
            hz_sha, _ = sha256_file(SYNTHETIC_HZ_PATH)
            dem_sha, _ = sha256_file(fake_dem)

            # Good pins pass
            good_pins = root / "good-pins.json"
            good_pins.write_text(
                json.dumps({"pbf": pbf_sha, "hz": hz_sha, "dem": dem_sha}),
                encoding="utf-8",
            )
            out_ok = root / "out-ok"
            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_ok,
                distribution="local",
                pins_path=good_pins,
                osm_dataset_override=ds,
                dem_override=dem,
            )
            sources = json.loads((out_ok / "sources.json").read_text(encoding="utf-8"))
            self.assertTrue(sources["pinsVerified"])
            self.assertEqual(sources["inputs"]["pbf"]["sha256"], pbf_sha)
            self.assertEqual(sources["inputs"]["hz"]["sha256"], hz_sha)
            self.assertEqual(sources["inputs"]["dem"]["sha256"], dem_sha)

            # Bad pbf pin fails before writing anything
            bad_pins = root / "bad-pins.json"
            bad_pins.write_text(
                json.dumps({"pbf": "0" * 64, "hz": hz_sha, "dem": dem_sha}),
                encoding="utf-8",
            )
            out_bad = root / "out-bad"
            with self.assertRaises(PinMismatchError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_bad,
                    distribution="local",
                    pins_path=bad_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_bad.exists())

    def test_determinism_two_runs_and_shuffled_elements_produce_identical_bytes(self) -> None:
        raw_osm = json.loads(SYNTHETIC_OSM_PATH.read_text(encoding="utf-8"))
        ds1 = load_osm_fixture_json(raw_osm)

        rng = random.Random(20261206)
        shuffled_osm = {
            "nodes": list(raw_osm["nodes"]),
            "ways": list(raw_osm["ways"]),
            "relations": list(raw_osm["relations"]),
        }
        rng.shuffle(shuffled_osm["nodes"])
        rng.shuffle(shuffled_osm["ways"])
        ds2 = load_osm_fixture_json(shuffled_osm)

        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf-bytes")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem-bytes")

            out_a = root / "run-a"
            out_b = root / "run-b"
            out_shuf = root / "run-shuf"

            for out_dir, dataset in ((out_a, ds1), (out_b, ds1), (out_shuf, ds2)):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_dir,
                    distribution="local",
                    osm_dataset_override=dataset,
                    dem_override=dem,
                )

            for fname in (
                "published-local-points.geojson",
                "candidate-review.json",
                "candidate-review.md",
                "sources.json",
            ):
                b_a = (out_a / fname).read_bytes()
                b_b = (out_b / fname).read_bytes()
                b_s = (out_shuf / fname).read_bytes()
                self.assertEqual(b_a, b_b, f"Two identical runs differed for {fname}")
                self.assertEqual(b_a, b_s, f"Shuffled OSM element order differed for {fname}")

    def test_wording_scan_outputs_params_source_and_new_docs(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 12.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")
            out_dir = root / "out"
            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                osm_dataset_override=ds,
                dem_override=dem,
            )

            for fname in (
                "published-local-points.geojson",
                "candidate-review.json",
                "candidate-review.md",
                "sources.json",
            ):
                assert_clean_wording((out_dir / fname).read_text(encoding="utf-8"), context=fname)

        assert_clean_wording(
            DEFAULT_CANDIDATE_CHECKS_PATH.read_text(encoding="utf-8"),
            context="candidate-checks.v1.json",
        )
        assert_clean_wording(
            OCEAN_PARK_DOC_PATH.read_text(encoding="utf-8"),
            context="wadnr-brochure-oceanpark-2014.json",
        )

        pub_doc = REPO_ROOT / "docs" / "PUBLISHED-LOCAL-POINTS.md"
        self.assertTrue(pub_doc.is_file(), "docs/PUBLISHED-LOCAL-POINTS.md must exist")
        assert_clean_wording(pub_doc.read_text(encoding="utf-8"), context="docs/PUBLISHED-LOCAL-POINTS.md")

        prep_doc = REPO_ROOT / "docs" / "PREP-SCRIPTS.md"
        self.assertTrue(prep_doc.is_file(), "docs/PREP-SCRIPTS.md must exist")
        text = prep_doc.read_text(encoding="utf-8")
        marker = "## Published Local Assembly Areas (A3)"
        self.assertIn(marker, text, "docs/PREP-SCRIPTS.md must include the appended A3 section")
        appended = text[text.index(marker) :]
        assert_clean_wording(appended, context="docs/PREP-SCRIPTS.md (A3 section)")

    def test_failed_geocode_entry_goes_to_audit_only_not_geojson(self) -> None:
        raw_osm = json.loads(SYNTHETIC_OSM_PATH.read_text(encoding="utf-8"))
        # Remove Surfside parking lots so Surfside fails geocoding (no fallback to golf course!)
        raw_osm["ways"] = [w for w in raw_osm["ways"] if w["tags"].get("amenity") != "parking"]
        ds_partial = load_osm_fixture_json(raw_osm)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")
            out_dir = root / "out-partial"

            summary = run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                osm_dataset_override=ds_partial,
                dem_override=dem,
            )
            self.assertEqual(summary["summary"]["geocodedCount"], 3)
            self.assertEqual(summary["summary"]["notGeocodedCount"], 1)

            fc = json.loads((out_dir / "published-local-points.geojson").read_text(encoding="utf-8"))
            self.assertEqual(len(fc["features"]), 3)
            self.assertNotIn(
                "wadnr-brochure-oceanpark-2014-surfside-inn-golf",
                {f["id"] for f in fc["features"]},
            )

            review = json.loads((out_dir / "candidate-review.json").read_text(encoding="utf-8"))
            surf = next(
                e for e in review["entries"] if e["sourceId"] == "wadnr-brochure-oceanpark-2014-surfside-inn-golf"
            )
            self.assertFalse(surf["geocoded"])
            self.assertEqual(surf["candidateReview"]["verdict"], "reject")
            self.assertIn("parking", surf["geocodeError"].lower())

            md = (out_dir / "candidate-review.md").read_text(encoding="utf-8")
            self.assertIn("## Not-Geocoded Entries", md)
            self.assertIn("wadnr-brochure-oceanpark-2014-surfside-inn-golf", md)

    def test_real_data_ocean_park(self) -> None:
        cfg_env = os.environ.get(ENV_REAL_PUBLISHED_LOCAL_CONFIG)
        if not cfg_env:
            self.skipTest(
                f"Real-data Ocean Park test skipped when {ENV_REAL_PUBLISHED_LOCAL_CONFIG} is unset"
            )
        cfg_path = Path(cfg_env)
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

        doc_path = Path(cfg.get("doc", OCEAN_PARK_DOC_PATH))
        pbf_path = Path(cfg["pbf"])
        hz_path = Path(cfg["hz"])
        hz_l28_path = Path(cfg["hzL28"]) if cfg.get("hzL28") else None
        dem_path = Path(cfg["dem"])
        pins_path = Path(cfg["pins"]) if cfg.get("pins") else None

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "ocean-park-real"
            summary = run_published_local_cli(
                doc_path=doc_path,
                pbf_path=pbf_path,
                hz_path=hz_path,
                hz_l28_path=hz_l28_path,
                dem_path=dem_path,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
            )
            self.assertEqual(summary["summary"]["totalEntries"], 4)

            review = json.loads((out_dir / "candidate-review.json").read_text(encoding="utf-8"))
            entry_ids = {e["sourceId"] for e in review["entries"]}
            self.assertEqual(
                entry_ids,
                {
                    "wadnr-brochure-oceanpark-2014-surfside-inn-golf",
                    "wadnr-brochure-oceanpark-2014-douglas-dr",
                    "wadnr-brochure-oceanpark-2014-oysterville-stackpole",
                    "wadnr-brochure-oceanpark-2014-u-st-bay-ave",
                },
            )

            expected_methods = {
                "wadnr-brochure-oceanpark-2014-surfside-inn-golf": "osm-feature-centroid",
                "wadnr-brochure-oceanpark-2014-douglas-dr": "osm-way-extent",
                "wadnr-brochure-oceanpark-2014-oysterville-stackpole": "osm-intersection",
                "wadnr-brochure-oceanpark-2014-u-st-bay-ave": "osm-way-extent",
            }
            for entry in review["entries"]:
                self.assertEqual(entry["geocodeMethod"], expected_methods[entry["sourceId"]])
                self.assertFalse(entry["lawyerCleared"])

            fc = json.loads((out_dir / "published-local-points.geojson").read_text(encoding="utf-8"))
            features_by_id = {f["id"]: f for f in fc["features"]}
            surfside = features_by_id.get("wadnr-brochure-oceanpark-2014-surfside-inn-golf")
            self.assertIsNotNone(surfside, "Surfside parking entry must geocode from amenity=parking")
            props = surfside["properties"]
            self.assertEqual(props["geocodeMethod"], "osm-feature-centroid")
            self.assertEqual(props["extent"]["type"], "MultiPolygon")
            self.assertGreaterEqual(len(props["extent"]["coordinates"]), 1)
            # Verify routing point is snapped to an access way or lies inside a matched parking lot polygon
            # (never the golf course centroid!)
            pt = surfside["geometry"]["coordinates"]
            in_lot = any(
                point_in_polygon_lonlat(
                    pt[0],
                    pt[1],
                    [[(c[0], c[1]) for c in ring] for ring in poly],
                )
                for poly in props["extent"]["coordinates"]
            )
            snapped_ids = props["candidateReview"]["checks"]["walkAccess"]["snappedWayIds"]
            self.assertTrue(
                in_lot or bool(snapped_ids),
                "Surfside point must lie on a matched amenity=parking feature or its snapped access road",
            )


if __name__ == "__main__":
    unittest.main()
