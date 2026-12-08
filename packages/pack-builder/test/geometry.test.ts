import { pointInPolygon } from "@evacup/core";
import type { BBox, LngLat, Polygon } from "@evacup/core";
import { expect, it } from "vitest";
import { clipArea } from "../src/geometry.js";

const bbox: BBox = [0, 0, 10, 10];
const polygon = (...coordinates: Polygon["coordinates"]): Polygon => ({ type: "Polygon", coordinates });

it("clips a concave region into separate polygon components", () => {
  const source = polygon([[1,-2], [9,-2], [9,4], [7,4], [7,-1], [3,-1], [3,4], [1,4], [1,-2]]);
  const output = clipArea(source, bbox);
  expect(output?.type).toBe("MultiPolygon");
  for (const point of [[2, 1], [8, 3], [5, 1], [5, 6]] as LngLat[]) {
    expect(pointInPolygon(point, output!)).toBe(pointInPolygon(point, source));
  }
});

it("keeps interior holes and clips a hole intersecting the rim into a notch", () => {
  const source = polygon(
    [[-1,-1], [11,-1], [11,11], [-1,11], [-1,-1]],
    [[1,1], [3,1], [3,3], [1,3], [1,1]],
    [[6,-0.5], [8,-0.5], [8,2], [6,2], [6,-0.5]],
  );
  const output = clipArea(source, bbox);
  expect(output?.type).toBe("Polygon");
  expect(output?.coordinates).toHaveLength(2);
  for (const point of [[2, 2], [7, 1], [7, 3], [5, 5]] as LngLat[]) {
    expect(pointInPolygon(point, output!)).toBe(pointInPolygon(point, source));
  }
});

it("drops a boundary-only intersection with no polygon area", () => {
  const source = polygon([[0,0], [0,4], [-5,4], [-5,0], [0,0]]);
  expect(clipArea(source, bbox)).toBeNull();
});
