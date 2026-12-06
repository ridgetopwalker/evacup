"""CLI entrypoint for ``python -m evacup_prep``."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .oregon import run_oregon_prep
from .settings import load_settings
from .washington import compute_wa_5m_grid_spec, resample_wa_dem_3m_to_5m, run_washington_prep


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m evacup_prep",
        description="Prepare Oregon (DOGAMI) or Washington (WA DNR DS-22) EvacUp pack inputs.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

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

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    settings = load_settings(args.config)

    if args.command == "oregon":
        summary = run_oregon_prep(settings, output_dir=args.out)
    elif args.command == "washington":
        summary = run_washington_prep(settings, output_dir=args.out)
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
