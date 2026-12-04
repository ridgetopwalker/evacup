# Synthetic fixtures

The rule, alert, and routing fixtures are synthetic. The alerts use reserved example addresses and invented identifiers and text. The `seaside-sample` pack is a made-up 38-node coastal graph with two zones, four safe points, a bridge, and an isolated component. Never use this data for navigation or emergency decisions. The staged PMTiles metadata samples have separate upstream provenance. [Pack builder fixtures](pack-builder/README.md)

`alerts/` contains synthetic feed-shape samples for the Worker poller. `nws-seaside.geojson` contains warning, advisory, watch, update, cancel, Exercise and Test features. The two NTWC CAP documents simulate a warning for a coastal segment and its cancellation. The Worker tests replay these files through an injected fetch function.

## Golden vector format

The core runner discovers every JSON file directly under `fixtures/vectors`. Each file has `version: 1`, an `area` of `cap`, `geometry`, `rules`, `router`, or `safety`, and a nonempty `cases` array. A case contains a stable `id` unique to its file plus `input` and `expected` fields. Use longitude then latitude in decimal degrees unless reading CAP XML, which uses latitude then longitude. Times use ISO 8601 with an offset. Distances are meters and ETAs are seconds.

| Area | Input | Expected |
| --- | --- | --- |
| CAP | `format` is `cap-xml` or `nws-geojson`. Use an inline `text` or `feature` respectively, or a path in `fixture` relative to this directory. For a GeoJSON fixture, select `featureIndex` from its FeatureCollection. | Parse result `ok` plus selected normalized fields for successful cases. Compare listed object fields recursively and arrays in sequence. Failures must report at least one error. |
| CAP alert folding | `format` is `active-alerts`. Parse the ordered CAP XML paths in `fixtures` relative to this directory, then pass the alerts and `now` to `getActiveAlerts`. | `activeAlerts` contains the resulting alerts in order. Compare listed object fields recursively and require equal array lengths and order. |
| Geometry | `point`, `geometry`, and `nearDistanceM`, or `from` and `to` for a distance. Supply `zoneSet` with pack `zones` to classify tsunami membership across polygons. | Listed values from `inside`, `zoneStatus`, `bbox`, `boundaryM` or `distanceM`. Compare distances within `toleranceM` where present. |
| Rules | A `Situation` object evaluated with `rulesV1`, or an object with `table` and `situation` to evaluate a custom table. | Full decision including action, mode, matching row, and citation IDs. Each row in `rulesV1` has a case. |
| Router | A `request` object with either a synthetic `pack` directory name or an inline `graph` and `safePoints`. Inline cases may include `options.hazardZone`. Edge `coordinates` are in travel order. | Result status and, for reachable cases, target ID, distance within `toleranceM`, and ETA within 0.0000005 s. Where supplied, check snap distance within 0.005 m, required or excluded node IDs, and exact ordered `pathNodeIds`, `coordinates`, and `steps`. |
| Safety | A `SafetyInvariantInput` with source inventory, graph, safe points, geometry evidence and file metadata. The conservation and budget vectors use synthetic records and byte counts, with an optional `trimmedPack` describing the final candidate. | Compare `ok` and the ordered `failureCodes` array from `checkSafetyInvariants`. |

Ports can replay these files from their own test runners without using TypeScript or any upstream network service. The sample pack distances and targets were derived independently by relaxing eligible directed edges forward from each start. The inline graphs cover grade, hazard preference, and turn hints along curved edges. Step distances measure the distance to the next instruction.
