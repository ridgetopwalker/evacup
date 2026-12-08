import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEd25519Verifier, loadTrustedPackKeys } from "@evacup/core";
import { beforeAll, describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { pointsScreen } from "../src/screens/other";
import type { EvacPoint } from "../src/adapter/types";

const points: EvacPoint[] = [
  {
    id: "gearhart",
    name: "Gearhart Ave",
    kind: "official",
    inZone: true,
    detail: "Official assembly area. From DOGAMI tsunami evacuation maps.",
    location: [-123.9, 46.0],
  },
];

describe("point detail kind slug", () => {
  it("does not show a raw kind slug such as assembly-area", () => {
    const html = pointsScreen(points, { frame: false, mockPill: false });
    const visible = html.replace(/<[^>]+>/g, " ");
    expect(visible).toContain("Official assembly area");
    expect(visible).not.toMatch(/assembly-area/);
    expect(visible).not.toMatch(/\([a-z]+-[a-z-]+\)/);
  });
});

const here = path.dirname(fileURLToPath(import.meta.url));
const packDir = path.resolve(here, "../public/packs/seaside-or");

describe.skipIf(!existsSync(packDir))("adapter point detail", () => {
  let core: ReturnType<typeof createCoreAdapter>;
  beforeAll(async () => {
    const files: Record<string, Uint8Array> = {};
    const walk = (current: string, prefix: string) => {
      for (const name of readdirSync(current)) {
        const full = path.join(current, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        if (statSync(full).isDirectory()) walk(full, rel);
        else files[rel] = new Uint8Array(readFileSync(full));
      }
    };
    walk(packDir, "");
    const keys = await loadTrustedPackKeys();
    core = createCoreAdapter({
      pack: memoryPackSource(files),
      alerts: {
        warningXml: readFileSync(path.resolve(here, "../public/packs/alerts/warning.xml"), "utf8"),
        advisoryXml: readFileSync(path.resolve(here, "../public/packs/alerts/advisory.xml"), "utf8"),
        exerciseXml: readFileSync(path.resolve(here, "../public/packs/alerts/exercise.xml"), "utf8"),
        flashFloodXml: readFileSync(path.resolve(here, "../public/packs/alerts/flash-flood-warning.xml"), "utf8"),
      },
      pmtilesUrl: "packs/seaside-or/seaside-base.pmtiles",
      store: memoryStore(),
      verifySignature: createEd25519Verifier(keys),
    });
  });

  it("listPoints detail has no raw kind slug", async () => {
    const pts = await core.listPoints();
    const html = pointsScreen(pts, { frame: false, mockPill: false });
    const visible = html.replace(/<[^>]+>/g, " ");
    expect(pts.some((p) => (p.detail ?? "").includes("Official assembly area"))).toBe(true);
    expect(visible).not.toMatch(/assembly-area/);
    for (const p of pts) expect(p.detail ?? "").not.toMatch(/assembly-area/);
  });
});
