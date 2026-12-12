# Build a regional offline pack

`@evacup/pack-builder` builds schema-v2 packs from local, prepared inputs. Provide a route-safe `packId`, `region` and WGS84 `bounds` in `sources.json` or a JSON file passed with `--region-config`. Individual CLI flags `--pack-id`, `--region` and `--bbox=west,south,east,north` take precedence over the region config, which takes precedence over `sources.json`. The Worker can use the same region schema. [Region registry](../packages/core/regions/registry.json) · [Regions and agency profiles](REGIONS.md)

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
| `sources.json` | Required. One `inputs` metadata entry per data file, keyed by the input filename. Supply required identity and bounds here or via the CLI. `packId`, `region`, `packVersion`, `bounds`, `releaseUrl`, and `zoneTestPoints` fields apply to the pack. Supply fixed `zoneTestPoints` inside the bbox to check zone clipping. When omitted, both public and local builds use a nine-point bbox grid and record a warning in the build report. Set `assemblySnapWarningDistanceM` to override the default 100 m warning threshold with a positive finite distance in meters. Set `protomapsStyleVersion` to the pinned `@protomaps/basemaps` style release used with the light sprites. |
| `zones.geojson` | Required. Polygon or MultiPolygon. `hazard` defaults to `tsunami`. Set `tsunamiSource` to `local` or `distant` as appropriate. Set `zoneSemantics` once in the source entry or on the features. The builder requires a consistent value for the layer, records it in the manifest source and copies it to retained features. Washington DNR layers use `modeled-inundation`. DOGAMI layers may declare `evacuation-zone`. Prepared DOGAMI data maps both “Outside Hazard Area” and the L1-based “OPTIONAL - Outside Hazard Area” to `outsideHazard: true`. Keep those polygons in the pack. An overlapping local XXL1 evacuation zone takes precedence for membership and reachability. |
| `safe-points.geojson` | Required. Point with optional `name` and `kind` (`assembly-area`, `published-local-assembly-area`, `route-high-end`, `ves`, or `computed-boundary-node`). Supply `tier` (1 or 2), `insideModeledHazard`, `attribution` and `attributionKey` when available. DOGAMI and explicitly tier-1 WA DNR assembly points are treated as official. Set `official: true` only with source evidence and `built: true` for an officially confirmed built VES. |
| `ways.geojson` | Required. OSM-like LineString or MultiLineString. Put OSM tags in `properties.tags` or in `properties`. Use `highway`, `name`, `ref`, access and one-way tags, and `bridge`, `layer`, `tunnel`, `surface`, `ford` and `closed` as applicable. Give OSM ways a `properties.nodeIds` array matching the geometry, nested for MultiLineStrings. Ways sharing an OSM node share routing connectivity. Synthetic ways may use coordinate-based node identity. |
| `elevation.json` | Required. JSON with `origin: [lng, lat]` for the southwest sample, `step: [lngDegrees, latDegrees]` with positive increments, and `rows` of elevation samples in meters from south to north and west to east. At least two samples are needed on each axis. `null` indicates missing elevation. The builder samples each routing node by bilinear interpolation and fails on an uncovered node or a missing sample needed for interpolation. |
| `routes.geojson` | Optional. LineString or MultiLineString with optional `name` and `scenario`, for example `bridges-intact`. Prepared routes may supply boolean `farFromAssemblyPoint`, `noWalkPath`, `bridgeDependent` and `tightTiming` flags. |
| `wave-arrival.geojson` | Optional. Point, line, or area features with nonnegative `minutes` and an optional `scenario` from a single source. One prepared file can contain both OTGC-1.0 layer 6 (AKmax) and layer 9 (XXL1). |
| `flood-zones.geojson` | Optional. Polygon or MultiPolygon for a single flood-zone source, with `hazard: "flood"` by default. Use this file to supply flood polygons alongside separately sourced tsunami zones. A source that covers the bbox may provide an empty collection when it maps no flood polygons there. |
| `waterways.geojson` | Optional. LineString or MultiLineString mapped waterways from a source covering the bbox. |
| `basemap.pmtiles`, `topo.pmtiles` | Optional. Prepared extracts covering the same bbox. Declare layer names in `layers` when available. The builder checks the archive's PMTiles v3 metadata. Legacy `seaside-base.pmtiles` input names are rejected by the builder; already-signed packs containing `seaside-base.pmtiles` continue loading in the web app by manifest role. |
| `hillshade.pmtiles` | Optional class-H hillshade extract covering the same bbox, with its own source entry and attribution. It can be omitted by the pack budget check. A recognized raster archive needs no `layers` declaration. For inputs with unavailable tile-type metadata, declare `["hillshade"]` or `[]` when applicable. |
| `glyphs/Noto Sans Regular/`, `glyphs/Noto Sans Medium/`, `glyphs/Noto Sans Italic/` | Optional MapLibre glyph set for the light basemap. Supply `0-255.pbf` and `256-511.pbf` for each stack plus the shared `glyphs/OFL.txt`. Declare all seven files with `origin: "other"`, `license: "OFL-1.1"`, the upstream version and font attribution. |
| `glyphs/EvacUpSans-Regular/` | Optional legacy glyph set used by the existing contour style. Supply `0-255.pbf`, `256-511.pbf` and the font notice in `OFL.txt` in that directory. Declare all three files with `origin: "other"` and `license: "OFL-1.1"`. |
| `sprites/` | Optional merged light sprite set. Supply `light.json`, `light.png`, `light@2x.json` and `light@2x.png` together. Declare all four files with `origin: "other"`, `license: "MIT AND Apache-2.0"`, the merged sprite version, Mapzen's tangrams/icons credit, and RidgetopWalker's credit for the EvacUp icons listed below. Record the pinned upstream sprite URL, hash and byte size as archive provenance. |
| `census/` | Optional area labels. Supply `2024_Gaz_place_national.txt` and `cb_2024_us_county_500k.shp`, `.dbf`, and `.shx` together. Declare all four with `origin: "census"` and their individual extracted-file `sha256`. Keep the `.prj` and `.cpg` alongside the source for reference. |
| `gnis/` | Optional USGS populated places. Supply one or more extracted `DomesticNames_XX.txt` state files and declare each with `origin: "gnis"` and its individual extracted-file `sha256`. Requires the complete Census input set. |

Each source entry supplies `id`, `dataset`, `version`, `origin` (`osm`, `elevation`, `dogami`, `wadnr`, `census`, `gnis`, `synthetic`, or `other`), `license`, `attribution`, ISO 8601 `retrievedAt`, `pinnedUrl`, and `archivePath`. A Washington test source may supply an `attributionKey` in place of attribution text. Supply `licenseUrl` for the dataset unless the builder uses a fixed notice or recognizes its standard license URL. Use pinned URLs for exact versions. For example, use the dated Protomaps build `https://build.protomaps.com/20261203.pmtiles` and a dated Geofabrik Oregon extract such as `oregon-261203.osm.pbf`. Mutable `latest` URLs fail validation. The builder records the prepared input's SHA-256 and byte length. When the archived upstream file is separate from the prepared input, record its SHA-256 and size as `archiveSha256` and `archiveBytes` too. `archivePath` is a provenance reference to the retained archive. The builder uses only files in the input directory for data and makes no network requests.

Point `score` accepts `null` or an object with `rubricId`, `rubricVersion` (string or number), numeric `value` and a `components` object keyed by component name. `candidateReview` carries `verdict` (`accept`, `doubtful` or `reject`), a `checks` object and optional `reasons`. The builder validates these shapes and copies the supplied values. `insideModeledHazard` is a per-point flag for downstream routing decisions.

## Build and audit

The builder clips polygons, points, and lines to the bbox, including routing segments that cross the boundary. The directed graph preserves OSM node identity and uses separate walking and driving permissions. The graph adds a bridge flag for an affirmative bridge tag or a positive layer where bridge and tunnel tags allow it. The T2 reachability check uses the closest graph node to each evacuation point. The builder computes those snaps in memory and records distances above the configured threshold in the build report's `warnings` field.

| Output | Contents |
| --- | --- |
| `manifest.json` | Schema v2, pack identity, build time, bounds, distribution, pinned sources, attribution, file class, byte length and SHA-256, safety inventory path, and Ed25519 signature when signed. |
| `zones.json`, `safe-points.json`, `graph.json` | Class-S zone polygons, safe points, and directed graph. Each JSON file contains top-level `_license` metadata. V2 wraps safe points in a `safePoints` field. Core's `loadSafePoints()` still returns the array for both pack schemas. |
| `routes.json`, `wave-arrival.json` | Class-S optional geometry overlays, retained in separate files. |
| `flood-zones.json`, `waterways.geojson` | Class-S optional flood layers, clipped to the pack bbox and validated by `loadFloodPack()`. The reader also recognizes flood polygons in `zones.json`. |
| `area-names.json` | Class-H optional place points and county polygons for local area labels. `manifest.areaNames` identifies the signed, hash-listed file. |
| `safety-inventory.json`, `attribution.json` | Class-S conservation records, reachability findings and source notices. |
| PMTiles | Class-H copies of the input bytes. `landcoverDetected` records whether the archive's `vector_layers` contains `landcover`. If vector metadata is unreadable, the builder uses the declared list. Without a layer list, a recognized raster tile type gives `false` and other archives give `null`. ESA WorldCover credit is included for detected land cover, an unknown result, or a mismatch between the layer lists. |
| Glyphs and sprites | Class-H copies of the prepared glyph and sprite files. Each file has a digest, byte count, SPDX license and attribution in the manifest. |
| `THIRD-PARTY-NOTICES` | Signed copy of the repository notices, included with Noto glyphs, light sprites, or a pinned style. It covers ODbL-1.0 map data, BSD-3-Clause style credit, MIT upstream sprite artwork, Apache-2.0 original sprite artwork, and OFL-1.1 fonts. Packs prepared with light sprites also include the signed Apache-2.0 `LICENSE` file. |
| `<out>.audit/source-manifest.json` | Local build provenance and per-source feature IDs, including IDs outside the bbox and features excluded from the pack. PMTiles entries record the declared `layers`, the `archiveLayers`, and whether they disagree. |
| `<out>.audit/build-report.json` | Classes and sizes, counts, attribution, budget trims, PMTiles layer checks, T2 results, and a `warnings` array for non-fatal build findings. Pass `--previous-manifest <path>` to add file changes since a previous pack. The audit is separate from the download budget. |

The builder checks zone classification against the source at the fixed test points and runs the T2 conservation, geometry, reachability, built-VES and budget checks. A reachability failure for an official point is recorded with the reason, such as no directed walking or driving route from an in-zone node. A class-S record with an unexplained loss fails the build. The preview budget is 27,640,539 bytes including the serialized manifest and signature. If the candidate is over budget, the builder drops the largest class-H file or asset set first and regenerates the pack credits and manifest from the selected files. The local source audit lists all prepared inputs and identifies trims. The build fails if mandatory content still exceeds the limit. T2 invariant failures leave an audit for inspection.

## Census area labels

Pin the 2024 national places Gazetteer and the 2024 cartographic county file at 1:500,000. Verify each ZIP against its published build pin before extracting it. The builder checks each of the four parsed files against its declared digest and records the archive URL, digest and byte count in the pack sources. Use the license `U.S. Government work, no copyright (17 U.S.C. 105)` and credit `U.S. Census Bureau, 2024 Gazetteer and Cartographic Boundary Files.`. Omit the entire Census input set and its source entries to build a pack without the feature. A partial set fails the build. [2024 places ZIP](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip) · [2024 counties ZIP](https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_500k.zip)

The builder reads active (`FUNCSTAT=A`) and statistical (`S`) Gazetteer places, including Census-designated places (CDPs). It strips the suffix indicated by LSAD and preserves the name as written for code `00`, which has no suffix. A place is included when the shortest great-circle distance from its representative point to the pack rectangle is at most 15 miles. County selection uses the original polygons and the unexpanded rectangle, including boundary contact. Selected shapes retain their full extent after simplification. Douglas–Peucker simplification starts at 0.002 latitude degrees (about 220 m) and scales longitude distances by the cosine of the county's midpoint latitude. The builder also multiplies each ring's absolute area by that cosine and drops exterior rings and holes with scaled area below `0.002² / 2` (0.000002 in the scaled square-degree units). It keeps the largest exterior if every exterior falls below the threshold. It retries invalid geometry at half tolerance, quarter tolerance, and zero.

Area names schema v1 records Census metadata in its top-level `source` (`id`, `gazetteer`, `counties`, `attribution`), along with `radiusMi`, `places` and `counties`. Places include `geoid`, `name`, `state`, `kind`, `lat` and `lon`. A GNIS-enabled build adds per-place `source: "census"` or `source: "gnis"`. Census places retain their seven-digit GEOIDs. GNIS places use `gnis:<feature_id>` in the same ID field, `kind: "populated place"` and the original primary-point precision. The v1 reader also accepts earlier Census rows without `source`. Counties include `geoid`, `name`, `state` and GeoJSON `geometry` (Polygon or MultiPolygon, including holes). Both lists are sorted by ID in code-unit order. Census coordinates use up to six decimal places. County labels keep `NAMELSAD`, including legal designations such as Parish or Borough.

The pack reader checks the declared file's length, digest and schema before loading it. Configure the reader's trusted signature verifier as for other pack data. `nameArea()` runs locally and sends no location or label. It uses the nearest Census representative point or GNIS primary point within 24,140.16 metres, then the containing county, then `manifest.region`. The Census representative point is an internal point. Places within one centimetre of the minimum tie by name, full state name and ID, using code-unit ordering. Pass the previous result or its `{ kind, id }` to apply the 0.5-mile hysteresis. Keep a town up to 15.5 miles away while its distance stays within 0.5 miles of the closest eligible point. From a county or region, enter a town at 14.5 miles or closer. The prior county or region persists in the band above 14.5 through 15 miles. Labels do not feed zones, routes or alerts.

The generalized county shapes are approximate and are unsuitable for locating legal boundaries. A point offshore or in a hole may fall outside every county. Every point in the Seaside pack bounds is within 15 miles of a Census place, so this pack's county fallback is exercised with a synthetic fixture. GNIS supplies the Arch Cape label at the tested fixes. In Census-only packs, the southern Arch Cape test fix resolves to Neahkahnie CDP, about 4.7 miles away.

### GNIS populated places

Use the license `U.S. Government work, no copyright (17 U.S.C. 105)` and credit `U.S. Geological Survey, Geographic Names Information System (GNIS)`. Set each source's `pinnedUrl`, `archiveSha256` and `archiveBytes` for the retained ZIP, and `sha256` for the prepared text file. Verify the ZIP pin before extraction because the upstream URL can serve newer snapshots. The builder verifies the extracted hashes and carries each state's provenance and a combined USGS credit into the pack. Declared files must exist and each supplied text file needs a declaration. Omit GNIS files and their declarations for a Census-only build.

The Seaside build uses the Oregon and Washington snapshots with upstream modification dates of 2026-11-02.

| Snapshot | ZIP bytes | ZIP SHA-256 | Extracted text SHA-256 |
| --- | ---: | --- | --- |
| [Oregon](https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_OR_Text.zip) | 1,876,539 | `fb4215c3ef7a3014dd62bd7bf2ffc1699125fe0057a11c3c93eb01be5824cc5a` | `f42d245e73fd07aeb0eb40c18c53ce6cbdcb8456754acd2ac966a93042bc392d` |
| [Washington](https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_WA_Text.zip) | 1,157,849 | `106138d20f657e31dd28806903dd7d4524bd066edade801c3a7659703f3bb6e7` | `29c0e204093e40cdb8a65c66fedb64209c026fbe91a21843e9481e3915338bf3` |

The builder reads the pipe-delimited UTF-8 text (including BOM and CRLF). It keeps `Populated Place` rows whose valid, nonzero primary coordinates are within 15 miles of the pack rectangle. A name containing `(historical)` is excluded regardless of case. For duplicate matching, the builder lowercases names, removes punctuation, trims and collapses whitespace, and ignores one trailing `s`. A same-state match within 8 km of any eligible Census Gazetteer representative point is dropped. Of the remaining GNIS candidates, the builder visits the lowest numeric feature ID first and drops any later same-state match within 8 km of a retained point. Matching uses the original coordinates and leaves the displayed name as written.

To run the optional real Seaside vectors, set `EVACUP_CENSUS_DIR` to the directory containing the four extracted Census files and `EVACUP_GNIS_DIR` to the directory containing `DomesticNames_OR.txt` and `DomesticNames_WA.txt`. Both directories should contain the files directly. Run `npm test -w @evacup/pack-builder`. The Census-only vectors run with the first variable and the combined vectors require both. The default tests use synthetic inputs.

## Seaside offline basemap

The Seaside extract from the 2026-12-03 Protomaps planet build covers z0–15. The builder copies the archive byte for byte. The routing UI's light style should filter displayed POIs to `school`, `hospital`, `fire_station`, `police` and `shelter`.

| Layer | Zoom range |
| --- | --- |
| `boundaries` | 0–15 |
| `buildings` | 11–15 |
| `earth` | 0–15 |
| `landcover` | 0–7 |
| `landuse` | 2–15 |
| `places` | 1–15 |
| `pois` | 5–15 |
| `roads` | 3–15 |
| `water` | 0–15 |

Use the downloaded pack's same-origin `glyphs/{fontstack}/{range}.pbf` URL for the three Noto Sans fontstacks and `sprites/light` as the sprite URL stem. The sprite retains the upstream `school`, interstate shields and generic shields. At both pixel densities it adds `US:S-1char` through `US:S-5char`, `hospital`, `fire` and `police`. The original hospital icon is a white H on a muted blue square. Never use a red cross or similar emblem for it (18 U.S.C. 706). The Seaside preview also includes `EvacUpSans-Regular` for the current contour labels. [EvacUp sprite assets and regeneration](../packages/pack-builder/assets/sprites/README.md) · [Upstream glyph and sprite assets](https://github.com/protomaps/basemaps-assets)

To regenerate the legacy glyphs, run the font preparation script with Python, Pillow, NumPy, SciPy and fontTools installed. The preview uses Liberation Sans Regular 2.1.5 and its accompanying OFL notice. Record the pinned font release and source hashes in `sources.json`.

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

`--distribution public` is the default. `--distribution local` records `distribution: "local-only"` in the manifest. The per-source `disclaimerSet` defaults from the core agency table `SOURCE_PROFILES` (`packages/core/regions/source-profiles.json`): `origin: "dogami"` maps to `dogami-or` and `origin: "wadnr"` maps to `wadnr-wa`. Census and GNIS sources use their fixed credits. Other sources can explicitly declare applicable Washington terms. The builder adds DS-22 limits when the DS-22 input yields `assembly-area` points and adds published local limits when a `wadnr-wa` input yields `published-local-assembly-area` points. A mixed point file carries both limits. Washington test notices are labeled placeholders pending release wording. [Data licenses](DATA-LICENSES.md) · [Regions and agency profiles](REGIONS.md)

Supply accurate origin and PMTiles layer metadata. Origin controls DOGAMI attribution. OSM and DOGAMI data stay in separate files. The builder rejects stored OSM/DOGAMI cross-references and checks for undeclared DOGAMI markers in normalized features in both modes.

ODbL 1.0 Derivative Database notices cover `graph.json`, `basemap.pmtiles` when OSM-derived, and other OpenStreetMap-derived outputs such as OSM-sourced `waterways.geojson`. Files with OSM origin or a declared ODbL license carry derivative-database offers naming the output file and pack version. Public builds require an absolute HTTPS release URL in `sources.json` or via `--release-url`, which takes precedence. Local builds also accept absolute HTTP URLs. Release URLs must omit embedded credentials. Local builds without a URL mark the downloads “not yet published.” For any release, make the URL live and offer the exact shipped ODbL files as free standalone downloads alongside the build scripts and pinned inputs. Keep these available for as long as that pack version is offered. [ODbL license terms](https://opendatacommons.org/licenses/odbl/1-0/)

## Areas index schema

Core exports the browser-compatible `parseAreasIndex` validator for `areas-index.json`. The index has `version: 3` and an `areas` array. Each entry has `areaId` (`^[a-z]{2}-[\da-f]{12}$` matching `state`), `name`, `region`, `state` (`^[A-Z]{2}$`), `bounds`, and `bytes`. The place lists contain `placeId`, `name` and optional `coordinates`. An ID can be pickable in only one area. Counts go under `counts.far`, `counts.bridgeDependent` and `counts.tightTiming`. Entries also carry `zoneSemantics` and `disclaimerSet` validated against core `SOURCE_PROFILES` (unknown states or profiles are rejected), `alerts` (`nwsAreas`, `alertZones` UGCs and grouped `ntwcSegments` patterns), and `lineage` (the previous area ID or `null`).

The builder still emits schema-v2 pack manifests with optional source metadata. Core reads schema-v1 and schema-v2 packs. To verify the prepared Seaside manifest against the pre-change golden hash, set `EVACUP_SEASIDE_GOLDEN_INPUT` to the pinned Seaside input directory when running the tests.

## Sign and verify

The `calibrate` command verifies pack signatures against the bundled trusted keys by default. Pass `--allow-unsigned` to skip signature verification for a local development fixture. The command prints a notice and still checks the size and hash of the files it reads.

The operator manages the Ed25519 private key outside the repository and build inputs. Give the signer the path to an unencrypted PKCS#8 PEM file. Set `EVACUP_PACK_SIGNING_KEY_FILE` or pass `--key-file` to override it. Give `--key-id` the identifier for the corresponding independently trusted public key.

```sh
node packages/pack-builder/dist/cli.js build \
  --input /path/to/prepared-seaside --out /path/to/local-pack \
  --pack-id seaside-or --distribution local --sign --key-id evacup-pack-b77d1125a099
```

The builder signs the bytes from core's `packSignaturePayload` and writes the base64 signature in `manifest.json`. Signing leaves every data file as an ordinary readable and copyable file with unchanged bytes. A failed signature bars using the pack for safety decisions. The download and underlying files remain available to read and copy.

The device imports trusted public keys with `loadTrustedPackKeys()` and passes the resulting map to `createEd25519Verifier()`. Configure the verifier on `createPackReader()`. To persist rollback protection, pass a `rollbackStore` whose device storage uses `packId` as the key. Implement `acceptBuiltAt()` as an atomic compare and write of the maximum build timestamp, returning false for an older candidate. A signed candidate advances the floor only after every manifest-listed file passes length and SHA-256 verification. A new reader checks the floor before accepting a replacement pack. Unsigned development packs can be read using an explicit opt-in and leave the floor unchanged.

## Prepare real inputs on the laptop

Use GDAL or equivalent tools to obtain and normalize DOGAMI geometries, export fixed zone reference points, and resample USGS 3DEP or NOAA elevations to the builder grid. Extract dated OSM ways with node IDs, extract the basemap bbox with the PMTiles CLI, and generate contours and hillshade with GDAL and tippecanoe or an equivalent toolchain. Keep the bbox, exact tool versions, layer list, and upstream archives with the source records. The Node builder clips the prepared geometries, copies the PMTiles and runs the invariant checks locally. The operator signs the validated build on the signing machine.
