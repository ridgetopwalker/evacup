# SYNTHETIC Seaside-like builder input

The geometries, elevations, roads, and assembly areas here are invented. The PMTiles-named files are short byte-copy fixtures. The source manifest simulates OSM origin and ODbL notices for the synthetic ways and basemap. Use the fixture to exercise the builder offline. [Build a Seaside offline pack](../../docs/PACK-BUILDER.md)

The operator-staged `pmtiles-metadata/` subdirectory contains a small valid roads-only PMTiles sample and two ranges from the pinned December 3, 2026 Protomaps planet archive. `protomaps-20261203-header16k.bin` is the first 16 KiB. `meta.bin` is the gzip metadata at the byte range in `meta_range.txt`, which lists `landcover` at zooms 0–7. Tests relocate the metadata alongside the header and use the result only for metadata checks. [Offline pack data credits](../../docs/DATA-LICENSES.md)
