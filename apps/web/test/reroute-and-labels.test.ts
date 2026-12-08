import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEd25519Verifier, loadTrustedPackKeys } from "@evacup/core";
import { beforeAll, describe, expect, it } from "vitest";
import { createCoreAdapter, getLastWalkRoute, rerouteWalk } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { offlineBaseStyle } from "../src/ui/map";
import { navCopy } from "../src/nav/navCopy";

const here = path.dirname(fileURLToPath(import.meta.url));
const packDir = path.resolve(here, "../public/packs/seaside-or");
const alertsDir = path.resolve(here, "../public/packs/alerts");

describe("offline map labels", () => {
  it("loads pack glyphs and adds road and place label layers from nav zooms", () => {
    const style = offlineBaseStyle([-124, 45.9, -123.8, 46.1], "packs/seaside-or/seaside-base.pmtiles");
    expect(decodeURIComponent(style.glyphs ?? "")).toContain("glyphs/{fontstack}/{range}.pbf");
    expect(style.glyphs).toContain("seaside-or");
    const ids = style.layers.map((l) => l.id);
    expect(ids).toContain("road-labels");
    expect(ids).toContain("place-labels");
    const roads = style.layers.find((l) => l.id === "road-labels");
    expect(roads?.minzoom).toBeLessThanOrEqual(13);
  });
});

describe.skipIf(!existsSync(packDir))("on-device reroute", () => {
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
      store: memoryStore(),
      verifySignature: createEd25519Verifier(keys),
    });
  });

  it("reroutes on device from a fix and reports no-route for an invalid fix", async () => {
    const view = await core.getRoute("go-now");
    expect(view.noRoute).not.toBe(true);
    const previous = getLastWalkRoute();
    expect(previous).not.toBeNull();
    const start = previous!.coordinates[0];
    const next = rerouteWalk({ lat: start[1], lon: start[0], accuracyM: 5 });
    expect(next).not.toBe("no-route");
    if (next !== "no-route") {
      expect(next.status).toBe("ok");
      expect(next.targetSafePointId).toBe(previous!.targetSafePointId);
    }
    const bad = rerouteWalk({ lat: 0, lon: 0, accuracyM: 5 });
    expect(bad).toBe("no-route");
    expect(navCopy.noRoute).toBe(
      "No route found. In a tsunami warning or after a strong earthquake, officials advise going to high ground or inland right away. Follow official instructions.",
    );
  });
});
