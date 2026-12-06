# EvacUp Area Rules (v3)

This document summarizes the deterministic EvacUp area-generation rules (`area-rules-v3`) and records the proposed Amendment A2 thresholds for in-extent evacuation targets.

## Guiding principle

Areas are never predefined. Deterministic rules generate areas from pinned source data so residents and visitors can reach an evacuation assembly area as simply as possible, judged practically.

- Areas form from **walking only** (no drive edges in area formation).
- No 20-minute hard cutoff: cells farther than `farFlagSec` are kept and flagged `farFromAssemblyPoint`, never dropped.
- State lines are hard boundaries: Oregon (DOGAMI, `disclaimerSet: "dogami-or"`) and Washington (WA DNR / WGS DS-22, `disclaimerSet: "wadnr-wa"`, `zoneSemantics: "modeled-inundation"`) never mix in one pack.
- Only the signed pack byte cap (`capBytes` / `perFileMaxBytes`) splits an area that would otherwise stay together.

## Parameters `K` (v3 defaults)

All travel times are **integer seconds** (`round_half_even` per edge before summing). Coordinates are quantized to `1e-7` degrees before fixed-precision validity checks. Every tie-break ends in ascending lexicographic `sourceId` or cell ID order.

| Key | Default | Role |
| --- | --- | --- |
| `gridM` | `100` | Fixed 100 m origin grid cell size (reference latitude: OR 45.0 deg, WA 46.5 deg). |
| `walkSpeedMps` | `1.1` | Area formation walk speed (with uphill-only Tobler-style grade penalty from DEM). |
| `auditWalkSpeedMps` | `0.8` | Audit reporting only; never changes generated areas. |
| `epsilonSec` | `120` | Choice-set tolerance (`t <= t_best + epsilonSec`). |
| `minLinkSupportCells` | `3` | Minimum shared-choice or adjacent-catchment cells required for a point link. |
| `gapMergeMaxWalkM` | `2,500` | Maximum non-hazard continuous-road headland gap merged between clusters (weight 1). |
| `farFlagSec` | `1,200` | Display flag threshold (20 min at `walkSpeedMps`); never drops cells or cuts links. |
| `snapMaxM` | `30` | Maximum point-to-walk-edge snap distance. |
| `footprintBufferM` | `500` | Geodesic buffer around points, cells, shortest-path nodes, and tier-2 extents. |
| `bboxSnapDeg` | `0.005` | Outward footprint bbox snap grid. |
| `capBytes` | `27,640,539` | Hard final signed pack byte cap. |
| `warnBytes` | `24,500,000` | Budget report warning threshold. |
| `perFileMaxBytes` | `26,214,400` | Per-file limit (25 MiB Cloudflare Pages cap). |
| `spanWarnM` | `25,000` | Report-only diameter warning (never splits). |
| `nameRadiusM` | `24,140.16` | Town/county naming radius (15 mi). |
| `nameSecondShare` | `0.25` | Minimum cell-weight share for `"Top - Second"` display names. |

## Point tiers and Amendment A1 / A2 target evaluation

- **Tier 1:** Official agency data (DOGAMI O-13-19 assembly areas, WA DNR DS-22 L26 `Post-tsunami assembly area`, and confirmed built VES).
- **Tier 2:** Published local assembly areas from an agency document (e.g. the 2014 WA DNR Ocean Park brochure), geocoded solely from pinned OSM data with method provenance.
- **Amendment A1:** Per-point exclusion applies **only** when a point is not accessible at all (no walking path and no vehicle access). Sitting inside a modeled flooding extent does not by itself exclude a point; eligibility is evaluated relative to the user's starting location.
- **Amendment A2 (Lawyer W6 re-review, CLEAR WITH CONDITIONS):** Implemented in [in-extent-target.ts](../packages/core/src/rules/in-extent-target.ts) and [in-extent-target-copy.ts](../packages/core/src/rules/in-extent-target-copy.ts):
  1. An in-extent point qualifies as a target only when the trip improves the user's position: the route ends outside the modeled extent, **or** the point is higher than the user's start by at least `ELEVATION_MARGIN_M`. Unknown elevation (start or point) never qualifies on elevation.
  2. Never pick an in-extent point for a user who starts outside the modeled extent.
  3. When a reachable out-of-extent assembly area or high ground is "about as close" (within `OUT_OF_EXTENT_PREFERENCE_SEC`), prefer the out-of-extent target.
  4. Exclude a point on per-point grounds only if unreachable (no walking path and no vehicle access). Exact time ties break by Tier 1 over Tier 2, then ascending lexicographic `sourceId`.
  5. Return persistent hazard-wording and confirm flags with the target: manual picks of an in-extent point keep the existing hazard-pick confirm; auto-selected GO NOW targets get no confirm.
  6. Never claim out of danger, never use the word "safe", and in Washington never use "evacuation zone" (use "modeled flooding area" / "tsunami hazard area").

## A2 thresholds (proposed; Sean/Lawyer to confirm)

> **Status: Proposed.** Sean and Lawyer must confirm these values, and **Lawyer re-checks the threshold before any public release.**

| Constant | Proposed value | Module | Meaning |
| --- | --- | --- | --- |
| `ELEVATION_MARGIN_M` | **`3` m** (~9.8 ft) | `packages/core/src/rules/in-extent-target.ts` | Minimum elevation gain (`point.elevationM - start.elevationM >= 3`) required for an in-extent point to qualify on elevation when its route does not end outside the modeled extent. |
| `OUT_OF_EXTENT_PREFERENCE_SEC` | **`120` s** (2 min) | `packages/core/src/rules/in-extent-target.ts` | Maximum additional travel time within which a reachable out-of-extent assembly area or high ground is considered "about as close" and preferred over a nearer in-extent candidate. |

### Rationale for `ELEVATION_MARGIN_M = 3`

EvacUp samples node elevations from NOAA coastal 5 m DEMs (with WA_South 3 m bilinearly resampled to 5 m) and USGS 3DEP 1/3 arc-second (~10 m) gap-fill tiles, bilinearly resampled onto a `0.0001` deg (~8-11 m) grid rounded to `0.1` m and bilinearly interpolated at routing nodes. USGS 3DEP non-vegetated vertical accuracy is specified at <= 0.53 m RMSEz (~1.04 m at 95% confidence, and ~1.5-2.0 m in vegetated coastal terrain), NOAA coastal DEMs carry ~0.3-1.0 m vertical uncertainty near beaches and dunes, and typical GPS/snap horizontal offsets on sloped ground add ~0.5-1.5 m. Taking the difference of two independent DEM samples (`point - start`) combines their uncertainties to roughly 1.8-2.6 m at 95% confidence after resampling and 0.1 m rounding. Setting `ELEVATION_MARGIN_M = 3` m sits cleanly above that vertical noise floor so flat ground is never falsely treated as meaningfully higher, while remaining attainable on low-relief coastal dune ridges such as the Long Beach north peninsula. Unknown elevations (`null`, `undefined`, `NaN`, or non-finite) never satisfy this check. Lawyer re-checks this threshold before any public release.

### Rationale for `OUT_OF_EXTENT_PREFERENCE_SEC = 120`

Defining "about as close" as `outOfExtentTimeSec <= inExtentTimeSec + 120` (integer seconds, inclusive) reuses the v3 §2.1 choice-set tolerance (`epsilonSec = 120`, 2 minutes). A user who can reach an out-of-extent assembly area or high ground within two minutes of the travel time to an in-extent point is always routed out of the modeled flooding extent; only when every reachable out-of-extent option is more than 120 seconds farther away can a qualifying in-extent point win.

## Verbatim A2 copy (Lawyer W6 re-review, 2026-12-05)

Defined in [in-extent-target-copy.ts](../packages/core/src/rules/in-extent-target-copy.ts). Accessible names carry the same lines. Keep `'Approximate location.'` and Q2.2/Q2.3 lines untouched in their existing surfaces.

- **Point sheet:** `Assembly area listed by local officials. It's inside the modeled flooding area, and its edges aren't exact. EvacUp suggests it only when it's a better place to go than where you are. If you can get higher or farther inland, do that.`
- **Route/nav card** (persistent under `To {point name}`): `This assembly area is inside the modeled flooding area. Keep going higher or farther inland if you can. Follow official instructions.`
- **GO NOW** (under destination; button sub stays `to {point name}`): `Inside the modeled flooding area. This is the best match EvacUp found from here. If you can get higher or farther inland, do that.`
- **Arrival (WA in-extent):** `You've arrived at {point name}. It's inside the modeled flooding area. Go higher or farther inland if you can, and follow official instructions.`
