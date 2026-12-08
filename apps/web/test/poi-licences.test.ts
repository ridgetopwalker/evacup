import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEd25519Verifier, loadTrustedPackKeys } from "@evacup/core";
import { beforeAll, describe, expect, it } from "vitest";
import { createCoreAdapter, licencePathsFromManifest, licenceTitle } from "../src/adapter/coreAdapter";
import { memoryPackSource } from "../src/adapter/packSource";
import { memoryStore } from "../src/adapter/storage";
import { mapCreditHtml } from "../src/ui/mapOverlays";
import { poiCardHtml, poiCopy, poiInHazardZone, showPoiCard } from "../src/map/poiDetail";
import { aboutScreen } from "../src/screens/credits";
import { licenceCopy, licencesScreen } from "../src/screens/licences";
import { moreTabScreen } from "../src/tabs/moreTab";
import { offlineBaseStyle, POI_ICON_EXPR, STATE_ROUTE_FILTER } from "../src/ui/map";
import { t } from "../src/i18n/en";
import { createMockAdapter } from "../src/adapter/mockAdapter";

const plain = { frame: false, mockPill: false };
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(here, "..", rel), "utf8");

const SQUARE = {
  type: "Polygon",
  coordinates: [[[-124.0, 45.9], [-123.9, 45.9], [-123.9, 46.0], [-124.0, 46.0], [-124.0, 45.9]]],
};

describe("POI detail card (Lawyer conditions)", () => {
  it("uses Lawyer's exact detail line", () => {
    expect(poiCopy.source).toBe("From OpenStreetMap. May be out of date. Not an evacuation site unless marked as an assembly area.");
    expect(poiCopy.hazard).toBe("In the hazard zone");
    const html = poiCardHtml({ name: "Providence Seaside Hospital", kind: "hospital", inHazard: false });
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(el.querySelector("[data-poi-source]")?.textContent).toBe(poiCopy.source);
    expect(el.querySelector("[data-poi-name]")?.textContent).toBe("Providence Seaside Hospital");
    expect(el.querySelector("[data-poi-kind]")?.textContent).toBe("Hospital");
    expect(el.querySelector("[data-poi-hazard]")).toBeNull();
  });

  it("a POI inside the hazard area also shows 'In the hazard zone'", () => {
    const el = document.createElement("div");
    el.innerHTML = poiCardHtml({ name: "Seaside School", kind: "school", inHazard: true });
    expect(el.querySelector("[data-poi-hazard]")?.textContent).toBe("In the hazard zone");
    expect(el.querySelector("[data-poi-source]")?.textContent).toBe(poiCopy.source);
  });

  it("hazard check: inside a tsunami polygon yes; outside-hazard polygons and non-tsunami never count", () => {
    const zones = {
      features: [
        { properties: { hazard: "tsunami", outsideHazard: false }, geometry: SQUARE },
      ],
    };
    expect(poiInHazardZone([-123.95, 45.95], zones)).toBe(true);
    expect(poiInHazardZone([-123.5, 45.95], zones)).toBe(false);
    expect(poiInHazardZone([-123.95, 45.95], { features: [{ properties: { hazard: "tsunami", outsideHazard: true }, geometry: SQUARE }] })).toBe(false);
    expect(poiInHazardZone([-123.95, 45.95], { features: [{ properties: { hazard: "flood" }, geometry: SQUARE }] })).toBe(false);
    expect(poiInHazardZone([-123.95, 45.95], undefined)).toBe(false);
  });

  it("POIs are never routable: no Go button, no link, only a close button", () => {
    const el = document.createElement("div");
    el.innerHTML = poiCardHtml({ name: "Seaside Fire Department", kind: "fire_station", inHazard: true });
    expect(el.querySelector("a")).toBeNull();
    expect(el.querySelector("[href]")).toBeNull();
    const buttons = [...el.querySelectorAll("button")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Close"]);
    expect(el.textContent).not.toMatch(/\bGo\b|directions|route|navigate/i);
    // The tap handler only builds the card; it never starts navigation.
    const map = read("src/ui/map.ts");
    const tap = map.slice(map.indexOf("function attachPoiTap"), map.indexOf("function point("));
    expect(tap).not.toMatch(/#\/nav|#\/go|route|location\.hash/);
  });

  it("showPoiCard replaces an open card and the close button removes it", () => {
    const host = document.createElement("div");
    showPoiCard(host, { name: "A", inHazard: false });
    showPoiCard(host, { name: "B", inHazard: false });
    expect(host.querySelectorAll("[data-poi-card]").length).toBe(1);
    expect(host.querySelector("[data-poi-name]")?.textContent).toBe("B");
    (host.querySelector("[data-poi-close]") as HTMLButtonElement).click();
    expect(host.querySelector("[data-poi-card]")).toBeNull();
  });
});

describe("map style: Noto glyphs, sprite icons, state shields", () => {
  const style = offlineBaseStyle([-123.98, 45.94, -123.85, 46.05], "http://x.test/packs/seaside-or/seaside-base.pmtiles");
  const layers = style.layers as unknown as Array<Record<string, any>>;
  const byId = (id: string) => layers.find((l) => l.id === id)!;

  it("points the style at the pack's glyphs and sprite", () => {
    expect(style.glyphs).toBe("http://x.test/packs/seaside-or/glyphs/{fontstack}/{range}.pbf");
    expect((style as { sprite?: string }).sprite).toBe("http://x.test/packs/seaside-or/sprites/light");
  });

  it("uses only Noto Regular/Medium/Italic fonts", () => {
    const fonts = new Set<string>();
    for (const l of layers) for (const f of (l.layout?.["text-font"] as string[] | undefined) ?? []) fonts.add(f);
    expect([...fonts].sort()).toEqual(["Noto Sans Italic", "Noto Sans Medium", "Noto Sans Regular"]);
    expect(read("src/ui/map.ts")).not.toMatch(/EvacUpSans/);
  });

  it("POI icons (hospital H, fire, police, school) show from z13", () => {
    const poi = byId("poi-key");
    expect(poi.minzoom).toBe(13);
    expect(poi.layout["icon-image"]).toEqual(POI_ICON_EXPR);
    expect(JSON.stringify(POI_ICON_EXPR)).toContain('"hospital","hospital"');
    expect(JSON.stringify(POI_ICON_EXPR)).toContain('"fire_station","fire"');
    expect(JSON.stringify(POI_ICON_EXPR)).toContain('"police","police"');
    expect(JSON.stringify(POI_ICON_EXPR)).toContain('"school","school"');
  });

  it("state-route shields use US:S-1char..5char with text fit", () => {
    const sh = byId("road-shields-state");
    expect(JSON.stringify(sh.layout["icon-image"])).toContain("US:S-");
    expect(JSON.stringify(sh.layout["icon-image"])).toContain("char");
    expect(sh.layout["icon-text-fit"]).toBe("both");
    expect(sh.layout["text-field"]).toBeTruthy();
    expect(sh.filter).toEqual(STATE_ROUTE_FILTER);
    // Shielded roads do not also get a plain text ref.
    expect(JSON.stringify(byId("road-refs").filter)).toContain('"network"');
  });

  it("the sprite sheet in the pack has the state shields and POI icons", () => {
    const sprite = path.resolve(here, "../public/packs/seaside-or/sprites/light.json");
    if (!existsSync(sprite)) return;
    const ids = Object.keys(JSON.parse(readFileSync(sprite, "utf8")));
    for (const id of ["US:S-1char", "US:S-2char", "US:S-3char", "US:S-4char", "US:S-5char", "hospital", "fire", "police", "school"]) {
      expect(ids).toContain(id);
    }
  });
});

describe("Open-source licences page and credits", () => {
  it("lists licence files from the manifest paths, third-party notices first", () => {
    const paths = licencePathsFromManifest([
      "zones.json",
      "glyphs/OFL.txt",
      "glyphs/EvacUpSans-Regular/OFL.txt",
      "LICENSE",
      "THIRD-PARTY-NOTICES",
      "attribution.json",
      "sprites/light.png",
    ]);
    expect(paths[0]).toBe("THIRD-PARTY-NOTICES");
    expect(paths[1]).toBe("LICENSE");
    expect(paths).toContain("glyphs/OFL.txt");
    expect(paths).toContain("glyphs/EvacUpSans-Regular/OFL.txt");
    expect(paths).not.toContain("zones.json");
    expect(licenceTitle("THIRD-PARTY-NOTICES")).toBe("Third-party notices");
  });

  it("renders full texts unchanged under a heading, with the factual Protomaps line and the OSM credit", () => {
    const html = licencesScreen(plain, "#/about", [
      { path: "THIRD-PARTY-NOTICES", title: "Third-party notices", text: "Line one <b>&</b>\nLine two" },
    ]);
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(el.querySelector("h1")?.textContent).toBe("Open-source licences");
    expect(el.querySelector(".licence-text")?.textContent).toBe("Line one <b>&</b>\nLine two");
    expect(el.querySelector("[data-map-style-line]")?.textContent).toBe("Map style based on Protomaps");
    expect(el.querySelector("[data-osm-credit]")?.textContent).toBe("© OpenStreetMap contributors");
    expect(el.textContent).not.toMatch(/powered by|recommended|best|official partner/i);
  });

  it("About and More link to the licences page; About carries the factual style line", async () => {
    const a = createMockAdapter(memoryStore());
    const about = document.createElement("div");
    about.innerHTML = aboutScreen(plain, "#/more", await a.getMapPack(), "#/licences?from=more");
    expect(about.querySelector("[data-licences-link]")?.getAttribute("href")).toBe("#/licences?from=more");
    expect(about.querySelector("[data-licences-link]")?.textContent).toBe("Open-source licences");
    expect(about.querySelector("[data-map-style-line]")?.textContent).toBe("Map style based on Protomaps");
    const more = document.createElement("div");
    more.innerHTML = moreTabScreen(plain, {
      alert: { kind: "none-fresh", fresh: true, alertId: null, eventName: "", issuerLine: "" },
      scenario: "safe",
      practice: false,
      showSwitch: false,
      switchOn: true,
    });
    const link = [...more.querySelectorAll("a")].find((x) => x.textContent?.includes("Open-source licences"));
    expect(link?.getAttribute("href")).toMatch(/^#\/licences/);
  });

  it("the map credit stays '© OpenStreetMap contributors'", () => {
    const html = mapCreditHtml("nav", { practice: false }, t("osmCredit"));
    expect(html.replace(/<[^>]+>/g, "")).toContain("OpenStreetMap contributors");
    expect(html).not.toMatch(/protomaps/i);
  });
});

const packDir = path.resolve(here, "../public/packs/seaside-or");
describe.skipIf(!existsSync(path.join(packDir, "THIRD-PARTY-NOTICES")))("licences from the loaded pack", () => {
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
        warningXml: read("public/packs/alerts/warning.xml"),
        advisoryXml: read("public/packs/alerts/advisory.xml"),
        exerciseXml: read("public/packs/alerts/exercise.xml"),
      },
      pmtilesUrl: "packs/seaside-or/seaside-base.pmtiles",
      store: memoryStore(),
      verifySignature: createEd25519Verifier(keys),
    });
  });

  it("the full THIRD-PARTY-NOTICES and LICENSE texts reach the page unchanged", async () => {
    const docs = await core.getLicenceTexts();
    const notices = docs.find((d) => d.path === "THIRD-PARTY-NOTICES")!;
    expect(notices.text).toBe(readFileSync(path.join(packDir, "THIRD-PARTY-NOTICES"), "utf8"));
    expect(docs.find((d) => d.path === "LICENSE")?.text).toBe(readFileSync(path.join(packDir, "LICENSE"), "utf8"));
    expect(docs.some((d) => /OFL/i.test(d.path))).toBe(true);
    const el = document.createElement("div");
    el.innerHTML = licencesScreen(plain, "#/about", docs);
    expect(el.querySelectorAll(".licence-doc").length).toBe(docs.length);
    expect(licenceCopy.title).toBe("Open-source licences");
  });
});
