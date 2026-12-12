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

/**
 * Own the test-build location override, simulation timer, and their UI.
 * Vite omits this controller from production when the test-tools flag is unset
 * (see test/test-tools-build.test.ts). Simulated fixes stay on device, with no analytics.
 */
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
  let follow = true;
  let navigationPath = false;
  let actionVersion = 0;
  let updateDriveMap: (() => void) | undefined;
  /** Read the current units preference so an open panel follows a settings change. */
  const metric = () => resolveUnits(readUnitsPreference()) === "metric";
  /** Decode the approved labels in the same order as the feeder's speed presets. */
  const speedLabels = () => {
    const [imperial, other] = c.C62.split(" (metric: ");
    return (metric() ? other!.slice(0, -1) : imperial!).split(" · ");
  };
  const speedLabel = () => speedLabels()[DRIVE_SPEEDS.indexOf(speed)]!;
  const speedButtonLabel = () => c.C61 + ", " + speedLabel();

  /** Publish the fix to both geolocation watchers and consumers of the latest local position. */
  function move(fix: GeolocationPosition) {
    provider?.move(fix);
    o.location.acceptOverrideFix(fix);
    o.refresh();
    updateDriveMap?.();
  }

  /** Restore the device location source and invalidate any pending demo start. */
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

  /** Install a fake provider. A drive start can defer explicit fix publication to its feeder. */
  function useDemo(point: LngLat, source: "demo" | "sim", publish = true) {
    const fix = fakePosition(point, Date.now());
    provider = createFakeGeolocation(fix);
    setDemoLocation(true);
    o.location.setOverride({ geo: provider.geolocation, source });
    if (publish) move(fix);
  }

  /** Prefer the active route's origin, and discard a late result after an interruption. */
  async function turnOnDemo() {
    const version = ++actionVersion;
    const point = o.activeGeometry()?.[0] ?? await o.core.getDefaultLocation();
    if (version !== actionVersion || !allowed) return;
    useDemo(point, "demo");
  }

  /** Start from active navigation geometry or build a local practice drive from the pack graph. */
  async function start() {
    const version = ++actionVersion;
    const navPath = o.activeGeometry();
    const point = await o.core.getDefaultLocation();
    const graph = navPath?.length ? undefined : await o.core.getPracticeGraph?.();
    // Practice or the official-alert state can change while the pack reads are pending.
    if (version !== actionVersion || !allowed) return;
    const geometry = navPath ?? (graph ? practiceRoadLoop(graph, point, o.pack) : []);
    if (geometry.length < 2) return;
    follow = true;
    message = "";
    navigationPath = Boolean(navPath);
    useDemo(geometry[0]!, "sim", false);
    startFeeder(geometry);
    o.showDrive(navigationPath);
  }

  /** Replace the prior timer before starting a new path at the user's chosen speed. */
  function startFeeder(geometry: readonly LngLat[]) {
    drive?.stop();
    path = geometry;
    drive = createDriveFeeder(path, move);
    drive.setSpeed(speed);
    drive.start();
  }

  /** Switch a running or paused practice drive onto the navigation route once. */
  function followNavigation(geometry: readonly LngLat[] | undefined) {
    if (!allowed || !drive || navigationPath || !geometry || geometry.length < 2 || drive.status() === "stopped") return;
    const paused = drive.status() === "paused";
    navigationPath = true;
    startFeeder(geometry);
    if (paused) drive.pause();
  }

  /**
   * Allow location overrides only in Practice without an official alert.
   * C66 in driveCopy.ts explains why an official alert stopped the drive and disabled the override.
   */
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

  /** Keep the reason visible alongside the disabled controls during an official alert. */
  function card(official: boolean) {
    return `<section class="drive-tools-card" aria-labelledby="drive-tools-title"><h2 id="drive-tools-title">${esc(c.C47)}</h2>
      ${official ? `<p class="drive-tools-alert">${esc(c.C52)}</p>` : ""}
      <div class="drive-tools-row"${official ? ' aria-disabled="true"' : ""}><span>${esc(useDemoLocationLabel(o.pack.region))}<small>${esc(c.C48)}</small></span><button type="button" class="drive-demo-toggle" role="switch" aria-label="${esc(useDemoLocationLabel(o.pack.region))}" aria-checked="${Boolean(provider)}" data-drive-action="demo"${official ? " disabled" : ""}></button></div>
      <div class="drive-tools-row"${official ? ' aria-disabled="true"' : ""}><span>${esc(c.C49)}<small>${esc(c.C50)}</small></span>${control("start", c.C51, official)}</div></section>`;
  }

  /** Use a single cycling speed control in the compact panel to fit the navigation layout. */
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

  /** Convert feeder metres to the chosen display units while keeping the physical speed preset. */
  function progressText(): string {
    if (!drive) return "";
    const { meters, total } = drive.progress();
    const unit = metric() ? 1000 : 1609.344;
    const text = fillTemplate(c.C56, { done: (meters / unit).toFixed(1), total: (total / unit).toFixed(1) });
    const distance = metric() ? text.replace(/ mi$/, " km") : text;
    return drive.status() === "running" ? distance + " · " + speedLabels()[DRIVE_SPEEDS.indexOf(speed)] : distance;
  }

  /** Accept dismissal even after an official alert has disabled the drive controls. */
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
      // Stopping the timer leaves the last demo fix active until the override is turned off.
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

  /** Accept only preset speeds, expressed in miles per hour even for metric display. */
  function setSpeed(next: number) {
    if (!allowed || !DRIVE_SPEEDS.some((value) => value === next)) return;
    speed = next as DriveSpeed;
    drive?.setSpeed(speed);
    o.refresh();
  }

  /** Pause playback when the page is hidden so the exercise waits for the user. */
  function pauseInBackground() {
    if (document.hidden && drive?.status() === "running") action("pause");
  }
  document.addEventListener("visibilitychange", pauseInBackground);

  return {
    reconcile, turnOnDemo, card, panel, action, setSpeed, followNavigation,
    /** Refresh changing values in place so a fix does not rebuild the controls under focus. */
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
    /** End the drive timer when leaving the navigation view. */
    leaveNavigation() {
      if (drive && drive.status() !== "stopped") action("stop");
    },
    demoLine: () => provider ? demoLineHtml(true) : "",
    /** Treat the alert interruption message as belonging to the screen where it appeared. */
    screenChanged() {
      if (message === c.C66) message = "";
    },
    toastShell: () => `<div data-drive-toast class="drive-toast"><div role="status" aria-live="polite" data-drive-stopped></div><div role="alert" data-drive-alert aria-live="assertive"></div><button type="button" class="area-button" data-drive-action="dismiss-alert" hidden>${esc(areaCopy.C31)}</button></div>`,
    stoppedToast: () => message === c.C65 ? message : "",
    alertToast: () => message === c.C66 ? message : "",
    legend: () => drive ? `<div class="drive-legend"><div>${esc(c.C63)}</div><div>${esc(c.C64)}</div></div>` : "",
    /** Attach the local playback overlays after MapLibre, the browser map renderer, loads its style. */
    attachMap(handle: MapHandle) {
      return handle.onReady?.((map, Marker) => {
        // Camera following stays off after a user drag until the next Start begins playback.
        const onPan = () => { follow = false; };
        map.on("dragstart", onPan);
        const planId = "practice-drive-plan";
        const doneId = "practice-drive-done";
        const markerElement = document.createElement("span");
        markerElement.className = "practice-drive-marker";
        markerElement.setAttribute("aria-hidden", "true");
        const marker = new Marker({ element: markerElement, rotationAlignment: "map" });
        let markerMounted = false;
        const point = (position: GeolocationPosition) => [position.coords.longitude, position.coords.latitude] as LngLat;
        /** Give the map an empty collection until there are enough vertices for a line. */
        const line = (coordinates: readonly LngLat[]) => ({
          type: "FeatureCollection" as const,
          features: coordinates.length < 2 ? [] : [{
            type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: coordinates.map((c) => [...c]) },
          }],
        });
        map.addSource(planId, { type: "geojson", data: line([]) });
        map.addSource(doneId, { type: "geojson", data: line([]) });
        // Draw the solid driven path above the dashed plan to reveal progress at a glance.
        map.addLayer({ id: planId, source: planId, type: "line", paint: { "line-color": "#472679", "line-width": 5, "line-dasharray": [0.4, 1.5] } });
        map.addLayer({ id: doneId, source: doneId, type: "line", paint: { "line-color": "#472679", "line-width": 6 } });
        let drawn: readonly LngLat[] | undefined;
        /** Update the driven trace and marker per fix. Refresh the plan only when its path changes. */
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
          if (pos && follow) {
            const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
            handle.easeToCenter?.(point(pos), reduce ? 0 : 400);
          }
        };
        updateDriveMap = update;
        update();
        return () => {
          map.off("dragstart", onPan);
          marker.remove();
          // An older map's detacher must leave the current map's callback in place.
          if (updateDriveMap === update) updateDriveMap = undefined;
        };
      });
    },
    /**
     * Release the page listener and timer, and invalidate asynchronous starts.
     * Any installed location override stays in place.
     */
    destroy() {
      document.removeEventListener("visibilitychange", pauseInBackground);
      drive?.stop();
      actionVersion += 1;
    },
  };
}

export type PracticeTools = ReturnType<typeof createPracticeTools>;
