import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LngLat, RouteView } from "../src/adapter/types";
import { createLocationSource, type LocationResult } from "../src/location/locationSource";
import { bindLiveNav, type LiveNavOptions, type LiveNavSession } from "../src/nav/liveNav";
import { navCopy } from "../src/nav/navCopy";
import { CoreNavProgress, navProgress, PlaceholderNavProgress, setNavProgressProvider } from "../src/nav/navProgress";
import { navDesktopScreen, navPhoneScreen } from "../src/screens/nav";
import { straightLine } from "../src/tabs/pointsFix";
import { createDriveFeeder } from "../src/testing/driveFeeder";
import { createFakeGeolocation, fakePosition } from "../src/testing/fakeGeolocation";
import type { MapHandle } from "../src/ui/map";

// WWD-42: compass (heading up / north up) on the nav screen, during Simulate drive and real nav.

// Three legs: north, then east, then south.
const path: LngLat[] = [
  [-123.92, 46.0],
  [-123.92, 46.002],
  [-123.917, 46.002],
  [-123.917, 45.999],
];
const legBearing = (i: number) => straightLine({ lon: path[i]![0], lat: path[i]![1] }, path[i + 1]!).bearing;

const route: RouteView = {
  destinationName: "Assembly Area",
  placeName: "Test",
  walkMinutes: 12,
  walkMiles: 0.6,
  driveMinutes: 3,
  driveMiles: 0.8,
  usesTrail: false,
  notes: ["", ""],
  start: path[0]!,
  end: path.at(-1)!,
  geometry: path,
  nextStep: { instruction: "Turn right onto Broadway", maneuver: "turn-right", distanceM: 220, edgeName: "Broadway" },
  steps: [
    { instruction: "Start", maneuver: "start", distanceM: 0 },
    { instruction: "Turn right onto Broadway", maneuver: "turn-right", distanceM: 220, edgeName: "Broadway" },
    { instruction: "Arrive", maneuver: "arrive", distanceM: 10 },
  ],
};

type Handle = MapHandle & {
  setBearing: ReturnType<typeof vi.fn>;
  setPitch: ReturnType<typeof vi.fn>;
  easeToCenter: ReturnType<typeof vi.fn>;
};

function fakeHandle(): Handle {
  return { destroy() {}, setVisibility() {}, setBearing: vi.fn(), setPitch: vi.fn(), easeToCenter: vi.fn() } as Handle;
}

/** Manual clock for the drive feeder: one tick per call to `step()`. */
function manualClock() {
  let now = 0;
  let tick: (() => void) | undefined;
  return {
    clock: {
      now: () => now,
      every(fn: () => void) {
        tick = fn;
        return () => { if (tick === fn) tick = undefined; };
      },
    },
    step(ms = 1000) {
      now += ms;
      tick?.();
    },
  };
}

class FakeOrientationEvent extends Event {
  alpha: number | null;
  constructor(type: string, init: { alpha?: number | null } = {}) {
    super(type);
    this.alpha = init.alpha ?? null;
  }
}

let root: HTMLElement;
let session: LiveNavSession | undefined;
let orientationAdds: number;
const realAdd = window.addEventListener.bind(window);
const reduceMotion = (on: boolean) => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({ matches: on && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }),
  });
};

function mount(): HTMLElement {
  root = document.createElement("div");
  root.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false }, { practice: true });
  document.body.appendChild(root);
  return root;
}

const compass = () => root.querySelector<HTMLButtonElement>("[data-compass-toggle]")!;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A Simulate drive wired exactly like practiceTools.move(): fake provider + acceptOverrideFix. */
async function simulateDrive(handle: Handle) {
  const location = createLocationSource();
  const time = manualClock();
  const fake = createFakeGeolocation(fakePosition(path[0]!, 0));
  location.setOverride({ geo: fake.geolocation, source: "sim" });
  const stopWatch = location.startNavigationWatch(false);
  session = bindLiveNav(root, handle, route.start, location, false, location.subscribe, { simulated: () => true });
  const feeder = createDriveFeeder(path, (fix) => {
    fake.move(fix);
    location.acceptOverrideFix(fix);
  }, time.clock);
  feeder.start();
  await flush();
  return { feeder, time, stopWatch };
}

beforeEach(() => {
  orientationAdds = 0;
  vi.spyOn(window, "addEventListener").mockImplementation(((type: string, ...rest: unknown[]) => {
    if (type === "deviceorientation") orientationAdds += 1;
    return (realAdd as (...args: unknown[]) => void)(type, ...rest);
  }) as typeof window.addEventListener);
  reduceMotion(false);
  mount();
});

afterEach(() => {
  session?.destroy();
  session = undefined;
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent;
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe("WWD-42 compass during Simulate drive", () => {
  it("heading up follows the simulated course, not the phone, and asks for no orientation permission", async () => {
    const requestPermission = vi.fn(async () => "granted");
    (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = Object.assign(class extends FakeOrientationEvent {}, { requestPermission });
    const handle = fakeHandle();
    const { time } = await simulateDrive(handle);

    expect(compass().hidden).toBe(false);
    compass().click();
    await flush();
    expect(compass().getAttribute("aria-pressed")).toBe("true");
    expect(handle.setBearing).toHaveBeenLastCalledWith(legBearing(0));
    expect(requestPermission).not.toHaveBeenCalled();
    expect(orientationAdds).toBe(0);

    // A real phone turning must not rotate a demo drive.
    window.dispatchEvent(new FakeOrientationEvent("deviceorientation", { alpha: 200 }));
    expect(handle.setBearing).toHaveBeenLastCalledWith(legBearing(0));

    // Drive into the second leg (east) and then the third (south).
    for (let i = 0; i < 20; i += 1) time.step();
    expect(handle.setBearing).toHaveBeenLastCalledWith(legBearing(1));
    expect(legBearing(1)).toBeGreaterThan(80);
    for (let i = 0; i < 20; i += 1) time.step();
    expect(handle.setBearing).toHaveBeenLastCalledWith(legBearing(2));
    expect(handle.setBearing.mock.calls.every(([b]) => b !== 360 - 200)).toBe(true);

    compass().click();
    await flush();
    expect(handle.setBearing).toHaveBeenLastCalledWith(0);
    expect(handle.setPitch).toHaveBeenLastCalledWith(0);
    expect(compass().getAttribute("aria-pressed")).toBe("false");
  });

  it("names the button for its state: North up, then Heading up; the needle shows north", async () => {
    const handle = fakeHandle();
    const { time } = await simulateDrive(handle);
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassNorth);
    expect(compass().title).toBe(navCopy.compassNorth);
    compass().click();
    await flush();
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassHeading);
    expect(compass().title).toBe(navCopy.compassHeading);
    const needle = compass().querySelector<SVGElement>("svg")!;
    for (let i = 0; i < 20; i += 1) time.step();
    const turn = /^rotate\((-?[\d.]+)deg\)$/.exec(needle.style.transform);
    expect(turn).toBeTruthy();
    expect(Number(turn![1])).toBeCloseTo(-legBearing(1), 2);
    compass().click();
    await flush();
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassNorth);
    expect(needle.style.transform).toBe("");
  });

  it("shows the compass with no orientation API when fixes have a course", async () => {
    expect(typeof (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent).toBe("undefined");
    await simulateDrive(fakeHandle());
    expect(compass().hidden).toBe(false);
  });

  it("keeps the compass hidden when neither orientation nor a course can exist", () => {
    const geo = Object.getOwnPropertyDescriptor(navigator, "geolocation");
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: undefined });
    try {
      session = bindLiveNav(root, fakeHandle(), route.start, createLocationSource(), false, () => () => undefined);
      expect(compass().hidden).toBe(true);
    } finally {
      if (geo) Object.defineProperty(navigator, "geolocation", geo);
      else delete (navigator as { geolocation?: unknown }).geolocation;
    }
  });

  it("heading up turns on follow and hides Recenter; panning shows Recenter; Recenter keeps heading up", async () => {
    const handle = fakeHandle();
    const { time } = await simulateDrive(handle);
    const map = root.querySelector<HTMLElement>("[data-map]")!;
    const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]")!;
    map.dispatchEvent(new PointerEvent("pointerdown", { clientX: 0, clientY: 0, pointerId: 1, isPrimary: true }));
    map.dispatchEvent(new PointerEvent("pointermove", { clientX: 60, clientY: 0, pointerId: 1 }));
    map.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
    expect(recenter.hidden).toBe(false);

    handle.easeToCenter.mockClear();
    compass().click();
    await flush();
    expect(recenter.hidden).toBe(true);
    expect(handle.easeToCenter).toHaveBeenCalled();
    time.step();
    expect(handle.easeToCenter.mock.calls.length).toBeGreaterThan(1);

    map.dispatchEvent(new PointerEvent("pointerdown", { clientX: 0, clientY: 0, pointerId: 1, isPrimary: true }));
    map.dispatchEvent(new PointerEvent("pointermove", { clientX: 60, clientY: 0, pointerId: 1 }));
    map.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
    expect(recenter.hidden).toBe(false);
    recenter.click();
    expect(recenter.hidden).toBe(true);
    expect(compass().getAttribute("aria-pressed")).toBe("true");
  });

  it("Pause keeps the bearing; with no course it never spins back to 0; Stop returns to north up", async () => {
    const handle = fakeHandle();
    const { feeder, time } = await simulateDrive(handle);
    for (let i = 0; i < 20; i += 1) time.step();
    compass().click();
    await flush();
    expect(handle.setBearing).toHaveBeenLastCalledWith(legBearing(1));

    feeder.pause();
    for (let i = 0; i < 5; i += 1) time.step();
    expect(handle.setBearing).toHaveBeenLastCalledWith(legBearing(1));
    expect(compass().getAttribute("aria-pressed")).toBe("true");

    session!.northUp();
    expect(handle.setBearing).toHaveBeenLastCalledWith(0);
    expect(handle.setPitch).toHaveBeenLastCalledWith(0);
    expect(compass().getAttribute("aria-pressed")).toBe("false");
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassNorth);
  });

  it("a fix without a course keeps the last bearing", async () => {
    const handle = fakeHandle();
    const location = createLocationSource();
    const fake = createFakeGeolocation(fakePosition(path[0]!, 0, 90, 10));
    location.setOverride({ geo: fake.geolocation, source: "sim" });
    location.startNavigationWatch(false);
    session = bindLiveNav(root, handle, route.start, location, false, location.subscribe, { simulated: () => true });
    await flush();
    compass().click();
    await flush();
    expect(handle.setBearing).toHaveBeenLastCalledWith(90);
    fake.move(fakePosition(path[1]!, 1000, null, 0));
    fake.move(fakePosition(path[1]!, 2000, Number.NaN, 0));
    expect(handle.setBearing).toHaveBeenLastCalledWith(90);
    expect(handle.setBearing).not.toHaveBeenLastCalledWith(0);
  });

  it("reduced motion: no pitch and at most one bearing change per second", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    reduceMotion(true);
    const handle = fakeHandle();
    const location = createLocationSource();
    const fake = createFakeGeolocation(fakePosition(path[0]!, 0, 10, 10));
    location.setOverride({ geo: fake.geolocation, source: "sim" });
    location.startNavigationWatch(false);
    session = bindLiveNav(root, handle, route.start, location, false, location.subscribe, { simulated: () => true });
    await vi.advanceTimersByTimeAsync(0);
    compass().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(handle.setPitch).toHaveBeenLastCalledWith(0);
    expect(handle.setPitch).not.toHaveBeenCalledWith(30);
    expect(handle.setBearing).toHaveBeenLastCalledWith(10);
    const before = handle.setBearing.mock.calls.length;
    for (const heading of [20, 30, 40, 50]) fake.move(fakePosition(path[0]!, Date.now(), heading, 10));
    expect(handle.setBearing.mock.calls.length).toBe(before);
    await vi.advanceTimersByTimeAsync(1000);
    expect(handle.setBearing.mock.calls.length).toBe(before + 1);
    expect(handle.setBearing).toHaveBeenLastCalledWith(50);
    // Follow does not animate under reduced motion.
    expect(handle.easeToCenter.mock.calls.every(([, duration]) => duration === 0)).toBe(true);
  });
});

describe("WWD-42 compass across nav re-renders", () => {
  it("restores heading up and the last bearing, again after the new map fits the route on load", async () => {
    const requestPermission = vi.fn(async () => "granted");
    (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = Object.assign(class extends FakeOrientationEvent {}, { requestPermission });
    let ready: (() => void) | undefined;
    const handle = Object.assign(fakeHandle(), {
      onReady: (bind: () => void) => {
        ready = bind;
        return () => { ready = undefined; };
      },
    }) as Handle;
    session = bindLiveNav(root, handle, route.start, createLocationSource(), false, () => () => undefined, {
      simulated: () => true,
      restore: { headingUp: true, bearing: 120, follow: true, orientationGranted: true },
    });
    expect(handle.setBearing).toHaveBeenLastCalledWith(120);
    expect(compass().getAttribute("aria-pressed")).toBe("true");
    expect(compass().getAttribute("aria-label")).toBe(navCopy.compassHeading);
    handle.setBearing.mockClear();
    ready!();
    expect(handle.setBearing).toHaveBeenLastCalledWith(120);
    expect(session.compassState()).toEqual({ headingUp: true, bearing: 120, follow: true, orientationGranted: true });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(orientationAdds).toBe(0);
    session.northUp();
    expect(session.compassState().headingUp).toBe(false);
    expect(session.compassState().bearing).toBe(0);
  });
});

describe("WWD-42 compass in real navigation", () => {
  it("uses the device heading while orientation events fire, and the course when they stop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = FakeOrientationEvent;
    const handle = fakeHandle();
    let listener: ((r: { status: "granted"; fix: { lat: number; lon: number; accuracyM: number; heading: number | null; timestamp: number; source: "device" } }) => void) | undefined;
    const subscribe = (fn: typeof listener) => {
      listener = fn;
      return () => undefined;
    };
    session = bindLiveNav(root, handle, route.start, createLocationSource(), false, subscribe as never);
    const deviceFix = (heading: number | null) =>
      listener!({ status: "granted", fix: { lat: 46.0, lon: -123.92, accuracyM: 5, heading, timestamp: Date.now(), source: "device" } });

    deviceFix(45);
    compass().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(orientationAdds).toBe(1);
    expect(handle.setBearing).toHaveBeenLastCalledWith(45);
    expect(handle.setPitch).toHaveBeenLastCalledWith(30);

    window.dispatchEvent(new FakeOrientationEvent("deviceorientation", { alpha: 60 }));
    expect(handle.setBearing).toHaveBeenLastCalledWith(300);
    deviceFix(45);
    expect(handle.setBearing).toHaveBeenLastCalledWith(300);

    // Orientation stops firing: the course from fixes takes over.
    await vi.advanceTimersByTimeAsync(5000);
    deviceFix(120);
    expect(handle.setBearing).toHaveBeenLastCalledWith(120);
  });

  it("uses the course when there is no orientation API at all", async () => {
    const handle = fakeHandle();
    let listener: ((r: unknown) => void) | undefined;
    session = bindLiveNav(root, handle, route.start, createLocationSource(), false, ((fn: (r: unknown) => void) => {
      listener = fn;
      return () => undefined;
    }) as never);
    listener!({ status: "granted", fix: { lat: 46.0, lon: -123.92, accuracyM: 5, heading: 200, timestamp: 1, source: "device" } });
    expect(compass().hidden).toBe(false);
    compass().click();
    await flush();
    expect(orientationAdds).toBe(0);
    expect(handle.setBearing).toHaveBeenLastCalledWith(200);
  });

  it("asks for iOS orientation permission only from a compass tap in real navigation", async () => {
    const requestPermission = vi.fn(async () => "granted");
    (globalThis as { DeviceOrientationEvent?: unknown }).DeviceOrientationEvent = Object.assign(class extends FakeOrientationEvent {}, { requestPermission });
    session = bindLiveNav(root, fakeHandle(), route.start, createLocationSource(), false, () => () => undefined);
    expect(requestPermission).not.toHaveBeenCalled();
    compass().click();
    await flush();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(orientationAdds).toBe(1);
  });
});

describe("WWD-49 live navigation", () => {
  const recenter = () => root.querySelector<HTMLButtonElement>("[data-recenter]")!;
  const prompt = () => root.querySelector<HTMLElement>("[data-compass-prompt]")!;
  const pointer = (type: string, clientX = 0, pointerId = 1, isPrimary = true) => {
    root.querySelector("[data-map]")!.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId, isPrimary }));
  };
  const pan = () => {
    pointer("pointerdown");
    pointer("pointermove", 20);
    pointer("pointerup");
  };
  const orientationPermission = (requestPermission: () => Promise<string>) => {
    vi.stubGlobal("DeviceOrientationEvent", Object.assign(class extends FakeOrientationEvent {}, { requestPermission }));
  };
  function bind(options?: LiveNavOptions, handle = fakeHandle(), location = createLocationSource()) {
    let listener: ((result: LocationResult) => void) | undefined;
    const subscribe: typeof location.subscribe = (fn) => {
      listener = fn;
      return () => { listener = undefined; };
    };
    const nav = bindLiveNav(root, handle, route.start, location, false, subscribe, options);
    session = nav;
    return {
      handle, nav,
      fix(point: LngLat, status: "granted" | "outside" = "granted", heading: number | null = null,
          source: "device" | "demo" | "sim" = "device") {
        listener?.({ status, fix: { lon: point[0], lat: point[1], accuracyM: 5, timestamp: 1, heading, source } });
      },
    };
  }

  it("starts north-up follow on the first in-area device fix and lets Recenter resume it after a pan", () => {
    const { handle, fix } = bind();
    fix(path[0]!, "outside");
    expect(handle.easeToCenter).not.toHaveBeenCalled();
    expect(recenter().hidden).toBe(true);
    fix(path[1]!);
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[1], undefined);
    expect(compass().getAttribute("aria-pressed")).toBe("false");
    pan();
    expect(recenter().hidden).toBe(false);
    handle.easeToCenter.mockClear();
    fix(path[2]!);
    expect(handle.easeToCenter).not.toHaveBeenCalled();
    recenter().click();
    expect(recenter().hidden).toBe(true);
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[2], undefined);
    fix(path[3]!);
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[3], undefined);
  });

  it("keeps a pan before the first device fix across a rebind until Recenter", () => {
    const { nav } = bind();
    pan();
    expect(recenter().hidden).toBe(false);
    const restore = nav.compassState();
    nav.destroy();
    root.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
    const { handle, fix } = bind({ restore });
    fix(path[1]!);
    expect(handle.easeToCenter).not.toHaveBeenCalled();
    expect(recenter().hidden).toBe(false);
    recenter().click();
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[1], undefined);
  });

  it.each([
    ["phone", navPhoneScreen],
    ["desktop", navDesktopScreen],
  ])("shows the existing permission prompt after refusal on %s and hides it on exit, grant, and destroy", async (_layout, screen) => {
    const request = vi.fn<() => Promise<string>>().mockResolvedValueOnce("denied")
      .mockResolvedValueOnce("granted").mockResolvedValueOnce("denied");
    orientationPermission(request);
    root.innerHTML = screen(route, { frame: false, mockPill: false });
    const { nav } = bind();
    expect(prompt().textContent).toBe(navCopy.compassPrompt);
    expect(prompt().hidden).toBe(true);
    compass().click();
    await flush();
    expect(prompt().hidden).toBe(false);
    compass().click();
    expect(prompt().hidden).toBe(true);
    compass().click();
    await flush();
    expect(prompt().hidden).toBe(true);
    expect(orientationAdds).toBe(1);
    nav.northUp();
    compass().click();
    await flush();
    expect(prompt().hidden).toBe(false);
    nav.destroy();
    expect(prompt().hidden).toBe(true);
  });

  it("passes the active route steps and geometry to live progress on each fix", () => {
    const provider = navProgress;
    const placeholder = new PlaceholderNavProgress();
    const progress = vi.spyOn(placeholder, "getProgress");
    let activeRoute = route;
    const { fix } = bind({ route: () => activeRoute });
    setNavProgressProvider(placeholder);
    try {
      fix(path[1]!);
      expect(progress).toHaveBeenLastCalledWith({
        steps: route.steps, routeGeometry: route.geometry, position: path[1], accuracyM: 5,
      });
      activeRoute = { ...route, geometry: path.slice(1), steps: undefined };
      fix(path[2]!);
      expect(progress).toHaveBeenLastCalledWith({
        steps: [route.nextStep], routeGeometry: activeRoute.geometry, position: path[2], accuracyM: 5,
      });
    } finally {
      setNavProgressProvider(provider);
    }
  });

  it("announces arrival once on the first fix of a start-then-arrive route without a tracker", () => {
    const activeRoute = { ...route, steps: [route.steps![0]!, route.steps!.at(-1)!] };
    const arrived = vi.fn();
    root.querySelector(".route-view")!.addEventListener("evacup:arrived", arrived);
    const { fix } = bind({ route: () => activeRoute });
    const provider = navProgress;
    setNavProgressProvider(new CoreNavProgress(null));
    try {
      expect(arrived).not.toHaveBeenCalled();
      fix(path[1]!);
      expect(arrived).toHaveBeenCalledTimes(1);
      fix(path[2]!);
      expect(arrived).toHaveBeenCalledTimes(1);
    } finally {
      setNavProgressProvider(provider);
    }
  });

  it.each([false, true])("restores follow and Recenter through a rebind with headingUp=%s", async (headingUp) => {
    orientationPermission(async () => "granted");
    let current = bind();
    if (headingUp) compass().click();
    else recenter().click();
    await flush();
    const rebind = () => {
      const restore = current.nav.compassState();
      current.nav.destroy();
      root.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
      current = bind({ restore });
    };
    rebind();
    expect(compass().getAttribute("aria-pressed")).toBe(String(headingUp));
    expect(recenter().hidden).toBe(true);
    current.fix(path[1]!);
    expect(current.handle.easeToCenter).toHaveBeenLastCalledWith(path[1], undefined);
    pan();
    rebind();
    expect(compass().getAttribute("aria-pressed")).toBe(String(headingUp));
    expect(recenter().hidden).toBe(false);
    current.handle.easeToCenter.mockClear();
    current.fix(path[2]!);
    expect(current.handle.easeToCenter).not.toHaveBeenCalled();
  });

  it("hides the compass even with geolocation until a course is known when orientation is unavailable", () => {
    vi.stubGlobal("navigator", { geolocation: {} });
    const { fix } = bind();
    expect(compass().hidden).toBe(true);
    fix(path[1]!);
    expect(compass().hidden).toBe(true);
    fix(path[2]!, "granted", 0);
    expect(compass().hidden).toBe(false);
  });

  it("keeps the compass visible until north up after a source change clears the course", () => {
    let practice = true;
    const { fix, handle } = bind({ simulated: () => practice });
    fix(path[1]!, "granted", 90, "sim");
    compass().click();
    expect(compass().getAttribute("aria-pressed")).toBe("true");
    practice = false;
    fix(path[2]!);
    expect(compass().hidden).toBe(false);
    compass().click();
    expect(handle.setBearing).toHaveBeenLastCalledWith(0);
    expect(compass().getAttribute("aria-pressed")).toBe("false");
    expect(compass().hidden).toBe(true);
  });

  it("ignores another pointer and clears a canceled pan before subsequent pointer moves", () => {
    const { handle, fix } = bind();
    recenter().click();
    pointer("pointerdown");
    pointer("pointerdown", 0, 2, false);
    pointer("pointermove", 25, 2);
    expect(recenter().hidden).toBe(true);
    pointer("pointercancel", 0, 2);
    pointer("pointermove", 25);
    expect(recenter().hidden).toBe(false);
    pointer("pointercancel");
    recenter().click();
    pointer("pointermove", 25);
    expect(recenter().hidden).toBe(true);
    fix(path[1]!);
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[1], undefined);
    pointer("pointerdown");
    pointer("lostpointercapture");
    pointer("pointermove", 25);
    expect(recenter().hidden).toBe(true);
  });

  it("pauses follow on a new primary pan when the previous pointerup was lost", () => {
    const { fix, handle } = bind();
    fix(path[1]!);
    expect(recenter().hidden).toBe(true);
    pointer("pointerdown");
    pointer("pointerdown", 0, 2);
    pointer("pointermove", 25, 2);
    expect(recenter().hidden).toBe(false);
    handle.easeToCenter.mockClear();
    fix(path[2]!);
    expect(handle.easeToCenter).not.toHaveBeenCalled();
  });

  it("reacquires a released wake lock on return to visibility and stops on release or destroy", async () => {
    const lock = () => ({
      released: false,
      release: vi.fn(async function (this: { released: boolean }) { this.released = true; }),
    });
    const first = lock();
    const second = lock();
    const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValue(lock());
    vi.stubGlobal("navigator", { wakeLock: { request } });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const showPage = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const { nav } = bind();
    await flush();
    expect(request).toHaveBeenCalledExactlyOnceWith("screen");
    first.released = true;
    showPage("hidden");
    expect(request).toHaveBeenCalledTimes(1);
    showPage("visible");
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    nav.releaseWakeLock();
    expect(second.release).toHaveBeenCalledTimes(1);
    showPage("visible");
    expect(request).toHaveBeenCalledTimes(2);
    nav.destroy();
    const next = bind();
    await flush();
    next.nav.destroy();
    showPage("visible");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("releases a wake lock granted after releaseWakeLock while the request was pending", async () => {
    const release = vi.fn(async () => {});
    let grant!: (lock: { release: typeof release }) => void;
    const request = vi.fn(() => new Promise<{ release: typeof release }>((resolve) => { grant = resolve; }));
    vi.stubGlobal("navigator", { wakeLock: { request } });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { nav } = bind();
    nav.releaseWakeLock();
    grant({ release });
    await flush();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each(["denied", "granted"])("restores the orientation listener according to the previous %s permission result", async (result) => {
    const request = vi.fn(async () => result);
    orientationPermission(request);
    const { nav } = bind();
    compass().click();
    await flush();
    const restore = nav.compassState();
    nav.destroy();
    orientationAdds = 0;
    const { fix, handle } = bind({ restore });
    expect(request).toHaveBeenCalledTimes(1);
    fix(path[1]!, "granted", 60);
    expect(handle.setBearing).toHaveBeenLastCalledWith(60);
    window.dispatchEvent(new FakeOrientationEvent("deviceorientation", { alpha: 120 }));
    expect(orientationAdds).toBe(result === "granted" ? 1 : 0);
    expect(handle.setBearing).toHaveBeenLastCalledWith(result === "granted" ? 240 : 60);
  });

  it("centers on the route start when the compass is tapped after rebind before a new fix", async () => {
    orientationPermission(async () => "granted");
    const previous = bind();
    previous.nav.destroy();
    const { handle } = bind({ restore: previous.nav.compassState() });
    compass().click();
    await flush();
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(route.start, undefined);
  });

  it.each([
    ["Recenter", recenter],
    ["the compass", compass],
  ])("centers on the current fix when %s is tapped after a paused rebind", (_control, button) => {
    const previous = bind();
    pan();
    const restore = previous.nav.compassState();
    previous.nav.destroy();
    root.innerHTML = navPhoneScreen(route, { frame: false, mockPill: false });
    const location = createLocationSource();
    const [lon, lat] = path[1]!;
    vi.spyOn(location, "current").mockReturnValue({
      status: "granted", fix: { lat, lon, accuracyM: 5, timestamp: 1, heading: 0, source: "device" },
    });
    const { handle } = bind({ restore }, fakeHandle(), location);
    expect(recenter().hidden).toBe(false);
    expect(handle.easeToCenter).not.toHaveBeenCalled();
    button().click();
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[1], undefined);
  });

  it("keeps an orientation refusal hidden when Practice starts during the request", async () => {
    let answer!: (value: string) => void;
    orientationPermission(() => new Promise((resolve) => { answer = resolve; }));
    // Supply the element explicitly to isolate the async check from nav markup.
    if (!prompt()) root.insertAdjacentHTML("beforeend", '<p data-compass-prompt hidden></p>');
    let practice = false;
    const { fix, handle } = bind({ simulated: () => practice });
    compass().click();
    practice = true;
    fix(path[1]!, "granted", 75, "sim");
    answer("denied");
    await flush();
    expect(prompt().hidden).toBe(true);
    expect(handle.setBearing).toHaveBeenLastCalledWith(75);
    expect(orientationAdds).toBe(0);
  });

  it("keeps the real map off simulated and demo fixes even if follow is enabled", () => {
    const request = vi.fn(async () => "granted");
    orientationPermission(request);
    const { handle, fix } = bind();
    recenter().click();
    handle.easeToCenter.mockClear();
    fix(path[1]!, "granted", 80, "sim");
    compass().click();
    fix(path[2]!, "granted", 90, "demo");
    expect(request).not.toHaveBeenCalled();
    expect(handle.easeToCenter.mock.calls.every(([center]) => center === route.start)).toBe(true);
    fix(path[3]!);
    expect(handle.easeToCenter).toHaveBeenLastCalledWith(path[3], undefined);
  });
});
