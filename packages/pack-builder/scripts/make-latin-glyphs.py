"""Generate the two offline MapLibre glyph ranges from an OFL font."""
import argparse
import math
import shutil
from pathlib import Path

import numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageFont
from scipy.ndimage import distance_transform_edt


# Glyph settings. EM_SIZE 24 px and BUFFER 3 px are the sizes MapLibre glyph files
# expect; RADIUS 8 and CUTOFF 0.25 set how far the signed distance field reaches
# and where the edge sits. Glyphs are drawn at 4x and averaged down for smooth edges.
FONT_STACK = "EvacUpSans-Regular"
EM_SIZE = 24
SUPERSAMPLE = 4
BUFFER = 3
RADIUS = 8
CUTOFF = 0.25


# Minimal protobuf writer for the glyph .pbf format (fontstack -> glyph messages),
# so no protobuf library is needed.
def varint(value):
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def field(number, value):
    if isinstance(value, int):
        return varint(number << 3) + varint(value)
    return varint(number << 3 | 2) + varint(len(value)) + value


def signed(value):
    # Protobuf sint32 uses ZigZag encoding.
    return value * 2 if value >= 0 else -value * 2 - 1


# Encodes one glyph: a signed distance field (SDF) bitmap, where each pixel holds
# its distance to the outline (255 deep inside, 0 far outside). MapLibre uses this
# to draw sharp labels at any size. Fields: 1 id, 2 bitmap, 3 width, 4 height,
# 5 left, 6 top, 7 advance. Width and height exclude the BUFFER border.
def glyph(font, codepoint):
    character = chr(codepoint)
    mask, (x, y) = font.getmask2(character, mode="L", anchor="ls")
    width, height = mask.size
    advance = round(font.getlength(character) / SUPERSAMPLE)
    base = field(1, codepoint) + field(7, advance)
    # Blank glyphs (such as the space) carry only metrics.
    if not width or not height or not mask.getbbox():
        return base + field(3, 0) + field(4, 0) + field(5, 0) + field(6, 0)

    left = math.floor(x / SUPERSAMPLE)
    top = math.floor(y / SUPERSAMPLE)
    columns = math.ceil((x + width) / SUPERSAMPLE) - left
    rows = math.ceil((y + height) / SUPERSAMPLE) - top
    bitmap_size = (columns + 2 * BUFFER, rows + 2 * BUFFER)
    canvas = Image.new("L", tuple(side * SUPERSAMPLE for side in bitmap_size))
    canvas.paste(
        Image.frombytes("L", mask.size, bytes(mask)),
        (x + (BUFFER - left) * SUPERSAMPLE, y + (BUFFER - top) * SUPERSAMPLE),
    )
    # Distance in output pixels: positive outside the outline, negative inside.
    inside = np.asarray(canvas) >= 128
    distance = (distance_transform_edt(~inside) - distance_transform_edt(inside)) / SUPERSAMPLE
    sdf = np.rint(255 * np.clip(1 - CUTOFF - distance / RADIUS, 0, 1)).astype(np.uint8)
    bitmap = Image.fromarray(sdf).resize(bitmap_size, Image.Resampling.BOX).tobytes()
    return (base + field(2, bitmap) + field(3, columns) + field(4, rows)
            # Image y grows downward, so `top` is negated for the glyph format's upward offset.
            + field(5, signed(left)) + field(6, signed(-top)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("font", type=Path, help="OFL TrueType font, for example Liberation Sans Regular")
    parser.add_argument("license", type=Path, help="Font copyright and full OFL notice")
    parser.add_argument("input_dir", type=Path, help="Prepared pack input directory")
    args = parser.parse_args()

    with TTFont(args.font) as source:
        codepoints = source.getBestCmap()
    font = ImageFont.truetype(str(args.font), size=EM_SIZE * SUPERSAMPLE)
    output = args.input_dir / "glyphs" / FONT_STACK
    output.mkdir(parents=True, exist_ok=False)
    # Two 256-code-point ranges (0-255, 256-511): Basic Latin, Latin-1, Latin Extended-A,
    # and the first half of Latin Extended-B.
    # Control characters (below 32 and 127-159) are skipped.
    for start in (0, 256):
        span = f"{start}-{start + 255}"
        stack = field(1, FONT_STACK.encode()) + field(2, span.encode())
        for codepoint in range(start, start + 256):
            if codepoint in codepoints and codepoint >= 32 and not 127 <= codepoint <= 159:
                stack += field(3, glyph(font, codepoint))
        (output / (span + ".pbf")).write_bytes(field(1, stack))
    shutil.copyfile(args.license, output / "OFL.txt")


if __name__ == "__main__":
    main()
