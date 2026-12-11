import { describe, expect, it } from "vitest";
import { areaCopy } from "../src/area/areaCopy";
import { driveCopy } from "../src/testing/driveCopy";
import { en } from "../src/i18n/en";
import { navCopy } from "../src/nav/navCopy";
import { tabsCopy } from "../src/tabs/tabsCopy";
import { decisionScreen } from "../src/screens/decision";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";

/** Lawyer 2026-12-04 1:14 PM PT: the only allowed "safe" hit is the DOGAMI disclaimer. */
const DOGAMI_DISCLAIMER_KEYS = new Set(["creditsDogami"]);

describe("user-facing copy never says safe", () => {
  it("allows only the DOGAMI disclaimer", () => {
    expect(en.imSafe).toBe("I've arrived");
    expect(en.layerSafePoints).toBe("Evacuation points");
    expect(en.officialSafePoint).toBe("Official assembly area");
    expect(en.unconfirmedSourcePoint).toBe("Assembly area. Source not confirmed. Check with local officials.");
    expect(tabsCopy.startCustomAdvice).toBe("If this point isn't higher or farther inland, pick another.");
    const hits: string[] = [];
    for (const [key, value] of Object.entries(en)) {
      if (typeof value !== "string") continue;
      if (/safe/i.test(value) && !DOGAMI_DISCLAIMER_KEYS.has(key)) hits.push(`${key}: ${value}`);
    }
    for (const [key, value] of Object.entries(navCopy)) {
      if (typeof value === "string" && /safe/i.test(value)) hits.push(`navCopy.${key}: ${value}`);
    }
    for (const [key, value] of Object.entries(tabsCopy)) {
      if (typeof value === "string" && /safe/i.test(value)) hits.push(`tabsCopy.${key}: ${value}`);
    }
    for (const [key, value] of Object.entries({ ...areaCopy, ...driveCopy })) {
      if (/safe/i.test(value)) hits.push(`area and Practice copy.${key}: ${value}`);
    }
    expect(hits).toEqual([]);
  });
});

describe("home headline depends on alert feed", () => {
  const plain = { frame: false, mockPill: false };
  const adapter = () => createMockAdapter(memoryStore());

  it("fresh feed shows No active official alert and the earthquake sub-line", async () => {
    const d = await adapter().getDecision("safe");
    const html = decisionScreen(d, plain);
    expect(html).toContain("No active official alert");
    expect(html).toContain("A strong earthquake is your tsunami warning. Don&#39;t wait for an alert.");
  });

  it("stale feed uses the round-1 stale copy, never No active official alert", async () => {
    const d = await adapter().getDecision("no-data");
    const html = decisionScreen(d, plain);
    expect(html).toContain("The alert feed is stale or unavailable. This is not an all-clear.");
    expect(html).not.toContain("No active official alert");
    expect(html).toContain("data-earthquake-warning");
  });

  it("failed feed uses the same round-1 stale copy, never No active official alert", async () => {
    // The preview has one no-data scenario for a stale or failed alert feed.
    const d = await adapter().getDecision("no-data");
    const html = decisionScreen(d, plain);
    expect(d.headline === "No active official alert").toBe(false);
    expect(html).toContain("The alert feed is stale or unavailable. This is not an all-clear.");
    expect(html).not.toContain("No active official alert");
    expect(html).toContain("A strong earthquake is your tsunami warning. Don&#39;t wait for an alert.");
  });
});
