/**
 * Strict reader for the Census county boundary shapefile (ESRI .shp geometry,
 * .shx index, .dbf attribute table). It accepts only the exact pinned export
 * format and fails on anything unexpected rather than guessing.
 */
import { boundingBox, isLngLat, pointInPolygon } from "@evacup/core";
import type { AreaGeometry, BBox, LinearRing, LngLat } from "@evacup/core";
import { insideBounds } from "./geometry.js";

// Shapefile header size, and shape type 5 (Polygon).
const headerBytes = 100;
const polygonType = 5;
const countyFields = ["STATEFP", "COUNTYFP", "GEOID", "NAME", "NAMELSAD", "STUSPS"] as const;

type CountyAttributes = Record<typeof countyFields[number], string>;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error("Invalid Census county " + message);
}

/**
 * Checks the shapefile header: file code 9994, version 1000, Polygon type, and a
 * length field matching the file. The format mixes byte orders (big-endian
 * code and length, little-endian version and type), and lengths are in 16-bit words.
 */
function checkShapeHeader(file: Buffer, extension: ".shp" | ".shx"): void {
  check(file.length >= headerBytes, extension + " header is truncated");
  check(file.readInt32BE(0) === 9994 && file.readInt32LE(28) === 1000
    && file.readInt32LE(32) === polygonType, extension + " must be an ESRI polygon shapefile");
  check(file.readInt32BE(24) * 2 === file.length, extension + " length does not match its header");
}

/**
 * Reads the dBASE III attribute table. Layout: a 32-byte header, 32-byte field
 * descriptors ending with 0x0D, then fixed-width rows that each start with a
 * deletion flag (space = live). An optional 0x1A end marker may follow. Only the
 * county fields are read, and each must be a text field (type "C").
 */
function readDbf(file: Buffer): CountyAttributes[] {
  check(file.length >= 33 && file[0] === 3, ".dbf requires a dBASE III header");
  const count = file.readUInt32LE(4);
  const header = file.readUInt16LE(8);
  const rowSize = file.readUInt16LE(10);
  check(header >= 33 && header <= file.length && (header - 33) % 32 === 0 && file[header - 1] === 0x0d,
    ".dbf field descriptors are malformed");
  const dataEnd = header + count * rowSize;
  check(rowSize > 0 && (dataEnd === file.length || (dataEnd + 1 === file.length && file[dataEnd] === 0x1a)),
    ".dbf row count or length is invalid");

  const fields = new Map<string, { start: number; end: number; type: number }>();
  let offset = 1; // The first byte of each row is the deletion flag.
  for (let pos = 32; pos < header - 1; pos += 32) {
    const name = file.toString("ascii", pos, pos + 11).replace(/\0.*$/, "").trim();
    const width = file[pos + 16];
    check(name && width > 0 && offset + width <= rowSize && !fields.has(name),
      ".dbf has an invalid field descriptor");
    fields.set(name, { start: offset, end: offset + width, type: file[pos + 11] });
    offset += width;
  }
  check(offset === rowSize, ".dbf field widths do not match the row size");
  const selected = countyFields.map((name) => {
    const field = fields.get(name);
    check(field?.type === 0x43, ".dbf is missing character field " + name);
    return { name, ...field };
  });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const rows: CountyAttributes[] = [];
  for (let start = header; start < dataEnd; start += rowSize) {
    check(file[start] === 0x20, ".dbf contains a deleted or invalid row");
    const row = {} as CountyAttributes;
    for (const { name, start: from, end: to } of selected) {
      let value: string;
      try {
        value = decoder.decode(file.subarray(start + from, start + to)).trim();
      } catch {
        throw new Error("Invalid Census county .dbf UTF-8 in " + name);
      }
      check(value && !value.includes("\0"), ".dbf contains an empty or invalid " + name);
      row[name] = value;
    }
    rows.push(row);
  }
  return rows;
}

/** Signed shoelace area of a closed ring, in square degrees (counterclockwise positive). */
export function ringArea(ring: LinearRing): number {
  const [x, y] = ring[0];
  let twiceArea = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[i + 1];
    twiceArea += (ax - x) * (by - y) - (ay - y) * (bx - x);
  }
  return twiceArea / 2;
}

/**
 * Groups shapefile rings into polygons. In shapefiles, outer rings are clockwise
 * (negative area here) and holes counterclockwise. Each hole goes to the smallest
 * outer ring that contains its first point.
 */
function groupRings(rings: readonly LinearRing[], record: string): AreaGeometry {
  const shells = [];
  const holes = [];
  for (const ring of rings) {
    const area = ringArea(ring);
    check(area !== 0, record + " contains a zero-area ring");
    if (area < 0) {
      const polygon = { type: "Polygon" as const, coordinates: [ring] };
      shells.push({ polygon, bounds: boundingBox(polygon)!, area: -area });
    } else {
      holes.push(ring);
    }
  }
  check(shells.length > 0, record + " has no clockwise exterior ring");
  for (const hole of holes) {
    let containing: typeof shells[number] | undefined;
    for (const shell of shells) {
      if ((!containing || shell.area < containing.area) && insideBounds(hole[0], shell.bounds)
        && pointInPolygon(hole[0], { type: "Polygon", coordinates: [shell.polygon.coordinates[0]] })) {
        containing = shell;
      }
    }
    check(containing, record + " has an interior ring outside its exterior rings");
    containing.polygon.coordinates.push(hole);
  }
  return shells.length === 1 ? shells[0].polygon
    : { type: "MultiPolygon", coordinates: shells.map(({ polygon }) => polygon.coordinates) };
}

/**
 * Decodes one Polygon record: bounding box, part count, point count, part start
 * offsets, then x/y doubles. Every part must be a closed ring of at least four
 * points lying inside the record's bounding box.
 */
function readPolygon(content: Buffer, record: string): AreaGeometry {
  check(content.length >= 44 && content.readInt32LE(0) === polygonType, record + " must contain a polygon");
  const bounds: BBox = [
    content.readDoubleLE(4), content.readDoubleLE(12), content.readDoubleLE(20), content.readDoubleLE(28),
  ];
  check(isLngLat(bounds.slice(0, 2)) && isLngLat(bounds.slice(2))
    && bounds[0] <= bounds[2] && bounds[1] <= bounds[3], record + " has invalid bounds");
  const partCount = content.readInt32LE(36);
  const pointCount = content.readInt32LE(40);
  const startPoints = 44 + 4 * partCount;
  check(partCount > 0 && pointCount >= partCount * 4 && startPoints + 16 * pointCount === content.length,
    record + " has invalid part or point lengths");
  const rings: LinearRing[] = [];
  check(content.readInt32LE(44) === 0, record + " first part must start at point zero");
  let start = 0;
  for (let i = 0; i < partCount; i++) {
    const end = i + 1 < partCount ? content.readInt32LE(44 + 4 * (i + 1)) : pointCount;
    check(end >= start + 4 && end <= pointCount, record + " has invalid part offsets");
    const ring: LngLat[] = [];
    for (let j = start; j < end; j++) {
      const offset = startPoints + 16 * j;
      const point: LngLat = [content.readDoubleLE(offset), content.readDoubleLE(offset + 8)];
      check(isLngLat(point) && insideBounds(point, bounds), record + " has an invalid coordinate");
      ring.push(point);
    }
    const first = ring[0];
    const last = ring[ring.length - 1];
    check(first[0] === last[0] && first[1] === last[1], record + " has an open ring");
    rings.push(ring);
    start = end;
  }
  return groupRings(rings, record);
}

// Walks the .shx index and the .dbf rows together. Records must be contiguous,
// numbered in order, and agree with their index entries, with no trailing data.
/** Reads the UTF-8 dBASE III and Polygon type 5 files from the pinned Census export. */
export function* readCountyShapefile(shp: Buffer, dbf: Buffer, shx: Buffer) {
  checkShapeHeader(shp, ".shp");
  checkShapeHeader(shx, ".shx");
  const rows = readDbf(dbf);
  check(shx.length === headerBytes + 8 * rows.length, ".shx record count does not match .dbf");
  let nextOffset = headerBytes;
  for (const [index, attributes] of rows.entries()) {
    const record = ".shp record " + (index + 1);
    const entry = headerBytes + 8 * index;
    const offset = shx.readInt32BE(entry) * 2;
    const bytes = shx.readInt32BE(entry + 4) * 2;
    check(offset === nextOffset && bytes >= 44 && offset + 8 + bytes <= shp.length, record + " has invalid indexed bounds");
    check(shp.readInt32BE(offset) === index + 1 && shp.readInt32BE(offset + 4) * 2 === bytes,
      record + " header disagrees with the index");
    nextOffset = offset + 8 + bytes;
    yield { attributes, geometry: readPolygon(shp.subarray(offset + 8, nextOffset), record) };
  }
  check(nextOffset === shp.length, ".shp has unindexed trailing data");
}
