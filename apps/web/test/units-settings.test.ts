import { describe, expect, it } from "vitest";
import { detectUnitsFromLocale, readUnitsPreference, writeUnitsPreference, IMPERIAL_REGIONS } from "../src/nav/units";
import { formatDistance } from "../src/nav/navProgress";
import { settingsScreen } from "../src/screens/settings";
import { decisionScreen } from "../src/screens/decision";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";

describe("distance units", () => {
  it("maps US, Liberia, Myanmar and the UK to imperial, others to metric", () => {
    expect(IMPERIAL_REGIONS).toEqual(["US", "LR", "MM", "GB"]);
    expect(detectUnitsFromLocale(["en-US"]).units).toBe("imperial");
    expect(detectUnitsFromLocale(["en-LR"]).units).toBe("imperial");
    expect(detectUnitsFromLocale(["my-MM"]).units).toBe("imperial");
    expect(detectUnitsFromLocale(["en-GB"]).units).toBe("imperial");
    expect(detectUnitsFromLocale(["fr-FR"]).units).toBe("metric");
    expect(detectUnitsFromLocale(["ja-JP"]).units).toBe("metric");
  });

  it("persists the choice and survives blocked storage", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    writeUnitsPreference("metric", storage);
    expect(readUnitsPreference(storage)).toBe("metric");
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => writeUnitsPreference("imperial", blocked)).not.toThrow();
    expect(readUnitsPreference(blocked)).toBe("automatic");
  });

  it("formats both systems", () => {
    expect(formatDistance(122, "imperial")).toBe("400 ft");
    expect(formatDistance(483, "imperial")).toBe("0.3 mi");
    expect(formatDistance(120, "metric")).toBe("120 m");
    expect(formatDistance(500, "metric")).toBe("500 m");
  });

  it("Settings is not on the GO NOW path", async () => {
    const a = createMockAdapter(memoryStore());
    const html = decisionScreen(await a.getDecision("go-now"), { frame: false, mockPill: false });
    expect(html).not.toContain("#/settings");
  });

  it("settings page lists Automatic with the detected label", () => {
    const html = settingsScreen({ frame: false, mockPill: false });
    expect(html).toContain("Distance units");
    expect(html).toContain("Automatic ·");
    expect(html).toContain("Feet and miles");
    expect(html).toContain("Metres and km");
  });
});
