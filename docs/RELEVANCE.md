# EvacUp M1 relevance policy

The regional pack builder limits downloads to **25 MB (25,000,000 bytes)**, including the manifest. Relevance follows the decisions the app supports in an evacuation.

| Class | Content and reason | Handling |
| --- | --- | --- |
| **S — safety-critical** | Information needed to decide whether to evacuate or to find a way out. | Keep in the offline pack or, for live alerts, the regional snapshot. Keep it accessible in the UI. |
| **H — helpful** | OSM basemap detail such as street names, coastline and water for orientation, and context copies of roads, paths and bridges. USGS 3DEP contours and hillshade help users read terrain. The live NWS hourly strip helps users judge near-term conditions. | Keep pack layers within the download budget. Simplify or omit helpful pack content as space requires. Show the age of live forecasts. |
| **X — excluded** | Shops, amenities, points of interest, building detail, decorative land use and transit add detail outside M1 evacuation tasks. Multi-day trip forecasts and animated radar exceed the near-term weather need. ODOT road closures are outside M1 scope. | Exclude from downloads and display. |

## Safety-critical content

- DOGAMI Local (XXL1 Cascadia) and Distant (AKmax) tsunami evacuation zones and Outside Hazard Area polygons, with the source release. These identify which official zone applies.
- DOGAMI assembly areas and other official safe points, plus computed outside-zone boundary nodes. These supply destinations.
- The walkable and drivable network connecting evacuation zones to safe points. Preserve passable paths, stairs and trails, bridge flags, and official evacuation route lines where available. These describe access and crossings.
- Elevation for every routing node. This supports high-ground checks and grade-adjusted walk times.
- Official DOGAMI OTGC wave-arrival times for Seaside. These support time budgets and comparison with modeled walking times.
- Live tsunami warnings, advisories and watches, evacuation orders, flood and coastal flood alerts, and feed last-heard times. The regional snapshot carries these separately from the offline pack.
- Source, dataset version, license and credit line for every layer, plus the EvacUp disclaimer directing users to follow officials and identifying EvacUp as an unofficial source.

Keep the safety routing network, elevations, and bridge flags in the core data even when a basemap copy is simplified. Under budget pressure, reduce helpful render detail or omit helpful files such as hillshade or contours first. Any file containing safety-critical content is class S. When the S files and manifest alone exceed the limit, fail the build.

## Schema and builder contract

Schema v2 adds optional `class` on each file entry, `retrievedAt` on each source, and a `safetyInventory` path on the manifest. The pack builder labels every file and sets the inventory path to `safety-inventory.json`. The reference resolves to a class-S entry in `files` with its byte length and SHA-256. A verifier authenticates the manifest, then verifies the inventory bytes against that entry like any other pack file.

The reader accepts schemas v1 and v2. `packSignaturePayload` encodes UTF-8 JSON in a fixed field order and preserves array order. The v2 payload additionally binds retrieval time and pinned input provenance, file class and license metadata, attribution, distribution, pack version, bounds and the inventory path when present. Both versions bind the signature algorithm and key ID and omit the signature value. The v1 payload uses the original fields and ordering.

Write a source manifest identifying every input feature read by layer, including features outside the pack area. Derive the inventory's intersecting input IDs from that source manifest and the output IDs from the actual artifacts. Record one `SafetyInventory.layers` entry per S source layer, including an empty layer when the clipping area has no matches.

| Inventory field | Meaning |
| --- | --- |
| `sourceId`, `dataset`, `version` | Layer identifier and dataset release from the source metadata. |
| `inputFeatureIds` | Unique stable IDs of source features intersecting the pack area. |
| `outputFeatureIds` | The same source IDs for features represented in the pack. Count a clipped multipart feature or a way emitted as multiple graph edges once. |
| `exclusions` | One `{ featureId, reason }` for each intersecting feature intentionally omitted, such as a duplicate of another named record. Record nonintersecting features in the source manifest. |
| `geometryFeatureIds` | IDs of retained polygon and line features. Supply each comparison to the checker with the clipped source geometry and the final geometry under the same source and feature IDs. |
| `officialSafePoints` | Records linking the source `featureId` to its pack `safePointId`. Include an `unreachableReason` when there is no route from an in-zone graph node. Set `builtVes: true` only when the official source confirms the structure is built. |

The builder passes the inventory, geometry comparisons, fixed zone test points, pack safe points, routing graph, in-zone graph node IDs, and measured file metadata to `checkSafetyInvariants`. It fails on any returned failure code. The checker uses the supplied source evidence and artifact metadata. The builder establishes which layers and features intersect, verifies their provenance, and measures or hashes the actual files.

## Build-failing invariants

1. **Conservation.** In each S layer, output IDs equal intersecting input IDs minus itemized exclusions with nonblank reasons. Each ID is counted once. A feature moved to another source ID, replaced by an unrelated feature, or lost without explanation fails.
2. **Geometry fidelity.** Every inventoried polygon or line comparison must be present. Keep corresponding parts and polygon rings in the same order. Over each pair, the core measures each vertex against the opposite geometry's segments in both directions using a local projection. The limit is **2 m**. Every fixed zone test point must have the same containment result for the source and output polygon, including near boundaries and holes. This is a sampled M1 check. Establish fixed Seaside test points using the official source when building with real data.
3. **Official safe-point reachability.** Each official point must be represented and linked by `nodeId` to a graph node reachable over a directed, open route from an in-zone node in a single mode, walking or driving. Record a reason when unreachable. If an official point is absent from the pack, conservation also requires an itemized exclusion.
4. **Built vertical evacuation structures.** A pack point of kind `ves` requires a matching official source record confirming that it is built. Exclude planned and unbuilt structures.
5. **UI toggle safety.** While a GO or GO NOW decision is active, users must be able to see the S layers. The UI stream tests this. Helpful layers can be hidden.
6. **Alert safety.** Stale or failed alert feeds yield `no-data` and a prompt to follow officials, retaining the last-heard time when known. The Worker stream tests this.
7. **Budget.** Sum all file bytes and the manifest bytes. For a trim, compare complete before and after snapshots. Only H files can be removed or simplified, and every S payload file keeps the same path, class, size and digest. Regenerate attribution for the retained payload and measure the updated manifest with its signature. Fail if the trimmed download still exceeds 25 MB or if trimming changes an S file.

The synthetic conservation and budget vectors run in both the test suite and the browser-bundle smoke check. [Safety vectors](../fixtures/vectors/safety.v1.json)
