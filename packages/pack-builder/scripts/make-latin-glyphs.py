"""Generate the two offline MapLibre glyph ranges from an OFL font."""
import argparse
import math
import shutil
from pathlib import Path

import numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageFont
from scipy.ndimage import distance_transform_edt


FONT_STACK = "EvacUpSans-Regular"
EM_SIZE = 24
SUPERSAMPLE = 4
BUFFER = 3
RADIUS = 8
CUTOFF = 0.25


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


def glyph(font, codepoint):
    character = chr(codepoint)
    mask, (x, y) = font.getmask2(character, mode="L", anchor="ls")
    width, height = mask.size
    advance = round(font.getlength(character) / SUPERSAMPLE)
    base = field(1, codepoint) + field(7, advance)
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
    inside = np.asarray(canvas) >= 128
    distance = (distance_transform_edt(~inside) - distance_transform_edt(inside)) / SUPERSAMPLE
    sdf = np.rint(255 * np.clip(1 - CUTOFF - distance / RADIUS, 0, 1)).astype(np.uint8)
    bitmap = Image.fromarray(sdf).resize(bitmap_size, Image.Resampling.BOX).tobytes()
    return (base + field(2, bitmap) + field(3, columns) + field(4, rows)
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
