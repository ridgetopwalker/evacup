import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEd25519Verifier, loadTrustedPackKeys } from "@evacup/core";
import { describe, expect, it } from "vitest";
import { createCoreAdapter } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { decisionScreen } from "../src/screens/decision";
import { aboutScreen } from "../src/screens/credits";
import { pointsScreen } from "../src/screens/other";

const here = path.dirname(fileURLToPath(import.meta.url));
const packDir = path.resolve(here, "../public/packs/seaside-or");
const alertsDir = path.resolve(here, "../public/packs/alerts");
const plain = { frame: false, mockPill: false };

function filesFrom(dir: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const walk = (current: string, prefix: string) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (statSync(full).isDirectory()) walk(full, rel);
      else files[rel] = new Uint8Array(readFileSync(full));
    }
  };
  walk(dir, "");
  return files;
}

function alerts() {
  return {
    warningXml: readFileSync(path.join(alertsDir, "warning.xml"), "utf8"),
    advisoryXml: readFileSync(path.join(alertsDir, "advisory.xml"), "utf8"),
    exerciseXml: readFileSync(path.join(alertsDir, "exercise.xml"), "utf8"),
    flashFloodXml: readFileSync(path.join(alertsDir, "flash-flood-warning.xml"), "utf8"),
  };
}

describe.skipIf(!existsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/packs/seaside-or")))("home maps card wording", () => {
  it("main screen shows no pack id or signed-pack text, before and after download", async () => {
    const keys = await loadTrustedPackKeys();
    const core = createCoreAdapter({
      pack: memoryPackSource(filesFrom(packDir)),
      alerts: alerts(),
      pmtilesUrl: "packs/seaside-or/seaside-base.pmtiles",
      store: memoryStore(),
      verifySignature: createEd25519Verifier(keys),
      allowUnsigned: false,
    });
    const before = decisionScreen(await core.getDecision("safe"), plain);
    expect(before).toContain("Download maps for my area");
    expect(before).not.toContain("seaside-or");
    expect(before).not.toMatch(/signed pack/i);
    expect(before).not.toContain("Bundled with the app");

    await core.markOfflineMapsSaved();
    const afterDecision = await core.getDecision("safe");
    const after = decisionScreen(afterDecision, plain);
    const maps = afterDecision.rows.find((r) => r.tone === "maps");
    expect(maps?.sublabel).toMatch(/^Maps saved for offline use · /);
    expect(after).toContain("Maps saved for offline use");
    expect(after).not.toContain("seaside-or");
    expect(after).not.toMatch(/signed pack/i);

    const about = aboutScreen(plain, "#/home", await core.getMapPack());
    expect(about).toContain("seaside-or");
    expect(about).toContain("Signed pack verified");
  });

  it("a failed signature check still blocks use", async () => {
    const core = createCoreAdapter({
      pack: memoryPackSource(filesFrom(packDir)),
      alerts: alerts(),
      pmtilesUrl: "packs/seaside-or/seaside-base.pmtiles",
      store: memoryStore(),
      verifySignature: async () => false,
      allowUnsigned: false,
    });
    await expect(core.getDecision("safe")).rejects.toThrow(/signature/i);
  });
});

describe.skipIf(!existsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/packs/seaside-or")))("evacuation point expansion map", () => {
  it("point rows link to the full-screen Map focused on the point", async () => {
    const keys = await loadTrustedPackKeys();
    const core = createCoreAdapter({
      pack: memoryPackSource(filesFrom(packDir)),
      alerts: alerts(),
      pmtilesUrl: "packs/seaside-or/seaside-base.pmtiles",
      store: memoryStore(),
      verifySignature: createEd25519Verifier(keys),
      allowUnsigned: false,
    });
    const points = await core.listPoints();
    const located = points.find((p) => p.location);
    expect(located?.location).toBeTruthy();
    expect(located?.detail).toMatch(/^Official assembly area\./);
    expect(located?.detail).not.toMatch(/assembly-area/);
    expect(located?.detail).toContain("From DOGAMI tsunami evacuation maps.");
    expect(located?.detail).not.toMatch(/synthetic sample pack/i);
    const html = pointsScreen(points, plain);
    expect(html).not.toMatch(/synthetic sample pack/i);
    // Spec v3: Points rows are links to the one full-screen Map. No mini map, no embedded credit.
    expect(html).not.toContain("data-point-map");
    expect(html).not.toContain("point-mini-map");
    expect(html).toContain(`href="#/map?focus=${located!.id}&amp;from=points"`);
    expect(html).not.toMatch(/tile\.openstreetmap\.org/);
  });
});
