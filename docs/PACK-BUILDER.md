# Build a regional offline pack

`@evacup/pack-builder` builds schema-v2 packs from local, prepared inputs. Provide `packId`, `region` and WGS84 `bounds` in `sources.json` or a JSON file passed with `--region-config`. Individual CLI flags `--pack-id`, `--region` and `--bbox=west,south,east,north` take precedence over the region config, which takes precedence over `sources.json`. The Worker can use the same region file. [Seaside region config](../packages/core/regions/seaside-or.json)

```sh
npm run build
node packages/pack-builder/dist/cli.js build \
  --input fixtures/pack-builder --out /tmp/evacup-seaside-synthetic --distribution local
```

The example build uses synthetic data. The staged PMTiles metadata fixtures in its subdirectory exercise archive parsing in tests. Use a new or empty directory for both `--out` and the adjacent `<out>.audit`. The CLI exits nonzero if input validation, a T2 invariant, signing, or output creation fails. It stages the pack in a sibling directory and publishes it to the requested local path only after successful validation and writing.

## Input directory

Give each data file one source. Use WGS84 longitude, latitude positions and stable GeoJSON feature IDs in every FeatureCollection. Strings and safe integers are supported as IDs. Normalize field names on the laptop before building.

| File | Input |
| --- | --- |
| `sources.json` | Required. One `inputs` metadata entry per data file, keyed by the input filename. Supply required identity and bounds here or via the CLI. `packId`, `region`, `packVersion`, `bounds`, `releaseUrl`, and `zoneTestPoints` fields apply to the pack. Supply the fixed reference points inside the chosen bbox when building with official zones. |
| `zones.geojson` | Required. Polygon or MultiPolygon. `hazard` defaults to `tsunami`. Set `tsunamiSource` to `local` or `distant` as appropriate. Prepared DOGAMI data maps both “Outside Hazard Area” and the L1-based “OPTIONAL - Outside Hazard Area” to `outsideHazard: true`. Keep those polygons in the pack. An overlapping local XXL1 evacuation zone takes precedence for membership and reachability. |
| `safe-points.geojson` | Required. Point with optional `name` and `kind` (`assembly-area`, `route-high-end`, `ves`, or `computed-boundary-node`). DOGAMI points other than computed boundary points are treated as official. Set `official: true` only with source evidence and `built: true` for an officially confirmed built VES. |
| `ways.geojson` | Required. OSM-like LineString or MultiLineString. Put OSM tags in `properties.tags` or in `properties`. Use `highway`, `name`, `ref`, access and one-way tags, and `bridge`, `layer`, `tunnel`, `surface`, `ford` and `closed` as applicable. Give OSM ways a `properties.nodeIds` array matching the geometry, nested for MultiLineStrings. Ways sharing an OSM node share routing connectivity. Synthetic ways may use coordinate-based node identity. |
| `elevation.json` | Required. JSON with `origin: [lng, lat]` for the southwest sample, `step: [lngDegrees, latDegrees]` with positive increments, and `rows` of elevation samples in meters from south to north and west to east. At least two samples are needed on each axis. `null` indicates missing elevation. The builder samples each routing node by bilinear interpolation and fails on an uncovered node or a missing sample needed for interpolation. |
| `routes.geojson` | Optional. LineString or MultiLineString with optional `name` and `scenario`, for example `bridges-intact`. |
| `wave-arrival.geojson` | Optional. Point, line, or area features with nonnegative `minutes` and an optional `scenario` from a single source. One prepared file can contain both OTGC-1.0 layer 6 (AKmax) and layer 9 (XXL1). |
| `flood-zones.geojson` | Optional. Polygon or MultiPolygon for a single flood-zone source, with `hazard: "flood"` by default. Use this file to supply flood polygons alongside separately sourced tsunami zones. A source that covers the bbox may provide an empty collection when it maps no flood polygons there. |
| `waterways.geojson` | Optional. LineString or MultiLineString mapped waterways from a source covering the bbox. |
| `basemap.pmtiles`, `topo.pmtiles` | Optional. Prepared extracts covering the same bbox. Declare layer names in `layers` when available. The builder checks the archive's PMTiles v3 metadata. Existing inputs can use the deprecated `seaside-base.pmtiles` name, which is preserved in their output. |
| `hillshade.pmtiles` | Optional class-H hillshade extract covering the same bbox, with its own source entry and attribution. It can be omitted by the 25,000,000-byte budget check. A recognized raster archive needs no `layers` declaration. For inputs with unavailable tile-type metadata, declare `["hillshade"]` or `[]` when applicable. |
| `glyphs/EvacUpSans-Regular/` | Optional set of MapLibre glyphs. Supply `0-255.pbf`, `256-511.pbf` and the font copyright and license in `OFL.txt`. Declare each file in `sources.json` using `origin: "other"`, `license: "OFL-1.1"`, the upstream version and font attribution. Include the three class-H files together. |

Each source entry supplies `id`, `dataset`, `version`, `origin` (`osm`, `elevation`, `dogami`, `synthetic`, or `other`), `license`, `attribution`, ISO 8601 `retrievedAt`, `pinnedUrl`, and `archivePath`. Supply `licenseUrl` for the dataset unless the builder uses a fixed notice or recognizes its standard license URL. Use pinned URLs for exact versions. For example, use the dated Protomaps build `https://build.protomaps.com/20261203.pmtiles` and a dated Geofabrik Oregon extract such as `oregon-261203.osm.pbf`. Mutable `latest` URLs fail validation. The builder records the prepared input's SHA-256 and byte length. When the archived upstream file is separate from the prepared input, record its SHA-256 and size as `archiveSha256` and `archiveBytes` too. `archivePath` is a provenance reference to the retained archive. The builder uses only files in the input directory for data and makes no network requests.

## Build and audit

The builder clips polygons, points, and lines to the bbox, including routing segments that cross the boundary. The directed graph preserves OSM node identity and uses separate walking and driving permissions. The graph adds a bridge flag for an affirmative bridge tag or a positive layer where bridge and tunnel tags allow it. Assembly-area snaps are computed in memory for the T2 reachability check. The snap between an assembly point and an OSM node is not serialized.

| Output | Contents |
| --- | --- |
| `manifest.json` | Schema v2, pack identity, build time, bounds, distribution, pinned sources, attribution, file class, byte length and SHA-256, safety inventory path, and Ed25519 signature when signed. |
| `zones.json`, `safe-points.json`, `graph.json` | Class-S zone polygons, safe points, and directed graph. Each JSON file contains top-level `_license` metadata. V2 wraps safe points in a `safePoints` field. Core's `loadSafePoints()` still returns the array for both pack schemas. |
| `routes.json`, `wave-arrival.json` | Class-S optional geometry overlays, retained in separate files. |
| `flood-zones.json`, `waterways.geojson` | Class-S optional flood layers, clipped to the pack bbox and validated by `loadFloodPack()`. The reader also recognizes flood polygons in `zones.json`. |
| `safety-inventory.json`, `attribution.json` | Class-S conservation records, reachability findings and source notices. |
| PMTiles | Class-H copies of the input bytes. `landcoverDetected` records whether the archive's `vector_layers` contains `landcover`. If vector metadata is unreadable, the builder uses the declared list. Without a layer list, a recognized raster tile type gives `false` and other archives give `null`. ESA WorldCover credit is included for detected land cover, an unknown result, or a mismatch between the layer lists. |
| `<out>.audit/source-manifest.json` | Local build provenance and per-source feature IDs, including IDs outside the bbox and features excluded from the pack. PMTiles entries record the declared `layers`, the `archiveLayers`, and whether they disagree. |
| `<out>.audit/build-report.json` | Classes and sizes, counts, attribution, budget trims, PMTiles layer checks, and results from T2. Pass `--previous-manifest <path>` to add file changes since a previous pack. The audit is separate from the download budget. |

The builder checks zone classification against the source at the fixed test points and runs the T2 conservation, geometry, reachability, built-VES and budget checks. A reachability failure for an official point is recorded with the reason, such as no directed walking or driving route from an in-zone node. A class-S record with an unexplained loss fails the build. The 25 MB limit is 25,000,000 bytes including the serialized manifest and signature. If the candidate is over budget, it drops the largest class-H file or glyph set first and regenerates the pack credits and manifest from the selected files. The local source audit still lists all prepared inputs and identifies the trims. It fails if mandatory content still exceeds the limit. T2 invariant failures leave an audit for inspection.

## Offline labels

The existing Seaside test extract already includes `roads` with `name` and `ref` and `places` with name fields. Its archive covers zooms 0 through 15. The rebuild copies those tiles as supplied. Set symbol layer zooms in the map style so labels appear where they can be read. To use either bundled Latin range, set MapLibre `text-font` to `["EvacUpSans-Regular"]` and use the downloaded pack's same-origin `glyphs/{fontstack}/{range}.pbf` URL. The pack manifest lists each range and the OFL notice with their digests, byte counts, license and attribution.

To generate the ranges locally, run the font preparation script with Python, Pillow, NumPy, SciPy and fontTools installed. The test build uses Liberation Sans Regular 2.1.5 and its accompanying OFL notice. The generated font stack uses the name EvacUp Sans Regular. Record the pinned font release and source hashes in `sources.json`.

```sh
python3 packages/pack-builder/scripts/make-latin-glyphs.py \
  /path/to/LiberationSans-Regular.ttf /path/to/OFL.txt /path/to/prepared-inputs
```

When a prepared ways file omitted OSM refs, restore them by way ID from its matching pinned PBF before building. Check the PBF hash against the upstream archive hash in `sources.json`. The preparation script uses pyosmium and expects integer way IDs or `osm-w<ID>` IDs.

```sh
python3 packages/pack-builder/scripts/restore-osm-refs.py \
  /path/to/pinned.osm.pbf /path/to/old-ways.geojson /path/to/prepared-inputs/ways.geojson
```

## Distribution and data licenses

`--distribution public` is the default. `--distribution local` records `distribution: "local-only"` in the manifest. Both modes include declared DOGAMI layers and carry each input's own `license`, `licenseUrl` and source credit. The DOGAMI informational-use disclaimer and non-endorsement statement accompany each source. The O-13-19 assembly-area notice also covers emergency planning and preparedness, the lack of a safety guarantee, and private-property access.

Supply accurate origin and PMTiles layer metadata. OSM and DOGAMI data stay in separate files. The builder rejects stored OSM/DOGAMI cross-references and checks for undeclared DOGAMI markers in normalized features in both modes.

ODbL 1.0 Derivative Database notices cover `graph.json`, `basemap.pmtiles` when OSM-derived, and other OpenStreetMap-derived outputs such as OSM-sourced `waterways.geojson`. Files with OSM origin or a declared ODbL license carry derivative-database offers naming the output file and pack version. Public builds require a release URL in `sources.json` or via `--release-url`, which takes precedence. Release URLs must be absolute HTTP or HTTPS URLs without embedded credentials. Local builds without a URL mark the downloads “not yet published.” For any release, make the URL live and offer the exact shipped ODbL files as free standalone downloads alongside the build scripts and pinned inputs. Keep these available for as long as that pack version is offered. [ODbL license terms](https://opendatacommons.org/licenses/odbl/1-0/)

## Sign and verify

The operator manages the Ed25519 private key outside the repository and build inputs. Give the signer the path to an unencrypted PKCS#8 PEM file. Set `EVACUP_PACK_SIGNING_KEY_FILE` or pass `--key-file` to override it. Give `--key-id` the identifier for the corresponding independently trusted public key.

```sh
node packages/pack-builder/dist/cli.js build \
  --input /path/to/prepared-seaside --out /path/to/local-pack \
  --pack-id seaside-or --distribution local --sign --key-id evacup-pack-b77d1125a099
```

The builder signs the bytes from core's `packSignaturePayload` and writes the base64 signature in `manifest.json`. Signing leaves every data file as an ordinary readable and copyable file with unchanged bytes. A failed signature bars using the pack for safety decisions. The download and underlying files remain available to read and copy.

The device imports trusted public keys with `loadTrustedPackKeys()` and passes the resulting map to `createEd25519Verifier()`. Configure the verifier on `createPackReader()`. To persist rollback protection, pass a `rollbackStore` whose device storage uses `packId` as the key. Implement `acceptBuiltAt()` as an atomic compare and write of the maximum build timestamp, returning false for an older candidate. A signed candidate advances the floor only after every manifest-listed file passes length and SHA-256 verification. A new reader checks the floor before accepting a replacement pack. Unsigned development packs can be read using an explicit opt-in and leave the floor unchanged.

## Prepare real inputs on the laptop

Use GDAL or equivalent tools to obtain and normalize DOGAMI geometries, export fixed zone reference points, and resample USGS 3DEP or NOAA elevations to the builder grid. Extract dated OSM ways with node IDs, trim basemap layers and extract the bbox with the PMTiles CLI, and generate contours and hillshade with GDAL and tippecanoe or an equivalent toolchain. Keep the bbox, exact tool versions, layer list, and upstream archives with the source records. The Node builder clips the prepared geometries, copies the PMTiles and runs the invariant checks locally. The operator signs the validated build on the signing machine.
