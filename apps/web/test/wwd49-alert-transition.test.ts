import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp, type AppHandle } from "../src/app";
import * as appTabs from "../src/tabs/appTabs";
import { getChosenId, setChooseDestinationFlag } from "../src/tabs/destination";
import { ALERT_START_EVENT } from "../src/tabs/destinationUi";
import { seedStoredArea } from "./area-setup";

// Keep the navigation view mounted in jsdom, where MapLibre cannot initialize WebGL.
vi.mock("../src/ui/map", () => ({
  mountMap: async () => ({ destroy() {}, setVisibility() {} }),
}));

let app: AppHandle | undefined;
const started = vi.fn();

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  seedStoredArea();
  setChooseDestinationFlag(true);
  document.addEventListener(ALERT_START_EVENT, started);
});

afterEach(() => {
  app?.destroy();
  document.removeEventListener(ALERT_START_EVENT, started);
  started.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function mount(hash: string) {
  const core = createMockAdapter(memoryStore());
  const getDecision = core.getDecision.bind(core);
  const getDetail = core.getAlertDetail.bind(core);
  let status: "idle" | "warning" | "expired" | "stale" | "exercise" = "idle";
  core.getDecision = (scenario, opts) => getDecision(scenario === "go-now" && status === "idle" ? "safe" : scenario, opts);
  core.getAlertDetail = async (scenario) => {
    const detail = await getDetail(scenario === "go-now" && status === "idle" ? "safe" : scenario);
    if (scenario !== "go-now" || status === "idle") return detail;
    const officialAlert = {
      sourceLabel: "National Tsunami Warning Center alert:", asOfText: "As of 9:30 AM", event: "Tsunami Warning",
      practice: status === "exercise",
      expiresAt: new Date(Date.now() + (status === "expired" ? -60_000 : 60_000)).toISOString(),
    };
    return { ...detail, feedStale: status === "stale", officialAlert };
  };
  history.replaceState(null, "", hash);
  const root = document.body.appendChild(document.createElement("div"));
  const handle = app = createApp(root, core, { desktopMinWidth: 10_000 });
  return { root, render: handle.render, setStatus: (next: typeof status) => { status = next; } };
}

it("collapses an open destination risk check once when a Warning starts", async () => {
  const { root, render, setStatus } = mount("#/choose");
  await render();
  const option = root.querySelector<HTMLButtonElement>('[data-choose-id="custom-avenue-u"]')!;
  option.click();
  expect(root.querySelector("[data-risk-dialog]")).toBeTruthy();
  started.mockImplementation(() => Boolean(root.querySelector("[data-risk-dialog]")));
  setStatus("warning");
  history.replaceState(history.state, "", "#/choose?scenario=go-now");
  await render();
  expect(started).toHaveBeenCalledTimes(1);
  expect(started).toHaveReturnedWith(true);
  expect(root.querySelector("[data-risk-dialog]")).toBeNull();
  expect(root.querySelector("[data-hazard-scrim]")?.contains(document.activeElement)).toBe(true);
  await render();
  expect(started).toHaveBeenCalledTimes(1);
});

it("starts navigation when confirming a collapsed check from the start screen during a Warning", async ({ onTestFinished }) => {
  const { root, render, setStatus } = mount("#/start");
  await render();
  const change = root.querySelector("[data-dest-change]")?.getAttribute("href");
  expect(change).toBe("#/choose?from=start");
  history.replaceState(null, "", change);
  await render();
  const pointId = "custom-avenue-u";
  root.querySelector<HTMLButtonElement>(`[data-choose-id="${pointId}"]`)!.click();
  expect(root.querySelector("[data-risk-dialog]")).toBeTruthy();

  setStatus("warning");
  history.replaceState(history.state, "", "#/choose?from=start&scenario=go-now");
  await render();
  expect(root.querySelector("[data-risk-dialog]")).toBeNull();

  const navRendered = new Promise<Element>((resolve) => {
    const observer = new MutationObserver(() => {
      const stage = root.querySelector("#stage.route-view");
      if (!stage) return;
      observer.disconnect();
      resolve(stage);
    });
    observer.observe(root, { childList: true });
    onTestFinished(() => observer.disconnect());
  });
  root.querySelector<HTMLButtonElement>("[data-hazard-anyway]")!.click();
  expect(location.hash).toBe("#/nav?scenario=go-now&start=1");
  expect(getChosenId()).toBe(pointId);
  const stage = await navRendered;
  expect(stage.querySelector("[data-map]")?.getAttribute("aria-label")).toContain("Avenue U parking lot");
  expect(location.hash).toBe("#/nav?scenario=go-now");
});

it.each(["expired", "stale", "exercise"] as const)("waits for an active Warning after the %s case", async (status) => {
  const { root, render, setStatus } = mount("#/home");
  await render();
  setStatus(status);
  history.replaceState(null, "", "#/home?scenario=go-now");
  await render();
  expect(started).toHaveBeenCalledTimes(0);
  setStatus("warning");
  await render();
  expect(root.querySelector("[data-warning-kicker]")).toBeTruthy();
  expect(started).toHaveBeenCalledTimes(1);
  await render();
  expect(started).toHaveBeenCalledTimes(1);
  setStatus("idle");
  history.replaceState(null, "", "#/home");
  await render();
  setStatus("warning");
  history.replaceState(null, "", "#/home?scenario=go-now");
  await render();
  expect(started).toHaveBeenCalledTimes(2);
});

it("ignores URL-selected fixture and Practice alerts in a non-test build", async () => {
  vi.stubEnv("MODE", "production");
  vi.stubEnv("VITE_TEST_TOOLS", "0");
  const { root, render, setStatus } = mount("#/home");
  await render();
  setStatus("warning");
  for (const suffix of ["", "&practice=1"]) {
    history.replaceState(null, "", `#/go-now?scenario=go-now${suffix}`);
    await render();
    expect(root.querySelector("[data-warning-kicker]")).toBeNull();
    expect(started).toHaveBeenCalledTimes(0);
  }
});

it("dispatches once when a simulated live Warning starts in a non-test build", async () => {
  vi.stubEnv("MODE", "production");
  vi.stubEnv("VITE_TEST_TOOLS", "0");
  const loadAlertState = appTabs.loadAlertState;
  let warning = false;
  vi.spyOn(appTabs, "loadAlertState").mockImplementation((core, scenario, practice) =>
    loadAlertState(core, warning ? "go-now" : scenario, practice));
  const { root, render, setStatus } = mount("#/home");
  await render();
  expect(started).toHaveBeenCalledTimes(0);

  warning = true;
  setStatus("warning");
  await render();
  expect(root.querySelector("[data-warning-kicker]")).toBeTruthy();
  expect(started).toHaveBeenCalledTimes(1);
  await render();
  expect(started).toHaveBeenCalledTimes(1);
});
