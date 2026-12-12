import { seedStoredArea } from "./area-setup";
import { beforeEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { bindInteractions, createApp } from "../src/app";
import { decisionScreen } from "../src/screens/decision";
import { navDesktopScreen, navPhoneScreen } from "../src/screens/nav";
import { alertDetailScreen, mapsScreen, practiceScreen } from "../src/screens/other";
import { detailsScreen } from "../src/tabs/detailsScreen";
import { safeHref } from "../src/ui/html";

const frame = { frame: true, mockPill: true };
const osmMark = "© OpenStreetMap";
const plain = { frame: false, mockPill: false };

describe("screens", () => {
  const a = createMockAdapter(memoryStore());
  beforeEach(() => {
    document.body.innerHTML = "";
    seedStoredArea();
  });

  it("GO has a 128px-class button, GO NOW has the tall white button", async () => {
    const go = decisionScreen(await a.getDecision("go"), frame);
    expect(go).toContain("btn primary btn-row");
    expect(go).toContain("GO to high ground");
    const now = decisionScreen(await a.getDecision("go-now"), frame);
    expect(now).toContain('class="btn go"');
    expect(now).toContain('class="now">NOW');
  });

  it("bindInteractions expands rows on tap", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = decisionScreen(await a.getDecision("go"), plain);
    bindInteractions(root, { core: a, render: async () => {} });
    const acc = root.querySelector(".acc")!;
    expect(acc.classList.contains("open")).toBe(false);
    (acc.querySelector(".acc-row") as HTMLButtonElement).click();
    expect(acc.classList.contains("open")).toBe(true);
    expect(acc.querySelector(".acc-row")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("route view links to the Details screen instead of a More sheet", async () => {
    const html = navPhoneScreen(await a.getRoute("go-now"), plain, { mapAttribution: osmMark });
    expect(html).not.toContain('id="nav-sheet"');
    expect(html).toContain('href="#/details"');
    expect(html).toContain(">Details</a>");
  });

  it("nav screens credit OpenStreetMap and use usesTrail copy", async () => {
    const r = await a.getRoute("go-now");
    expect(navPhoneScreen(r, plain, { mapAttribution: osmMark })).toContain("© OpenStreetMap");
    expect(navDesktopScreen(r, plain, { mapAttribution: osmMark })).toContain("© OpenStreetMap");
    expect(navDesktopScreen(r, plain, { mapAttribution: osmMark })).toContain('class="desktop"');
    const d = { scenario: "safe" as const, practice: false, alert: { kind: "none-fresh" as const, fresh: true, alertId: null, eventName: "", issuerLine: "" } };
    expect(detailsScreen(r, plain, d)).toContain("uses a trail");
    expect(detailsScreen({ ...r, usesTrail: false }, plain, d)).not.toContain("uses a trail");
  });

  it("renders exactly one OpenStreetMap credit linking to About in each nav layout", async () => {
    const r = await a.getRoute("go-now");
    for (const screen of [navPhoneScreen, navDesktopScreen]) {
      const root = document.createElement("div");
      root.innerHTML = screen(r, plain);
      const credits = root.querySelectorAll(".map-legal");
      expect(credits).toHaveLength(1);
      const creditLinks = credits[0]!.querySelectorAll("[data-map-credit]");
      expect(creditLinks).toHaveLength(1);
      expect(creditLinks[0]?.textContent).toContain(osmMark);
      expect(creditLinks[0]?.getAttribute("href")).toMatch(/^#\/about\?from=nav/);
    }
  });

  it("practice mode stays on #/nav", async () => {
    const r = await a.getRoute("go-now");
    expect(navPhoneScreen(r, plain, { mapAttribution: osmMark, practice: true })).toContain("PRACTICE</strong> · This is not a real emergency");
    expect(navDesktopScreen(r, plain, { mapAttribution: osmMark, practice: true })).toContain("PRACTICE</strong> · This is not a real emergency");
    const go = decisionScreen(await a.getDecision("go-now", { practice: true }), plain);
    expect(go).toContain("#/nav?scenario=go-now&practice=1");
  });

  it("practice screen shows the persistent PRACTICE banner", () => {
    expect(practiceScreen(plain)).toContain("PRACTICE</strong> · This is not a real emergency");
  });
  it("practice Other hazards copy includes flash-flood and does not say only tsunami is finished", () => {
    const html = practiceScreen(plain);
    expect(html).toContain("flash-flood decisions");
    expect(html).toContain("Earthquake, tornado, hurricane, and volcano are coming later");
    expect(html).not.toContain("only tsunami has a finished decision and route");
  });

  it("alert detail uses adapter data and has no hardcoded official URL in the screen module", async () => {
    const store = memoryStore();
    const core = createMockAdapter(store);
    const detail = await core.getAlertDetail("go-now");
    const html = alertDetailScreen(detail, plain);
    expect(html).toContain(detail.officialUrl);
    expect(html).toContain(detail.officialLabel);
    const custom = alertDetailScreen(
      { ...detail, officialUrl: "https://example.invalid/alert", officialLabel: "View official alert" },
      plain,
    );
    expect(custom).toContain("https://example.invalid/alert");
    expect(custom).toContain("View official alert");
    expect(custom).not.toContain("https://www.tsunami.gov/");
  });

  it("no-data is reachable from the router and renders the decision screen", async () => {
    const d = await a.getDecision("no-data");
    expect(d.level).toBe("no-data");
    expect(decisionScreen(d, plain)).toContain("The alert feed is stale or unavailable. This is not an all-clear.");
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, a);
    history.replaceState(null, "", "#/no-data");
    await app.render();
    // Tabs layout Home (Lawyer 2:15 PM stale wording).
    expect(root.textContent).toContain("Alert status unknown");
    expect(root.textContent).toContain("Can't check for official alerts right now. If you felt a strong earthquake, go now. Follow official instructions.");
    expect(root.textContent).not.toContain("No active official alert");
    app.destroy();
  });

  it("points form submit adds a point through bindInteractions", async () => {
    const store = memoryStore();
    const core = createMockAdapter(store);
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, core);
    history.replaceState(null, "", "#/points");
    await app.render();
    expect(root.textContent).toContain("Avenue U parking lot");
    const add = root.querySelector("[data-add-point]") as HTMLButtonElement;
    add.click();
    const form = root.querySelector("#add-point-form") as HTMLFormElement;
    expect(form.hidden).toBe(false);
    const input = form.querySelector("input") as HTMLInputElement;
    input.value = "Hill shed";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await viWait(() => root.textContent?.includes("Hill shed") === true);
    expect(root.textContent).toContain("Hill shed");
    app.destroy();
  });

  it("maps switch is a sibling of the accordion button, not nested inside it", async () => {
    const root = document.createElement("div");
    root.innerHTML = mapsScreen(await a.getMapPack(), plain);
    const sw = root.querySelector("[data-toggle-autodownload]")!;
    const row = root.querySelector(".acc-settings .acc-row");
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.tagName).toBe("BUTTON");
    expect(sw.closest(".acc-row")).toBeNull();
    expect(sw.parentElement?.classList.contains("acc-header")).toBe(true);
    expect(row && sw.parentElement && row.parentElement === sw.parentElement).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("bindInteractions flips the autodownload switch", async () => {
    const store = memoryStore();
    const core = createMockAdapter(store);
    const root = document.createElement("div");
    document.body.appendChild(root);
    root.innerHTML = mapsScreen(await core.getMapPack(), plain);
    bindInteractions(root, { core, render: async () => {} });
    const sw = root.querySelector("[data-toggle-autodownload]") as HTMLButtonElement;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.classList.contains("off")).toBe(false);
    sw.click();
    await viWait(() => sw.getAttribute("aria-checked") === "false");
    expect(sw.classList.contains("off")).toBe(true);
    expect(sw.getAttribute("aria-label")).toContain("off");
    expect((await core.getMapPack()).autoDownloadOnAlert).toBe(false);
  });

  it("escapes a script-like point name on form submit (no XSS)", async () => {
    const store = memoryStore();
    const core = createMockAdapter(store);
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, core);
    history.replaceState(null, "", "#/points");
    await app.render();
    const add = root.querySelector("[data-add-point]") as HTMLButtonElement;
    add.click();
    const form = root.querySelector("#add-point-form") as HTMLFormElement;
    const input = form.querySelector("input") as HTMLInputElement;
    input.value = '<script>alert(1)</script>';
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await viWait(() => root.innerHTML.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    expect(root.querySelectorAll("script").length).toBe(0);
    expect(root.innerHTML).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(root.innerHTML).not.toContain("<script>alert(1)</script>");
    app.destroy();
  });

  it("frame chrome only appears in screenshot mode", async () => {
    const d = await a.getDecision("safe");
    expect(decisionScreen(d, frame)).toContain('class="status"');
    expect(decisionScreen(d, plain)).not.toContain('class="status"');
  });

  it("mock fallback no-data and safe alert detail never show GO NOW or warning copy", async () => {
    const a = createMockAdapter(memoryStore());
    const stale = await a.getAlertDetail("no-data");
    expect(stale.feedStale).toBe(true);
    expect(stale.headingLevel).toBe("no-data");
    const staleBlob = `${stale.heading} ${stale.why.join(" ")} ${stale.sourceParagraphs.join(" ")}`;
    expect(staleBlob).not.toMatch(/GO NOW/i);
    expect(staleBlob).not.toMatch(/tsunami warning is in effect/i);
    expect(alertDetailScreen(stale, plain)).not.toContain('class="now-on-light"');
    expect(alertDetailScreen(stale, plain)).toContain("Last update time unknown");

    const home = await a.getAlertDetail("safe");
    expect(home.headingLevel).toBe("safe");
    expect(home.feedStale).toBeFalsy();
    const homeBlob = `${home.heading} ${home.why.join(" ")} ${home.sourceParagraphs.join(" ")}`;
    expect(homeBlob).not.toMatch(/GO NOW/i);
    expect(homeBlob).not.toMatch(/tsunami warning is in effect/i);
  });
});

describe("safeHref", () => {
  it("allowlists hash routes and https only", () => {
    expect(safeHref("#/nav?scenario=go")).toBe("#/nav?scenario=go");
    expect(safeHref("https://www.openstreetmap.org/copyright")).toContain("https://");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("http://example.com")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
  });
});


describe("flood, distant, and About flags", () => {
  const a = createMockAdapter(memoryStore());

  it("nav credits links forward practice, scenario and desktop so Back can restore them", async () => {
    const r = await a.getRoute("go");
    const flags = { practice: true, scenario: "go" as const, desktop: true };
    for (const html of [navPhoneScreen(r, plain, { ...flags, mapAttribution: osmMark }), navDesktopScreen(r, plain, { ...flags, mapAttribution: osmMark })]) {
      expect(html).toContain('href="#/about?from=nav&amp;scenario=go&amp;practice=1&amp;desktop=1"');
      expect(html).not.toContain('href="#/about?from=nav"');
      expect(html).not.toContain("#/credits");
    }
  });

  it("flash-flood unknown shows the low-lying question, Yes/No, guidance, and safer GO NOW", async () => {
    const html = decisionScreen(await a.getDecision("flash-flood"), frame);
    expect(html).toContain("Are you in a low-lying area or near a creek or river?");
    expect(html).toContain("data-flood-ask");
    expect(html).toContain("flood-ask-btn");
    expect(html).toContain(">Yes<");
    expect(html).toContain(">No<");
    expect(html).toContain("#/flood?lowLying=yes");
    expect(html).toContain("#/flood?lowLying=no");
    expect(html).toContain("dismiss=1");
    expect(html).toContain("data-guidance-label");
    expect(html).toContain("EvacUp guidance");
    expect(html).toContain('class="btn go"');
    expect(html).toContain("to higher ground");
    expect(html).toContain("No low-lying-area answer was supplied. Treat your location as low-lying.");
    expect(html).not.toContain(">STAY<");
  });

  it("flash-flood yes/no and dismissed outcomes match the signed advice", async () => {
    const yes = decisionScreen(await a.getDecision("flash-flood", { lowLyingAnswer: "yes" }), frame);
    expect(yes).not.toContain("data-flood-ask");
    expect(yes).toContain('class="btn go"');
    expect(yes).toContain("data-guidance-label");
    expect(yes).toContain("You reported being in a low-lying area or near a creek or river.");
    expect(yes).toContain("Move to higher ground now. Do not walk or drive through floodwater.");

    const no = decisionScreen(await a.getDecision("flash-flood", { lowLyingAnswer: "no" }), frame);
    expect(no).not.toContain("data-flood-ask");
    expect(no).toContain("h-decision-flood");
    expect(no).toContain("flood-lede");
    expect(no).toContain("Move to higher ground or a higher floor. Do not walk or drive through floodwater.");
    expect(no).toContain("data-guidance-label");
    expect(no).toContain("Got it");
    expect(no).not.toContain("stay-headline");

    const dismissed = decisionScreen(await a.getDecision("flash-flood", { dismissFloodAsk: true }), frame);
    expect(dismissed).not.toContain("data-flood-ask");
    expect(dismissed).toContain('class="btn go"');
    expect(dismissed).toContain("No low-lying-area answer was supplied. Treat your location as low-lying.");
    expect(dismissed).toContain("Move to higher ground now. Do not walk or drive through floodwater.");
  });

  it("distant tsunami warning with a time window is GO NOW, window shown as information", async () => {
    const html = decisionScreen(await a.getDecision("distant"), frame);
    expect(html).toContain('class="now">NOW');
    expect(html).toContain('class="btn go"');
    expect(html).toContain("data-arrival-window");
    expect(html).toContain("Reported arrival window: about 4 hours");
    expect(html).toContain("This is information, not a delay.");
    expect(html).not.toContain("Leave within");
    expect(html).toContain("data-guidance-label");
    expect(html).toContain("EvacUp guidance");
    expect(html).toContain("A distant tsunami warning applies and an evacuation time window was supplied.");
  });

  it("GPS flood screens hide the ask and show core low-lying or not-low-lying advice", async () => {
    const { GPS_FLOOD_FIXTURE_LOCATION, GPS_FLOOD_ZONE_PACK, GPS_NOT_LOW_LYING_PACK } = await import(
      "../src/adapter/floodFixtures"
    );
    const low = decisionScreen(
      await a.getDecision("flash-flood", { location: GPS_FLOOD_FIXTURE_LOCATION, floodPack: GPS_FLOOD_ZONE_PACK }),
      frame,
    );
    expect(low).not.toContain("data-flood-ask");
    expect(low).toContain('class="btn go"');
    expect(low).toContain("Your location is inside a mapped flood zone.");
    expect(low).toContain("data-guidance-label");

    const high = decisionScreen(
      await a.getDecision("flash-flood", { location: GPS_FLOOD_FIXTURE_LOCATION, floodPack: GPS_NOT_LOW_LYING_PACK }),
      frame,
    );
    expect(high).not.toContain("data-flood-ask");
    expect(high).toContain("Move to higher ground or a higher floor. Do not walk or drive through floodwater.");
    expect(high).toContain("Got it");
    expect(high).not.toContain("stay-headline");
    expect(high).toContain("data-guidance-label");
  });
});


async function viWait(pred: () => boolean, ms = 1000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
