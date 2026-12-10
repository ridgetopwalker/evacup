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
    extract_relation_polygons,
    load_osm_elements,
    load_osm_fixture_json,
    point_in_polygon_lonlat,
    polygon_area_and_centroid_lonlat,
    resolve_search_bounds,
)
from evacup_prep.published_local import (
    OSM_ATTRIBUTION,
    OSM_COPYRIGHT_URL,
    OSM_LICENSE,
    SOURCE_PROFILES_BY_STATE,
    DistributionGateError,
    HazardDataError,
    PinMismatchError,
    SourceDocumentError,
    assert_clean_wording,
    execute_published_local_pipeline,
    load_source_document,
    run_published_local_cli,
    validate_source_document,
    write_published_local_outputs,
)
from evacup_prep.settings import ENV_REAL_PUBLISHED_LOCAL_CONFIG

REPO_ROOT = Path(__file__).resolve().parents[4]
OCEAN_PARK_DOC_PATH = (
    REPO_ROOT / "pack-inputs" / "published-local-points" / "wa" / "wadnr-brochure-oceanpark-2014.json"
)
FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "published_local"
SYNTHETIC_OSM_PATH = FIXTURE_DIR / "synthetic_osm_ocean_park.json"
SYNTHETIC_HZ_PATH = FIXTURE_DIR / "synthetic_hz_l29.geojson"


def _write_pins_file(
    pins_path: Path,
    *,
    pbf: Path,
    hz: Path,
    dem: Path,
    doc: Path,
    hz_l28: Path | None = None,
    pbf_extra: dict[str, object] | None = None,
) -> dict[str, object]:
    pbf_sha, pbf_bytes = sha256_file(pbf)
    hz_sha, hz_bytes = sha256_file(hz)
    dem_sha, dem_bytes = sha256_file(dem)
    doc_sha, doc_bytes = sha256_file(doc)
    pbf_pin: dict[str, object] = {"sha256": pbf_sha, "bytes": pbf_bytes}
    if pbf_extra:
        pbf_pin.update(pbf_extra)
    payload: dict[str, object] = {
        "pbf": pbf_pin,
        "hz": {"sha256": hz_sha, "bytes": hz_bytes},
        "dem": {"sha256": dem_sha, "bytes": dem_bytes},
        "doc": {"sha256": doc_sha, "bytes": doc_bytes},
    }
    if hz_l28 is not None:
        l28_sha, l28_bytes = sha256_file(hz_l28)
        payload["hzL28"] = {"sha256": l28_sha, "bytes": l28_bytes}
    pins_path.write_text(json.dumps(payload), encoding="utf-8")
    return payload


class TestPublishedLocal(unittest.TestCase):
    def _assert_surfside_on_matched_parking(
        self,
        surfside_feature: dict[str, object],
        surfside_audit: dict[str, object],
        osm_dataset: OsmDataset,
    ) -> None:
        """Assert Surfside geocoded onto a matched amenity=parking feature, never the golf course centroid."""
        props = surfside_feature["properties"]
        assert isinstance(props, dict)
        self.assertEqual(props["geocodeMethod"], "osm-feature-centroid")
        extent = props["extent"]
        self.assertEqual(extent["type"], "MultiPolygon")
        self.assertGreaterEqual(len(extent["coordinates"]), 1)

        geocode_meta = surfside_audit["geocode"]
        assert isinstance(geocode_meta, dict)
        selected_id = geocode_meta.get("selectedParkingId")
        self.assertIsInstance(selected_id, str)
        assert isinstance(selected_id, str)
        self.assertTrue(selected_id, "selectedParkingId must be recorded")

        anchor_ids = {a["id"] for a in props.get("matchedAnchors", ())}
        self.assertNotIn(
            selected_id,
            anchor_ids,
            f"selectedParkingId {selected_id!r} must not be a golf-course/inn anchor feature",
        )

        # Verify in OSM dataset that selectedParkingId is genuinely tagged amenity=parking
        if selected_id.startswith("w"):
            wid = int(selected_id[1:])
            self.assertIn(wid, osm_dataset.ways, f"Selected parking way {selected_id} missing from OSM")
            self.assertEqual(
                osm_dataset.ways[wid].tags.get("amenity"),
                "parking",
                f"Selected feature {selected_id} must be tagged amenity=parking",
            )
        elif selected_id.startswith("r"):
            rid = int(selected_id[1:])
            self.assertIn(rid, osm_dataset.relations, f"Selected parking relation {selected_id} missing from OSM")
            self.assertEqual(
                osm_dataset.relations[rid].tags.get("amenity"),
                "parking",
                f"Selected feature {selected_id} must be tagged amenity=parking",
            )
        else:
            self.fail(f"Unexpected selectedParkingId format: {selected_id!r}")

        # Routing point MUST lie on (inside or on boundary of) a matched amenity=parking polygon
        # — no `or bool(snapped_ids)` loophole!
        pt = surfside_feature["geometry"]["coordinates"]
        in_lot = any(
            point_in_polygon_lonlat(
                pt[0],
                pt[1],
                [[(c[0], c[1]) for c in ring] for ring in poly],
            )
            for poly in extent["coordinates"]
        )
        self.assertTrue(
            in_lot,
            f"Surfside point {pt} must lie on a matched amenity=parking feature polygon",
        )

        # Verify the point does not sit at any golf-course anchor's centroid
        for anchor in props.get("matchedAnchors", ()):
            aid = anchor["id"]
            anchor_polys = []
            if aid.startswith("w") and int(aid[1:]) in osm_dataset.ways:
                way = osm_dataset.ways[int(aid[1:])]
                if way.tags.get("leisure") == "golf_course" and len(way.node_ids) >= 4:
                    coords = [
                        (osm_dataset.nodes[nid].lon, osm_dataset.nodes[nid].lat)
                        for nid in way.node_ids
                        if nid in osm_dataset.nodes
                    ]
                    if len(coords) >= 4:
                        anchor_polys = [[coords]]
            elif aid.startswith("r") and int(aid[1:]) in osm_dataset.relations:
                rel = osm_dataset.relations[int(aid[1:])]
                if rel.tags.get("leisure") == "golf_course":
                    anchor_polys = extract_relation_polygons(rel, osm_dataset)
            for poly in anchor_polys:
                _, (gx, gy) = polygon_area_and_centroid_lonlat(poly)
                self.assertFalse(
                    abs(pt[0] - gx) < 1e-6 and abs(pt[1] - gy) < 1e-6,
                    f"Surfside point {pt} must not equal golf course centroid {[gx, gy]}",
                )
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

            # local and preview succeed (with required pins) and write all 4 artifacts
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path,
                pbf=fake_pbf,
                hz=SYNTHETIC_HZ_PATH,
                dem=fake_dem,
                doc=OCEAN_PARK_DOC_PATH,
            )
            for dist in ("local", "preview"):
                out_dir = root / f"out-{dist}"
                summary = run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_dir,
                    distribution=dist,
                    pins_path=pins_path,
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

            pbf_sha, pbf_bytes = sha256_file(fake_pbf)
            hz_sha, hz_bytes = sha256_file(SYNTHETIC_HZ_PATH)
            dem_sha, dem_bytes = sha256_file(fake_dem)
            doc_sha, doc_bytes = sha256_file(OCEAN_PARK_DOC_PATH)

            # Good pins pass
            good_pins = root / "good-pins.json"
            good_pins.write_text(
                json.dumps(
                    {
                        "pbf": {"sha256": pbf_sha, "bytes": pbf_bytes},
                        "hz": {"sha256": hz_sha, "bytes": hz_bytes},
                        "dem": {"sha256": dem_sha, "bytes": dem_bytes},
                        "doc": {"sha256": doc_sha, "bytes": doc_bytes},
                    }
                ),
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
            self.assertEqual(sources["inputs"]["doc"]["sha256"], doc_sha)

            # Bad pbf pin fails before writing anything
            bad_pins = root / "bad-pins.json"
            bad_pins.write_text(
                json.dumps({"pbf": "0" * 64, "hz": hz_sha, "dem": dem_sha, "doc": doc_sha}),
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

    def test_pins_required_for_production_run_and_all_inputs(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf-content-v1")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem-content-v1")
            fake_l28 = root / "synthetic-l28.geojson"
            fake_l28.write_text(SYNTHETIC_HZ_PATH.read_text(encoding="utf-8"), encoding="utf-8")

            # 1. Running CLI without --pins -> non-zero exit, nothing written
            out_no_pins_cli = root / "out-no-pins-cli"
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
                        str(out_no_pins_cli),
                        "--distribution",
                        "local",
                    ]
                )
            self.assertNotEqual(rc, 0)
            self.assertIn("--pins", err_buf.getvalue())
            self.assertFalse(out_no_pins_cli.exists())

            # 2. Direct runner call without pins_path -> PinMismatchError, nothing written
            out_no_pins = root / "out-no-pins"
            with self.assertRaises(PinMismatchError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_no_pins,
                    distribution="local",
                    pins_path=None,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_no_pins.exists())

            pbf_sha, pbf_bytes = sha256_file(fake_pbf)
            hz_sha, hz_bytes = sha256_file(SYNTHETIC_HZ_PATH)
            dem_sha, dem_bytes = sha256_file(fake_dem)
            doc_sha, doc_bytes = sha256_file(OCEAN_PARK_DOC_PATH)
            l28_sha, l28_bytes = sha256_file(fake_l28)

            # 3. Missing doc pin -> PinMismatchError before output
            missing_doc_pins = root / "missing-doc-pins.json"
            missing_doc_pins.write_text(
                json.dumps({"pbf": pbf_sha, "hz": hz_sha, "dem": dem_sha}),
                encoding="utf-8",
            )
            out_missing_doc = root / "out-missing-doc"
            with self.assertRaises(PinMismatchError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_missing_doc,
                    distribution="local",
                    pins_path=missing_doc_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_missing_doc.exists())

            # 4. --hz-l28 provided without hzL28 pin -> PinMismatchError before output
            missing_l28_pins = root / "missing-l28-pins.json"
            missing_l28_pins.write_text(
                json.dumps({"pbf": pbf_sha, "hz": hz_sha, "dem": dem_sha, "doc": doc_sha}),
                encoding="utf-8",
            )
            out_missing_l28 = root / "out-missing-l28"
            with self.assertRaises(PinMismatchError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    hz_l28_path=fake_l28,
                    dem_path=fake_dem,
                    out_dir=out_missing_l28,
                    distribution="local",
                    pins_path=missing_l28_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_missing_l28.exists())

            # 5. Wrong byte length -> PinMismatchError before output
            bad_bytes_pins = root / "bad-bytes-pins.json"
            bad_bytes_pins.write_text(
                json.dumps(
                    {
                        "pbf": {"sha256": pbf_sha, "bytes": pbf_bytes + 1},
                        "hz": {"sha256": hz_sha, "bytes": hz_bytes},
                        "dem": {"sha256": dem_sha, "bytes": dem_bytes},
                        "doc": {"sha256": doc_sha, "bytes": doc_bytes},
                    }
                ),
                encoding="utf-8",
            )
            out_bad_bytes = root / "out-bad-bytes"
            with self.assertRaises(PinMismatchError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=SYNTHETIC_HZ_PATH,
                    dem_path=fake_dem,
                    out_dir=out_bad_bytes,
                    distribution="local",
                    pins_path=bad_bytes_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_bad_bytes.exists())

            # 6. Complete pins including hzL28 -> succeeds and marks every input pinVerified=True
            full_pins = root / "full-pins.json"
            full_pins.write_text(
                json.dumps(
                    {
                        "pbf": {"sha256": pbf_sha, "bytes": pbf_bytes},
                        "hz": {"sha256": hz_sha, "bytes": hz_bytes},
                        "hzL28": {"sha256": l28_sha, "bytes": l28_bytes},
                        "dem": {"sha256": dem_sha, "bytes": dem_bytes},
                        "doc": {"sha256": doc_sha, "bytes": doc_bytes},
                    }
                ),
                encoding="utf-8",
            )
            out_full = root / "out-full"
            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                hz_l28_path=fake_l28,
                dem_path=fake_dem,
                out_dir=out_full,
                distribution="local",
                pins_path=full_pins,
                osm_dataset_override=ds,
                dem_override=dem,
            )
            sources = json.loads((out_full / "sources.json").read_text(encoding="utf-8"))
            self.assertTrue(sources["pinsVerified"])
            for k in ("pbf", "hz", "hzL28", "dem", "doc"):
                self.assertTrue(sources["inputs"][k]["pinVerified"], f"Expected pinVerified for {k}")

    def test_empty_or_unreadable_hazard_input_fails_closed(self) -> None:
        doc = load_source_document(OCEAN_PARK_DOC_PATH)
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)
        resolved = resolve_search_bounds(ds, doc["searchBounds"])

        # 1. In-memory pipeline with empty Hz polygons must fail closed:
        #    - GeoJSON feature properties MUST omit insideModeledHazard (never False!)
        #    - candidate-review.json has insideModeledHazard=None, status="unknown", verdict="doubtful"
        #    - candidate-review.md prints "UNKNOWN", never "OUTSIDE"
        features, review_doc, markdown = execute_published_local_pipeline(
            doc,
            osm_dataset=ds,
            resolved_bounds=resolved,
            hz_l29_polygons=[],
            dem=dem,
            distribution="local",
        )
        self.assertEqual(len(features), 4)
        for feat in features:
            props = feat["properties"]
            self.assertNotIn("insideModeledHazard", props)
            oh = props["candidateReview"]["checks"]["outsideHazard"]
            self.assertIsNone(oh["insideModeledHazard"])
            self.assertEqual(oh["status"], "unknown")
            self.assertEqual(props["candidateReview"]["verdict"], "doubtful")
            self.assertNotEqual(props["candidateReview"]["verdict"], "accept")
        for entry in review_doc["entries"]:
            self.assertIsNone(entry["insideModeledHazard"])
        self.assertIn("UNKNOWN", markdown)
        self.assertNotIn("OUTSIDE", markdown)

        # 2. Production runner/CLI with empty or unreadable --hz fails before writing any output
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")

            empty_hz = root / "empty-hz.geojson"
            empty_hz.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")
            empty_pins = root / "empty-pins.json"
            _write_pins_file(
                empty_pins, pbf=fake_pbf, hz=empty_hz, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )

            out_empty = root / "out-empty"
            with self.assertRaises(HazardDataError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=empty_hz,
                    dem_path=fake_dem,
                    out_dir=out_empty,
                    distribution="local",
                    pins_path=empty_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_empty.exists())

            # Unreadable / corrupt JSON as --hz via CLI -> non-zero exit, writes nothing
            bad_hz = root / "bad-hz.geojson"
            bad_hz.write_text("{not-valid-json", encoding="utf-8")
            bad_pins = root / "bad-pins.json"
            _write_pins_file(
                bad_pins, pbf=fake_pbf, hz=bad_hz, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_bad_cli = root / "out-bad-hz-cli"
            err_buf = io.StringIO()
            with redirect_stderr(err_buf):
                rc = cli_main(
                    [
                        "published-local",
                        "--doc",
                        str(OCEAN_PARK_DOC_PATH),
                        "--pbf",
                        str(fake_pbf),
                        "--hz",
                        str(bad_hz),
                        "--dem",
                        str(fake_dem),
                        "--out",
                        str(out_bad_cli),
                        "--distribution",
                        "local",
                        "--pins",
                        str(bad_pins),
                    ]
                )
            self.assertNotEqual(rc, 0)
            self.assertIn("hazard", err_buf.getvalue().lower())
            self.assertFalse(out_bad_cli.exists())

    def test_projected_crs_and_non_overlapping_hazard_geojson_fail_closed(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 20.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")

            # 1. Projected coordinates (WA State Plane feet) without crs member
            projected_hz = root / "projected-hz.geojson"
            projected_hz.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {},
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [
                                        [
                                            [720000.0, 550000.0],
                                            [730000.0, 550000.0],
                                            [730000.0, 560000.0],
                                            [720000.0, 560000.0],
                                            [720000.0, 550000.0],
                                        ]
                                    ],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            proj_pins = root / "proj-pins.json"
            _write_pins_file(
                proj_pins, pbf=fake_pbf, hz=projected_hz, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_proj = root / "out-proj"
            with self.assertRaises(HazardDataError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=projected_hz,
                    dem_path=fake_dem,
                    out_dir=out_proj,
                    distribution="local",
                    pins_path=proj_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_proj.exists())

            # 2. Non-WGS84 crs member even when coordinate values happen to fall within [-180, 180]/[-90, 90]
            bad_crs_hz = root / "bad-crs-hz.geojson"
            bad_crs_hz.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "crs": {
                            "type": "name",
                            "properties": {"name": "urn:ogc:def:crs:EPSG::2927"},
                        },
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {},
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [
                                        [
                                            [-124.06, 46.48],
                                            [-124.04, 46.48],
                                            [-124.04, 46.50],
                                            [-124.06, 46.50],
                                            [-124.06, 46.48],
                                        ]
                                    ],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            bad_crs_pins = root / "bad-crs-pins.json"
            _write_pins_file(
                bad_crs_pins, pbf=fake_pbf, hz=bad_crs_hz, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_bad_crs = root / "out-bad-crs"
            with self.assertRaises(HazardDataError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=bad_crs_hz,
                    dem_path=fake_dem,
                    out_dir=out_bad_crs,
                    distribution="local",
                    pins_path=bad_crs_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_bad_crs.exists())

            # 3. Valid WGS84 hazard polygons from a different county that do not intersect resolved search bounds
            disjoint_hz = root / "disjoint-hz.geojson"
            disjoint_hz.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {},
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [
                                        [
                                            [-122.5, 47.5],
                                            [-122.4, 47.5],
                                            [-122.4, 47.6],
                                            [-122.5, 47.6],
                                            [-122.5, 47.5],
                                        ]
                                    ],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            disjoint_pins = root / "disjoint-pins.json"
            _write_pins_file(
                disjoint_pins, pbf=fake_pbf, hz=disjoint_hz, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_disjoint = root / "out-disjoint"
            with self.assertRaises(HazardDataError):
                run_published_local_cli(
                    doc_path=OCEAN_PARK_DOC_PATH,
                    pbf_path=fake_pbf,
                    hz_path=disjoint_hz,
                    dem_path=fake_dem,
                    out_dir=out_disjoint,
                    distribution="local",
                    pins_path=disjoint_pins,
                    osm_dataset_override=ds,
                    dem_override=dem,
                )
            self.assertFalse(out_disjoint.exists())

    def test_osm_licence_and_provenance_recorded_in_sources_and_markdown(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "washington-latest.osm.pbf"
            fake_pbf.write_bytes(b"pinned-geofabrik-pbf-fixture")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem-bytes")

            pbf_sha, pbf_bytes = sha256_file(fake_pbf)
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path,
                pbf=fake_pbf,
                hz=SYNTHETIC_HZ_PATH,
                dem=fake_dem,
                doc=OCEAN_PARK_DOC_PATH,
                pbf_extra={
                    "source": "https://download.geofabrik.de/north-america/us/washington-latest.osm.pbf",
                    "extractTimestamp": "2026-12-05T21:21:42Z",
                },
            )
            out_dir = root / "out-prov"
            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
                osm_dataset_override=ds,
                dem_override=dem,
            )

            sources = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(sources["attributionKey"], "published-local.attribution.wadnr-oceanpark-2014")
            self.assertEqual(
                sources["osm"],
                {
                    "attribution": OSM_ATTRIBUTION,
                    "bytes": pbf_bytes,
                    "extractSource": "https://download.geofabrik.de/north-america/us/washington-latest.osm.pbf",
                    "extractTimestamp": "2026-12-05T21:21:42Z",
                    "fileName": "washington-latest.osm.pbf",
                    "license": OSM_LICENSE,
                    "licenseUrl": OSM_COPYRIGHT_URL,
                    "sha256": pbf_sha,
                },
            )
            self.assertEqual(sources["osm"]["attribution"], "© OpenStreetMap contributors")
            self.assertEqual(sources["osm"]["license"], "ODbL 1.0")
            self.assertEqual(sources["osm"]["licenseUrl"], "https://www.openstreetmap.org/copyright")

            review = json.loads((out_dir / "candidate-review.json").read_text(encoding="utf-8"))
            self.assertEqual(review["osmProvenance"], sources["osm"])

            md = (out_dir / "candidate-review.md").read_text(encoding="utf-8")
            self.assertIn("© OpenStreetMap contributors", md)
            self.assertIn("ODbL 1.0", md)
            self.assertIn("https://www.openstreetmap.org/copyright", md)
            self.assertIn("https://download.geofabrik.de/north-america/us/washington-latest.osm.pbf", md)
            self.assertIn("2026-12-05T21:21:42Z", md)
            self.assertIn(pbf_sha, md)
            assert_clean_wording(md, context="candidate-review.md")

    def test_surfside_parking_assertion_catches_golf_course_centroid_even_when_snapped(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path, pbf=fake_pbf, hz=SYNTHETIC_HZ_PATH, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_dir = root / "out"
            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
                osm_dataset_override=ds,
                dem_override=dem,
            )
            fc = json.loads((out_dir / "published-local-points.geojson").read_text(encoding="utf-8"))
            review = json.loads((out_dir / "candidate-review.json").read_text(encoding="utf-8"))
            surfside_feat = next(
                f for f in fc["features"] if f["id"] == "wadnr-brochure-oceanpark-2014-surfside-inn-golf"
            )
            surfside_audit = next(
                e for e in review["entries"] if e["sourceId"] == "wadnr-brochure-oceanpark-2014-surfside-inn-golf"
            )

            # 1. Valid geocoded Surfside point passes the strict assertion
            self._assert_surfside_on_matched_parking(surfside_feat, surfside_audit, ds)

            # 2. Point landing on the golf-course centre (-10.003, 0.01) MUST FAIL even though
            #    snappedWayIds is non-empty! (This is the exact failure mode Finding 4 targets.)
            bad_golf_feat = copy.deepcopy(surfside_feat)
            bad_golf_feat["geometry"]["coordinates"] = [-10.003, 0.01]
            self.assertTrue(
                bool(bad_golf_feat["properties"]["candidateReview"]["checks"]["walkAccess"]["snappedWayIds"])
            )
            with self.assertRaises(AssertionError):
                self._assert_surfside_on_matched_parking(bad_golf_feat, surfside_audit, ds)

            # 3. Point claiming the golf course way w4001 as selectedParkingId MUST FAIL
            bad_anchor_audit = copy.deepcopy(surfside_audit)
            bad_anchor_audit["geocode"]["selectedParkingId"] = "w4001"
            with self.assertRaises(AssertionError):
                self._assert_surfside_on_matched_parking(surfside_feat, bad_anchor_audit, ds)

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
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path, pbf=fake_pbf, hz=SYNTHETIC_HZ_PATH, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )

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
                    pins_path=pins_path,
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
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path, pbf=fake_pbf, hz=SYNTHETIC_HZ_PATH, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_dir = root / "out"
            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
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
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path, pbf=fake_pbf, hz=SYNTHETIC_HZ_PATH, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_dir = root / "out-partial"

            summary = run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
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
            surfside_audit = next(
                e for e in review["entries"] if e["sourceId"] == "wadnr-brochure-oceanpark-2014-surfside-inn-golf"
            )
            bounds = tuple(review["resolvedSearchBounds"]["bounds"])
            osm_ds = load_osm_elements(pbf_path, bounds)
            self._assert_surfside_on_matched_parking(surfside, surfside_audit, osm_ds)

    def test_source_profiles_by_state_matches_core_json(self) -> None:
        core_profiles_path = REPO_ROOT / "packages" / "core" / "regions" / "source-profiles.json"
        core_doc = json.loads(core_profiles_path.read_text(encoding="utf-8"))
        core_profiles = core_doc["profiles"]

        self.assertTrue(SOURCE_PROFILES_BY_STATE)
        self.assertIn("WA", SOURCE_PROFILES_BY_STATE)
        self.assertNotIn("OR", SOURCE_PROFILES_BY_STATE)
        for state, entry in SOURCE_PROFILES_BY_STATE.items():
            self.assertEqual(set(entry.keys()), {"disclaimerSet", "zoneSemantics"})
            profile_id = entry["disclaimerSet"]
            self.assertIn(
                profile_id,
                core_profiles,
                f"Profile {profile_id!r} missing from core source-profiles.json",
            )
            core_profile = core_profiles[profile_id]
            self.assertEqual(state, core_profile["state"])
            self.assertEqual(entry["zoneSemantics"], core_profile["zoneSemantics"])

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "unknown-state"
            write_published_local_outputs(
                out_dir,
                geojson_features=[],
                review_doc={
                    "attributionKey": "published-local.attribution.test",
                    "distribution": "local",
                    "docId": "test-ca",
                    "pdfSha256": "a" * 64,
                    "state": "CA",
                    "summary": {"geocodedCount": 0, "notGeocodedCount": 0, "totalEntries": 0, "verdictCounts": {}},
                },
                markdown="# Audit\n",
                hashed_inputs={},
            )
            sources = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertNotIn("disclaimerSet", sources)
            self.assertNotIn("zoneSemantics", sources)

    def test_washington_published_local_sources_carry_wadnr_profile(self) -> None:
        # Lawyer NIT-10: a WA published-local run tags sources.json with the WA DNR profile.
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wa_doc = json.loads(OCEAN_PARK_DOC_PATH.read_text(encoding="utf-8"))
            self.assertEqual(wa_doc["state"], "WA")

            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path, pbf=fake_pbf, hz=SYNTHETIC_HZ_PATH, dem=fake_dem, doc=OCEAN_PARK_DOC_PATH
            )
            out_dir = root / "out-wa"

            run_published_local_cli(
                doc_path=OCEAN_PARK_DOC_PATH,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
                osm_dataset_override=ds,
                dem_override=dem,
            )
            sources = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(sources["state"], "WA")
            self.assertEqual(sources["disclaimerSet"], "wadnr-wa")
            self.assertEqual(sources["zoneSemantics"], "modeled-inundation")
            self.assertNotIn("dogami", json.dumps(sources).lower())

    def test_oregon_published_local_produces_no_disclaimer_set_or_zone_semantics(self) -> None:
        ds = load_osm_fixture_json(SYNTHETIC_OSM_PATH)
        dem = CallableDemAccessor(lambda _x, _y: 18.0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            or_doc = json.loads(OCEAN_PARK_DOC_PATH.read_text(encoding="utf-8"))
            or_doc["docId"] = "local-brochure-oregon-test-2026"
            or_doc["state"] = "OR"
            or_doc["agency"] = "City of Test Emergency Management"
            or_doc["attributionKey"] = "published-local.attribution.or-local-test"
            or_doc_path = root / "or-brochure.json"
            or_doc_path.write_text(json.dumps(or_doc), encoding="utf-8")

            fake_pbf = root / "synthetic.osm.pbf"
            fake_pbf.write_bytes(b"pbf")
            fake_dem = root / "synthetic.tif"
            fake_dem.write_bytes(b"dem")
            pins_path = root / "pins.json"
            _write_pins_file(
                pins_path, pbf=fake_pbf, hz=SYNTHETIC_HZ_PATH, dem=fake_dem, doc=or_doc_path
            )
            out_dir = root / "out-or"

            run_published_local_cli(
                doc_path=or_doc_path,
                pbf_path=fake_pbf,
                hz_path=SYNTHETIC_HZ_PATH,
                dem_path=fake_dem,
                out_dir=out_dir,
                distribution="local",
                pins_path=pins_path,
                osm_dataset_override=ds,
                dem_override=dem,
            )
            sources = json.loads((out_dir / "sources.json").read_text(encoding="utf-8"))
            self.assertEqual(sources["state"], "OR")
            self.assertNotIn("disclaimerSet", sources)
            self.assertNotIn("zoneSemantics", sources)


if __name__ == "__main__":
    unittest.main()
