# Synthetic fixtures

All data here is synthetic. The alerts use reserved example addresses and invented identifiers and text. The `seaside-sample` pack is a made-up 38-node coastal graph with two zones, four safe points, a bridge, and an isolated component. Its coordinates evoke a coast, and its roads and safe points were invented. Never use this data for navigation or emergency decisions.

## Golden vector format

The core runner discovers every JSON file directly under `fixtures/vectors`. Each file has `version: 1`, an `area` of `cap`, `geometry`, `rules`, or `router`, and a nonempty `cases` array. A case contains a stable `id` unique to its file plus `input` and `expected` fields. Use longitude then latitude in decimal degrees unless reading CAP XML, which uses latitude then longitude. Times use ISO 8601 with an offset. Distances are meters and ETAs are seconds.

| Area | Input | Expected |
| --- | --- | --- |
| CAP | `format` is `cap-xml` or `nws-geojson`. Use an inline `text` or `feature` respectively, or a path in `fixture` relative to this directory. For a GeoJSON fixture, select `featureIndex` from its FeatureCollection. | Parse result `ok` plus selected normalized fields for successful cases. Compare listed object fields recursively and arrays in sequence. Failures must report at least one error. |
| Geometry | `point`, `geometry`, and `nearDistanceM`, or `from` and `to` for a distance. | Listed values from `inside`, `zoneStatus`, `bbox`, `boundaryM` or `distanceM`. Compare distances within `toleranceM` where present. |
| Rules | A `Situation` object, evaluated with `rulesV1`. | Full decision including action, mode, matching row, and citation ID. Each table row has a case. |
| Router | A synthetic `pack` directory name and a `request` object passed to a router with default options. | Result status and, for reachable cases, target ID, distance within `toleranceM`, and ETA within 0.0000005 s. Selected cases check snap distance within 0.005 m and required or excluded path node IDs. |

Ports can replay these files from their own test runners without using TypeScript or any upstream network service. The sample distances and targets were derived independently by relaxing eligible directed edges forward from each start. The flat elevations keep baseline ETA comparisons repeatable. Separate tests cover slope, hazard preference, and step hints.
