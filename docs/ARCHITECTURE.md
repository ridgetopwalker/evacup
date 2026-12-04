# M0 architecture

## Core and alerts

`packages/core/src/index.ts` exports the shared API. `npm test` runs Vitest under Node against the source. During `npm run build`, esbuild uses `--platform=browser` to bundle the core entry point and its dependencies, including the rules JSON, into `packages/core/dist/browser.js`. The core build then runs a Node smoke script that imports the bundle and checks geometry, CAP parsing, rules, and routing. Run `npm run smoke:browser` from the repository root to repeat the smoke check after building. An in-browser test run is deferred to M1. Node fixture adapters are test code.

The geometry module uses longitude then latitude in decimal degrees. Polygon and hole boundaries count as inside. Hole interiors count as outside, with proximity measured to the nearest ring. The boundary calculation uses a local equirectangular projection suitable for local packs. Longitude unwrapping handles short antimeridian crossings. Bounding boxes report coordinate extrema in the input longitude frame. Haversine distance uses a mean Earth radius of 6,371,008.8 meters.

The CAP XML parser accepts prefixed names, decodes XML entities and CDATA, and rejects DTDs. It supports the CAP alert subset represented by the shared types. The NWS parser accepts a GeoJSON Feature or replays each FeatureCollection entry through `parseNwsAlertCollection`. It preserves null-geometry areas and defaults the scope of public NWS API input to Public if omitted. The normalized content hash is FNV-1a 64 over UTF-8 JSON from the normalized fields, for deduplication. It provides no authenticity guarantee.

`parseCapXml` limits the original input to 1,048,576 UTF-16 code units, 50,000 elements, and 64 levels of element nesting by default. The root counts as depth 1, and self-closing elements count toward both limits. Set `maxInputChars`, `maxElements`, or `maxDepth` in the optional second argument to override a limit. `parseNwsAlertCollection` accepts up to 1,000 features by default and takes a `maxFeatures` override in its second argument. Overrides must be nonnegative safe integers. An exceeded limit returns a parse error. An oversized FeatureCollection returns one collection-level error before parsing features.

Fold a batch with `getActiveAlerts` before evaluating rules. References identify the sender, message ID and send instant. The fold sorts by send time, isolates status streams, and removes only precisely referenced messages. It also removes expired info blocks, while preserving the original content hash as the message fingerprint. Retain the relevant message history when refolding to apply updates and cancels. The caller classifies alerts by hazard and locality and supplies feed and pack freshness.

## Packs

A schema-v1 pack has a `manifest.json` and the hashed data files `zones.json`, `safe-points.json` and `graph.json`. Other files may be listed for bulk verification. `PackSource.getRange` takes a zero-based start and exclusive end. Node files, browser storage/fetch and R2 can implement the same source contract. Whole-file validation reads bytes, checks length and SHA-256, then validates JSON before returning typed data. Partial reads by themselves cannot establish whole-file integrity.

Verify the manifest against an independently trusted public key before using a production pack. When a verifier is configured, `readManifest` and the three data loaders use one cached signature decision. They reject unsigned or invalid signatures with `PackSignatureError`. The sample pack has an empty signature field and is intentionally unsigned. A reader accepts it with no verifier configured or with `allowUnsigned: true`. Start with a new reader for a replacement pack. The signature payload is the UTF-8 output of `packSignaturePayload`, with fixed schema field order, list order preserved, and the signature algorithm and key ID bound into the payload. The signature value itself is omitted. A caller may supply a trusted per-pack `minimumBuiltAt` as a rollback floor. Production key provision, signing, and persisted rollback state are future work.

## Routing

The router builds reverse adjacency for the directed graph and runs a backward, multi-source Dijkstra search from eligible safe points. Paths use edges that allow the requested mode, remove closures, and exclude water-flagged edges when `avoidWater` is set. Supply both directional edge IDs when closing a bridge represented by two edges. The search stops when the snapped start is settled or the queue is exhausted.

With a supplied hazard polygon, the router minimizes increases in sampled distance inside the boundary first, then travel time. It samples edge vertices and segment midpoints. This is a routing preference, with limited coverage on long or curved segments. Computed boundary targets must be outside a supplied hazard polygon. The pack supplies official points and any computed elevations and thresholds. Remaining ties select the lexicographically smallest target ID. The nearest graph-node snap distance is reported separately from graph distance and ETA.

Walking defaults to 1.12 m/s with a normalized Tobler-like speed factor `exp(-3.5 * (abs(grade + 0.05) - 0.05))`, clamped to 0.2–1.2. Grade is signed rise divided by edge length. The hook can substitute a different profile. Driving uses 30 km/h as a synthetic comparison profile. Turn hints use edge names and bearing changes. A step's distance is the graph distance to the next instruction. These estimates need calibration against official walk-time maps and real access conditions. Independent Valhalla or GraphHopper oracle comparison is a later M0/M1 step and was not done here.

## Local Worker

The Worker serves `GET /api/health`, `GET /api/alerts/snapshot`, and `GET /packs/:path`. KV holds a snapshot, expiry and last-heard timestamp. Missing, empty, or expired alert data yields a `no-data` response with the latest known timestamp, or null. The scheduled handler takes an optional feed adapter. The default is inert, with a one-minute local cron declaration for future adapters. Upstream polling must run no more often than every 30 seconds. Logs use fixed route labels and error categories.

R2 objects stream directly to the response. A single byte range supports closed, open-ended, or suffix intervals and uses an ETag condition to keep metadata and returned bytes consistent. A satisfiable range returns 206 and `Content-Range`. An unsatisfiable byte interval returns 416 and the complete length. Unsupported units, multiple ranges, or malformed range syntax receive a full 200 response. `If-Range` accepts a matching strong ETag. Publish immutable objects under versioned keys such as `seaside/v1/coast.pmtiles`. Unversioned paths require cache revalidation.

M0 verifies the Worker with in-memory KV and R2. Live feeds, production Cloudflare setup, the real pack pipeline, PMTiles rendering, and app UI belong to later work.
