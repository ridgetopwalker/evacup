import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp, type AppHandle } from "../src/app";
import { setChooseDestinationFlag } from "../src/tabs/destination";
import { ALERT_START_EVENT } from "../src/tabs/destinationUi";
import { seedStoredArea } from "./area-setup";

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
