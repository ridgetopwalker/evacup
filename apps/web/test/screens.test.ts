import { beforeEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { decisionScreen } from "../src/screens/decision";
import { navDesktopScreen, navPhoneScreen } from "../src/screens/nav";
import { mapsScreen, pointsScreen, practiceScreen } from "../src/screens/other";

const frame = { frame: true, mockPill: true };
const plain = { frame: false, mockPill: false };

function mount(html: string) {
  document.body.innerHTML = `<div id="app">${html}</div>`;
  // Mirror main.ts row toggle behavior.
  document.querySelectorAll<HTMLButtonElement>(".acc > .acc-row").forEach((btn) => {
    btn.addEventListener("click", () => {
      const acc = btn.closest(".acc")!;
      acc.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(acc.classList.contains("open")));
    });
  });
  document.querySelectorAll<HTMLElement>("[data-sheet-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => btn.closest(".sheet-slim")!.classList.toggle("open"));
  });
}

describe("screens", () => {
  const a = createMockAdapter(memoryStore());
  beforeEach(() => (document.body.innerHTML = ""));

  it("GO has a 128px-class button, GO NOW has the tall white button", async () => {
    const go = decisionScreen(await a.getDecision("go"), frame);
    expect(go).toContain("btn primary btn-row");
    expect(go).toContain("GO to high ground");
    const now = decisionScreen(await a.getDecision("go-now"), frame);
    expect(now).toContain('class="btn go"');
    expect(now).toContain('class="now">NOW');
  });

  it("rows start collapsed and expand on tap", async () => {
    mount(decisionScreen(await a.getDecision("go"), plain));
    const acc = document.querySelector(".acc")!;
    expect(acc.classList.contains("open")).toBe(false);
    (acc.querySelector(".acc-row") as HTMLButtonElement).click();
    expect(acc.classList.contains("open")).toBe(true);
    expect(acc.querySelector(".acc-row")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("nav bottom sheet expands", async () => {
    mount(navPhoneScreen(await a.getRoute("go-now"), plain));
    const sheet = document.querySelector("#nav-sheet")!;
    expect(sheet.classList.contains("open")).toBe(false);
    (sheet.querySelector("[data-sheet-toggle]") as HTMLButtonElement).click();
    expect(sheet.classList.contains("open")).toBe(true);
  });

  it("nav screens credit OpenStreetMap", async () => {
    const r = await a.getRoute("go-now");
    expect(navPhoneScreen(r, plain)).toContain("OpenStreetMap contributors");
    expect(navDesktopScreen(r, plain)).toContain("OpenStreetMap contributors");
    expect(navDesktopScreen(r, plain)).toContain('class="desktop"');
  });

  it("practice screen shows the persistent PRACTICE banner", () => {
    expect(practiceScreen(plain)).toContain("PRACTICE</strong> · This is not a real emergency");
  });

  it("points and maps screens render adapter data", async () => {
    expect(pointsScreen(await a.listPoints(), plain)).toContain("Avenue U parking lot");
    expect(mapsScreen(await a.getMapPack(), plain)).toContain('aria-checked="true"');
  });

  it("frame chrome only appears in screenshot mode", async () => {
    const d = await a.getDecision("safe");
    expect(decisionScreen(d, frame)).toContain('class="status"');
    expect(decisionScreen(d, plain)).not.toContain('class="status"');
  });
});
