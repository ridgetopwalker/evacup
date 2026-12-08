import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { memoryStore } from "../src/adapter/storage";
import {
  DANGER_ZONE_FILL_OPACITY,
  DANGER_ZONE_PREF_KEY,
  applyDangerZoneVisibility,
  loadDangerZoneShown,
  saveDangerZoneShown,
} from "../src/map/dangerZone";
import { en } from "../src/i18n/en";
import { EYE_ICON, EYE_SLASH_ICON, dangerZoneToggleInner, syncDangerZoneToggles } from "../src/ui/dangerZoneToggle";
import { saveDangerZoneShown as saveShown } from "../src/map/dangerZone";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (f: string) => readFileSync(path.resolve(here, "../src", f), "utf8");

function fakeMap(ids: string[]) {
  const state: Record<string, string> = {};
  return {
    state,
    getLayer: (id: string) => (ids.includes(id) ? {} : undefined),
    setLayoutProperty: (id: string, _n: "visibility", v: "visible" | "none") => {
      state[id] = v;
    },
  };
}

describe("danger zone overlay toggle (Sean 1:34 PM PT)", () => {
  it("is hidden by default and remembers the choice in local storage only", () => {
    const store = memoryStore();
    expect(loadDangerZoneShown(store)).toBe(false);
    saveDangerZoneShown(true, store);
    expect(store.get(DANGER_ZONE_PREF_KEY)).toBe("shown");
    expect(loadDangerZoneShown(store)).toBe(true);
    saveDangerZoneShown(false, store);
    expect(loadDangerZoneShown(store)).toBe(false);
  });

  it("hides both the zone fill and the zone outline when off, shows both when on", () => {
    const map = fakeMap(["zones-fill", "zones-line"]);
    applyDangerZoneVisibility(map, false);
    expect(map.state).toEqual({ "zones-fill": "none", "zones-line": "none" });
    applyDangerZoneVisibility(map, true);
    expect(map.state).toEqual({ "zones-fill": "visible", "zones-line": "visible" });
    const withOutside = fakeMap(["zones-outside-fill", "zones-fill", "zones-line"]);
    applyDangerZoneVisibility(withOutside, false);
    expect(withOutside.state["zones-outside-fill"]).toBe("none");
  });

  it("the one map (route and Map screen) adds the zone layers through one helper", () => {
    const map = src("ui/map.ts");
    expect(map.match(/addDangerZoneLayers\(map, layers\.zones(?:, [^)]+)?\)/g)?.length).toBe(1);
    expect(map.match(/applyDangerZoneVisibility\(map, loadDangerZoneShown\(\)\)/g)?.length).toBe(1);
    expect(map).toContain('id: "zones-line"');
    expect(map).toContain('group === "zones" ? loadDangerZoneShown()');
  });

  it("uses a lighter fill so streets still read", () => {
    expect(DANGER_ZONE_FILL_OPACITY).toBeLessThanOrEqual(0.2);
    const map = src("ui/map.ts");
    expect(map.match(/"fill-opacity": DANGER_ZONE_FILL_OPACITY/g)?.length).toBe(1);
  });

  it("labels are Show/Hide danger zone and never say safe", () => {
    expect(en.showDangerZone).toBe("Show danger zone");
    expect(en.hideDangerZone).toBe("Hide danger zone");
    expect(`${en.showDangerZone} ${en.hideDangerZone}`).not.toMatch(/safe/i);
  });

  it("eye toggle exists on the nav map and the Map screen only (no compact mini-map toggles), top-right", () => {
    const nav = src("screens/nav.ts");
    expect(nav.match(/data-danger-zone-toggle aria-pressed="false" aria-label=/g)?.length).toBe(2);
    expect(src("tabs/mapTab.ts")).toContain("data-danger-zone-toggle");
    expect(src("ui/rows.ts")).not.toContain("danger-zone-toggle");
    expect(src("screens/other.ts")).not.toContain("danger-zone-toggle");
    const css = readFileSync(path.join(process.cwd(), "src/app.css"), "utf8");
    expect(css).toMatch(/\.danger-zone-toggle \{ left: auto; right: 6px; top: 6px; \}/);
  });

  it("is a small round eye icon button: eye when hidden, eye-slash when shown, label via aria-label and title", () => {
    expect(dangerZoneToggleInner(false)).toContain(EYE_ICON);
    expect(dangerZoneToggleInner(true)).toContain(EYE_SLASH_ICON);
    expect(EYE_ICON).toContain("<svg");
    expect(EYE_SLASH_ICON).toContain("<line");
    document.body.innerHTML = '<button data-danger-zone-toggle aria-pressed="false"></button>';
    saveShown(false);
    syncDangerZoneToggles(document);
    const btn = document.querySelector("button")!;
    expect(btn.getAttribute("aria-label")).toBe("Show danger zone");
    expect(btn.getAttribute("title")).toBe("Show danger zone");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.querySelector(".dz-face svg circle")).toBeTruthy();
    expect(btn.querySelector(".dz-face svg line")).toBeNull();
    expect(btn.textContent?.trim()).toBe("");
    saveShown(true);
    syncDangerZoneToggles(document);
    expect(btn.getAttribute("aria-label")).toBe("Hide danger zone");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.querySelector(".dz-face svg line")).toBeTruthy();
    saveShown(false);
  });

  it("has a 48px touch target with a 36px visual face", () => {
    const css = src("app.css");
    expect(css).toMatch(/\.danger-zone-toggle \{[^}]*width: 48px;[^}]*height: 48px;/);
    expect(css).toMatch(/\.danger-zone-toggle \.dz-face \{[^}]*width: 36px;[^}]*height: 36px;/);
  });
});
