# A published local assembly area is a gathering place named in an agency
# brochure. The Washington Department of Natural Resources (WA DNR) provides
# the inundation zones, the areas projected to flood in each tsunami scenario.
# OpenStreetMap (OSM) supplies map geometry. A way is an ordered list of map nodes.
# A digital elevation model (DEM) supplies terrain heights.
"""Published local assembly areas pipeline: source validation, public gate, and outputs (Chunk A3).

Produces a deterministic PROPOSAL for Sean:
- ``published-local-points.geojson`` (tier-2 geocoded features, ``lawyerCleared: false``, ``proposal: true``)
- ``candidate-review.json`` (full machine-readable audit including not-geocoded entries)
- ``candidate-review.md`` (human audit table for Sean)
- ``sources.json`` (pinned input and output SHA-256 digests and byte lengths)

Pure Python standard library at import time. Real-data PBF and DEM readers are
invoked lazily only when running against local ``.osm.pbf`` / GeoTIFF files.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from .candidate_review import (
    DEFAULT_CANDIDATE_CHECKS_PATH,
    CandidateCheckParams,
    DemAccessor,
    PolygonRings,
    RasterioDemAccessor,
    build_rejected_geocode_review,
    evaluate_candidate_review,
    extract_polygons_from_geojson,
    load_candidate_check_params,
    polygons_intersect_bounds,
    validate_geojson_wgs84_crs,
    validate_wgs84_polygons,
)
from .common import (
    canonical_json_bytes,
    is_valid_sha256_hex,
    sha256_bytes,
    sha256_file,
    write_geojson,
    write_sources_json,
)
from .osm_geocode import (
    VALID_GEOCODE_METHODS,
    GeocodeError,
    OsmDataset,
    OsmReadError,
    ResolvedSearchBounds,
    geocode_entry,
    load_osm_elements,
    read_pbf_header_metadata,
    resolve_search_bounds,
    resolve_search_bounds_from_pbf,
)
from .settings import ConfigError

PUBLISHED_LOCAL_KIND = "published-local-assembly-area"
PUBLISHED_LOCAL_TIER = 2
VALID_DISTRIBUTIONS = frozenset({"local", "preview", "public"})

# SPECIAL CASE: agency legal profiles for published-local brochures (Lawyer-approved text per agency;
# mirrors the applicable subset of packages/core/regions/source-profiles.json).
# Only WA (wadnr-wa) is mapped here; OR is intentionally absent because DOGAMI is not the publisher of
# local brochures (tagging OR brochures with dogami-or would misattribute DOGAMI's legal identity).
SOURCE_PROFILES_BY_STATE: dict[str, dict[str, str]] = {
    "WA": {"disclaimerSet": "wadnr-wa", "zoneSemantics": "modeled-inundation"},
}

# Carry the map extract's credit and Open Database License (ODbL) metadata
# alongside the brochure credit. See docs/PUBLISHED-LOCAL-POINTS.md, CLI Usage & Outputs.
OSM_ATTRIBUTION = "© OpenStreetMap contributors"
OSM_LICENSE = "ODbL 1.0"
OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright"

_FORBIDDEN_SOURCE_KEYS = frozenset(
    {"coordinates", "lat", "lon", "lng", "latitude", "longitude", "bbox", "bounds"}
)
_FORBIDDEN_WORD_SAFE_RE = re.compile(r"\bsafe\b", re.IGNORECASE)
_FORBIDDEN_EVAC_ZONE_RE = re.compile(r"evacuation\s+zone", re.IGNORECASE)


class SourceDocumentError(ValueError):
    """Raised when a published-local-points source document fails schema or rule validation."""


class DistributionGateError(RuntimeError):
    """Raised when a public distribution attempts to include uncleared tier-2 entries."""


class PinMismatchError(RuntimeError):
    """Raised when an input file's SHA-256 digest or byte length fails ``--pins`` verification."""


class HazardDataError(RuntimeError):
    """Raised when a hazard GeoJSON input is unreadable, invalid, or contains no usable polygons."""


# ---------------------------------------------------------------------------
# Source-document validator (WRITER-BRIEF §1)
# ---------------------------------------------------------------------------


def _assert_no_forbidden_coordinate_keys(value: Any, *, path: str = "$") -> None:
    """Recursively reject any coordinate/lat/lon/bbox keys anywhere in a source document."""
    # Scan every nested field, including fields outside the normalized schema, so
    # a source entry cannot supply its own coordinates through an unchecked object.
    if isinstance(value, Mapping):
        for key, child in value.items():
            key_str = str(key)
            if key_str.strip().lower() in _FORBIDDEN_SOURCE_KEYS:
                raise SourceDocumentError(
                    f"Forbidden coordinate field {key_str!r} at {path}.{key_str}: "
                    "published-local source documents must never contain coordinates, lat, lon, or numeric bounds"
                )
            _assert_no_forbidden_coordinate_keys(child, path=f"{path}.{key_str}")
    elif isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        for idx, item in enumerate(value):
            _assert_no_forbidden_coordinate_keys(item, path=f"{path}[{idx}]")


def _is_valid_json_value(value: Any) -> bool:
    """Check score components recursively for JSON values with finite numbers."""
    if value is None or isinstance(value, (str, bool)):
        return True
    if isinstance(value, (int, float)):
        return math.isfinite(float(value))
    if isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        return all(_is_valid_json_value(item) for item in value)
    if isinstance(value, Mapping):
        return all(isinstance(k, str) and _is_valid_json_value(v) for k, v in value.items())
    return False


def validate_point_score(score: Any, *, context: str) -> dict[str, Any] | None:
    """Validate optional ``score`` field (``null`` or core ``PointScore`` shape)."""
    if score is None:
        return None
    if not isinstance(score, Mapping):
        raise SourceDocumentError(f"{context}.score must be null or a PointScore object")
    # The score is supplied by a rubric. Validate its shape for passthrough.
    required = {"rubricId", "rubricVersion", "value", "components"}
    missing = sorted(required - set(score.keys()))
    if missing:
        raise SourceDocumentError(f"{context}.score is missing required field(s): {missing}")
    extra = sorted(set(score.keys()) - required)
    if extra:
        raise SourceDocumentError(f"{context}.score has unexpected field(s): {extra}")

    rubric_id = score["rubricId"]
    if not isinstance(rubric_id, str) or not rubric_id.strip():
        raise SourceDocumentError(f"{context}.score.rubricId must be a non-empty string")
    rubric_ver = score["rubricVersion"]
    valid_ver = (
        (isinstance(rubric_ver, str) and bool(rubric_ver.strip()))
        or (isinstance(rubric_ver, (int, float)) and not isinstance(rubric_ver, bool) and math.isfinite(float(rubric_ver)))
    )
    if not valid_ver:
        raise SourceDocumentError(
            f"{context}.score.rubricVersion must be a non-empty string or finite number"
        )
    val = score["value"]
    if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)):
        raise SourceDocumentError(f"{context}.score.value must be a finite number")
    components = score["components"]
    if not isinstance(components, Mapping) or not _is_valid_json_value(components):
        raise SourceDocumentError(f"{context}.score.components must be a JSON object")

    return {
        "components": dict(components),
        "rubricId": rubric_id.strip(),
        "rubricVersion": rubric_ver.strip() if isinstance(rubric_ver, str) else rubric_ver,
        "value": val,
    }


def _validate_osm_query(method: str, query: Any, *, context: str) -> dict[str, Any]:
    """Require the named map features needed by the selected geocoding method.

    The offline geocoder resolves the coordinates from the pinned map extract.
    """
    if not isinstance(query, Mapping) or not query:
        raise SourceDocumentError(f"{context}.osmQuery must be a non-empty object")
    # Intersections need both street names to identify a shared street node.
    if method == "osm-intersection":
        way_names = query.get("wayNames")
        if (
            not isinstance(way_names, Sequence)
            or isinstance(way_names, (str, bytes))
            or len(way_names) != 2
            or not all(isinstance(n, str) and n.strip() for n in way_names)
        ):
            raise SourceDocumentError(
                f"{context}.osmQuery.wayNames must contain exactly 2 non-empty street names"
            )
    # A road stretch can cover the entire named way or be limited by a crossing
    # and a direction, as described in docs/PUBLISHED-LOCAL-POINTS.md.
    elif method == "osm-way-extent":
        way_name = query.get("wayName")
        if not isinstance(way_name, str) or not way_name.strip():
            raise SourceDocumentError(f"{context}.osmQuery.wayName must be a non-empty string")
        limit = query.get("limit")
        if limit is not None:
            if not isinstance(limit, Mapping):
                raise SourceDocumentError(f"{context}.osmQuery.limit must be an object")
            kind = limit.get("kind")
            if kind not in {"full-way", "from-intersection-direction"}:
                raise SourceDocumentError(f"{context}.osmQuery.limit.kind {kind!r} is unsupported")
            if kind == "from-intersection-direction":
                if not isinstance(limit.get("fromWayName"), str) or not limit["fromWayName"].strip():
                    raise SourceDocumentError(f"{context}.osmQuery.limit.fromWayName is required")
                if limit.get("direction") not in {"north", "south", "east", "west"}:
                    raise SourceDocumentError(f"{context}.osmQuery.limit.direction is invalid")
    # A named anchor guides the parking search for a brochure entry.
    elif method == "osm-feature-centroid":
        anchors = query.get("anchors")
        if not isinstance(anchors, Sequence) or isinstance(anchors, (str, bytes)) or not anchors:
            raise SourceDocumentError(f"{context}.osmQuery.anchors must be a non-empty list")
        for idx, anchor in enumerate(anchors):
            if not isinstance(anchor, Mapping) or not isinstance(anchor.get("name"), str) or not anchor["name"].strip():
                raise SourceDocumentError(f"{context}.osmQuery.anchors[{idx}].name must be non-empty")
    return dict(query)


def validate_source_document(doc: Any) -> dict[str, Any]:
    """Validate a published-local-points source document dict and return a normalized copy."""
    if not isinstance(doc, Mapping):
        raise SourceDocumentError("Source document must be a JSON object")

    # Reject coordinate fields before selecting the fields the pipeline knows about.
    _assert_no_forbidden_coordinate_keys(doc)

    required_str_fields = ("docId", "state", "title", "agency", "date", "url", "attributionKey")
    for field in required_str_fields:
        val = doc.get(field)
        if not isinstance(val, str) or not val.strip():
            raise SourceDocumentError(f"Source document is missing required non-empty string {field!r}")

    pdf_sha = doc.get("pdfSha256")
    if not is_valid_sha256_hex(pdf_sha):
        raise SourceDocumentError(
            f"Source document 'pdfSha256' must be a valid 64-character hex SHA-256, got {pdf_sha!r}"
        )

    # Keep the reference to legal attribution wording in the configured key family.
    # See docs/PUBLISHED-LOCAL-POINTS.md, Ground Rules.
    attr_key = str(doc["attributionKey"]).strip()
    if any(ch.isspace() for ch in attr_key) or not attr_key.startswith("published-local.attribution."):
        raise SourceDocumentError(
            f"Source document 'attributionKey' must be a placeholder key in the "
            f"'published-local.attribution.*' family (not prose), got {attr_key!r}"
        )

    # Derive the search box from named places when the pinned extract is read.
    search_bounds = doc.get("searchBounds")
    if not isinstance(search_bounds, Mapping):
        raise SourceDocumentError("Source document requires a 'searchBounds' object of named OSM features")
    if search_bounds.get("strategy") != "osm-places-bbox":
        raise SourceDocumentError(
            f"searchBounds.strategy must be 'osm-places-bbox', got {search_bounds.get('strategy')!r}"
        )
    places = search_bounds.get("places")
    if not isinstance(places, Sequence) or isinstance(places, (str, bytes)) or not places:
        raise SourceDocumentError("searchBounds.places must be a non-empty list of named OSM places")
    for idx, place in enumerate(places):
        if not isinstance(place, Mapping) or not isinstance(place.get("name"), str) or not place["name"].strip():
            raise SourceDocumentError(f"searchBounds.places[{idx}].name must be a non-empty string")

    raw_entries = doc.get("entries")
    if not isinstance(raw_entries, Sequence) or isinstance(raw_entries, (str, bytes)) or not raw_entries:
        raise SourceDocumentError("Source document requires a non-empty 'entries' list")

    # Use the trimmed IDs as the join between source, map feature, and audit records.
    seen_ids: set[str] = set()
    validated_entries: list[dict[str, Any]] = []
    for idx, entry in enumerate(raw_entries):
        ctx = f"entries[{idx}]"
        if not isinstance(entry, Mapping):
            raise SourceDocumentError(f"{ctx} must be a JSON object")

        source_id = entry.get("sourceId")
        if not isinstance(source_id, str) or not source_id.strip():
            raise SourceDocumentError(f"{ctx}.sourceId must be a non-empty string")
        source_id = source_id.strip()
        if source_id in seen_ids:
            raise SourceDocumentError(f"Duplicate sourceId {source_id!r} in source document")
        seen_ids.add(source_id)

        brochure_label = entry.get("brochureLabel")
        if not isinstance(brochure_label, str) or not brochure_label.strip():
            raise SourceDocumentError(f"{ctx} ({source_id}): brochureLabel must be a non-empty string")

        brochure_page = entry.get("brochurePage")
        if isinstance(brochure_page, bool) or not isinstance(brochure_page, int) or brochure_page < 1:
            raise SourceDocumentError(f"{ctx} ({source_id}): brochurePage must be a positive integer")

        method = entry.get("geocodeMethod")
        if not isinstance(method, str) or method not in VALID_GEOCODE_METHODS:
            raise SourceDocumentError(
                f"{ctx} ({source_id}): unknown geocodeMethod {method!r}; "
                f"expected one of {sorted(VALID_GEOCODE_METHODS)}"
            )

        osm_query = _validate_osm_query(method, entry.get("osmQuery"), context=f"{ctx} ({source_id})")

        ver_status = entry.get("verificationStatus")
        if not isinstance(ver_status, str) or not ver_status.strip():
            raise SourceDocumentError(f"{ctx} ({source_id}): verificationStatus must be a non-empty string")

        confirmed_by = entry.get("confirmedBy")
        confirmed_at = entry.get("confirmedAt")
        # An owner-confirmed status requires a record of who confirmed it and when.
        if ver_status.strip() == "owner-confirmed-current":
            if not isinstance(confirmed_by, str) or not confirmed_by.strip():
                raise SourceDocumentError(f"{ctx} ({source_id}): confirmedBy is required when owner-confirmed")
            if not isinstance(confirmed_at, str) or not confirmed_at.strip():
                raise SourceDocumentError(f"{ctx} ({source_id}): confirmedAt is required when owner-confirmed")
        else:
            if confirmed_by is not None and (not isinstance(confirmed_by, str) or not confirmed_by.strip()):
                raise SourceDocumentError(f"{ctx} ({source_id}): confirmedBy must be a non-empty string or null")
            if confirmed_at is not None and (not isinstance(confirmed_at, str) or not confirmed_at.strip()):
                raise SourceDocumentError(f"{ctx} ({source_id}): confirmedAt must be a non-empty string or null")

        # Require an explicit boolean because public distribution depends on it.
        lawyer_cleared = entry.get("lawyerCleared")
        if not isinstance(lawyer_cleared, bool):
            raise SourceDocumentError(f"{ctx} ({source_id}): lawyerCleared must be a boolean")

        if "score" not in entry:
            raise SourceDocumentError(f"{ctx} ({source_id}): 'score' field is required (null or PointScore)")
        score = validate_point_score(entry.get("score"), context=f"{ctx} ({source_id})")

        # Keep the brochure map cross-check and the geocoding query as separate evidence.
        checked = entry.get("checkedAgainstBrochureMap")
        if not isinstance(checked, Mapping) or not isinstance(checked.get("value"), bool):
            raise SourceDocumentError(
                f"{ctx} ({source_id}): checkedAgainstBrochureMap must be an object with boolean 'value'"
            )
        reviewer = checked.get("reviewer")
        if reviewer is not None and (not isinstance(reviewer, str) or not reviewer.strip()):
            raise SourceDocumentError(
                f"{ctx} ({source_id}): checkedAgainstBrochureMap.reviewer must be a non-empty string or null"
            )
        note = checked.get("note")
        if note is not None and not isinstance(note, str):
            raise SourceDocumentError(
                f"{ctx} ({source_id}): checkedAgainstBrochureMap.note must be a string or null"
            )

        # Preserve the brochure label as written for comparison against the publication.
        validated_entries.append(
            {
                "brochureLabel": brochure_label,
                "brochurePage": brochure_page,
                "checkedAgainstBrochureMap": {
                    "note": note,
                    "reviewer": reviewer.strip() if isinstance(reviewer, str) else None,
                    "value": checked["value"],
                },
                "confirmedAt": confirmed_at.strip() if isinstance(confirmed_at, str) else None,
                "confirmedBy": confirmed_by.strip() if isinstance(confirmed_by, str) else None,
                "geocodeMethod": method,
                "lawyerCleared": lawyer_cleared,
                "osmQuery": osm_query,
                "score": score,
                "sourceId": source_id,
                "verificationStatus": ver_status.strip(),
            }
        )

    return {
        "agency": str(doc["agency"]).strip(),
        "attributionKey": attr_key,
        "date": str(doc["date"]).strip(),
        "docId": str(doc["docId"]).strip(),
        "entries": validated_entries,
        "pdfSha256": str(pdf_sha).lower(),
        "searchBounds": dict(search_bounds),
        "state": str(doc["state"]).strip().upper(),
        "title": str(doc["title"]).strip(),
        "url": str(doc["url"]).strip(),
    }


def load_source_document(doc_path: Path) -> dict[str, Any]:
    """Load and validate a published-local-points JSON source document from disk."""
    if not doc_path.is_file():
        raise SourceDocumentError(f"Source document not found: {doc_path}")
    try:
        raw = json.loads(doc_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SourceDocumentError(f"Invalid JSON in source document {doc_path}: {exc}") from exc
    return validate_source_document(raw)


# ---------------------------------------------------------------------------
# Public-build gate & pins verification (WRITER-BRIEF §4)
# ---------------------------------------------------------------------------


def enforce_distribution_gate(doc: Mapping[str, Any], distribution: str) -> None:
    """Enforce ``--distribution local|preview|public`` before any output is written."""
    if distribution not in VALID_DISTRIBUTIONS:
        raise ConfigError(
            f"Invalid --distribution {distribution!r}; expected one of {sorted(VALID_DISTRIBUTIONS)}"
        )
    # Local and preview modes allow uncleared proposals for review.
    if distribution != "public":
        return
    uncleared = sorted(
        str(entry["sourceId"])
        for entry in doc.get("entries", ())
        if entry.get("lawyerCleared") is not True
    )
    if uncleared:
        raise DistributionGateError(
            "Public distribution blocked: the following published-local entries have "
            f"lawyerCleared=false and cannot be published: {', '.join(uncleared)}. "
            "Use --distribution local or --distribution preview for non-public proposal builds."
        )


def _extract_expected_pin(raw_pin: Any, *, key: str) -> tuple[str, int | None, dict[str, str]]:
    """Normalize a digest-only or structured pin for comparison with local bytes."""
    if isinstance(raw_pin, str):
        if not is_valid_sha256_hex(raw_pin):
            raise PinMismatchError(f"Pin {key!r} is not a valid 64-character hex SHA-256")
        return raw_pin.lower(), None, {}
    if isinstance(raw_pin, Mapping):
        sha = raw_pin.get("sha256")
        if not is_valid_sha256_hex(sha):
            raise PinMismatchError(f"Pin {key!r}.sha256 is not a valid 64-character hex SHA-256")
        raw_bytes = raw_pin.get("bytes")
        exp_bytes: int | None = None
        if raw_bytes is not None:
            if isinstance(raw_bytes, bool) or not isinstance(raw_bytes, int) or raw_bytes < 0:
                raise PinMismatchError(f"Pin {key!r}.bytes must be a non-negative integer")
            exp_bytes = int(raw_bytes)
        # Accept the first supplied spelling in each metadata alias list.
        meta: dict[str, str] = {}
        for src_key in ("source", "sourceUrl", "url"):
            val = raw_pin.get(src_key)
            if isinstance(val, str) and val.strip():
                meta["extractSource"] = val.strip()
                break
        for ts_key in ("extractTimestamp", "extractDate", "replicationTimestamp", "timestamp"):
            val = raw_pin.get(ts_key)
            if isinstance(val, str) and val.strip():
                meta["extractTimestamp"] = val.strip()
                break
        ver = raw_pin.get("version")
        if isinstance(ver, str) and ver.strip():
            meta["version"] = ver.strip()
        return str(sha).lower(), exp_bytes, meta
    raise PinMismatchError(f"Pin {key!r} must be a 64-hex string or {{sha256, bytes}} object")


def verify_input_pins(
    pins_path: Path | None,
    input_files: Mapping[str, Path],
) -> tuple[dict[str, dict[str, Any]], str]:
    """Hash every input file and verify against required ``pins_path`` before writing outputs.

    Requires pins for every production input (``pbf``, ``hz``, ``dem``, ``doc``, and
    ``hzL28`` whenever supplied). Optional ``params`` pins are also verified when present.
    Returns ``(hashed_inputs_meta, pins_sha256)``.
    Raises ``PinMismatchError`` on missing pins, missing files, or digest/size mismatch.
    """
    if pins_path is None:
        raise PinMismatchError(
            "Pinned inputs are required: pass --pins <pins.json> with expected SHA-256 digests "
            "for all production inputs (pbf, hz, dem, doc, and hzL28 when provided)."
        )

    # Hash inputs in a stable order so the first missing file is reproducible.
    hashed: dict[str, dict[str, Any]] = {}
    for key in sorted(input_files):
        fpath = input_files[key]
        if not fpath.is_file():
            raise ConfigError(f"Input file for {key!r} not found: {fpath}")
        digest, size = sha256_file(fpath)
        hashed[key] = {
            "bytes": size,
            "path": fpath.name,
            "sha256": digest,
        }

    if not pins_path.is_file():
        raise PinMismatchError(f"Pins file not found: {pins_path}")
    pins_sha, _ = sha256_file(pins_path)
    try:
        raw_pins = json.loads(pins_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise PinMismatchError(f"Invalid JSON in pins file {pins_path}: {exc}") from exc
    if not isinstance(raw_pins, Mapping):
        raise PinMismatchError("Pins file must be a JSON object")

    # Aliases let pin files use more than one name for the same input. The order
    # selects which digest to check when the file supplies multiple spellings.
    pin_aliases: dict[str, tuple[str, ...]] = {
        "pbf": ("pbf", "osmPbf", "osm_pbf"),
        "hz": ("hz", "hzL29", "hz_l29", "l29"),
        "hzL28": ("hzL28", "hz_l28", "l28"),
        "dem": ("dem", "demTif", "dem_tif"),
        "doc": ("doc", "sourceDoc", "source_doc"),
        "params": ("params", "candidateChecksParams"),
    }
    # Supplying L28 makes its pin mandatory. Parameters are always hashed and are
    # compared against an expected digest when a parameter pin is present.
    required_pin_keys = {"pbf", "hz", "dem", "doc"}
    if "hzL28" in hashed:
        required_pin_keys.add("hzL28")

    # Compare each supplied file with its selected pin before processing its data.
    for key, info in hashed.items():
        aliases = pin_aliases.get(key, (key,))
        matched_pin_key = next((a for a in aliases if a in raw_pins), None)
        if matched_pin_key is None:
            if key in required_pin_keys:
                raise PinMismatchError(
                    f"Pins file {pins_path.name} is missing required sha256 pin for {key!r}"
                )
            continue
        exp_sha, exp_bytes, pin_meta = _extract_expected_pin(
            raw_pins[matched_pin_key], key=matched_pin_key
        )
        if info["sha256"] != exp_sha:
            raise PinMismatchError(
                f"Pin SHA-256 mismatch for {key!r} ({info['path']}): "
                f"expected {exp_sha}, actual {info['sha256']}"
            )
        if exp_bytes is not None and info["bytes"] != exp_bytes:
            raise PinMismatchError(
                f"Pin byte-length mismatch for {key!r} ({info['path']}): "
                f"expected {exp_bytes}, actual {info['bytes']}"
            )
        # Attach pin-supplied provenance only after its digest and optional size match.
        info["pinVerified"] = True
        for meta_key, meta_val in sorted(pin_meta.items()):
            info[meta_key] = meta_val

    return hashed, pins_sha


def build_osm_provenance(
    pbf_path: Path,
    pbf_input_meta: Mapping[str, Any],
    *,
    header_meta: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build deterministic OSM ODbL licence and extract provenance metadata."""
    hdr = header_meta or {}
    # Use the pin's extract source first and the extract header's timestamp first.
    # Missing metadata falls back to recorded input facts without adding a run time.
    extract_source = (
        pbf_input_meta.get("extractSource")
        or hdr.get("replicationBaseUrl")
        or pbf_path.name
    )
    extract_timestamp = (
        hdr.get("extractTimestamp")
        or pbf_input_meta.get("extractTimestamp")
        or None
    )
    out: dict[str, Any] = {
        "attribution": OSM_ATTRIBUTION,
        "bytes": int(pbf_input_meta["bytes"]),
        "extractSource": str(extract_source),
        "extractTimestamp": str(extract_timestamp) if extract_timestamp is not None else None,
        "fileName": pbf_path.name,
        "license": OSM_LICENSE,
        "licenseUrl": OSM_COPYRIGHT_URL,
        "sha256": str(pbf_input_meta["sha256"]),
    }
    if isinstance(hdr.get("generator"), str) and hdr["generator"].strip():
        out["generator"] = hdr["generator"].strip()
    if isinstance(hdr.get("replicationSequenceNumber"), str) and hdr["replicationSequenceNumber"].strip():
        out["replicationSequenceNumber"] = hdr["replicationSequenceNumber"].strip()
    return out


def _load_hazard_polygons(path: Path, *, label: str) -> list[PolygonRings]:
    """Load and validate WGS84 hazard GeoJSON polygons, failing closed if unreadable, empty, or non-WGS84."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise HazardDataError(f"Failed to read {label} hazard GeoJSON {path}: {exc}") from exc
    if not isinstance(raw, Mapping):
        raise HazardDataError(f"{label} hazard GeoJSON {path} must be a JSON object")
    # Check declared coordinates before comparing the polygons to an OSM search box.
    crs_err = validate_geojson_wgs84_crs(raw)
    if crs_err is not None:
        raise HazardDataError(f"{label} hazard GeoJSON {path.name}: {crs_err}")
    polygons = extract_polygons_from_geojson(raw)
    if not polygons:
        raise HazardDataError(
            f"No usable modeled flooding area polygons loaded from {label} input {path.name}; "
            "failing closed instead of treating points as outside the tsunami hazard area"
        )
    coord_err = validate_wgs84_polygons(polygons)
    if coord_err is not None:
        raise HazardDataError(f"{label} hazard GeoJSON {path.name}: {coord_err}")
    return polygons


def _assert_hazard_overlaps_bounds(
    polygons: Sequence[PolygonRings],
    bounds: Sequence[float],
    *,
    label: str,
    path: Path,
) -> None:
    """Require some geometric overlap to catch a hazard file for the wrong area."""
    if not polygons_intersect_bounds(polygons, bounds):
        raise HazardDataError(
            f"No {label} hazard polygon from {path.name} intersects resolved search bounds {list(bounds)}; "
            "failing closed instead of treating points as outside the tsunami hazard area"
        )


def assert_clean_wording(text: str, *, context: str) -> None:
    """Assert prohibited wording (``'safe'``, ``'evacuation zone'``) does not appear."""
    if _FORBIDDEN_WORD_SAFE_RE.search(text):
        raise ValueError(f"Prohibited word 'safe' found in {context}")
    if _FORBIDDEN_EVAC_ZONE_RE.search(text):
        raise ValueError(f"Prohibited phrase 'evacuation zone' found in {context}")


# ---------------------------------------------------------------------------
# Markdown audit renderer (deterministic, no wall-clock values)
# ---------------------------------------------------------------------------


def _md_escape(value: Any) -> str:
    """Keep embedded separators and line breaks from splitting an audit table cell."""
    return str(value).replace("|", "\\|").replace("\n", " ")


def render_candidate_review_markdown(review_doc: Mapping[str, Any]) -> str:
    """Render deterministic human audit report ``candidate-review.md`` for Sean."""
    lines: list[str] = [
        f"# Published Local Assembly Areas — Candidate Review (`{review_doc['docId']}`)",
        "",
        "> **PROPOSAL FOR REVIEW ONLY** — Every entry carries `lawyerCleared: false` and `proposal: true`.",
        "> Nothing in this report is published or cleared for public distribution.",
        "",
        "## Document & Run Metadata",
        "",
        f"- **docId:** `{review_doc['docId']}`",
        f"- **Title:** {review_doc['title']}",
        f"- **Agency:** {review_doc['agency']}",
        f"- **Date:** {review_doc['date']}",
        f"- **State:** {review_doc['state']}",
        f"- **PDF SHA-256:** `{review_doc['pdfSha256']}`",
        f"- **Attribution key:** `{review_doc['attributionKey']}`",
        f"- **Distribution mode:** `{review_doc['distribution']}`",
        f"- **Params:** `{review_doc['paramsId']}` (`{review_doc['paramsSha256']}`)",
        "",
    ]

    osm_prov = review_doc.get("osmProvenance")
    if isinstance(osm_prov, Mapping):
        ts_val = osm_prov.get("extractTimestamp") or "unknown"
        lines.extend(
            [
                "## OSM Data Provenance & Licence",
                "",
                f"- **Attribution:** {osm_prov['attribution']}",
                f"- **Licence:** {osm_prov['license']} ({osm_prov['licenseUrl']})",
                f"- **Extract source:** `{osm_prov['extractSource']}` (`{osm_prov['fileName']}`)",
                f"- **Extract timestamp:** `{ts_val}`",
                f"- **PBF SHA-256:** `{osm_prov['sha256']}` (`{osm_prov['bytes']}` bytes)",
                "",
            ]
        )

    sb = review_doc["resolvedSearchBounds"]
    lines.extend(
        [
            "## Runtime-Derived Search Bounds (from OSM place features)",
            "",
            f"- **Derived bbox `[W, S, E, N]`:** `{sb['bounds']}` (buffer `{sb['bufferM']}` m)",
            "",
            "| OSM ID | Place Name | Query Name | Point (lon, lat) |",
            "| --- | --- | --- | --- |",
        ]
    )
    # List the resolved place matches so a reviewer can audit the derived search area.
    for mp in sb["matchedPlaces"]:
        lines.append(
            f"| `{_md_escape(mp['id'])}` | {_md_escape(mp['name'])} | {_md_escape(mp['queryName'])} | `{mp['point']}` |"
        )
    lines.append("")

    entries = review_doc["entries"]
    geocoded_entries = [e for e in entries if e["geocoded"]]
    failed_entries = [e for e in entries if not e["geocoded"]]

    lines.extend(
        [
            "## Geocoded Entries Audit Table",
            "",
            "| sourceId | Method | OSM IDs | Point (lon, lat) | Modeled Flooding Area (In/Out + Dist m) | Elevations (m NAVD88) | Flags / Unknowns | Verdict | Reasons |",
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
    )

    for entry in geocoded_entries:
        geo = entry["geocode"]
        cr = entry["candidateReview"]
        checks = cr["checks"]
        oh = checks["outsideHazard"]
        em = checks["elevationMargin"]
        gh = checks["groundHazards"]
        ar = checks["accessRights"]
        ea = checks["emergencyAccess"]
        wa = checks["walkAccess"]

        # Distinguish unknown flooding coverage from a point classified outside it.
        if oh["insideModeledHazard"] is True:
            in_out = "INSIDE"
        elif oh["insideModeledHazard"] is False:
            in_out = "OUTSIDE"
        else:
            in_out = "UNKNOWN"
        dist_str = (
            f"{oh['signedDistanceToEdgeM']:+.2f} m"
            if oh["signedDistanceToEdgeM"] is not None
            else "unknown"
        )
        amb_str = " (edgeAmbiguous)" if oh["edgeAmbiguous"] else ""
        hz_cell = f"{in_out}, {dist_str}{amb_str}"

        pt_elev = f"{em['pointElevM']:.2f}" if em["pointElevM"] is not None else "unknown"
        edge_elev = f"{em['nearestHzEdgeElevM']:.2f}" if em["nearestHzEdgeElevM"] is not None else "unknown"
        diff_elev = f"{em['diffAboveHzEdgeM']:+.2f}" if em["diffAboveHzEdgeM"] is not None else "unknown"
        ext_range = ""
        if em["extentMinM"] is not None and em["extentMaxM"] is not None:
            ext_range = f"; ext {em['extentMinM']:.2f}..{em['extentMaxM']:.2f}"
        elev_cell = f"pt {pt_elev}; edge {edge_elev}; diff {diff_elev}{ext_range}"

        flag_tags: list[str] = []
        if oh["insideModeledHazard"] is True:
            flag_tags.append("insideModeledHazard")
        elif oh["insideModeledHazard"] is None:
            flag_tags.append("hazardUnknown")
        if oh["edgeAmbiguous"]:
            flag_tags.append("edgeAmbiguous")
        if em["below15mASL"] is True:
            flag_tags.append("below15mASL")
        elif em["pointElevM"] is None:
            flag_tags.append("elevUnknown")
        if wa["snappedWayAllowsFoot"] is False:
            flag_tags.append("noFootAccess")
        elif wa["snappedWayAllowsFoot"] is None:
            flag_tags.append("walkAccessUnknown")
        if gh["slopeFlag"] is True:
            flag_tags.append(f"slope>{gh['maxSlopeThresholdPct']:.0f}%")
        elif gh["slopeFlag"] is None:
            flag_tags.append("slopeUnknown")
        if gh["waterFlag"]:
            flag_tags.append("water/wetland")
        if gh["powerLineFlag"]:
            flag_tags.append("powerLine")
        if ar["flag"]:
            flag_tags.append("accessRights")
        if ea.get("status") == "flag":
            flag_tags.append("emergencyAccess")

        flags_cell = ", ".join(flag_tags) if flag_tags else "none"
        reasons_cell = "; ".join(cr["reasons"]) if cr["reasons"] else "none"
        osm_ids_cell = ", ".join(f"`{oid}`" for oid in geo["osmIds"])

        lines.append(
            f"| `{_md_escape(entry['sourceId'])}` "
            f"| `{_md_escape(geo['geocodeMethod'])}` "
            f"| {osm_ids_cell} "
            f"| `{geo['point']}` "
            f"| {_md_escape(hz_cell)} "
            f"| {_md_escape(elev_cell)} "
            f"| {_md_escape(flags_cell)} "
            f"| **{cr['verdict']}** "
            f"| {_md_escape(reasons_cell)} |"
        )

    lines.append("")

    # Proposal-only rubric §5.3 section for way-extent stretches
    proposals = [e for e in geocoded_entries if e.get("highestOutOfExtentNodeProposal") is not None]
    if proposals:
        lines.extend(
            [
                "## Proposal-Only Report: Highest Out-of-Extent Stretch Node (Rubric §5.3)",
                "",
                "These nodes are reported for Sean's review only (`proposalOnly: true`); they are **not** used as routing points and require a v3 amendment before use.",
                "",
                "| sourceId | Proposal Node ID | Point (lon, lat) | Elevation (m NAVD88) | Note |",
                "| --- | --- | --- | --- | --- |",
            ]
        )
        for entry in proposals:
            prop = entry["highestOutOfExtentNodeProposal"]
            nid = f"`{prop['nodeId']}`" if prop["nodeId"] else "none"
            pt = f"`{prop['point']}`" if prop["point"] else "none"
            ev = f"{prop['elevationM']:.2f}" if prop["elevationM"] is not None else "unknown"
            note = prop.get("note") or "needs v3 amendment"
            lines.append(
                f"| `{_md_escape(entry['sourceId'])}` | {nid} | {pt} | {ev} | {_md_escape(note)} |"
            )
        lines.append("")

    # Not-geocoded entries section
    lines.extend(["## Not-Geocoded Entries", ""])
    if not failed_entries:
        lines.append("None — all entries geocoded uniquely.")
    else:
        lines.extend(
            [
                "| sourceId | Brochure Label | Method | Error | Verdict |",
                "| --- | --- | --- | --- | --- |",
            ]
        )
        for entry in failed_entries:
            lines.append(
                f"| `{_md_escape(entry['sourceId'])}` "
                f"| {_md_escape(entry['brochureLabel'])} "
                f"| `{_md_escape(entry['geocodeMethod'])}` "
                f"| {_md_escape(entry['geocodeError'])} "
                f"| **{entry['candidateReview']['verdict']}** |"
            )
    lines.append("")

    return "\n".join(lines)


# ---------------------------------------------------------------------------
# Core pipeline execution (testable in-memory + real-data CLI runner)
# ---------------------------------------------------------------------------


def execute_published_local_pipeline(
    doc: Mapping[str, Any],
    *,
    osm_dataset: OsmDataset,
    resolved_bounds: ResolvedSearchBounds,
    hz_l29_polygons: Sequence[PolygonRings],
    dem: DemAccessor,
    distribution: str,
    hz_l28_polygons: Sequence[PolygonRings] | None = None,
    params: CandidateCheckParams | None = None,
    osm_provenance: Mapping[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
    """Run geocoding and §9 candidate review on a validated source document in memory.

    Returns ``(geojson_features, candidate_review_doc, candidate_review_markdown)``.
    Enforces the public-distribution gate before running.
    """
    validated_doc = validate_source_document(doc)
    enforce_distribution_gate(validated_doc, distribution)
    cfg = params or load_candidate_check_params()

    # Use stable source IDs to order the audit, including entries with no geometry.
    sorted_entries = sorted(validated_doc["entries"], key=lambda e: str(e["sourceId"]))
    geojson_features: list[dict[str, Any]] = []
    audit_entries: list[dict[str, Any]] = []
    verdict_counts = {"accept": 0, "doubtful": 0, "reject": 0}

    for entry in sorted_entries:
        source_id = entry["sourceId"]
        base_audit: dict[str, Any] = {
            "brochureLabel": entry["brochureLabel"],
            "brochurePage": entry["brochurePage"],
            "checkedAgainstBrochureMap": entry["checkedAgainstBrochureMap"],
            "confirmedAt": entry["confirmedAt"],
            "confirmedBy": entry["confirmedBy"],
            "geocodeMethod": entry["geocodeMethod"],
            "lawyerCleared": entry["lawyerCleared"],
            "score": entry["score"],
            "sourceId": source_id,
            "verificationStatus": entry["verificationStatus"],
        }

        try:
            geo = geocode_entry(
                osm_dataset,
                resolved_bounds.bounds,
                entry,
                params=cfg.geocode,
            )
        except GeocodeError as exc:
            # Keep a failed match in the audit and leave it out of the map features.
            err_msg = str(exc)
            rejected_review = build_rejected_geocode_review(err_msg)
            verdict_counts["reject"] += 1
            base_audit["geocoded"] = False
            base_audit["geocodeError"] = err_msg
            base_audit["candidateReview"] = rejected_review
            audit_entries.append(base_audit)
            continue

        review, inside_hz, proposal_node = evaluate_candidate_review(
            geo,
            hz_l29_polygons=hz_l29_polygons,
            hz_l28_polygons=hz_l28_polygons,
            dem=dem,
            osm_dataset=osm_dataset,
            params=cfg,
        )
        verdict_counts[review["verdict"]] += 1

        # Keep geocoded entries available for human review regardless of verdict.
        props: dict[str, Any] = {
            "attributionKey": validated_doc["attributionKey"],
            "brochureLabel": entry["brochureLabel"],
            "brochurePage": entry["brochurePage"],
            "candidateReview": review,
            "checkedAgainstBrochureMap": entry["checkedAgainstBrochureMap"],
            "confirmedAt": entry["confirmedAt"],
            "confirmedBy": entry["confirmedBy"],
            "docId": validated_doc["docId"],
            "extent": geo.extent,
            "geocodeMethod": geo.geocode_method,
            "kind": PUBLISHED_LOCAL_KIND,
            "lawyerCleared": entry["lawyerCleared"],
            "matchedNames": list(geo.matched_names),
            "osmIds": list(geo.osm_ids),
            "proposal": True,
            "score": entry["score"],
            "sourceId": source_id,
            "tier": PUBLISHED_LOCAL_TIER,
            "uncertaintyM": geo.uncertainty_m,
            "verificationStatus": entry["verificationStatus"],
        }
        # Fail closed: omit insideModeledHazard when hazard data is unknown (matches @evacup/core boolean | undefined)
        if inside_hz is not None:
            props["insideModeledHazard"] = inside_hz
        if geo.matched_anchors:
            props["matchedAnchors"] = [dict(a) for a in geo.matched_anchors]
        if proposal_node is not None:
            props["highestOutOfExtentNodeProposal"] = proposal_node

        geojson_features.append(
            {
                "geometry": {"coordinates": list(geo.point), "type": "Point"},
                "id": source_id,
                "properties": props,
                "type": "Feature",
            }
        )

        base_audit["geocoded"] = True
        base_audit["geocode"] = geo.to_metadata()
        base_audit["insideModeledHazard"] = inside_hz
        base_audit["candidateReview"] = review
        if proposal_node is not None:
            base_audit["highestOutOfExtentNodeProposal"] = proposal_node
        audit_entries.append(base_audit)

    review_doc: dict[str, Any] = {
        "agency": validated_doc["agency"],
        "attributionKey": validated_doc["attributionKey"],
        "date": validated_doc["date"],
        "distribution": distribution,
        "docId": validated_doc["docId"],
        "entries": audit_entries,
        "paramsId": cfg.params_id,
        "paramsSha256": cfg.params_sha256,
        "pdfSha256": validated_doc["pdfSha256"],
        "proposal": True,
        "resolvedSearchBounds": resolved_bounds.to_dict(),
        "schemaVersion": 1,
        "state": validated_doc["state"],
        "summary": {
            "geocodedCount": len(geojson_features),
            "notGeocodedCount": len(audit_entries) - len(geojson_features),
            "totalEntries": len(audit_entries),
            "verdictCounts": verdict_counts,
        },
        "title": validated_doc["title"],
    }
    if osm_provenance is not None:
        review_doc["osmProvenance"] = dict(osm_provenance)
    markdown = render_candidate_review_markdown(review_doc)
    return geojson_features, review_doc, markdown


def write_published_local_outputs(
    out_dir: Path,
    *,
    geojson_features: Sequence[Mapping[str, Any]],
    review_doc: Mapping[str, Any],
    markdown: str,
    hashed_inputs: Mapping[str, Mapping[str, Any]],
    pins_sha256: str | None = None,
    osm_provenance: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Write deterministic GeoJSON, JSON audit, Markdown audit, and ``sources.json``."""
    geojson_collection = {
        "features": sorted((dict(f) for f in geojson_features), key=lambda feat: str(feat["id"])),
        "type": "FeatureCollection",
    }
    geojson_preview = canonical_json_bytes(geojson_collection)
    review_raw = canonical_json_bytes(review_doc)
    md_raw = markdown.encode("utf-8")

    # Wording guard before writing any output files
    assert_clean_wording(geojson_preview.decode("utf-8"), context="published-local-points.geojson")
    assert_clean_wording(review_raw.decode("utf-8"), context="candidate-review.json")
    assert_clean_wording(markdown, context="candidate-review.md")

    out_dir.mkdir(parents=True, exist_ok=True)

    geojson_path = out_dir / "published-local-points.geojson"
    geojson_raw, geojson_sha = write_geojson(geojson_path, geojson_features)

    review_json_path = out_dir / "candidate-review.json"
    review_json_path.write_bytes(review_raw)
    review_sha = sha256_bytes(review_raw)

    review_md_path = out_dir / "candidate-review.md"
    review_md_path.write_bytes(md_raw)
    md_sha = sha256_bytes(md_raw)

    # Record digests of the bytes actually written so the audit can be tied to its artifacts.
    state = str(review_doc.get("state") or "").upper()
    sources_doc: dict[str, Any] = {
        "attributionKey": review_doc["attributionKey"],
        "distribution": review_doc["distribution"],
        "docId": review_doc["docId"],
        "inputs": {k: dict(hashed_inputs[k]) for k in sorted(hashed_inputs)},
        "outputs": {
            "candidate-review.json": {"bytes": len(review_raw), "sha256": review_sha},
            "candidate-review.md": {"bytes": len(md_raw), "sha256": md_sha},
            "published-local-points.geojson": {"bytes": len(geojson_raw), "sha256": geojson_sha},
        },
        "pdfSha256": review_doc["pdfSha256"],
        "pinsVerified": pins_sha256 is not None,
        "proposal": True,
        "schemaVersion": 1,
        "state": state,
    }
    if pins_sha256 is not None:
        sources_doc["pinsSha256"] = pins_sha256
    if osm_provenance is not None:
        sources_doc["osm"] = dict(osm_provenance)
    profile = SOURCE_PROFILES_BY_STATE.get(state)
    if profile is not None:
        sources_doc["disclaimerSet"] = profile["disclaimerSet"]
        sources_doc["zoneSemantics"] = profile["zoneSemantics"]

    sources_preview = canonical_json_bytes(sources_doc)
    assert_clean_wording(sources_preview.decode("utf-8"), context="sources.json")
    sources_path = out_dir / "sources.json"
    sources_raw, sources_sha = write_sources_json(sources_path, sources_doc)

    return {
        "distribution": review_doc["distribution"],
        "docId": review_doc["docId"],
        "outDir": str(out_dir),
        "outputs": {
            "candidate-review.json": {"bytes": len(review_raw), "sha256": review_sha},
            "candidate-review.md": {"bytes": len(md_raw), "sha256": md_sha},
            "published-local-points.geojson": {"bytes": len(geojson_raw), "sha256": geojson_sha},
            "sources.json": {"bytes": len(sources_raw), "sha256": sources_sha},
        },
        "summary": review_doc["summary"],
    }


def run_published_local_cli(
    *,
    doc_path: Path,
    pbf_path: Path,
    hz_path: Path,
    dem_path: Path,
    out_dir: Path,
    distribution: str,
    hz_l28_path: Path | None = None,
    pins_path: Path | None = None,
    params_path: Path | None = None,
    osm_dataset_override: OsmDataset | None = None,
    dem_override: DemAccessor | None = None,
) -> dict[str, Any]:
    """End-to-end runner for ``python -m evacup_prep published-local``.

    Order of hard gates BEFORE writing any output:
    1. Load and validate source document (rejects coordinates, bad sha, duplicate IDs, bad score).
    2. Enforce ``--distribution public`` gate (fails before reading heavy GIS files or writing anything).
    3. Load candidate-checks params and hash/verify all inputs against ``--pins`` (fails before writing anything).
    4. Resolve search bounds from OSM, load OSM elements, read Hz GeoJSON(s), sample DEM, run review.
    5. Write deterministic outputs to ``out_dir``.
    """
    doc = load_source_document(doc_path)
    enforce_distribution_gate(doc, distribution)

    effective_params_path = params_path or DEFAULT_CANDIDATE_CHECKS_PATH
    params = load_candidate_check_params(effective_params_path)

    input_files: dict[str, Path] = {
        "dem": dem_path,
        "doc": doc_path,
        "hz": hz_path,
        "params": effective_params_path,
        "pbf": pbf_path,
    }
    if hz_l28_path is not None:
        input_files["hzL28"] = hz_l28_path

    hashed_inputs, pins_sha256 = verify_input_pins(pins_path, input_files)

    # Load Hz GeoJSON(s) — fail closed before writing any output if unreadable or empty
    hz_l29_polygons = _load_hazard_polygons(hz_path, label="L29")
    hz_l28_polygons: list[PolygonRings] | None = None
    if hz_l28_path is not None:
        hz_l28_polygons = _load_hazard_polygons(hz_l28_path, label="L28")

    # Load OSM dataset + header provenance (production requires PBF; tests may inject osm_dataset_override)
    pbf_header_meta: dict[str, Any] = {}
    if osm_dataset_override is not None:
        resolved_bounds = resolve_search_bounds(
            osm_dataset_override, doc["searchBounds"], params=params.geocode
        )
        osm_dataset = osm_dataset_override
    else:
        if not pbf_path.name.lower().endswith(".pbf"):
            raise ConfigError(
                f"Production published-local run requires a pinned .osm.pbf file, got {pbf_path.name!r}"
            )
        # Find the place cluster before loading the map elements for its search box.
        pbf_header_meta = read_pbf_header_metadata(pbf_path)
        resolved_bounds = resolve_search_bounds_from_pbf(
            pbf_path, doc["searchBounds"], params=params.geocode
        )
        osm_dataset = load_osm_elements(pbf_path, resolved_bounds.bounds)

    # Check each supplied scenario against the same derived region before review.
    _assert_hazard_overlaps_bounds(
        hz_l29_polygons, resolved_bounds.bounds, label="L29", path=hz_path
    )
    if hz_l28_polygons is not None and hz_l28_path is not None:
        _assert_hazard_overlaps_bounds(
            hz_l28_polygons, resolved_bounds.bounds, label="L28", path=hz_l28_path
        )

    osm_provenance = build_osm_provenance(
        pbf_path,
        hashed_inputs["pbf"],
        header_meta=pbf_header_meta,
    )

    # DEM accessor (production uses lazy rasterio; tests may inject dem_override)
    if dem_override is not None:
        features, review_doc, markdown = execute_published_local_pipeline(
            doc,
            osm_dataset=osm_dataset,
            resolved_bounds=resolved_bounds,
            hz_l29_polygons=hz_l29_polygons,
            hz_l28_polygons=hz_l28_polygons,
            dem=dem_override,
            distribution=distribution,
            params=params,
            osm_provenance=osm_provenance,
        )
    else:
        with RasterioDemAccessor(dem_path) as dem_accessor:
            features, review_doc, markdown = execute_published_local_pipeline(
                doc,
                osm_dataset=osm_dataset,
                resolved_bounds=resolved_bounds,
                hz_l29_polygons=hz_l29_polygons,
                hz_l28_polygons=hz_l28_polygons,
                dem=dem_accessor,
                distribution=distribution,
                params=params,
                osm_provenance=osm_provenance,
            )

    return write_published_local_outputs(
        out_dir,
        geojson_features=features,
        review_doc=review_doc,
        markdown=markdown,
        hashed_inputs=hashed_inputs,
        pins_sha256=pins_sha256,
        osm_provenance=osm_provenance,
    )
