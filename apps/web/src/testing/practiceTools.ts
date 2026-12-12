import { METERS_PER_MILE } from "../ui/units";
import type { GeoJSONSource } from "maplibre-gl";
import "./practiceTools.css";
import type { EvacCoreAdapter, LngLat } from "../adapter/types";
import type { AreaPack } from "../area/areaState";
import { areaCopy } from "../area/areaCopy";
import type { LocationSource } from "../location/locationSource";
import { demoLineHtml, isDemoLocation, setDemoLocation, useDemoLocationLabel } from "../nav/navNotices";
import { readUnitsPreference, resolveUnits } from "../nav/units";
import { fillTemplate } from "../tabs/tabsCopy";
import { esc } from "../ui/html";
import type { MapHandle } from "../ui/map";
import { createDriveFeeder, DRIVE_SPEEDS, type DriveSpeed } from "./driveFeeder";
import { practiceRoadLoop } from "./driveRoads";
import { driveCopy as c } from "./driveCopy";
import { createFakeGeolocation, fakePosition } from "./fakeGeolocation";

type Feeder = ReturnType<typeof createDriveFeeder>;

export function createPracticeTools(o: {
  core: EvacCoreAdapter;
  pack: AreaPack;
  location: LocationSource;
  refresh(): void;
  onDemoOff(): void;
  showDrive(navigating: boolean): void;
  activeGeometry(): readonly LngLat[] | undefined;
}) {
  setDemoLocation(false);
  let provider: ReturnType<typeof createFakeGeolocation> | undefined;
  let drive: Feeder | undefined;
  let path: readonly LngLat[] = [];
  let speed: DriveSpeed = 30;
  let message = "";
  let alertActive = false;
  let allowed = false;
  let followDriveMap = true;
  let navigationPath = false;
  let actionVersion = 0;
  let updateDriveMap: (() => void) | undefined;
  const metric = () => resolveUnits(readUnitsPreference()) === "metric";
  const speedLabels = () => {
    const [imperial, other] = c.C62.split(" (metric: ");
    return (metric() ? other!.slice(0, -1) : imperial!).split(" · ");
  };
  const speedLabel = () => speedLabels()[DRIVE_SPEEDS.indexOf(speed)]!;
  const speedButtonLabel = () => c.C61 + ", " + speedLabel();

  function move(fix: GeolocationPosition) {
    provider?.move(fix);
    o.location.acceptOverrideFix(fix);
    o.refresh();
    updateDriveMap?.();
  }

  function demoOff() {
    actionVersion += 1;
    drive?.stop();
    drive = undefined;
    provider = undefined;
    if (message !== c.C66) message = "";
    path = [];
    setDemoLocation(false);
    o.location.setOverride();
    o.onDemoOff();
    updateDriveMap?.();
  }

  function useDemo(point: LngLat, source: "demo" | "sim", publish = true) {
    const fix = fakePosition(point, Date.now());
    provider = createFakeGeolocation(fix);
    setDemoLocation(true);
    o.location.setOverride({ geo: provider.geolocation, source });
    if (publish) move(fix);
  }

  async function turnOnDemo() {
    const version = ++actionVersion;
    const point = o.activeGeometry()?.[0] ?? await o.core.getDefaultLocation();
    if (version !== actionVersion || !allowed) return;
    useDemo(point, "demo");
  }

  async function start() {
    const version = ++actionVersion;
    const navPath = o.activeGeometry();
    const point = await o.core.getDefaultLocation();
    const graph = navPath?.length ? undefined : await o.core.getPracticeGraph?.();
    if (version !== actionVersion || !allowed) return;
    const geometry = navPath ?? (graph ? practiceRoadLoop(graph, point, o.pack) : []);
    if (geometry.length < 2) return;
    followDriveMap = true;
    message = "";
    navigationPath = Boolean(navPath);
    useDemo(geometry[0]!, "sim", false);
    startFeeder(geometry);
    o.showDrive(navigationPath);
  }

  function startFeeder(geometry: readonly LngLat[]) {
    drive?.stop();
    path = geometry;
    drive = createDriveFeeder(path, move);
    drive.setSpeed(speed);
    drive.start();
  }

  function followNavigation(geometry: readonly LngLat[] | undefined) {
    if (!allowed || !drive || navigationPath || !geometry || geometry.length < 2 || drive.status() === "stopped") return;
    const paused = drive.status() === "paused";
    navigationPath = true;
    startFeeder(geometry);
    if (paused) drive.pause();
  }

  function reconcile(practice: boolean, official: boolean) {
    if (official && !alertActive) message = drive && drive.status() !== "stopped" ? c.C66 : "";
    if (!official && alertActive && message === c.C66) message = "";
    alertActive = official;
    allowed = practice && !official;
    if (!allowed && (provider || isDemoLocation())) demoOff();
    if (!official && !practice) message = "";
  }

  const control = (action: string, label: string, disabled = false) =>
    `<button type="button" class="area-button" data-drive-action="${action}"${disabled ? ' disabled aria-disabled="true"' : ""}>${esc(label)}</button>`;

  function card(official: boolean) {
    return `<section class="drive-tools-card" aria-labelledby="drive-tools-title"><h2 id="drive-tools-title">${esc(c.C47)}</h2>
      ${official ? `<p class="drive-tools-alert">${esc(c.C52)}</p>` : ""}
      <div class="drive-tools-row"${official ? ' aria-disabled="true"' : ""}><span>${esc(useDemoLocationLabel(o.pack.region))}<small>${esc(c.C48)}</small></span><button type="button" class="drive-demo-toggle" role="switch" aria-label="${esc(useDemoLocationLabel(o.pack.region))}" aria-checked="${Boolean(provider)}" data-drive-action="demo"${official ? " disabled" : ""}></button></div>
      <div class="drive-tools-row"${official ? ' aria-disabled="true"' : ""}><span>${esc(c.C49)}<small>${esc(c.C50)}</small></span>${control("start", c.C51, official)}</div></section>`;
  }

  function panel(compact: boolean) {
    if (!allowed || !drive) return "";
    const status = drive.status();
    const summary = status === "stopped" ? c.C55 : status === "paused" ? c.C54 : "";
    const title = c.C53 + (summary ? ` · ${summary}` : "");
    const labels = speedLabels();
    const controls = status === "stopped"
      ? control("start", c.C60) + control("close", areaCopy.C31)
      : (status === "paused" ? control("resume", c.C58) : control("pause", c.C57)) + control("stop", c.C59);
    const speeds = compact && status !== "stopped"
      ? `<button type="button" class="area-button" aria-label="${esc(speedButtonLabel())}" data-drive-action="cycle">${esc(speedLabel())}</button>`
      : "";
    return `<section class="drive-panel${compact ? " drive-panel-compact" : ""}" aria-label="${esc(title)}">${compact ? "" :
      `<div class="drive-panel-heading"><strong>${esc(title)}</strong><span data-drive-progress>${esc(progressText())}</span></div>`}
      <div class="drive-controls">${controls}${speeds}</div>${compact || status === "stopped" ? "" :
      `<fieldset class="drive-speeds"><legend class="sr-only">${esc(c.C61)}</legend>${DRIVE_SPEEDS.map((value, i) =>
        `<label><input type="radio" name="drive-speed" value="${value}"${value === speed ? " checked" : ""}><span>${esc(labels[i]!)}</span></label>`).join("")}</fieldset>`}</section>`;
  }

  function progressText(): string {
    if (!drive) return "";
    const { meters, total } = drive.progress();
    const unit = metric() ? 1000 : METERS_PER_MILE;
    const text = fillTemplate(c.C56, { done: (meters / unit).toFixed(1), total: (total / unit).toFixed(1) });
    const distance = metric() ? text.replace(/ mi$/, " km") : text;
    return drive.status() === "running" ? distance + " · " + speedLabels()[DRIVE_SPEEDS.indexOf(speed)] : distance;
  }

  function action(action: string) {
    if (action === "dismiss-alert") {
      if (message === c.C66) message = "";
      o.refresh();
      return;
    }
    if (!allowed) return;
    switch (action) {
      case "demo": if (provider) demoOff(); else void turnOnDemo(); break;
      case "start": void start(); break;
      case "pause": drive?.pause(); break;
      case "resume": drive?.resume(); break;
      case "stop":
        drive?.stop();
        message = c.C65;
        break;
      case "close":
        drive = undefined;
        path = [];
        message = "";
        break;
      case "cycle": setSpeed(DRIVE_SPEEDS[(DRIVE_SPEEDS.indexOf(speed) + 1) % DRIVE_SPEEDS.length]!); break;
    }
    o.refresh();
    updateDriveMap?.();
  }

  function setSpeed(next: number) {
    if (!allowed || !DRIVE_SPEEDS.some((value) => value === next)) return;
    speed = next as DriveSpeed;
    drive?.setSpeed(speed);
    o.refresh();
  }

  function pauseInBackground() {
    if (document.hidden && drive?.status() === "running") action("pause");
  }
  document.addEventListener("visibilitychange", pauseInBackground);

  return {
    reconcile, turnOnDemo, card, panel, action, setSpeed, followNavigation,
    syncPanel(panel: HTMLElement) {
      const progress = panel.querySelector("[data-drive-progress]");
      if (progress) progress.textContent = progressText();
      const cycle = panel.querySelector('[data-drive-action="cycle"]');
      if (cycle && cycle.textContent !== speedLabel()) {
        cycle.textContent = speedLabel();
        cycle.setAttribute("aria-label", speedButtonLabel());
      }
    },
    active: () => Boolean(provider),
    driveState: () => drive?.status(),
    leaveNavigation() {
      if (drive && drive.status() !== "stopped") action("stop");
    },
    demoLine: () => provider ? demoLineHtml(true) : "",
    screenChanged() {
      if (message === c.C66) message = "";
    },
    toastShell: () => `<div data-drive-toast class="drive-toast"><div role="status" aria-live="polite" data-drive-stopped></div><div role="alert" data-drive-alert aria-live="assertive"></div><button type="button" class="area-button" data-drive-action="dismiss-alert" hidden>${esc(areaCopy.C31)}</button></div>`,
    stoppedToast: () => message === c.C65 ? message : "",
    alertToast: () => message === c.C66 ? message : "",
    legend: () => drive ? `<div class="drive-legend"><div>${esc(c.C63)}</div><div>${esc(c.C64)}</div></div>` : "",
    attachMap(handle: MapHandle, { navigation = false } = {}) {
      return handle.onReady?.((map, Marker) => {
        // Live navigation owns the nav camera. The standalone drive map follows here.
        const onPan = () => { followDriveMap = false; };
        if (!navigation) map.on("dragstart", onPan);
        const planId = "practice-drive-plan";
        const doneId = "practice-drive-done";
        const markerElement = document.createElement("span");
        markerElement.className = "practice-drive-marker";
        markerElement.setAttribute("aria-hidden", "true");
        const marker = new Marker({ element: markerElement, rotationAlignment: "map" });
        let markerMounted = false;
        const point = (position: GeolocationPosition) => [position.coords.longitude, position.coords.latitude] as LngLat;
        const line = (coordinates: readonly LngLat[]) => ({
          type: "FeatureCollection" as const,
          features: coordinates.length < 2 ? [] : [{
            type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: coordinates.map((c) => [...c]) },
          }],
        });
        map.addSource(planId, { type: "geojson", data: line([]) });
        map.addSource(doneId, { type: "geojson", data: line([]) });
        map.addLayer({ id: planId, source: planId, type: "line", paint: { "line-color": "#472679", "line-width": 5, "line-dasharray": [0.4, 1.5] } });
        map.addLayer({ id: doneId, source: doneId, type: "line", paint: { "line-color": "#472679", "line-width": 6 } });
        let drawn: readonly LngLat[] | undefined;
        const update = () => {
          const pos = drive && provider?.current();
          if (drawn !== path) {
            drawn = path;
            map.getSource<GeoJSONSource>(planId)?.setData(line(path));
          }
          map.getSource<GeoJSONSource>(doneId)?.setData(line(pos ? drive!.driven(pos) : []));
          if (pos) {
            const status = drive!.status();
            markerElement.dataset.driveMarker = status;
            marker.setLngLat([...point(pos)]).setRotation(status === "running" ? pos.coords.heading ?? 0 : 0);
            if (!markerMounted) marker.addTo(map);
            markerMounted = true;
          } else if (markerMounted) {
            marker.remove();
            markerMounted = false;
          }
          if (!navigation && pos && followDriveMap) {
            const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
            handle.easeToCenter?.(point(pos), reduce ? 0 : 400);
          }
        };
        updateDriveMap = update;
        update();
        return () => {
          if (!navigation) map.off("dragstart", onPan);
          marker.remove();
          if (updateDriveMap === update) updateDriveMap = undefined;
        };
      });
    },
    destroy() {
      document.removeEventListener("visibilitychange", pauseInBackground);
      drive?.stop();
      actionVersion += 1;
    },
  };
}

export type PracticeTools = ReturnType<typeof createPracticeTools>;
