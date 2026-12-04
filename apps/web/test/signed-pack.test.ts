import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEd25519Verifier, loadTrustedPackKeys } from "@evacup/core";
import { beforeAll, describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { aboutScreen } from "../src/screens/credits";

const here = path.dirname(fileURLToPath(import.meta.url));
const packDir = path.resolve(here, "../public/packs/seaside-or");
const alertsDir = path.resolve(here, "../public/packs/alerts");
const plain = { frame: false, mockPill: false };

describe.skipIf(!existsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/packs/seaside-or")))("signed 5b94f74 Seaside pack", () => {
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
        warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
        advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
        exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
        flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
      },
      pmtilesUrl: "packs/seaside-or/seaside-base.pmtiles",
      hillshadePmtilesUrl: "packs/seaside-or/hillshade.pmtiles",
      topoPmtilesUrl: "packs/seaside-or/topo.pmtiles",
      store: memoryStore(),
      verifySignature: createEd25519Verifier(keys),
      allowUnsigned: false,
    });
  });

  it("verifies the manifest and every listed file", async () => {
    const pack = await core.getMapPack();
    expect(pack.name).toBe("seaside-or");
    expect(pack.statusText).toBe("Signed pack verified");
    expect(pack.regionName).toMatch(/Seaside/);
  });

  it("exposes DOGAMI zone layers, hillshade, and pack bounds", async () => {
    const layers = await core.getMapLayers();
    expect(layers.zones.features.length).toBeGreaterThan(0);
    expect(layers.zones.features.some((f) => f.properties && "tsunamiSource" in f.properties)).toBe(true);
    expect(layers.safePoints.features.length).toBeGreaterThan(0);
    expect(layers.hillshadePmtilesUrl).toContain("hillshade.pmtiles");
    expect(layers.topoPmtilesUrl).toContain("topo.pmtiles");
    expect(layers.pmtilesUrl).toContain("seaside-base.pmtiles");
    expect(layers.bounds[0]).toBeCloseTo(-123.98, 4);
    expect(layers.bounds[3]).toBeCloseTo(46.05, 4);
  });

  it("shows DOGAMI credits on About", async () => {
    const pack = await core.getMapPack();
    const html = aboutScreen(plain, "#/home", pack);
    expect(html).toContain("Tsunami evacuation data");
    expect(html).toContain("Oregon Department of Geology and Mineral Industries (DOGAMI)");
    expect(html).toContain("DOGAMI data is for informational purposes");
    expect(html).toContain("Hillshade:");
    expect(html).toContain("© OpenStreetMap");
  });
});
