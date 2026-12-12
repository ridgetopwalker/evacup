# Walk-time calibration

The Node-only harness in `@evacup/pack-builder` replays the core walking router from fixed starts inside the Local tsunami evacuation zone. It uses the default 1.12 m/s and repeats the routes at DOGAMI O-15-02's modeled 4 ft/s (rounded to 1.22 m/s). Both use the existing core grade factor and Local zone routing preference. The 1.22 m/s comparison pace is available for other regional reference data. The report recommends a setting for review. The harness is for local analysis.

## Run the synthetic example

```sh
npm run build
calibration_dir=$(mktemp -d)
node packages/pack-builder/dist/cli.js calibrate \
  --pack fixtures/packs/seaside-sample \
  --allow-unsigned \
  --design fixtures/walk-time-calibration/design.json \
  --reference fixtures/walk-time-calibration/reference.json \
  --oracle fixtures/walk-time-calibration/oracle.json \
  --out "$calibration_dir/reports"
```

All inputs in the example are invented, including the comparison results labeled Valhalla. The bridge closure exercises a detour. The time cutoffs exercise reachability changes between the two paces.

The CLI accepts a local schema-v1 or schema-v2 pack directory and verifies the manifest signature against the bundled trusted keys by default. Pass `--allow-unsigned` to skip signature verification for an unsigned development fixture. The core pack reader still checks the recorded file sizes and hashes for the files it reads. Give `--out` a new directory whose parent exists and is outside the pack. It receives `calibration.md` and `calibration.json`. Pack files are opened for reading.

## Prepare the design and observations

Use WGS84 positions in `[longitude, latitude]` order, distances in meters and times in seconds. Keep a copy of the pack version and the exact input files so the run can be repeated.

| File | Fields |
| --- | --- |
| Design | `seed` (unsigned 32-bit integer), `sampleCount`, `candidates` (array of `{id, coordinates}`), and `scenarios` (array of `{id, closedEdgeIds}`). Use analyst-assigned candidate IDs and keep every candidate inside the Local zone. |
| Reference | `source` (`synthetic`, `dogami-o-15-02` or `regional`), optional `name` for the reference dataset, `version` (dataset release and preparation identifier), and `scenarios` (comparison entries described below). |
| Oracle | `engine` (`valhalla` or `graphhopper`), optional `name` for the oracle run, `version` (engine build and run identifier), `synthetic` (boolean), and `scenarios` with the same comparison entry format. Omit `--oracle` until results are available. |

Candidate and scenario IDs use letters, digits, periods, underscores and hyphens, starting with a letter or digit. The harness ranks candidates by the hexadecimal SHA-256 of the UTF-8 string `<decimal seed>:<candidate id>` and takes the first `sampleCount`. Every scenario uses those starts in the same order. A sample covers the candidate frame supplied by the analyst. Record how you built it and include starts on both sides of bridges and across the relevant elevations when preparing the real study.

Use an empty closure list for `bridges-intact`. Supply the affected directed edge IDs from the same graph for `bridges-out`, including both directions of a two-way bridge. The harness checks IDs against the graph and reports the closure count. Keep the exact closure list in the local design file for replay.

Each comparison entry has a matching scenario `id` and a `samples` array, which may be empty. A sample has a `startId` from the design and any available `reachable` boolean, `etaSeconds`, `distanceM`, and route `destination` position. Populate route time, distance and destination from a route for that start and scenario. Export the available values for the official routes in local GIS preparation. Keep the geometry and source IDs in their source files.

Set `timeLimitSeconds` when comparing reachability within a time budget. With a cutoff, the scenario can also supply `reachableArea` as a GeoJSON Polygon or MultiPolygon covering the modeled reachable portion of the study area. Only use an area that completely covers the study question for the sampled starts. The harness uses explicit reachability first, area membership second, and the supplied ETA third. Outside a supplied reachable area counts as unreachable when no explicit value is available. With no cutoff, an observed ETA implies a route exists. With no evidence for a start, its reachability is unknown. An unpopulated scenario supplies no comparison.

For a real run, prepare the regional reference routes and reachable areas off the box. The Seaside example uses O-15-02. Match the starts by coordinates and record how each observation was extracted. A first run with an empty reference `scenarios` array and no oracle produces the exact start list for this step. Run Valhalla or GraphHopper off the box with the same starts, bridge assumptions and eligible destinations. Record the oracle network vintage, pedestrian costing, destination and snapping rules in the run notes. Feed its exported JSON to the harness. All calibration reads and writes are local.

## Read the results

Each scenario lists the routed coordinates, distance, ETA and nearest-node snap distance at both paces. The ETA covers the snapped graph route. Review snap distances, destination offsets and changes in distance before attributing an ETA difference to walking speed. The two paces scale the same grade model, and the reference and oracle may use different paths, destinations or grade assumptions.

Reachability uses the comparison source's cutoff when supplied and route existence otherwise. The summary counts agreements, false reachable and false unreachable over starts with evidence. ETA and distance comparisons use paired values and report EvacUp minus the comparison value. The JSON gives the counts, signed means, mean absolute differences and ranges per scenario and pace. Destination offsets are straight-line distances between route endpoints. A route that misses a cutoff can still contribute to the timed comparison if both ETAs exist.

Synthetic inputs and missing independent time comparisons lead to retaining 1.12 m/s and the current grade factor. For paired real-source observations, the harness considers 1.22 m/s for independent review if mean absolute ETA error improves in at least one comparison and no comparison shows higher ETA error or more reachability errors. The grade factor stays the same in both runs. A change to the core needs review.

## Local data handling

Reports carry `distribution: "local-only"` and stay outside published packs. For DOGAMI O-15-02 results, the reports use the pack's route license, URL and source credit when available. Without that source metadata they identify the reference and mark the license metadata unavailable. Both cases carry the DOGAMI disclaimer and non-endorsement notice. Route geometry and scalar comparison results are paired in memory by analyst-assigned start and scenario. The reports omit graph node and edge IDs, target safe-point IDs and DOGAMI feature IDs. The calibration command writes no pack layers or pack indexes.

See the pack builder's source separation and local build requirements for the real pack. [Pack builder](PACK-BUILDER.md)
