# DOGAMI is the Oregon Department of Geology and Mineral Industries. WA DNR
# is the Washington Department of Natural Resources, whose Digital Data
# Series 22 (DS-22) layers supply the Washington vector inputs here.
# A digital elevation model (DEM) is a grid of terrain heights. An assembly
# area is a gathering place after evacuation. OpenStreetMap (OSM) supplies
# map data for geocoding through a local PBF extract, a compact binary file.
"""CLI entrypoint for ``python -m evacup_prep``."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .candidate_review import DemReadError
from .oregon import run_oregon_prep
from .osm_geocode import OsmReadError
from .published_local import (
    DistributionGateError,
    HazardDataError,
    PinMismatchError,
    SourceDocumentError,
    run_published_local_cli,
)
from .settings import ConfigError, load_settings
from .washington import compute_wa_5m_grid_spec, resample_wa_dem_3m_to_5m, run_washington_prep


def _build_parser() -> argparse.ArgumentParser:
    """Expose file-based commands for use by the offline pack build."""
    parser = argparse.ArgumentParser(
        prog="python -m evacup_prep",
        description="Prepare Oregon (DOGAMI) or Washington (WA DNR DS-22) EvacUp pack inputs.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # Both agency vector adapters accept the same pack configuration and output flags.
    for cmd in ("oregon", "washington"):
        p = sub.add_parser(cmd, help=f"Run {cmd} input preparation from EVACUP_PACK_CONFIG.")
        p.add_argument("--config", type=Path, default=None, help="Path to pack config JSON.")
        p.add_argument("--out", type=Path, default=None, help="Output directory for prepared files.")

    p_grid = sub.add_parser(
        "wa-dem-grid",
        help="Print deterministic WA 5 m resample grid metadata (no GIS deps required).",
    )
    p_grid.add_argument("--config", type=Path, default=None, help="Path to pack config JSON.")

    p_warp = sub.add_parser(
        "wa-dem-resample",
        help="Resample WA_South 3 m GeoTIFF to 5 m bilinear grid (requires rasterio+numpy).",
    )
    p_warp.add_argument("--config", type=Path, default=None, help="Path to pack config JSON.")
    p_warp.add_argument("--src", type=Path, required=True, help="Input WA_South 3 m GeoTIFF.")
    p_warp.add_argument("--dst", type=Path, required=True, help="Output 5 m GeoTIFF.")

    p_pub = sub.add_parser(
        "published-local",
        help="Geocode published local assembly areas from pinned OSM PBF and run v3 §9 candidate review.",
    )
    p_pub.add_argument("--doc", type=Path, required=True, help="Path to published-local source JSON.")
    p_pub.add_argument("--pbf", type=Path, required=True, help="Path to pinned local OSM .pbf file.")
    p_pub.add_argument("--hz", type=Path, required=True, help="Path to WA L29 hazard GeoJSON.")
    p_pub.add_argument("--hz-l28", type=Path, default=None, help="Optional WA L28 hazard GeoJSON.")
    p_pub.add_argument("--dem", type=Path, required=True, help="Path to pinned DEM GeoTIFF.")
    p_pub.add_argument("--out", type=Path, required=True, help="Output directory for proposal artifacts.")
    p_pub.add_argument(
        "--distribution",
        choices=("local", "preview", "public"),
        required=True,
        help="Distribution mode; 'public' fails if any entry has lawyerCleared=false.",
    )
    # The runner requires pins so it can report a missing pin file after
    # checking the source document and its public distribution clearance.
    p_pub.add_argument(
        "--pins",
        type=Path,
        default=None,
        help="Required JSON of expected SHA-256 pins for production inputs (pbf, hz, dem, doc, and hzL28 if provided).",
    )
    p_pub.add_argument("--params", type=Path, default=None, help="Optional candidate-checks params JSON.")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Run the selected preparation command and return its process status."""
    parser = _build_parser()
    args = parser.parse_args(argv)

    # The brochure workflow takes explicit local inputs and a distribution mode
    # independent of regional settings.
    if args.command == "published-local":
        try:
            summary = run_published_local_cli(
                doc_path=args.doc,
                pbf_path=args.pbf,
                hz_path=args.hz,
                hz_l28_path=args.hz_l28,
                dem_path=args.dem,
                out_dir=args.out,
                distribution=args.distribution,
                pins_path=args.pins,
                params_path=args.params,
            )
        # Send expected input and release-gate failures to stderr so stdout remains
        # available for a machine-readable build summary.
        except (
            DistributionGateError,
            PinMismatchError,
            SourceDocumentError,
            HazardDataError,
            OsmReadError,
            DemReadError,
            ConfigError,
        ) as exc:
            sys.stderr.write(f"ERROR: {exc}\n")
            return 2
        sys.stdout.write(json.dumps(summary, sort_keys=True, indent=2) + "\n")
        return 0

    settings = load_settings(args.config)

    if args.command == "oregon":
        summary = run_oregon_prep(settings, output_dir=args.out)
    elif args.command == "washington":
        summary = run_washington_prep(settings, output_dir=args.out)
    # Inspect grid placement without reading or writing a digital elevation model.
    elif args.command == "wa-dem-grid":
        summary = compute_wa_5m_grid_spec(settings.bounds).to_metadata()
    elif args.command == "wa-dem-resample":
        summary = resample_wa_dem_3m_to_5m(args.src, args.dst, settings.bounds)
    else:  # pragma: no cover
        parser.error(f"Unknown command {args.command!r}")
        return 2

    sys.stdout.write(json.dumps(summary, sort_keys=True, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
