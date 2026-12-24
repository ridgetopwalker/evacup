import { describe, expect, it } from "vitest";
import { sortNearestFirst } from "../src/tabs/pointsFix";

describe("Points list order (Sean, Dec 21, 2026)", () => {
  const pts = [
    { name: "South", location: [-124.0, 46.30] as [number, number] },
    { name: "North B", location: [-124.1, 46.55] as [number, number] },
    { name: "Middle", location: [-124.0, 46.40] as [number, number] },
    { name: "North A", location: [-124.2, 46.55] as [number, number] },
  ];

  it("sorts nearest first when the user's location is known", () => {
    const ordered = sortNearestFirst(pts, { lat: 46.31, lon: -124.0 });
    expect(ordered.map((p) => p.name)).toEqual(["South", "Middle", "North B", "North A"]);
  });

  it("sorts north to south, then by name, when the user's location is unknown", () => {
    const ordered = sortNearestFirst(pts, null);
    expect(ordered.map((p) => p.name)).toEqual(["North A", "North B", "Middle", "South"]);
  });

  it("puts points without a location last", () => {
    const ordered = sortNearestFirst([{ name: "No spot" }, ...pts] as { name: string; location?: [number, number] }[], null);
    expect(ordered.map((p) => p.name)).toEqual(["North A", "North B", "Middle", "South", "No spot"]);
  });
});
