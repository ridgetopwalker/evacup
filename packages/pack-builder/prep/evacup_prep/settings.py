"""Region-neutral configuration loading for EvacUp pack prep scripts.

Replaces the legacy single-region ``pack_settings.py``. All region, domain,
and path values must come from ``EVACUP_PACK_CONFIG`` (or an explicit config dict
or file path). No hard-coded region defaults exist anywhere in this module.
"""

from __future__ import annotations

import json
import math
import os
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

ENV_PACK_ROOT = "EVACUP_PACK_ROOT"
ENV_PACK_CONFIG = "EVACUP_PACK_CONFIG"
ENV_REAL_PUBLISHED_LOCAL_CONFIG = "EVACUP_REAL_PUBLISHED_LOCAL_CONFIG"

Bounds = tuple[float, float, float, float]
# An assembly area is a designated gathering place after evacuation. The
# filter selects which agency evacuation maps supply those points.
AssemblyMapFilter = tuple[str, ...] | Literal["*"]


class ConfigError(ValueError):
    """Raised when required pack preparation settings are missing or invalid."""


def parse_bounds(raw: Any, *, field: str = "domain") -> Bounds:
    """Validate and return a WGS84 bounding box ``(west, south, east, north)``."""
    if not isinstance(raw, Sequence) or isinstance(raw, (str, bytes)) or len(raw) != 4:
        raise ConfigError(f"{field} must be a 4-element [west, south, east, north] sequence")
    values: list[float] = []
    # Bounding boxes use WGS84 degrees. Reject boolean and non-finite values
    # before checking the edges so clipping gets an ordered numeric box.
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            raise ConfigError(f"{field} entries must be finite numbers")
        val = float(item)
        if not math.isfinite(val):
            raise ConfigError(f"{field} entries must be finite numbers")
        values.append(val)
    west, south, east, north = values
    # Only a single longitude interval is supported. A box crossing the
    # antimeridian would need to be split before passing through this parser.
    if not (-180.0 <= west < east <= 180.0):
        raise ConfigError(f"{field} longitude bounds must satisfy -180 <= west < east <= 180")
    if not (-90.0 <= south < north <= 90.0):
        raise ConfigError(f"{field} latitude bounds must satisfy -90 <= south < north <= 90")
    if east - west >= 180.0:
        raise ConfigError(f"{field} longitude span must be less than 180 degrees")
    return (west, south, east, north)


def normalize_assembly_map(raw: Any) -> AssemblyMapFilter | None:
    """Normalize ``assemblyMap`` into ``"*"`` (all maps) or a tuple of map names."""
    if raw is None:
        return None
    if isinstance(raw, str):
        cleaned = raw.strip()
        if not cleaned:
            raise ConfigError("assemblyMap string must be non-empty")
        if cleaned == "*":
            return "*"
        return (cleaned,)
    if isinstance(raw, Sequence) and not isinstance(raw, (bytes, bytearray)):
        names: list[str] = []
        # Use one wildcard for all maps and keep the first occurrence of each name.
        for entry in raw:
            if not isinstance(entry, str) or not entry.strip():
                raise ConfigError("assemblyMap list entries must be non-empty strings")
            cleaned = entry.strip()
            if cleaned == "*":
                raise ConfigError("Use assemblyMap='*' rather than '*' inside a list")
            if cleaned not in names:
                names.append(cleaned)
        if not names:
            raise ConfigError("assemblyMap list must not be empty")
        return tuple(names)
    raise ConfigError("assemblyMap must be '*', a non-empty string, or a non-empty list of strings")


def _extract_domain(config: Mapping[str, Any]) -> tuple[Bounds, dict[str, Any]]:
    """Normalize the pack's coverage box while retaining domain metadata for callers."""
    raw_domain = config.get("domain")
    # Accept the legacy top-level bounds key when no domain is specified.
    if raw_domain is None:
        raw_bounds = config.get("bounds")
        if raw_bounds is None:
            raise ConfigError("Config requires 'domain' (or 'bounds') with [west, south, east, north]")
        bounds = parse_bounds(raw_bounds, field="bounds")
        return bounds, {"bounds": list(bounds)}
    if isinstance(raw_domain, Mapping):
        if "bounds" not in raw_domain:
            raise ConfigError("domain mapping must include 'bounds'")
        bounds = parse_bounds(raw_domain["bounds"], field="domain.bounds")
        domain_meta = {str(k): v for k, v in sorted(raw_domain.items())}
        domain_meta["bounds"] = list(bounds)
        return bounds, domain_meta
    bounds = parse_bounds(raw_domain, field="domain")
    return bounds, {"bounds": list(bounds)}


# Path lookup and filesystem checks happen when the caller needs an input.
def _parse_paths(raw: Any) -> dict[str, str]:
    """Normalize configured path strings, leaving null entries out of lookup."""
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise ConfigError("'paths' must be a mapping of logical keys to relative or absolute paths")
    result: dict[str, str] = {}
    for key, value in sorted(raw.items(), key=lambda kv: str(kv[0])):
        if not isinstance(key, str) or not key.strip():
            raise ConfigError("Path keys must be non-empty strings")
        if value is None:
            continue
        if not isinstance(value, str) or not value.strip():
            raise ConfigError(f"Path value for {key!r} must be a non-empty string or null")
        result[key.strip()] = value.strip()
    return result


@dataclass(frozen=True)
class PackSettings:
    """Validated, region-neutral settings for pack input preparation."""

    # Relative paths use the pack root for both config loading and preparation.
    root: Path
    region: str
    bounds: Bounds
    domain: Mapping[str, Any]
    paths: Mapping[str, str]
    state: str | None = None
    assembly_map: AssemblyMapFilter | None = None
    topo_check_bounds: Bounds | None = None
    routes_archive_url: str | None = None
    sources: Mapping[str, Any] | None = None
    extra: Mapping[str, Any] | None = None

    def get_path(self, key: str) -> Path | None:
        """Return the configured Path for ``key`` if present in ``paths``, else ``None``."""
        raw = self.paths.get(key)
        if raw is None:
            return None
        candidate = Path(raw).expanduser()
        return candidate if candidate.is_absolute() else (self.root / candidate)

    def require_path(self, key: str) -> Path:
        """Return the configured Path for ``key`` or raise ``ConfigError`` if absent."""
        resolved = self.get_path(key)
        if resolved is None:
            raise ConfigError(f"Required path {key!r} is missing from config 'paths'")
        return resolved

    def pack_path(self, relative: str) -> Path:
        """Resolve ``relative`` via the most specific configured ``paths`` prefix, else under ``root``."""
        default = Path(relative)
        # Use the most specific override and preserve the unmatched tail. An absolute path's
        # parent walk ends at the filesystem root. For a relative path, skip the final "."
        # and fall back to root/relative if no override matches.
        for prefix in (default, *default.parents):
            prefix_key = prefix.as_posix()
            if prefix_key == ".":
                continue
            replacement = self.paths.get(prefix_key)
            if replacement is not None:
                base = Path(replacement).expanduser()
                if not base.is_absolute():
                    base = self.root / base
                tail = default.relative_to(prefix)
                return base / tail if str(tail) != "." else base
        return self.root / default


def settings_from_dict(config: Mapping[str, Any], *, root: str | Path | None = None) -> PackSettings:
    """Construct validated ``PackSettings`` from a decoded JSON config mapping."""
    if not isinstance(config, Mapping):
        raise ConfigError("Pack config must be a JSON object")

    raw_region = config.get("region")
    if raw_region is None:
        raw_region = config.get("regionName")
    if not isinstance(raw_region, str) or not raw_region.strip():
        raise ConfigError("Config requires a non-empty 'region' string")
    region = raw_region.strip()

    bounds, domain_meta = _extract_domain(config)
    paths = _parse_paths(config.get("paths"))
    assembly_map = normalize_assembly_map(config.get("assemblyMap"))

    raw_state = config.get("state", domain_meta.get("state"))
    state: str | None = None
    if raw_state is not None:
        if not isinstance(raw_state, str) or not raw_state.strip():
            raise ConfigError("'state' must be a non-empty string when provided")
        state = raw_state.strip().upper()

    topo_raw = config.get("topoCheckBounds")
    topo_check_bounds = parse_bounds(topo_raw, field="topoCheckBounds") if topo_raw is not None else None

    routes_url_raw = config.get("routesArchiveUrl")
    routes_archive_url: str | None = None
    if routes_url_raw is not None:
        if not isinstance(routes_url_raw, str) or not routes_url_raw.strip():
            raise ConfigError("'routesArchiveUrl' must be a non-empty string when provided")
        routes_archive_url = routes_url_raw.strip()

    # The state-specific runner checks source fields once it knows which layers
    # will be prepared.
    sources_raw = config.get("sources")
    sources: dict[str, Any] | None = None
    if sources_raw is not None:
        if not isinstance(sources_raw, Mapping):
            raise ConfigError("'sources' must be a JSON object when provided")
        sources = {str(k): v for k, v in sorted(sources_raw.items(), key=lambda kv: str(kv[0]))}

    resolved_root = Path(root).expanduser() if root is not None else Path.cwd()
    known = {
        "region",
        "regionName",
        "domain",
        "bounds",
        "paths",
        "state",
        "assemblyMap",
        "topoCheckBounds",
        "routesArchiveUrl",
        "sources",
    }
    # Keep adapter-specific options available without introducing region defaults here.
    extra = {str(k): v for k, v in sorted(config.items()) if k not in known}

    return PackSettings(
        root=resolved_root,
        region=region,
        bounds=bounds,
        domain=domain_meta,
        paths=paths,
        state=state,
        assembly_map=assembly_map,
        topo_check_bounds=topo_check_bounds,
        routes_archive_url=routes_archive_url,
        sources=sources,
        extra=extra or None,
    )


def load_settings(
    config_path: str | Path | None = None,
    *,
    env: Mapping[str, str] | None = None,
) -> PackSettings:
    """Load ``PackSettings`` from ``config_path`` or ``EVACUP_PACK_CONFIG``.

    Raises ``ConfigError`` if neither ``config_path`` nor ``EVACUP_PACK_CONFIG``
    is provided, or if the file is missing or invalid.
    """
    environ = os.environ if env is None else env
    # See docs/PREP-SCRIPTS.md, Environment variables. Relative config and data
    # paths share the pack root, even when the config lives in a subdirectory.
    raw_root = environ.get(ENV_PACK_ROOT)
    root = Path(raw_root).expanduser() if raw_root else Path.cwd()

    cfg_spec = config_path if config_path is not None else environ.get(ENV_PACK_CONFIG)
    if not cfg_spec:
        raise ConfigError(
            f"{ENV_PACK_CONFIG} must be set (or pass config_path explicitly); no default region exists"
        )
    cfg_path = Path(cfg_spec).expanduser()
    if not cfg_path.is_absolute():
        cfg_path = root / cfg_path
    if not cfg_path.is_file():
        raise ConfigError(f"Pack config file not found: {cfg_path}")

    try:
        with cfg_path.open("r", encoding="utf-8") as stream:
            data = json.load(stream)
    except json.JSONDecodeError as exc:
        raise ConfigError(f"Invalid JSON in pack config {cfg_path}: {exc}") from exc

    return settings_from_dict(data, root=root)
