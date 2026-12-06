# Data licenses and development dependencies

EvacUp code and original synthetic fixtures use Apache-2.0. The sample pack contains original synthetic shapes, roads, and safe points. The development workspace also has small staged PMTiles test fixtures for archive metadata and attribution. Their upstream data terms apply. [Fixture provenance](../fixtures/pack-builder/README.md)

## Sources for later packs

The terms below reflect the approved engineering plan dated December 3, 2026. Dataset terms, version numbers, required credit wording, and check dates must be confirmed against the actual inputs before redistribution. Include those details in each pack manifest.

| Source | Reuse and attribution |
| --- | --- |
| OpenStreetMap | Treat OSM-derived outputs such as `graph.json`, `basemap.pmtiles` and `waterways.geojson` as ODbL 1.0 Derivative Databases. Carry the license URI, attribution and standalone download offer with each release. Keep the exact shipped derivatives, pinned inputs and build scripts available while the pack is offered. Display **© OpenStreetMap contributors** with the copyright link. [OSM attribution and copyright](https://www.openstreetmap.org/copyright) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| Oregon DOGAMI tsunami evacuation data | Public and local packs may include these inputs. Carry the license wording and URL declared for each input. Credit OTGC-1.0 layer 12 for zones, OTGC-1.0 layers 6 and 9 for the prepared wave-arrival file, O-13-19 for assembly areas, and O-15-02 for routes. Carry DOGAMI's informational disclaimer and EvacUp's non-endorsement notice for each source, plus the assembly-area limits for O-13-19. Keep DOGAMI and OSM data in separate files. [Oregon Tsunami Clearinghouse FAQs](https://www.oregon.gov/dogami/tsuclearinghouse/pages/faq-tsunami.aspx) · [Steps for Residents](https://www.oregon.gov/dogami/tsuclearinghouse/pages/steps-residents.aspx) |
| Washington Geological Survey (WGS) | The plan records reuse with citation. Credit Washington Geological Survey, Washington Department of Natural Resources, Digital Data Series 22 and the specific release. Carry the series disclaimer forward and avoid any suggestion of endorsement. [Washington DNR tsunami information](https://www.dnr.wa.gov/programs-and-services/geology/geologic-hazards/tsunamis) |
| USGS 3DEP | USGS elevation products are U.S. government data. Keep **U.S. Geological Survey, 3D Elevation Program (3DEP)** credit and record the product and tile vintage. Check the metadata for any third-party material. [USGS 3DEP](https://www.usgs.gov/3d-elevation-program) |
| U.S. Census Bureau 2024 Gazetteer and Cartographic Boundary Files | U.S. Government work, no copyright (17 U.S.C. 105). Credit **U.S. Census Bureau, 2024 Gazetteer and Cartographic Boundary Files.** in the pack attribution for `area-names.json`. The Gazetteer supplies place representative points, which differ from calculated centroids. County polygons are generalized at 1:500,000 and simplified further for local labels. They cannot establish legal boundaries. [Gazetteer Files](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html) · [Cartographic Boundary Files](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html) · [Label rule and Seaside caveats](PACK-BUILDER.md#census-area-labels) |
| U.S. Geological Survey Geographic Names Information System | U.S. Government work, public domain (17 U.S.C. 105). Credit **U.S. Geological Survey, Geographic Names Information System (GNIS)** in the pack attribution for `area-names.json`. Domestic Names primary points supply populated-place labels. [Seaside snapshot pins and label rules](PACK-BUILDER.md#gnis-populated-places) |
| Protomaps and PMTiles | Review the tooling license and the data sources and attribution for the specific basemap and style. PMTiles is a container format. An OSM-derived extract still carries ODbL obligations and any other sources retain their terms. [Protomaps basemap documentation](https://docs.protomaps.com/basemaps/) · [PMTiles documentation](https://docs.protomaps.com/pmtiles/) |
| ESA WorldCover | Credit the included `landcover` layer under CC BY 4.0, including when the map style leaves it hidden. Land cover: © ESA WorldCover project 2020/2021 / Contains modified Copernicus Sentinel data (2020/2021) processed by ESA WorldCover consortium. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| NWS and NTWC alerts | NWS material is public domain unless otherwise marked. The NTWC feed points to the same NWS disclaimer. The Worker preserves the official text, identifies the issuing source, and provides the issued time. Label EvacUp guidance separately. Poller test alerts are synthetic. [NWS disclaimer](https://www.weather.gov/disclaimer) · [NWS API](https://www.weather.gov/documentation/services-web-api) · [NTWC](https://www.tsunami.gov/) |

Public builds require `releaseUrl` in `sources.json` or `--release-url`. The ODbL §4.6 offer uses that URL and the pack version. Make the URL live before release and publish the shipped derivatives, build scripts, and pinned inputs there. Local builds can mark the downloads “not yet published.” [Pack builder](PACK-BUILDER.md)

## Source notices

The manifest records a `disclaimerSet` per source. `dogami-or` carries the existing Oregon notice, with the existing limits for `assembly-area` points from O-13-19. Washington test sources use `wadnr-wa`. The following keys carry visibly labeled test text pending legal wording.

| Key | Applies to |
| --- | --- |
| `wa.disclaimer.wadnr` | Sources using the Washington notice |
| `wa.assemblyLimits.ds22` | `assembly-area` points from DS-22 |
| `wa.assemblyLimits.published-local` | `published-local-assembly-area` points under `wadnr-wa` |
| `wa.zoneSemantics.modeled-inundation` | Washington modeled flooding layers |
| `published-local.attribution.default` | Published local assembly points when a source attribution key or text is unavailable |

A point file that qualifies for both Washington limits carries both placeholders in its disclaimer. Schema-v2 signatures cover the optional notice keys in source, file, and attribution entries. The builder records one key in `assemblyLimitsKey` or multiple keys in `assemblyLimitsKeys`, in the order their notices appear.

## npm tooling licenses

There are no npm runtime dependencies in the core or Worker. Direct dev dependencies and their installed versions are listed here. The lockfile records the packages and their license identifiers.

| Dependency | Installed version | License |
| --- | --- | --- |
| TypeScript | 5.9.3 | Apache-2.0 |
| Vitest | 3.2.7 | MIT |
| esbuild | 0.28.2 | MIT |
| @cloudflare/workers-types | 4.20260702.1 | MIT OR Apache-2.0 |
| @types/node | 26.6.11 | MIT |

The transitive MIT packages are the platform variants of `@esbuild/*` and `@rollup/rollup-*`, plus `@jridgewell/sourcemap-codec`, `@types/chai`, `@types/deep-eql`, `@types/estree`, the `@vitest/*` packages, `assertion-error`, `cac`, `chai`, `check-error`, `debug`, `deep-eql`, `es-module-lexer`, `estree-walker`, `fdir`, `fsevents`, `js-tokens`, `loupe`, `magic-string`, `ms`, `nanoid`, `pathe`, `pathval`, `picomatch`, `postcss`, `rollup`, `stackback`, `std-env`, `strip-literal`, `tinybench`, `tinyexec`, `tinyglobby`, `tinypool`, `tinyrainbow`, `tinyspy`, `vite`, `vite-node` and `why-is-node-running`. The remaining transitive packages are `expect-type` (Apache-2.0), `picocolors` and `siginfo` (ISC), and `source-map-js` (BSD-3-Clause). Retain the license notices of packages redistributed with the tooling.
