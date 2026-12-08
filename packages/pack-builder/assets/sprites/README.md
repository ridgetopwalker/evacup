# EvacUp light sprites

The atlas includes all 53 icons from the upstream light v4 release, including
`school` (19 × 19 px at 1x), the interstate shields and the generic shields.
The original EvacUp artwork is © 2026 RidgetopWalker and licensed Apache-2.0.
The upstream artwork retains its MIT notice. See [THIRD-PARTY-NOTICES](../../../../THIRD-PARTY-NOTICES)
and [LICENSE](../../../../LICENSE).

| Sprite ID | 1x pixels | Design |
| --- | --- | --- |
| `US:S-1char` | 19 × 18 | One route character |
| `US:S-2char` | 24 × 18 | Two route characters |
| `US:S-3char` | 33 × 18 | Three route characters |
| `US:S-4char` | 38 × 18 | Four route characters |
| `US:S-5char` | 45 × 18 | Five route characters |
| `hospital` | 17 × 17 | White H on a muted blue square |
| `fire` | 17 × 17 | Firehouse garage |
| `police` | 17 × 17 | Civic building |

The 2x files double the pixel dimensions. The state shield has a plain,
chamfered outline and an empty text area. The five widths match the upstream
generic shield family. A style can select the state variant by route-label
length and use its `content` rectangle with MapLibre's `icon-text-fit`.
[MapLibre sprite format](https://maplibre.org/maplibre-style-spec/sprite/)

Draw the hospital as an H on blue. Never use a red cross or a red-cross-like
emblem for it (18 U.S.C. 706).

To regenerate, start with the four light v4 files from the pinned
[upstream sprite release](https://github.com/protomaps/basemaps-assets/tree/028c18f713baecad011301ff7a69acc39bcc2ae7/sprites/v4).
From the repository root, run the following with CairoSVG 2.9.1 and Pillow 13.0.0.

```sh
python3 packages/pack-builder/scripts/merge-light-sprites.py \
  /path/to/upstream/sprites/v4 packages/pack-builder/assets/sprites
```

The script appends the original artwork below the upstream pixels and keeps
the upstream sprite index entries. Stage the four generated JSON and PNG files
in the pack input's `sprites/` directory.
