import { describe, expect, it } from "vitest";
import type { PackManifest } from "@evacup/core";
import { resolvePackCredits, type AreaCreditsEntry } from "../src/adapter/packCredits";
import type { MapPackStatus } from "../src/adapter/types";
import { aboutScreen } from "../src/screens/credits";

/**
 * CRED-1 (WWD-34a fix loop 1): DOGAMI disclaimer quoting is decided PER credits
 * section from that section's own source ID / source metadata, never from one
 * pack-level profile. Legacy DOGAMI packs with no disclaimerSet keep 3bc5b92's
 * quote ("DOGAMI: \"...\"").
 */

const DOGAMI_NOTE = "DOGAMI data is for informational purposes and may not be suitable for site-specific use.";
const WA_NOTE = "Washington DNR data; this is not DOGAMI data.";

function manifest(sources: PackManifest["sources"]): PackManifest {
  return {
    schemaVersion: 2,
    packId: "or-555555555555",
    region: "Test area",
    builtAt: "2026-12-10T00:00:00Z",
    bounds: [-124.1, 45.9, -123.8, 46.1],
    sources,
    files: [],
    signature: { algorithm: "Ed25519", keyId: "unsigned", value: "" },
  };
}

function packStatus(credits: MapPackStatus["credits"], disclaimerSet?: MapPackStatus["disclaimerSet"]): MapPackStatus {
  return {
    name: "or-555555555555",
    regionName: "Test area",
    sizeLabel: "",
    statusText: "",
    detail: "",
    autoDownloadOnAlert: false,
    mapAttribution: "",
    credits,
    ...(disclaimerSet ? { disclaimerSet } : {}),
  };
}

function render(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}

describe("CRED-1: per-section DOGAMI disclaimer quoting", () => {
  it("legacy DOGAMI pack with no disclaimerSet keeps the DOGAMI quote (active pack and downloaded area)", () => {
    // Legacy pack: DOGAMI source, no disclaimerSet anywhere in the manifest.
    const legacy = resolvePackCredits(manifest([
      { id: "dogami", dataset: "DOGAMI TIM", version: "1", license: "Public Domain", attribution: "DOGAMI", disclaimer: DOGAMI_NOTE },
    ]));
    const active = render(aboutScreen({ frame: false, mockPill: false }, "#/more", packStatus(legacy.sections)));
    expect(active.querySelector("[data-dogami-disclaimer]")?.textContent).toBe(`DOGAMI: "${DOGAMI_NOTE}"`);

    // Legacy section with an unrecognized source ID and no profile: 3bc5b92's text rule still applies.
    const legacyUnprofiled = resolvePackCredits(manifest([
      { id: "tsunami-zones", dataset: "Zones", version: "1", license: "Public Domain", attribution: "DOGAMI", disclaimer: DOGAMI_NOTE },
    ]));
    expect(legacyUnprofiled.sections[0]!.disclaimerSet).toBeUndefined();
    const downloaded: AreaCreditsEntry[] = [{
      areaId: "or-666666666666",
      areaName: "Legacy Oregon area",
      regionName: "Legacy Oregon area",
      credits: legacyUnprofiled.sections,
    }];
    const dl = render(aboutScreen({ frame: false, mockPill: false }, "#/more", undefined, undefined, downloaded));
    const block = dl.querySelector('[data-area-credits="or-666666666666"]')!;
    expect(block.querySelector("[data-dogami-disclaimer]")?.textContent).toBe(`DOGAMI: "${DOGAMI_NOTE}"`);
  });

  it("mixed-source pack: each section uses its own profile, whatever source comes first in the manifest", () => {
    const wa = { id: "wadnr-ds22", dataset: "WA DNR DS-22", version: "1", license: "Public Domain", attribution: "Washington DNR", disclaimer: WA_NOTE, disclaimerSet: "wadnr-wa" as const };
    const or = { id: "dogami-o-13-19", dataset: "DOGAMI O-13-19", version: "1", license: "Public Domain", attribution: "DOGAMI", disclaimer: DOGAMI_NOTE, disclaimerSet: "dogami-or" as const };

    for (const [order, packSet] of [[[wa, or], "wadnr-wa"], [[or, wa], "dogami-or"]] as const) {
      const resolved = resolvePackCredits(manifest([...order]));
      expect(resolved.sections.map((s) => s.disclaimerSet)).toEqual(order.map((s) => s.disclaimerSet));

      // Active pack (pack-level disclaimerSet = first source, as detectDisclaimerSet does).
      const active = render(aboutScreen({ frame: false, mockPill: false }, "#/more", packStatus(resolved.sections, packSet)));
      const quoted = [...active.querySelectorAll("[data-dogami-disclaimer]")].map((e) => e.textContent);
      const plain = [...active.querySelectorAll("[data-area-disclaimer]")].map((e) => e.textContent);
      expect(quoted).toEqual([`DOGAMI: "${DOGAMI_NOTE}"`]);
      expect(plain).toEqual([WA_NOTE]);

      // Downloaded area with the same pack-level metadata.
      const dl = render(aboutScreen({ frame: false, mockPill: false }, "#/more", undefined, undefined, [{
        areaId: "mixed-777777777777",
        areaName: "Mixed area",
        regionName: "Mixed area",
        disclaimerSet: packSet,
        zoneSemantics: packSet === "wadnr-wa" ? "modeled-inundation" : "evacuation-zone",
        credits: resolved.sections,
      }]));
      expect([...dl.querySelectorAll("[data-dogami-disclaimer]")].map((e) => e.textContent)).toEqual([`DOGAMI: "${DOGAMI_NOTE}"`]);
      expect([...dl.querySelectorAll("[data-area-disclaimer]")].map((e) => e.textContent)).toEqual([WA_NOTE]);
    }
  });

  it("attribution.json sections take their profile from the manifest source with the same ID", () => {
    // Fix loop 2 (CRED-3): only a hash-verified attribution.json gets this join.
    const resolved = resolvePackCredits(
      manifest([
        { id: "zones-src", dataset: "Zones", version: "1", license: "Public Domain", attribution: "WA DNR", disclaimerSet: "wadnr-wa" },
      ]),
      { data: { sources: [{ id: "zones-src", attribution: "Washington DNR", note: WA_NOTE }] }, verified: true },
    );
    expect(resolved.sections[0]!.disclaimerSet).toBe("wadnr-wa");
    const host = render(aboutScreen({ frame: false, mockPill: false }, "#/more", packStatus(resolved.sections)));
    expect(host.querySelector("[data-dogami-disclaimer]")).toBeNull();
    expect(host.querySelector("[data-area-disclaimer]")?.textContent).toBe(WA_NOTE);
  });
});
