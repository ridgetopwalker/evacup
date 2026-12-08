"""Append EvacUp's original SVGs to the pinned upstream light sprite sheets."""

import argparse
from io import BytesIO
import json
from pathlib import Path

import cairosvg
from PIL import Image

SOURCE_DIR = Path(__file__).resolve().parent.parent / "assets" / "sprites"
# Sprite name in the map style -> EvacUp's own SVG in assets/sprites.
# "US:S-<n>char" are state-route shields sized for n-character route numbers.
ICONS = {
    **{f"US:S-{length}char": f"state-route-{length}char" for length in range(1, 6)},
    "hospital": "hospital",
    "fire": "fire",
    "police": "police",
}


# Appends EvacUp's icons as a new row below the upstream sheet at this pixel ratio
# and adds their entries to the index. Refuses an index that already has these
# names, or lacks "school" (a sign it is not the upstream light sheet).
def merge(upstream: Path, output: Path, ratio: int):
    stem = "light" if ratio == 1 else "light@2x"
    index_path = f"{stem}.json"
    image_path = f"{stem}.png"
    index = json.loads((upstream / index_path).read_text(encoding="utf-8"))
    if index.keys() & ICONS.keys() or "school" not in index:
        raise ValueError(f"{index_path} must be the upstream light sprite index")

    row = []
    x = ratio
    with Image.open(upstream / image_path) as sprite:
        y = sprite.height + ratio
        for name, source in ICONS.items():
            rendered = cairosvg.svg2png(url=str(SOURCE_DIR / f"{source}.svg"), scale=ratio)
            with Image.open(BytesIO(rendered)) as rendered_icon:
                icon = rendered_icon.convert("RGBA")
            width, height = icon.size
            entry = {"height": height, "pixelRatio": ratio, "width": width, "x": x, "y": y}
            # `content` is the box the route number may fill, inside the shield border.
            if name.startswith("US:S-"):
                entry["content"] = [4 * ratio, 3 * ratio, width - 4 * ratio, height - 3 * ratio]
            index[name] = entry
            row.append((icon, x))
            x += width + ratio

        merged = Image.new("RGBA", (max(sprite.width, x), y + max(icon.height for icon, _ in row) + ratio))
        merged.paste(sprite.convert("RGBA"), (0, 0))
        for icon, left in row:
            merged.paste(icon, (left, y))
        merged.save(output / image_path, optimize=True)
    (output / index_path).write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.upstream.resolve() == args.output.resolve():
        parser.error("Use a separate output directory to preserve the upstream sheets")
    args.output.mkdir(parents=True, exist_ok=True)
    for ratio in (1, 2):
        merge(args.upstream, args.output, ratio)


if __name__ == "__main__":
    main()
