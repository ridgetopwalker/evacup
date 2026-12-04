import { describe, expect, it } from "vitest";
import { en } from "../src/i18n/en";
import { navCopy } from "../src/nav/navCopy";

/** Official data labels and the DOGAMI disclaimer. Shown to users; flagged, not rewritten here. */
const FLAGGED_OFFICIAL = new Set(["layerSafePoints", "officialSafePoint", "creditsDogami"]);

describe("user-facing copy never says safe", () => {
  it("bottom action and other app strings avoid safe, except flagged official labels", () => {
    expect(en.imSafe).toBe("I've arrived");
    const hits: string[] = [];
    for (const [key, value] of Object.entries(en)) {
      if (typeof value !== "string") continue;
      if (/safe/i.test(value) && !FLAGGED_OFFICIAL.has(key)) hits.push(`${key}: ${value}`);
    }
    for (const [key, value] of Object.entries(navCopy)) {
      if (typeof value === "string" && /safe/i.test(value)) hits.push(`navCopy.${key}: ${value}`);
    }
    expect(hits).toEqual([]);
  });
});
